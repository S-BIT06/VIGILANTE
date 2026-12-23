import crypto from 'node:crypto';
import path from 'node:path';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { VigilanteDb } from '../db/index.js';
import {
  encryptedCredentials,
  morningReports,
  nightShifts,
  notificationPreferences,
  notifications,
  pullRequests,
  repositories,
  shiftEvents,
  shiftTasks,
  users,
  workers,
} from '../db/schema.js';
import { config } from '../config.js';
import { decryptSecret, redactSecrets } from '../security/crypto.js';
import type { LlmConfig, LlmProvider } from '../services/llm.js';
import { openGitHubPullRequest } from '../services/github.js';
import { checkSonarQualityGate, isSonarIssueGone } from '../services/sonarqube.js';
import { buildMorningReport } from '../services/reports.js';
import { sendEmail } from '../services/email.js';
import { shiftEventBus } from './eventBus.js';
import { prepareRepositoryWorkspace, runTirionTask, type TirionExecutionInput, type TirionExecutionResult } from './tirion.js';

export interface OmegaWorkerDeps {
  prepareWorkspace: typeof prepareRepositoryWorkspace;
  executeTirion: (input: TirionExecutionInput) => Promise<TirionExecutionResult>;
  checkQualityGate: typeof checkSonarQualityGate;
  checkIssueGone: typeof isSonarIssueGone;
  openPullRequest: typeof openGitHubPullRequest;
}

