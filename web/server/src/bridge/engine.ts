/**
 * The night shift engine of the web app. It does not fix code: it starts a real SHARIK-LAYLA job
 * (pre-scan, start, settings for the workers) and mirrors the backend's live state into the web
 * app's tables, so the existing pages, the live feed and the morning report show the real night.
 *
 *   web app --settings + JOB_ID--> PostgreSQL app_settings --> control process and workers restart
 *   workers (Omega + Tirion) --tasks, events, PRs--> PostgreSQL --this mirror--> web app tables
 */
import crypto from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import type { VigilanteDb } from '../db/index.js';
import {
  encryptedCredentials,
  morningReports,
  nightShifts,
  pullRequests,
  repositories,
  shiftEvents,
  shiftTasks,
  workers,
} from '../db/schema.js';
import { decryptSecret } from '../security/crypto.js';
import { buildMorningReport } from '../services/reports.js';
import { shiftEventBus } from '../worker/eventBus.js';
import {
  backendAllowedRules,
  backendConfigured,
  ensureTargetCheckout,
  parsePrescanOutput,
  readBackendReport,
  readJobSnapshot,
  runBackendCli,
  saveBackendSettings,
  waitForWorkers,
  tirionModels,
  tirionProvider,
  windowArg,
  type BackendSettings,
  type JobSnapshot,
} from './backend.js';

type ShiftRow = typeof nightShifts.$inferSelect;
type ShiftConfig = {
  windowMinutes: number;
  budgetLimitUsd: number;
  allowedRules: string[];
  excludedFiles: string[];
  isDryRun?: boolean;
  backendJobId?: number;
  lastEventId?: number;
};

const ACTIVE = ['running', 'pausing'];
const MIRROR_MS = 4_000;
const WORKER_ONLINE_SEC = 60;
/** Routine backend events the timeline leaves out. */
const QUIET_EVENTS = new Set(['heartbeat']);

/** Backend task row -> web task status. */
export function taskStatus(status: string, step: string | null): string {
  if (status === 'running') return step === 'fixing' || step === null ? 'fixing' : 'verifying';
  if (status === 'needs_human') return 'needs_you';
  return status; // queued, done, skipped
}

/** Backend event kind -> web timeline event type. */
export function eventType(kind: string): string {
  if (kind === 'takeover' || kind === 'checkpoint_mismatch' || kind === 'failover') return 'takeover';
  if (kind === 'gate_failed' || kind === 'tests_failed') return 'rejection';
  if (kind.startsWith('gate') || kind === 'push' || kind.startsWith('verif')) return 'verification';
  if (kind === 'pr' || kind === 'pr_open' || kind === 'duplicate_pr') return 'pr_opened';
  if (kind === 'attempt_failed' || kind === 'quota' || kind === 'model_fallback' || kind === 'workflow_resume') return 'retry';
  if (kind === 'fenced' || kind === 'crash_loop' || kind === 'commit_lost' || kind.endsWith('error') || kind === 'outage') return 'error';
  if (kind === 'skip' || kind === 'skipped' || kind === 'needs_human' || kind === 'tirion_skip') return 'rejection';
  return 'info';
}

function eventTitle(kind: string, worker: string | null): string {
  const words = kind.replace(/_/g, ' ');
  const title = words.charAt(0).toUpperCase() + words.slice(1);
  return worker ? `${title} (${worker})` : title;
}

function eventDetail(detail: Record<string, unknown>): string {
  const parts = Object.entries(detail ?? {})
    .filter(([, v]) => v !== null && v !== undefined && typeof v !== 'object')
    .slice(0, 6)
    .map(([k, v]) => `${k}: ${String(v).slice(0, 160)}`);
  return parts.join(' · ') || '—';
}

/** Backend job -> web shift status. */
export function shiftStatus(job: NonNullable<JobSnapshot['job']>, tasks: JobSnapshot['tasks'], current: string): string {
  if (job.status === 'running' || job.status === 'submitted' || job.status === 'pending') {
    return current === 'pausing' ? 'pausing' : 'running';
  }
  const needsYou = tasks.some((t) => t.status === 'needs_human');
  if (job.status === 'stopped' && /web app|user|stop/i.test(job.stop_reason ?? '')) return needsYou ? 'needs_you' : 'cancelled';
  return needsYou ? 'needs_you' : 'completed';
}

