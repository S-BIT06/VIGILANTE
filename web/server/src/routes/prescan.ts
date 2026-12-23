import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { and, desc, eq } from 'drizzle-orm';
import type { PreScanCheckItem, PreScanIssueBucket } from '@vigilante/shared';
import type { VigilanteDb } from '../db/index.js';
import { encryptedCredentials, preScans, repositories } from '../db/schema.js';
import { decryptSecret } from '../security/crypto.js';
import { makeRequireAuth } from '../security/authMiddleware.js';
import { fetchGitHubRepoCheck } from '../services/github.js';
import { fetchSonarSafeIssues, verifySonarQubeToken } from '../services/sonarqube.js';
import { testToolCallingConnection, type LlmProvider } from '../services/llm.js';
import { BackendEngine } from '../bridge/engine.js';
import {
  backendAllowedRules,
  backendConfigured,
  ensureTargetCheckout,
  parsePrescanOutput,
  runBackendCli,
  saveBackendSettings,
  waitForWorkers,
  windowArg,
} from '../bridge/backend.js';

export function registerPreScanRoutes(app: FastifyInstance, db: VigilanteDb) {
  const requireAuth = makeRequireAuth(db);

  app.get('/api/prescans/latest', { preHandler: [requireAuth] }, async (request, reply) => {
    const repositoryId = (request.query as { repositoryId?: string }).repositoryId;
    const rows = repositoryId
      ? await db
          .select()
          .from(preScans)
          .where(
            and(
              eq(preScans.userId, request.auth!.userId),
              eq(preScans.repositoryId, repositoryId),
            ),
          )
          .orderBy(desc(preScans.createdAt))
          .limit(1)
      : await db
          .select()
          .from(preScans)
          .where(eq(preScans.userId, request.auth!.userId))
          .orderBy(desc(preScans.createdAt))
          .limit(1);

    const scan = rows[0];
    if (!scan) {
      return reply.send({ prescan: null });
    }

    return reply.send({
      prescan: {
        ...scan,
        checks: JSON.parse(scan.checksJson) as PreScanCheckItem[],
        issuesSummary: JSON.parse(scan.issuesSummaryJson) as {
          totalIssues: number;
          buckets: PreScanIssueBucket[];
          issues: unknown[];
        },
        clarifications: JSON.parse(scan.clarificationsJson) as string[],
      },
    });
  });

  app.post('/api/repositories/:id/prescan', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const repoRows = await db
      .select()
      .from(repositories)
      .where(and(eq(repositories.id, id), eq(repositories.userId, request.auth!.userId)))
      .limit(1);
    const repo = repoRows[0];
    if (!repo) {
      return reply.status(404).send({ error: 'Repository not found.' });
    }

    const creds = await db
      .select()
      .from(encryptedCredentials)
      .where(eq(encryptedCredentials.userId, request.auth!.userId));

    const ghCred = creds.find((c) => c.kind === 'github_oauth');
    const sonarCred = creds.find((c) => c.kind === 'sonarqube');
    const llmCred =
      creds.find((c) => c.kind === 'llm_tirion_1') ?? creds.find((c) => c.kind === 'llm_default');

    const githubToken = ghCred ? decryptSecret(ghCred) : '';
    const sonarToken = sonarCred ? decryptSecret(sonarCred) : '';
    const llmApiKey = llmCred ? decryptSecret(llmCred) : '';

    const checks: PreScanCheckItem[] = [];

    // 1. Repository access, CI, branch protection
    let repoCheck = {
      accessible: false,
      defaultBranch: repo.selectedBranch,
      branchProtected: null as boolean | null,
      hasWorkflows: false,
    };
    if (githubToken) {
      repoCheck = await fetchGitHubRepoCheck(
        githubToken,
        repo.githubOwner,
        repo.githubName,
        repo.selectedBranch,
      );
    }

    checks.push({
      key: 'repository_access',
      label: 'Repository access',
      status: repoCheck.accessible ? 'pass' : 'fail',
      detail: repoCheck.accessible
        ? `Connected to ${repo.fullName} on branch ${repo.selectedBranch}.`
        : 'Cannot access this GitHub repository with your current credentials.',
      fixGuidance: repoCheck.accessible
        ? 'Access verified.'
        : 'Reconnect GitHub or verify the repository owner/name and branch in Repositories.',
    });

    // 2. SonarQube token
    const sonarCheck = sonarToken
      ? await verifySonarQubeToken(sonarToken, repo.sonarProjectKey ?? undefined)
      : { valid: false, projectAccessible: false, error: 'No SonarQube Cloud token saved.' };

    checks.push({
      key: 'sonarqube_token',
      label: 'SonarQube Cloud token',
      status:
        sonarCheck.valid && sonarCheck.projectAccessible
          ? 'pass'
          : sonarCheck.valid
          ? 'warning'
          : 'fail',
      detail:
        sonarCheck.valid && sonarCheck.projectAccessible
          ? repo.sonarProjectKey
            ? `Token valid and project "${repo.sonarProjectKey}" reachable.`
            : 'Token valid; add a SonarQube project key to scan issues.'
          : sonarCheck.error || 'SonarQube validation failed.',
      fixGuidance:
        sonarCheck.valid && sonarCheck.projectAccessible
          ? 'SonarQube verified.'
          : 'Enter a valid SonarQube Cloud token and project key in Setup or Settings.',
    });

    // 3. Model key & quota
    const llmResult = llmApiKey
      ? await testToolCallingConnection({
          provider: (llmCred?.provider as LlmProvider) || 'openai',
          modelName: llmCred?.modelName || 'gpt-4o-mini',
          apiKey: llmApiKey,
          customEndpoint: llmCred?.customEndpoint,
        })
      : { ok: false, toolCalled: false, message: 'No model API key saved.', tokensUsed: 0, costUsd: 0 };

    checks.push({
      key: 'model_key_quota',
      label: 'Model key & quota',
      status: llmResult.ok ? 'pass' : 'fail',
      detail: llmResult.ok
        ? `Model ${llmCred?.modelName || 'default'} responded to tool-calling check.`
        : llmResult.message,
      fixGuidance: llmResult.ok
        ? 'Quota and tool-calling confirmed.'
        : 'Configure a valid model API key with sufficient quota in Setup or Developer Mode.',
    });

    // 4. Main branch tests pass (verified via GitHub check runs / workflow presence)
    let mainTestsStatus: 'pass' | 'warning' | 'fail' = 'warning';
    let mainTestsDetail = 'Could not inspect recent CI test checks; Tirion will verify tests locally before opening any PR.';
    if (githubToken && repoCheck.accessible) {
      try {
        const res = await fetch(
          `https://api.github.com/repos/${repo.githubOwner}/${repo.githubName}/commits/${encodeURIComponent(
            repo.selectedBranch,
          )}/check-runs`,
          {
            headers: {
              Authorization: `Bearer ${githubToken}`,
              Accept: 'application/vnd.github+json',
              'User-Agent': 'Vigilante-Agent',
            },
          },
        );
        if (res.ok) {
          const runs = (await res.json()) as {
            check_runs?: Array<{ status: string; conclusion: string | null }>;
          };
          const list = runs.check_runs ?? [];
          if (list.some((r) => r.conclusion === 'failure')) {
            mainTestsStatus = 'fail';
            mainTestsDetail = `Latest commit on ${repo.selectedBranch} has failing CI checks.`;
          } else if (list.some((r) => r.conclusion === 'success')) {
            mainTestsStatus = 'pass';
            mainTestsDetail = `Latest CI checks on ${repo.selectedBranch} passed.`;
          }
        }
      } catch {
        // Keep warning
      }
    }
    checks.push({
      key: 'main_tests_pass',
      label: 'Tests pass on main branch',
      status: mainTestsStatus,
      detail: mainTestsDetail,
      fixGuidance:
        mainTestsStatus === 'fail'
          ? `Fix failing tests on ${repo.selectedBranch} before starting a night shift.`
          : 'Confirm your test command runs cleanly locally.',
    });

    // 5. CI enabled
    checks.push({
      key: 'ci_enabled',
      label: 'CI enabled',
      status: repoCheck.accessible && repoCheck.hasWorkflows ? 'pass' : 'warning',
      detail: repoCheck.hasWorkflows
        ? 'GitHub Actions workflows detected on this repository.'
        : 'No GitHub Actions workflows found; pull requests will rely on Vigilante test runs.',
      fixGuidance: repoCheck.hasWorkflows
        ? 'CI ready.'
        : 'Enable GitHub Actions CI so pull requests run automated checks.',
    });

    // 6. Branch protection
    checks.push({
      key: 'branch_protection',
      label: 'Branch protection',
      status: repoCheck.branchProtected === true ? 'pass' : 'warning',
      detail:
        repoCheck.branchProtected === true
          ? `Branch "${repo.selectedBranch}" is protected against direct pushes.`
          : `Branch protection status on "${repo.selectedBranch}" is off or restricted from reading.`,
      fixGuidance:
        repoCheck.branchProtected === true
          ? 'Protection active.'
          : 'Require pull request reviews on your base branch in GitHub settings.',
    });

    // 7. The servers' own pre-scan (src/control/prescan.js): the fork, push access, Actions, the
    // SonarQube workflow, Automatic Analysis, the planner dry run and the workers with Tirion ready.
    if (!backendConfigured()) {
      checks.push({
        key: 'workers_online',
        label: 'Servers connected',
        status: 'fail',
        detail: 'This app is not connected to the SHARIK-LAYLA servers.',
        fixGuidance: 'Set BACKEND_DATABASE_URL and SETTINGS_KEY for the web service.',
      });
    } else {
      try {
        const settings = await new BackendEngine(db).settingsFor(request.auth!.userId, repo.id);
        const savedAt = Date.now();
        await saveBackendSettings(settings);
        await ensureTargetCheckout(settings.GITHUB_REPO, settings.GITHUB_TOKEN);
        // Workers restart with the new settings and report in again.
        await waitForWorkers(45_000, savedAt);
        const res = await runBackendCli(
          'src/control/prescan.js',
          [settings.GITHUB_REPO, '--window', windowArg(new Date(), 60)],
          settings,
        );
        const { lines } = parsePrescanOutput(res.stdout);
        for (const line of lines.filter((l) => !/^Answers recorded/.test(l.label))) {
          checks.push({
            key: `backend_${line.label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')}`,
            label: line.label,
            status: line.status === 'PASS' ? 'pass' : line.status === 'WARN' ? 'warning' : 'fail',
            detail: line.detail || line.label,
            fixGuidance: line.status === 'PASS' ? 'Checked on the servers.' : line.detail || 'See the detail.',
          });
        }
        if (lines.length === 0) throw new Error(res.stderr.trim().split('\n').pop() || 'No output from the servers.');
      } catch (err) {
        checks.push({
          key: 'workers_online',
          label: 'Servers pre-scan',
          status: 'fail',
          detail: err instanceof Error ? err.message : String(err),
          fixGuidance: 'Save every token in Setup, then run the pre-scan again.',
        });
      }
    }

    // Fetch real safe SonarQube issues if SonarQube is ready
    // The backend fixes only its allow list (config/rules.json), whatever an older repository row says.
    const allowedRules = backendAllowedRules();
    const excludedPaths = JSON.parse(repo.excludedPathsJson) as string[];
    const rejectedPatterns = JSON.parse(repo.rejectedPatternsJson) as string[];

    let issues: Awaited<ReturnType<typeof fetchSonarSafeIssues>> = [];
    if (sonarToken && repo.sonarProjectKey && sonarCheck.valid) {
      try {
        issues = await fetchSonarSafeIssues({
          token: sonarToken,
          projectKey: repo.sonarProjectKey,
          branch: repo.selectedBranch,
          allowedRules,
          excludedPaths: [...excludedPaths, ...rejectedPatterns],
        });
      } catch {
        issues = [];
      }
    }

    const bucketMap = new Map<string, Set<string>>();
    const countMap = new Map<string, number>();
    for (const issue of issues) {
      countMap.set(issue.rule, (countMap.get(issue.rule) ?? 0) + 1);
      const fileSet = bucketMap.get(issue.rule) ?? new Set<string>();
      fileSet.add(issue.filePath);
      bucketMap.set(issue.rule, fileSet);
    }

    const buckets: PreScanIssueBucket[] = [...countMap.entries()].map(([rule, count]) => ({
      rule,
      count,
      files: [...(bucketMap.get(rule) ?? [])],
    }));

    const clarifications: string[] = [];
    if (!repo.sonarProjectKey) {
      clarifications.push('Set your SonarQube Cloud project key before launching a night shift.');
    }
    if (repoCheck.branchProtected === false) {
      clarifications.push(
        `Branch "${repo.selectedBranch}" is not protected; Vigilante still opens PRs only and never merges automatically.`,
      );
    }

    const hasFail = checks.some((c) => c.status === 'fail');
    const hasWarn = checks.some((c) => c.status === 'warning');
    const status = hasFail ? 'failed' : hasWarn ? 'warning' : 'passed';

    const estimatedMinutes = issues.length * 2;
    const estimatedCostUsd = Number((issues.length * 0.012).toFixed(3));
    const scanId = crypto.randomUUID();
    const now = new Date().toISOString();

    await db.insert(preScans).values({
      id: scanId,
      userId: request.auth!.userId,
      repositoryId: repo.id,
      status,
      checksJson: JSON.stringify(checks),
      issuesSummaryJson: JSON.stringify({
        totalIssues: issues.length,
        buckets,
        issues,
      }),
      estimatedMinutes,
      estimatedCostUsd,
      clarificationsJson: JSON.stringify(clarifications),
      createdAt: now,
    });

    return reply.status(201).send({
      prescan: {
        id: scanId,
        repositoryId: repo.id,
        status,
        checks,
        issuesSummary: {
          totalIssues: issues.length,
          buckets,
          issues,
        },
        estimatedMinutes,
        estimatedCostUsd,
        clarifications,
        createdAt: now,
      },
    });
  });
}