const defaultDeps: OmegaWorkerDeps = {
  prepareWorkspace: prepareRepositoryWorkspace,
  executeTirion: runTirionTask,
  checkQualityGate: checkSonarQualityGate,
  checkIssueGone: isSonarIssueGone,
  openPullRequest: openGitHubPullRequest,
};

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export class OmegaEngine {
  private activeLoops = new Map<string, Promise<void>>();
  private deps: OmegaWorkerDeps;

  constructor(private db: VigilanteDb, deps?: Partial<OmegaWorkerDeps>) {
    this.deps = { ...defaultDeps, ...deps };
  }

  private async logEvent(
    shiftId: string,
    userId: string,
    eventType: string,
    title: string,
    detail: string,
    taskId?: string,
    secretsToRedact: string[] = [],
  ) {
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const safeTitle = redactSecrets(title, secretsToRedact);
    const safeDetail = redactSecrets(detail, secretsToRedact);

    await this.db.insert(shiftEvents).values({
      id,
      shiftId,
      taskId: taskId ?? null,
      userId,
      eventType,
      title: safeTitle,
      detail: safeDetail,
      createdAt,
    });

    shiftEventBus.emit(shiftId, 'timeline_event', {
      id,
      shiftId,
      taskId: taskId ?? null,
      eventType,
      title: safeTitle,
      detail: safeDetail,
      createdAt,
    });
  }

  private async heartbeatWorker(
    workerId: string,
    status: 'online' | 'busy' | 'offline',
    shiftId: string | null,
    taskId: string | null,
  ) {
    const now = new Date().toISOString();
    await this.db
      .update(workers)
      .set({
        status,
        currentShiftId: shiftId,
        currentTaskId: taskId,
        lastHeartbeatAt: now,
      })
      .where(eq(workers.id, workerId));

    if (shiftId) {
      shiftEventBus.emit(shiftId, 'worker_update', {
        id: workerId,
        status,
        currentShiftId: shiftId,
        currentTaskId: taskId,
        lastHeartbeatAt: now,
      });
    }
  }

  private async resolveLlmForAttempt(
    userId: string,
    attemptNumber: number,
  ): Promise<{ llmConfig: LlmConfig | null; secrets: string[] }> {
    const creds = await this.db
      .select()
      .from(encryptedCredentials)
      .where(eq(encryptedCredentials.userId, userId));

    const preferredKind = attemptNumber === 1 ? 'llm_tirion_1' : 'llm_tirion_2';
    const slot =
      creds.find((c) => c.kind === preferredKind) ??
      creds.find((c) => c.kind === 'llm_tirion_1') ??
      creds.find((c) => c.kind === 'llm_default');

    const secrets: string[] = [];
    for (const c of creds) {
      try {
        secrets.push(decryptSecret(c));
      } catch {
        // Ignore decrypt failures on unrelated slots
      }
    }

    if (!slot) return { llmConfig: null, secrets };

    const apiKey = decryptSecret(slot);
    return {
      llmConfig: {
        provider: (slot.provider as LlmProvider) || 'openai',
        modelName: slot.modelName || 'gpt-4o-mini',
        apiKey,
        customEndpoint: slot.customEndpoint,
      },
      secrets,
    };
  }

  public async resumeInterruptedShifts(): Promise<string[]> {
    const interrupted = await this.db
      .select()
      .from(nightShifts)
      .where(inArray(nightShifts.status, ['running', 'pausing']));

    const resumedIds: string[] = [];
    for (const shift of interrupted) {
      // Any task left mid-flight in fixing/verifying needs crash-recovery counting
      const midFlight = await this.db
        .select()
        .from(shiftTasks)
        .where(
          and(
            eq(shiftTasks.shiftId, shift.id),
            inArray(shiftTasks.status, ['fixing', 'verifying']),
          ),
        );

      for (const task of midFlight) {
        const nextCrashCount = task.crashRecoveryCount + 1;
        if (nextCrashCount > 3) {
          await this.db
            .update(shiftTasks)
            .set({
              status: 'needs_you',
              crashRecoveryCount: nextCrashCount,
              failureReason: 'Task crashed repeatedly across restarts (limit 3 recoveries).',
              userActionHint: 'Inspect repository hooks/tests and exclude or repair manually.',
              updatedAt: new Date().toISOString(),
            })
            .where(eq(shiftTasks.id, task.id));
          await this.logEvent(
            shift.id,
            shift.userId,
            'takeover',
            `Crash recovery limit reached for ${task.filePath}`,
            'Moved task to Needs You after 3 interrupted restarts without repeating finished tasks.',
            task.id,
          );
        } else {
          await this.db
            .update(shiftTasks)
            .set({
              status: 'queued',
              crashRecoveryCount: nextCrashCount,
              updatedAt: new Date().toISOString(),
            })
            .where(eq(shiftTasks.id, task.id));
          await this.logEvent(
            shift.id,
            shift.userId,
            'takeover',
            `Resuming ${task.filePath} after restart`,
            `Crash recovery #${nextCrashCount}; completed tasks remain preserved.`,
            task.id,
          );
        }
      }

      this.startShiftLoop(shift.id);
      resumedIds.push(shift.id);
    }

    return resumedIds;
  }

  public startShiftLoop(shiftId: string): Promise<void> {
    const existing = this.activeLoops.get(shiftId);
    if (existing) return existing;

    const promise = this.runShift(shiftId).finally(() => {
      this.activeLoops.delete(shiftId);
    });
    this.activeLoops.set(shiftId, promise);
    return promise;
  }

  public async requestSafeStop(shiftId: string, userId: string): Promise<boolean> {
    const rows = await this.db
      .select()
      .from(nightShifts)
      .where(and(eq(nightShifts.id, shiftId), eq(nightShifts.userId, userId)))
      .limit(1);
    const shift = rows[0];
    if (!shift || !['running', 'pausing'].includes(shift.status)) return false;

    const now = new Date().toISOString();
    await this.db
      .update(nightShifts)
      .set({ status: 'pausing', stopRequestedAt: now })
      .where(eq(nightShifts.id, shiftId));

    shiftEventBus.emit(shiftId, 'shift_update', { status: 'pausing', stopRequestedAt: now });
    await this.logEvent(
      shiftId,
      userId,
      'info',
      'Safe stop requested',
      'Finishing the current active step cleanly before pausing the night shift.',
    );
    return true;
  }

  private async runShift(shiftId: string): Promise<void> {
    const shiftRows = await this.db
      .select()
      .from(nightShifts)
      .where(eq(nightShifts.id, shiftId))
      .limit(1);
    let shift = shiftRows[0];
    if (!shift) return;

    const repoRows = await this.db
      .select()
      .from(repositories)
      .where(eq(repositories.id, shift.repositoryId))
      .limit(1);
    const repo = repoRows[0];
    if (!repo) return;

    const creds = await this.db
      .select()
      .from(encryptedCredentials)
      .where(eq(encryptedCredentials.userId, shift.userId));

    const ghCred = creds.find((c) => c.kind === 'github_oauth');
    const sonarCred = creds.find((c) => c.kind === 'sonarqube');
    const githubToken = ghCred ? decryptSecret(ghCred) : '';
    const sonarToken = sonarCred ? decryptSecret(sonarCred) : '';
    const secretsToRedact = [githubToken, sonarToken].filter(Boolean);

    const cfg = JSON.parse(shift.configJson) as {
      budgetLimitUsd: number;
      maxPullRequests: number;
    };

    await this.heartbeatWorker('worker-omega-1', 'busy', shiftId, null);

    const workspaceDir = path.resolve(config.workspacesDir, shiftId, repo.githubName);
    if (!shift.isDryRun && githubToken) {
      try {
        await this.deps.prepareWorkspace({
          workspaceDir,
          repoFullName: repo.fullName,
          branch: repo.selectedBranch,
          githubToken,
        });
      } catch (err) {
        const msg = redactSecrets(
          err instanceof Error ? err.message : 'Unable to prepare repository workspace.',
          secretsToRedact,
        );
        await this.db
          .update(nightShifts)
          .set({ status: 'failed', errorSummary: msg, completedAt: new Date().toISOString() })
          .where(eq(nightShifts.id, shiftId));
        await this.logEvent(shiftId, shift.userId, 'error', 'Workspace clone failed', msg);
        await this.finalizeShiftReport(shiftId);
        await this.heartbeatWorker('worker-omega-1', 'online', null, null);
        return;
      }
    }

    let openedPrs = 0;
    const existingPrs = await this.db
      .select()
      .from(pullRequests)
      .where(eq(pullRequests.shiftId, shiftId));
    openedPrs = existingPrs.length;

    let finalShiftStatus: 'completed' | 'paused' | 'needs_you' = 'completed';

    while (true) {
      // Re-read shift for stopRequestedAt / budget checks
      const freshShiftRows = await this.db
        .select()
        .from(nightShifts)
        .where(eq(nightShifts.id, shiftId))
        .limit(1);
      shift = freshShiftRows[0];
      if (!shift) break;

      if (shift.stopRequestedAt || shift.status === 'pausing') {
        finalShiftStatus = 'paused';
        break;
      }

      if (Date.now() > Date.parse(shift.endsAt)) {
        await this.logEvent(
          shiftId,
          shift.userId,
          'info',
          'Time window reached',
          'Configured night window elapsed; stopping cleanly.',
        );
        finalShiftStatus = 'completed';
        break;
      }

      if (shift.budgetSpentUsd >= cfg.budgetLimitUsd) {
        await this.logEvent(
          shiftId,
          shift.userId,
          'info',
          'Budget cap reached',
          `Spent \$${shift.budgetSpentUsd.toFixed(4)} of \$${cfg.budgetLimitUsd.toFixed(2)} limit.`,
        );
        await this.notifyUser(
          shift.userId,
          shiftId,
          'budget_reached',
          'Night shift budget reached',
          `Vigilante stopped safely after reaching your \$${cfg.budgetLimitUsd.toFixed(2)} budget cap.`,
        );
        finalShiftStatus = 'paused';
        break;
      }

      if (!shift.isDryRun && openedPrs >= cfg.maxPullRequests) {
        await this.logEvent(
          shiftId,
          shift.userId,
          'info',
          'Maximum pull requests reached',
          `Opened ${openedPrs}/${cfg.maxPullRequests} PRs for this night shift.`,
        );
        finalShiftStatus = 'completed';
        break;
      }

      const queuedRows = await this.db
        .select()
        .from(shiftTasks)
        .where(and(eq(shiftTasks.shiftId, shiftId), eq(shiftTasks.status, 'queued')))
        .orderBy(asc(shiftTasks.createdAt))
        .limit(1);

      const task = queuedRows[0];
      if (!task) {
        break;
      }

      // Enforce max 2 attempts per task
      if (task.attemptCount >= 2) {
        await this.db
          .update(shiftTasks)
          .set({
            status: 'needs_you',
            failureReason: task.failureReason || 'Maximum 2 automated attempts reached.',
            userActionHint: task.userActionHint || 'Review diffs and test output manually.',
            updatedAt: new Date().toISOString(),
          })
          .where(eq(shiftTasks.id, task.id));
        finalShiftStatus = 'needs_you';
        continue;
      }

      const nextAttempt = task.attemptCount + 1;
      const { llmConfig, secrets } = await this.resolveLlmForAttempt(shift.userId, nextAttempt);
      const allSecrets = [...new Set([...secretsToRedact, ...secrets])];

      if (!llmConfig && !shift.isDryRun) {
        await this.db
          .update(shiftTasks)
          .set({
            status: 'needs_you',
            failureReason: 'No model API key is configured.',
            userActionHint: 'Add an API key in Setup or Developer Mode and run a new shift.',
            updatedAt: new Date().toISOString(),
          })
          .where(eq(shiftTasks.id, task.id));
        finalShiftStatus = 'needs_you';
        continue;
      }

      const nowFixing = new Date().toISOString();
      const trace = JSON.parse(task.traceJson || '[]') as Array<{
        step: string;
        status: string;
        detail: string;
        at: string;
      }>;
      trace.push({
        step: `Attempt ${nextAttempt}: Tirion fix`,
        status: 'running',
        detail: `Targeting ${task.filePath} (${task.sonarRule})`,
        at: nowFixing,
      });

      await this.db
        .update(shiftTasks)
        .set({
          status: 'fixing',
          attemptCount: nextAttempt,
          assignedWorkerId: 'worker-tirion-1',
          modelUsed: llmConfig?.modelName || 'dry-run-planner',
          traceJson: JSON.stringify(trace),
          checkpointStateJson: JSON.stringify({ phase: 'fixing', attempt: nextAttempt }),
          updatedAt: nowFixing,
        })
        .where(eq(shiftTasks.id, task.id));

      await this.heartbeatWorker('worker-tirion-1', 'busy', shiftId, task.id);
      shiftEventBus.emit(shiftId, 'task_update', { taskId: task.id, status: 'fixing', attemptCount: nextAttempt });

      let tirionResult: TirionExecutionResult;
      try {
        tirionResult = await this.deps.executeTirion({
          workspaceDir,
          repoFullName: repo.fullName,
          branch: repo.selectedBranch,
          githubToken,
          taskId: task.id,
          filePath: task.filePath,
          sonarRule: task.sonarRule,
          sonarMessage: task.sonarMessage,
          lineNumber: task.lineNumber,
          llmConfig: llmConfig ?? { provider: 'openai', modelName: 'dry-run', apiKey: '' },
          previousFailure: task.failureReason ?? undefined,
          secretsToRedact: allSecrets,
          isDryRun: shift.isDryRun,
        });
      } catch (err) {
        tirionResult = {
          ok: false,
          diffText: '',
          testOutput: '',
          explanation: '',
          tokensUsed: 0,
          costUsd: 0,
          failureReason: redactSecrets(
            err instanceof Error ? err.message : 'Tirion execution threw an unexpected error.',
            allSecrets,
          ),
          userActionHint: 'Inspect model provider status and retry.',
        };
      }

      const nextSpend = Number((shift.budgetSpentUsd + tirionResult.costUsd).toFixed(6));
      const nextTokens = shift.tokensUsed + tirionResult.tokensUsed;

      if (!tirionResult.ok) {
        trace.push({
          step: `Attempt ${nextAttempt}: Verification`,
          status: 'failed',
          detail: tirionResult.failureReason || 'Verification failed.',
          at: new Date().toISOString(),
        });

        const willRetry = nextAttempt < 2;
        const nextStatus = willRetry ? 'queued' : 'needs_you';
        await this.db
          .update(shiftTasks)
          .set({
            status: nextStatus,
            tokensUsed: task.tokensUsed + tirionResult.tokensUsed,
            costUsd: Number((task.costUsd + tirionResult.costUsd).toFixed(6)),
            diffText: tirionResult.diffText || task.diffText,
            testOutput: tirionResult.testOutput || task.testOutput,
            failureReason: tirionResult.failureReason ?? null,
            userActionHint: tirionResult.userActionHint ?? null,
            traceJson: JSON.stringify(trace),
            updatedAt: new Date().toISOString(),
          })
          .where(eq(shiftTasks.id, task.id));

        await this.db
          .update(nightShifts)
          .set({
            budgetSpentUsd: nextSpend,
            tokensUsed: nextTokens,
            checkpointSeq: shift.checkpointSeq + 1,
          })
          .where(eq(nightShifts.id, shiftId));

        await this.logEvent(
          shiftId,
          shift.userId,
          willRetry ? 'retry' : 'rejection',
          willRetry
            ? `Attempt ${nextAttempt} rejected on ${task.filePath}; scheduling repair attempt`
            : `${task.filePath} moved to Needs You after ${nextAttempt} attempts`,
          tirionResult.failureReason || 'Check failed.',
          task.id,
          allSecrets,
        );
        if (!willRetry) finalShiftStatus = 'needs_you';
        continue;
      }

      // Transition to Verifying (Quality Gate + Issue Gone)
      await this.db
        .update(shiftTasks)
        .set({
          status: 'verifying',
          diffText: tirionResult.diffText,
          testOutput: tirionResult.testOutput,
          checkpointStateJson: JSON.stringify({ phase: 'verifying', attempt: nextAttempt }),
          updatedAt: new Date().toISOString(),
        })
        .where(eq(shiftTasks.id, task.id));
      shiftEventBus.emit(shiftId, 'task_update', { taskId: task.id, status: 'verifying' });

      let gateStatus: 'OK' | 'WARN' | 'ERROR' | 'NONE' = shift.isDryRun ? 'OK' : 'NONE';
      let issueGone = shift.isDryRun;
      if (!shift.isDryRun && sonarToken && repo.sonarProjectKey && tirionResult.commitBranch) {
        gateStatus = await this.deps.checkQualityGate({
          token: sonarToken,
          projectKey: repo.sonarProjectKey,
          branch: tirionResult.commitBranch,
        });
        issueGone = await this.deps.checkIssueGone({
          token: sonarToken,
          issueKey: task.sonarIssueKey,
        });
      }

      if (gateStatus !== 'OK' || !issueGone) {
        const reason =
          gateStatus !== 'OK'
            ? `SonarQube quality gate returned ${gateStatus} (must be OK).`
            : 'SonarQube issue is still reported open after fix.';
        trace.push({
          step: `Attempt ${nextAttempt}: SonarQube Gate`,
          status: 'failed',
          detail: reason,
          at: new Date().toISOString(),
        });

        const willRetry = nextAttempt < 2;
        await this.db
          .update(shiftTasks)
          .set({
            status: willRetry ? 'queued' : 'needs_you',
            qualityGateStatus: gateStatus,
            issueGone,
            tokensUsed: task.tokensUsed + tirionResult.tokensUsed,
            costUsd: Number((task.costUsd + tirionResult.costUsd).toFixed(6)),
            failureReason: reason,
            userActionHint: 'Inspect SonarQube branch analysis and rule condition.',
            traceJson: JSON.stringify(trace),
            updatedAt: new Date().toISOString(),
          })
          .where(eq(shiftTasks.id, task.id));

        await this.db
          .update(nightShifts)
          .set({ budgetSpentUsd: nextSpend, tokensUsed: nextTokens, checkpointSeq: shift.checkpointSeq + 1 })
          .where(eq(nightShifts.id, shiftId));

        await this.logEvent(
          shiftId,
          shift.userId,
          willRetry ? 'retry' : 'rejection',
          `${task.filePath} failed SonarQube gate verification`,
          reason,
          task.id,
          allSecrets,
        );
        if (!willRetry) finalShiftStatus = 'needs_you';
        continue;
      }

      // Open GitHub PR (only if not dry run)
      let prId: string | null = null;
      if (!shift.isDryRun && githubToken && tirionResult.commitBranch) {
        const prBody = [
          `## Vigilante Automated Fix`,
          `- **Rule:** \`${task.sonarRule}\``,
          `- **File:** \`${task.filePath}\` (single-file policy enforced)`,
          `- **Summary:** ${tirionResult.explanation}`,
          `- **Verification:** Tests Passed · SonarQube Quality Gate OK · Issue Verified Gone`,
          '',
          `> Vigilante never merges automatically. Review and approve on GitHub.`,
        ].join('\n');

        const ghPr = await this.deps.openPullRequest({
          token: githubToken,
          owner: repo.githubOwner,
          repo: repo.githubName,
          head: tirionResult.commitBranch,
          base: repo.selectedBranch,
          title: `fix(${task.sonarRule}): ${task.sonarMessage.slice(0, 72)}`,
          body: prBody,
        });

        prId = crypto.randomUUID();
        const prNow = new Date().toISOString();
        await this.db.insert(pullRequests).values({
          id: prId,
          userId: shift.userId,
          repositoryId: repo.id,
          shiftId,
          taskId: task.id,
          githubPrNumber: ghPr.number,
          githubUrl: ghPr.html_url,
          branchName: tirionResult.commitBranch,
          title: `fix(${task.sonarRule}): ${task.sonarMessage.slice(0, 72)}`,
          status: 'ready',
          evidenceJson: JSON.stringify({
            whatChanged: tirionResult.explanation,
            whySafe: `Single-file patch on ${task.filePath}; tests passed and SonarQube confirmed issue closed.`,
            testsPassed: true,
            qualityGate: gateStatus,
            issueGone: true,
          }),
          createdAt: prNow,
          updatedAt: prNow,
        });
        openedPrs += 1;
      }

      trace.push({
        step: `Attempt ${nextAttempt}: Verified & Done`,
        status: 'passed',
        detail: shift.isDryRun
          ? 'Dry run planned fix validated.'
          : `Tests pass, Quality Gate OK, issue gone${prId ? ', PR opened' : ''}.`,
        at: new Date().toISOString(),
      });

      await this.db
        .update(shiftTasks)
        .set({
          status: 'done',
          qualityGateStatus: gateStatus,
          issueGone,
          prId,
          tokensUsed: task.tokensUsed + tirionResult.tokensUsed,
          costUsd: Number((task.costUsd + tirionResult.costUsd).toFixed(6)),
          traceJson: JSON.stringify(trace),
          checkpointStateJson: JSON.stringify({ phase: 'done' }),
          updatedAt: new Date().toISOString(),
        })
        .where(eq(shiftTasks.id, task.id));

      await this.db
        .update(nightShifts)
        .set({
          budgetSpentUsd: nextSpend,
          tokensUsed: nextTokens,
          checkpointSeq: shift.checkpointSeq + 1,
        })
        .where(eq(nightShifts.id, shiftId));

      shiftEventBus.emit(shiftId, 'task_update', { taskId: task.id, status: 'done', prId });
      await this.logEvent(
        shiftId,
        shift.userId,
        prId ? 'pr_opened' : 'verification',
        `Verified fix for ${task.filePath}`,
        shift.isDryRun
          ? 'Dry-run plan recorded without modifying repository.'
          : 'Tests passed, Quality Gate OK, issue gone, pull request ready.',
        task.id,
        allSecrets,
      );
    }

    const completedAt = new Date().toISOString();
    await this.db
      .update(nightShifts)
      .set({ status: finalShiftStatus, completedAt })
      .where(eq(nightShifts.id, shiftId));

    shiftEventBus.emit(shiftId, 'shift_update', { status: finalShiftStatus, completedAt });
    await this.heartbeatWorker('worker-tirion-1', 'online', null, null);
    await this.heartbeatWorker('worker-omega-1', 'online', null, null);
    await this.finalizeShiftReport(shiftId);
  }

  private async notifyUser(
    userId: string,
    shiftId: string,
    kind: 'night_finished' | 'needs_you' | 'budget_reached',
    title: string,
    body: string,
  ) {
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    await this.db.insert(notifications).values({
      id,
      userId,
      shiftId,
      kind,
      title,
      body,
      createdAt,
    });

    const prefsRows = await this.db
      .select()
      .from(notificationPreferences)
      .where(eq(notificationPreferences.userId, userId))
      .limit(1);
    const prefs = prefsRows[0];
    const shouldEmail =
      (kind === 'night_finished' && (prefs?.emailNightFinished ?? true)) ||
      (kind === 'needs_you' && (prefs?.emailNeedsYou ?? true)) ||
      (kind === 'budget_reached' && (prefs?.emailBudgetReached ?? true));

    if (!shouldEmail) return;

    const userRows = await this.db.select().from(users).where(eq(users.id, userId)).limit(1);
    const user = userRows[0];
    if (user?.email) {
      await sendEmail({
        to: user.email,
        subject: `[Vigilante] ${title}`,
        text: `${body}\n\nOpen Vigilante: ${config.appBaseUrl}/dashboard`,
        html: `<p>${body}</p><p><a href="${config.appBaseUrl}/dashboard">Open Vigilante Dashboard</a></p>`,
      });
    }
  }

  public async finalizeShiftReport(shiftId: string) {
    const shiftRows = await this.db
      .select()
      .from(nightShifts)
      .where(eq(nightShifts.id, shiftId))
      .limit(1);
    const shift = shiftRows[0];
    if (!shift) return;

    const repoRows = await this.db
      .select()
      .from(repositories)
      .where(eq(repositories.id, shift.repositoryId))
      .limit(1);
    const repo = repoRows[0];
    if (!repo) return;

    const tasks = await this.db
      .select()
      .from(shiftTasks)
      .where(eq(shiftTasks.shiftId, shiftId));
    const prs = await this.db
      .select()
      .from(pullRequests)
      .where(eq(pullRequests.shiftId, shiftId));

    const { summary, markdown } = buildMorningReport({
      shiftId: shift.id,
      repoFullName: repo.fullName,
      branch: repo.selectedBranch,
      isDryRun: shift.isDryRun,
      shiftStatus: shift.status,
      startedAt: shift.startedAt,
      completedAt: shift.completedAt || new Date().toISOString(),
      tasks,
      prs,
    });

    await this.db.insert(morningReports).values({
      id: crypto.randomUUID(),
      shiftId: shift.id,
      userId: shift.userId,
      repositoryId: repo.id,
      summaryJson: JSON.stringify(summary),
      markdownContent: markdown,
      featuredPublic: false,
      createdAt: new Date().toISOString(),
    });

    if (shift.status === 'needs_you') {
      await this.notifyUser(
        shift.userId,
        shiftId,
        'needs_you',
        'Morning review: items need your attention',
        `${count(summary.needsYouCount, 'file needs', 'files need')} you, and ${count(summary.doneCount, 'verified fix is', 'verified fixes are')} ready on ${repo.fullName}.`,
      );
    } else {
      await this.notifyUser(
        shift.userId,
        shiftId,
        'night_finished',
        `Night shift finished for ${repo.fullName}`,
        `${count(summary.verifiedFixedOnBranchCount, 'verified fix', 'verified fixes')} ready for your review.`,
      );
    }
  }
}