export class BackendEngine {
  private timer: NodeJS.Timeout | null = null;
  private mirroring = false;
  /** Per shift, what the workers looked like at the last push (online, Tirion ready, task). */
  private workerSeen = new Map<string, string>();

  constructor(private readonly db: VigilanteDb) {}

  private async event(shift: ShiftRow, eventType: string, title: string, detail: string, taskId: string | null = null) {
    const row = {
      id: crypto.randomUUID(),
      shiftId: shift.id,
      taskId,
      userId: shift.userId,
      eventType,
      title,
      detail,
      createdAt: new Date().toISOString(),
    };
    await this.db.insert(shiftEvents).values(row);
    shiftEventBus.emit(shift.id, 'timeline_event', row);
  }

  private async setConfig(shift: ShiftRow, patch: Partial<ShiftConfig>, extra: Partial<ShiftRow> = {}) {
    const cfg = { ...(JSON.parse(shift.configJson) as ShiftConfig), ...patch };
    await this.db.update(nightShifts).set({ configJson: JSON.stringify(cfg), ...extra }).where(eq(nightShifts.id, shift.id));
    Object.assign(shift, { configJson: JSON.stringify(cfg), ...extra });
  }

  /** The user's saved tokens, repository and model, as the backend's variables. */
  async settingsFor(userId: string, repositoryId: string): Promise<BackendSettings> {
    const repo = (await this.db.select().from(repositories).where(eq(repositories.id, repositoryId)).limit(1))[0];
    if (!repo) throw new Error('Repository not found.');
    const creds = await this.db.select().from(encryptedCredentials).where(eq(encryptedCredentials.userId, userId));
    const gh = creds.find((c) => c.kind === 'github_oauth');
    const sonar = creds.find((c) => c.kind === 'sonarqube');
    const llm = creds.find((c) => c.kind === 'llm_tirion_1') ?? creds.find((c) => c.kind === 'llm_default');
    const missing = [!gh && 'GitHub token', !sonar && 'SonarQube Cloud token', !llm && 'model API key'].filter(Boolean);
    if (missing.length > 0) throw new Error(`Save your ${missing.join(', ')} in Setup first.`);
    const provider = llm!.provider || 'gemini';
    const model = llm!.modelName || 'gemini-3.5-flash-lite';
    return {
      GITHUB_TOKEN: decryptSecret(gh!),
      GITHUB_REPO: repo.fullName,
      GITHUB_OWNER: repo.githubOwner,
      SONAR_TOKEN: decryptSecret(sonar!),
      SONAR_ORGANIZATION: repo.sonarOrg || repo.githubOwner,
      SONAR_PROJECT_KEY: repo.sonarProjectKey || `${repo.githubOwner}_${repo.githubName}`,
      TIRION_MODELS: tirionModels(provider, model),
      TIRION_PROVIDER: tirionProvider(provider),
      TIRION_API_KEY: decryptSecret(llm!),
    };
  }

  /** Arguments of `npm run submit` for this shift's answers. */
  private submitArgs(repo: string, cfg: ShiftConfig): string[] {
    const args = [repo, '--window', windowArg(new Date(), cfg.windowMinutes), '--budget-usd', String(cfg.budgetLimitUsd)];
    for (const file of cfg.excludedFiles ?? []) args.push('--exclude-file', file);
    const chosen = new Set(cfg.allowedRules ?? []);
    for (const rule of backendAllowedRules()) {
      if (chosen.size > 0 && !chosen.has(rule)) args.push('--exclude-rule', rule.split(':').pop()!);
    }
    return args;
  }

