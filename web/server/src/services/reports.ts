import { redactSecrets } from '../security/crypto.js';

export interface ReportTaskRecord {
  id: string;
  filePath: string;
  sonarRule: string;
  sonarMessage: string;
  status: string;
  attemptCount: number;
  crashRecoveryCount: number;
  costUsd: number;
  tokensUsed: number;
  failureReason: string | null;
  userActionHint: string | null;
  qualityGateStatus: string | null;
  issueGone: boolean;
}

export interface ReportPrRecord {
  id: string;
  title: string;
  status: string;
  githubUrl: string | null;
  branchName: string;
}

export interface MorningReportSummary {
  shiftId: string;
  repoFullName: string;
  branch: string;
  isDryRun: boolean;
  shiftStatus: string;
  startedAt: string;
  completedAt: string;
  totalTasks: number;
  needsYouCount: number;
  skippedCount: number;
  doneCount: number;
  retriedOrTakeoverCount: number;
  beforeIssueCount: number;
  verifiedFixedOnBranchCount: number;
  mergedCount: number;
  afterBranchIssueCount: number;
  totalCostUsd: number;
  totalTokensUsed: number;
  attentionFirst: Array<{
    taskId: string;
    status: string;
    filePath: string;
    sonarRule: string;
    reason: string;
    userActionHint: string;
  }>;
  successes: Array<{
    taskId: string;
    filePath: string;
    sonarRule: string;
    attempts: number;
    prUrl: string | null;
    branchName: string | null;
  }>;
}

export function buildMorningReport(params: {
  shiftId: string;
  repoFullName: string;
  branch: string;
  isDryRun: boolean;
  shiftStatus: string;
  startedAt: string;
  completedAt: string;
  tasks: ReportTaskRecord[];
  prs: ReportPrRecord[];
  secretsToRedact?: string[];
}): { summary: MorningReportSummary; markdown: string } {
  const prByTask = new Map<string, ReportPrRecord>();
  for (const pr of params.prs) {
    prByTask.set(pr.id, pr);
  }

  // Order failures, skips, pauses and takeovers FIRST
  const attentionTasks = params.tasks.filter(
    (t) => t.status === 'needs_you' || t.status === 'skipped' || t.status === 'queued' || t.status === 'fixing' || t.status === 'verifying',
  );
  const doneTasks = params.tasks.filter((t) => t.status === 'done');

  const verifiedFixedOnBranchCount = doneTasks.filter((t) => t.issueGone && t.qualityGateStatus === 'OK').length;
  const mergedCount = params.prs.filter((p) => p.status === 'merged').length;
  const totalCostUsd = Number(params.tasks.reduce((acc, t) => acc + t.costUsd, 0).toFixed(4));
  const totalTokensUsed = params.tasks.reduce((acc, t) => acc + t.tokensUsed, 0);
  const retriedOrTakeoverCount = params.tasks.filter(
    (t) => t.attemptCount > 1 || t.crashRecoveryCount > 0,
  ).length;

  const summary: MorningReportSummary = {
    shiftId: params.shiftId,
    repoFullName: params.repoFullName,
    branch: params.branch,
    isDryRun: params.isDryRun,
    shiftStatus: params.shiftStatus,
    startedAt: params.startedAt,
    completedAt: params.completedAt,
    totalTasks: params.tasks.length,
    needsYouCount: params.tasks.filter((t) => t.status === 'needs_you').length,
    skippedCount: params.tasks.filter((t) => t.status === 'skipped').length,
    doneCount: doneTasks.length,
    retriedOrTakeoverCount,
    beforeIssueCount: params.tasks.length,
    verifiedFixedOnBranchCount,
    mergedCount,
    afterBranchIssueCount: Math.max(0, params.tasks.length - verifiedFixedOnBranchCount),
    totalCostUsd,
    totalTokensUsed,
    attentionFirst: attentionTasks.map((t) => ({
      taskId: t.id,
      status: t.status,
      filePath: t.filePath,
      sonarRule: t.sonarRule,
      reason: t.failureReason || (t.status === 'skipped' ? 'Skipped. No reason was recorded.' : 'The night ended before this was finished.'),
      userActionHint: t.userActionHint || 'Inspect task details and decide whether to adjust policy or retry.',
    })),
    successes: doneTasks.map((t) => {
      const pr = params.prs.find((p) => p.branchName.includes(t.id.slice(0, 8)));
      return {
        taskId: t.id,
        filePath: t.filePath,
        sonarRule: t.sonarRule,
        attempts: t.attemptCount,
        prUrl: pr?.githubUrl ?? null,
        branchName: pr?.branchName ?? null,
      };
    }),
  };

  const lines: string[] = [
    `# Vigilante Morning Handoff — ${params.repoFullName} (${params.branch})`,
    '',
    `- **Shift ID:** \`${params.shiftId}\``,
    `- **Mode:** ${params.isDryRun ? 'Dry run (no code or PRs changed)' : 'Night shift'}`,
    `- **Status:** ${params.shiftStatus}`,
    `- **Started:** ${params.startedAt}`,
    `- **Completed:** ${params.completedAt}`,
    `- **Total Spend:** \$${totalCostUsd.toFixed(4)} (${totalTokensUsed.toLocaleString()} tokens)`,
    '',
    '## Before / After Counts',
    `- **Issues Targeted (Before):** ${summary.beforeIssueCount}`,
    `- **Verified Fixed on PR Branches:** ${summary.verifiedFixedOnBranchCount}`,
    `- **Merged into Base Branch:** ${summary.mergedCount} (shown separately — Vigilante never auto-merges)`,
    `- **Remaining on Branch Scope:** ${summary.afterBranchIssueCount}`,
    '',
    '## 1. Needs Attention (Failures, Skips, Pauses & Takeovers)',
  ];

  if (summary.attentionFirst.length === 0) {
    lines.push('None — every scheduled task completed cleanly.');
  } else {
    for (const item of summary.attentionFirst) {
      lines.push(
        `- **[${item.status.toUpperCase()}]** \`${item.filePath}\` (\`${item.sonarRule}\`): ${item.reason} — *Next step:* ${item.userActionHint}`,
      );
    }
  }

  lines.push('', '## 2. Verified Fixes & Pull Requests');
  if (summary.successes.length === 0) {
    lines.push('No verified fixes produced in this run.');
  } else {
    for (const item of summary.successes) {
      const linkText = item.prUrl ? `[PR](${item.prUrl})` : item.branchName || 'Verified branch';
      lines.push(
        `- \`${item.filePath}\` (\`${item.sonarRule}\`, ${item.attempts} attempt${item.attempts === 1 ? '' : 's'}) — ${linkText}`,
      );
    }
  }

  const rawMarkdown = lines.join('\n');
  const markdown = redactSecrets(rawMarkdown, params.secretsToRedact ?? []);
  return { summary, markdown };
}