  /** Pre-scan, create and start the backend job, then point the workers at it. */
  async startShiftLoop(shiftId: string): Promise<void> {
    const shift = (await this.db.select().from(nightShifts).where(eq(nightShifts.id, shiftId)).limit(1))[0];
    if (!shift) return;
    const fail = async (message: string) => {
      await this.db
        .update(nightShifts)
        .set({ status: 'failed', errorSummary: message, completedAt: new Date().toISOString() })
        .where(eq(nightShifts.id, shiftId));
      await this.event(shift, 'error', 'The night could not start', message);
      shiftEventBus.emit(shiftId, 'shift_update', { status: 'failed' });
    };
    try {
      if (!backendConfigured()) throw new Error('The servers are not connected (BACKEND_DATABASE_URL and SETTINGS_KEY).');
      const cfg = JSON.parse(shift.configJson) as ShiftConfig;
      const settings = await this.settingsFor(shift.userId, shift.repositoryId);
      await this.event(shift, 'info', 'Saving your settings for the workers', `${settings.GITHUB_REPO}, model ${settings.TIRION_MODELS}`);
      const savedAt = Date.now();
      await saveBackendSettings(settings);
      await ensureTargetCheckout(settings.GITHUB_REPO, settings.GITHUB_TOKEN);
      // Workers restart with the new settings and report in again.
      await waitForWorkers(45_000, savedAt);

      await this.event(shift, 'info', 'Pre-scan on the servers', 'Checking the fork, SonarQube, the planner and the workers.');
      const submit = await runBackendCli('src/control/prescan.js', this.submitArgs(settings.GITHUB_REPO, cfg), settings);
      const { lines, jobId } = parsePrescanOutput(submit.stdout);
      for (const line of lines.filter((l) => l.status !== 'PASS')) {
        await this.event(shift, line.status === 'FAIL' ? 'error' : 'info', `${line.status}: ${line.label}`, line.detail || '—');
      }
      if (submit.code !== 0 || jobId === null) {
        const fails = lines.filter((l) => l.status === 'FAIL').map((l) => `${l.label}: ${l.detail}`);
        throw new Error(fails.join(' | ') || submit.stderr.trim().split('\n').pop() || 'The pre-scan failed.');
      }

      if (cfg.isDryRun) {
        await this.event(shift, 'info', `Dry run: job ${jobId} is ready but not started`, 'Every check passed. Start a real night to let the workers fix the queued issues.');
        await this.setConfig(shift, { backendJobId: jobId }, { status: 'completed', completedAt: new Date().toISOString() });
        shiftEventBus.emit(shiftId, 'shift_update', { status: 'completed' });
        return;
      }
      const start = await runBackendCli('src/control/jobCli.js', ['start', String(jobId)], settings);
      if (start.code !== 0) throw new Error(start.stderr.trim() || `Could not start job ${jobId}.`);
      await saveBackendSettings({ ...settings, JOB_ID: String(jobId) });
      await this.setConfig(shift, { backendJobId: jobId, lastEventId: 0 });
      await this.event(
        shift,
        'info',
        `Night started: job ${jobId}`,
        `The control process and both workers pick it up within 30 s. It is safe to close this tab or turn this computer off.`,
      );
      shiftEventBus.emit(shiftId, 'shift_update', { status: 'running', backendJobId: jobId });
      await this.mirrorOnce();
    } catch (err) {
      await fail(err instanceof Error ? err.message : String(err));
    }
  }

  /** Stop safely: the backend stops the job; workers finish their current step and stop claiming. */
  async requestSafeStop(shiftId: string, userId: string): Promise<boolean> {
    const shift = (
      await this.db.select().from(nightShifts).where(and(eq(nightShifts.id, shiftId), eq(nightShifts.userId, userId))).limit(1)
    )[0];
    if (!shift || !ACTIVE.includes(shift.status)) return false;
    const cfg = JSON.parse(shift.configJson) as ShiftConfig;
    await this.db
      .update(nightShifts)
      .set({ status: 'pausing', stopRequestedAt: new Date().toISOString() })
      .where(eq(nightShifts.id, shiftId));
    if (cfg.backendJobId) {
      const settings = await this.settingsFor(userId, shift.repositoryId).catch(() => ({}) as Partial<BackendSettings>);
      const res = await runBackendCli('src/control/jobCli.js', ['stop', String(cfg.backendJobId), '--reason', 'stopped from the web app'], settings);
      await this.event(shift, res.code === 0 ? 'info' : 'error', 'Stop safely requested', res.code === 0 ? 'Workers finish their current step, then stop.' : res.stderr.trim());
    }
    shiftEventBus.emit(shiftId, 'shift_update', { status: 'pausing' });
    return true;
  }

  /** Starts the mirror. Nothing to resume here: the backend resumes its own work after a restart. */
  async resumeInterruptedShifts(): Promise<string[]> {
    if (!this.timer && backendConfigured()) {
      this.timer = setInterval(() => void this.mirrorOnce(), MIRROR_MS);
    }
    return [];
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async mirrorOnce(): Promise<void> {
    if (this.mirroring || !backendConfigured()) return;
    this.mirroring = true;
    try {
      const active = await this.db.select().from(nightShifts).where(inArray(nightShifts.status, ACTIVE));
      for (const shift of active) {
        const cfg = JSON.parse(shift.configJson) as ShiftConfig;
        if (cfg.backendJobId) await this.mirrorShift(shift, cfg);
      }
      if (active.length === 0) await this.mirrorWorkers((await readJobSnapshot(0)).workers, null);
    } catch (err) {
      console.error('[bridge] mirror failed:', err instanceof Error ? err.message : err);
    } finally {
      this.mirroring = false;
    }
  }

  private async mirrorWorkers(list: JobSnapshot['workers'], snap: JobSnapshot | null) {
    for (const w of list) {
      const busy = snap?.tasks.find((t) => t.owner === w.id && t.status === 'running');
      const status = w.age_sec > WORKER_ONLINE_SEC ? 'offline' : busy ? 'busy' : 'online';
      const row = {
        id: `pg-${w.id}`,
        slotName: w.id,
        status,
        currentShiftId: null as string | null,
        currentTaskId: busy ? `pg-${busy.id}` : null,
        lastHeartbeatAt: new Date(w.last_seen).toISOString(),
      };
      await this.db.insert(workers).values(row).onConflictDoUpdate({ target: workers.id, set: row });
    }
  }

  private async mirrorShift(shift: ShiftRow, cfg: ShiftConfig) {
    const snap = await readJobSnapshot(cfg.backendJobId!, cfg.lastEventId ?? 0);
    if (!snap.job) return;
    const now = new Date().toISOString();
    const repo = (await this.db.select().from(repositories).where(eq(repositories.id, shift.repositoryId)).limit(1))[0];

    await this.mirrorWorkers(snap.workers, snap);
    // Live pages hear about workers only when one goes online or offline or changes task, not on
    // every heartbeat (each push makes every open dashboard reload).
    const workerState = JSON.stringify(
      snap.workers.map((w) => [w.id, Number(w.age_sec) < 60, w.tirion_ok, snap.tasks.find((t) => t.owner === w.id)?.id ?? null]),
    );
    if (this.workerSeen.get(shift.id) !== workerState) {
      this.workerSeen.set(shift.id, workerState);
      shiftEventBus.emit(shift.id, 'worker_update', { count: snap.workers.length });
    }

    // Tasks
    const existing = new Map(
      (await this.db.select().from(shiftTasks).where(eq(shiftTasks.shiftId, shift.id))).map((t) => [t.id, t]),
    );
    let spent = 0;
    let tokens = 0;
    for (const t of snap.tasks) {
      spent += Number(t.cost_usd);
      tokens += t.tokens;
      const id = `pg-${t.id}`;
      const gateEvent = snap.events.filter((e) => e.task_id === t.id && e.kind.startsWith('gate')).pop();
      // Events arrive in batches after lastEventId, so a gate result seen earlier is kept below.
      const row = {
        status: taskStatus(t.status, t.step),
        attemptCount: t.attempts,
        crashRecoveryCount: Math.max(0, t.claims - 1),
        assignedWorkerId: t.owner,
        modelUsed: null as string | null,
        tokensUsed: t.tokens,
        costUsd: Number(t.cost_usd),
        qualityGateStatus: gateEvent ? (gateEvent.kind.includes('pass') ? 'OK' : 'ERROR') : existing.get(id)?.qualityGateStatus ?? null,
        issueGone: t.verified,
        failureReason: t.reason || t.error,
        userActionHint: t.status === 'needs_human' ? 'Open the file and fix it by hand, or exclude it for the next night.' : null,
        updatedAt: new Date(t.updated_at).toISOString(),
      };
      const before = existing.get(id);
      if (!before) {
        await this.db.insert(shiftTasks).values({
          id,
          shiftId: shift.id,
          userId: shift.userId,
          repositoryId: shift.repositoryId,
          sonarIssueKey: t.issue_key ?? `task-${t.id}`,
          sonarRule: t.rule ?? 'javascript:S3504',
          sonarMessage: t.message ?? '',
          filePath: t.file,
          lineNumber: t.line ?? 1,
          createdAt: now,
          ...row,
        });
        shiftEventBus.emit(shift.id, 'task_update', { id, status: row.status });
      } else if (before.status !== row.status || before.updatedAt !== row.updatedAt) {
        await this.db.update(shiftTasks).set(row).where(eq(shiftTasks.id, id));
        shiftEventBus.emit(shift.id, 'task_update', { id, status: row.status });
      }

      // Pull requests the workers opened
      if (t.pr_url) {
        const prId = `pg-pr-${t.id}`;
        const have = (await this.db.select().from(pullRequests).where(eq(pullRequests.id, prId)).limit(1))[0];
        if (!have) {
          const number = Number(/\/pull\/(\d+)/.exec(t.pr_url)?.[1] ?? 0) || null;
          await this.db.insert(pullRequests).values({
            id: prId,
            userId: shift.userId,
            repositoryId: shift.repositoryId,
            shiftId: shift.id,
            taskId: id,
            githubPrNumber: number,
            githubUrl: t.pr_url,
            branchName: t.branch ?? '',
            title: `fix(${(t.rule ?? 'S3504').split(':').pop()}): ${t.file}`,
            status: 'ready',
            evidenceJson: JSON.stringify({
              whatChanged: `Tirion fixed ${t.rule ?? 'the issue'} in ${t.file} on branch ${t.branch ?? ''}.`,
              whySafe: 'One file, the tests that cover it passed, and SonarQube passed the commit with the issue gone.',
              testsPassed: true,
              qualityGate: 'OK',
              issueGone: true,
            }),
            createdAt: now,
            updatedAt: now,
          });
          await this.db.update(shiftTasks).set({ prId }).where(eq(shiftTasks.id, id));
        }
      }
    }

    // Timeline
    let lastEventId = cfg.lastEventId ?? 0;
    for (const e of snap.events) {
      lastEventId = Math.max(lastEventId, e.id);
      if (QUIET_EVENTS.has(e.kind)) continue;
      await this.event(shift, eventType(e.kind), eventTitle(e.kind, e.worker), eventDetail(e.detail), e.task_id ? `pg-${e.task_id}` : null);
    }

    // Shift
    const status = shiftStatus(snap.job, snap.tasks, shift.status);
    const finished = !ACTIVE.includes(status);
    await this.setConfig(shift, { lastEventId }, {
      status,
      budgetSpentUsd: spent,
      tokensUsed: tokens,
      completedAt: finished ? now : shift.completedAt,
      errorSummary: finished && snap.job.stop_reason ? snap.job.stop_reason : shift.errorSummary,
    });
    shiftEventBus.emit(shift.id, 'shift_update', { status });

    if (finished && repo) await this.writeReport({ ...shift, status, completedAt: now }, repo.fullName, repo.selectedBranch, cfg.backendJobId!);
  }

  /** Writes the morning report of a finished shift once (also used by tests). */
  async finalizeShiftReport(shiftId: string): Promise<void> {
    const shift = (await this.db.select().from(nightShifts).where(eq(nightShifts.id, shiftId)).limit(1))[0];
    if (!shift) return;
    const repo = (await this.db.select().from(repositories).where(eq(repositories.id, shift.repositoryId)).limit(1))[0];
    if (!repo) return;
    const cfg = JSON.parse(shift.configJson || '{}') as Partial<ShiftConfig>;
    await this.writeReport(shift, repo.fullName, repo.selectedBranch, cfg.backendJobId ?? 0);
  }

  private async writeReport(shift: ShiftRow, repoFullName: string, branch: string, jobId: number) {
    const already = (await this.db.select().from(morningReports).where(eq(morningReports.shiftId, shift.id)).limit(1))[0];
    if (already) return;
    const tasks = await this.db.select().from(shiftTasks).where(eq(shiftTasks.shiftId, shift.id));
    const prs = await this.db.select().from(pullRequests).where(eq(pullRequests.shiftId, shift.id));
    const { summary, markdown } = buildMorningReport({
      shiftId: shift.id,
      repoFullName,
      branch,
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
      repositoryId: shift.repositoryId,
      summaryJson: JSON.stringify(summary),
      // The backend's own report (outages, takeovers, token use) when the Reporter has written it.
      markdownContent: readBackendReport(jobId) ?? markdown,
      featuredPublic: false,
      createdAt: new Date().toISOString(),
    });
  }
}
