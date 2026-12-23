import { fileName, plural, type PullRequestItem, type ShiftSummary } from './nightShift';
import { ruleCode, ruleMeaning } from './rules';

export interface ReportSummary {
  repoFullName: string;
  isDryRun: boolean;
  startedAt?: string;
  completedAt?: string;
  beforeIssueCount: number;
  verifiedFixedOnBranchCount: number;
  totalCostUsd: number;
  attentionFirst: Array<{ taskId: string; status: string; filePath: string; sonarRule: string; reason: string; userActionHint?: string }>;
  successes: Array<{ taskId: string; filePath: string; sonarRule: string; attempts: number }>;
}

/** One line of the report. `code` is the SonarQube rule and `pr` the pull request: something to look up, not a description. */
export interface BriefLine {
  id: string;
  code?: string;
  text: string;
  note?: string;
  to: string;
  pr?: { label: string; url: string | null };
}
export type BriefKey = 'done' | 'review' | 'blocked' | 'today' | 'other';
export interface BriefSection { key: BriefKey; title: string; empty: string; lines: BriefLine[] }
export interface Brief { health: 'green' | 'yellow' | 'red'; status: string; sections: BriefSection[] }

const TODAY_MAX = 3;
const lowerFirst = (t: string) => t.charAt(0).toLowerCase() + t.slice(1);
/** Hints often open by repeating the reason, which is already on the line. */
const nextStep = (reason: string, hint?: string) => (hint?.startsWith(reason) ? hint.slice(reason.length).trim() : hint) || undefined;

/**
 * Turns one night into a standup report. The stored summary is a snapshot, so anything merged,
 * rejected or handled since then is read from the live data instead.
 */
export function buildBrief(input: { shiftId: string; summary: ReportSummary; shifts: ShiftSummary[]; prs: PullRequestItem[] }): Brief {
  const { shiftId, summary: s, shifts, prs } = input;
  const night = shifts.find((x) => x.id === shiftId);
  const task = (id: string) => `/night-shifts/${shiftId}/tasks/${id}`;
  const base = (i: { taskId: string; filePath: string; sonarRule: string }) => ({ id: i.taskId, code: ruleCode(i.sonarRule), to: task(i.taskId) });

  const done: BriefLine[] = [];
  const review: BriefLine[] = [];
  const other: BriefLine[] = [];
  let firstReady: string | null = null;
  for (const f of s.successes) {
    const pr = prs.find((p) => p.taskId === f.taskId);
    const line: BriefLine = {
      ...base(f),
      text: `${fileName(f.filePath)}: ${lowerFirst(ruleMeaning(f.sonarRule))}`,
      pr: pr && { label: pr.githubPrNumber ? `#${pr.githubPrNumber}` : pr.branchName, url: pr.githubUrl },
    };
    if (s.isDryRun) done.push(line);
    else if (pr?.status === 'merged') done.push({ ...line, note: 'merged' });
    else if (pr && ['closed', 'rejected'].includes(pr.status)) other.push({ ...line, note: 'closed without merging' });
    else {
      if (pr) firstReady ??= pr.id;
      review.push({ ...line, to: pr ? `/pull-requests#${pr.id}` : line.to, note: pr ? 'needs your review' : 'no pull request yet' });
    }
  }

  const blocked: BriefLine[] = [];
  for (const i of s.attentionFirst) {
    const line: BriefLine = { ...base(i), text: `${fileName(i.filePath)}: ${i.reason}` };
    if (i.status !== 'needs_you') other.push({ ...line, note: i.status === 'skipped' ? 'skipped' : 'not finished' });
    else if (s.isDryRun || (night && !night.blocked.some((b) => b.id === i.taskId))) other.push({ ...line, note: s.isDryRun ? 'dry run' : 'handled' });
    else blocked.push({ ...line, note: nextStep(i.reason, i.userActionHint) });
  }

  // "Today" only makes sense for the newest night; the others are history.
  const today: BriefLine[] = [];
  const isLatest = shifts[0]?.id === shiftId;
  if (isLatest) {
    const older = shifts.slice(1).filter((x) => !x.isDryRun).flatMap((x) => x.blocked.map((b) => ({ ...b, shiftId: x.id })));
    if (blocked.length) today.push({ id: 'unblock', text: `Unblock ${blocked.length === 1 ? blocked[0].text.split(':')[0] : plural(blocked.length, 'file')}`, to: blocked[0].to });
    if (firstReady) today.push({ id: 'review', text: `Review ${plural(review.filter((l) => l.note === 'needs your review').length, 'fix', 'fixes')}`, to: `/pull-requests#${firstReady}` });
    if (older.length) today.push({ id: 'older', text: `Clear ${plural(older.length, 'older blocked file')}`, to: `/night-shifts/${older[0].shiftId}/tasks/${older[0].id}` });
    today.push({ id: 'start', text: s.isDryRun ? 'Start a real night shift' : 'Start tonight’s shift', to: '/night-shifts/new' });
  }

  const failed = night?.status === 'failed';
  return {
    health: failed ? 'red' : blocked.length ? 'yellow' : 'green',
    status: failed ? 'Stopped early' : blocked.length ? `${blocked.length} blocked` : 'On track',
    sections: [
      { key: 'done', title: s.isDryRun ? 'Would fix' : 'Done', empty: s.isDryRun ? 'Nothing to fix.' : 'Nothing merged yet.', lines: done },
      { key: 'review', title: 'In review', empty: 'Nothing waiting for review.', lines: review },
      { key: 'blocked', title: 'Blocked', empty: 'Nothing blocked.', lines: blocked },
      ...(isLatest ? [{ key: 'today' as const, title: 'Today', empty: '', lines: today.slice(0, TODAY_MAX) }] : []),
      { key: 'other', title: 'Not counted above', empty: '', lines: other },
    ],
  };
}

const DOT = { green: '🟢', yellow: '🟡', red: '🔴' };

/** The same report as Markdown, one bullet per line, ready for standup. */
export function briefMarkdown(brief: Brief, head: { name: string; date: string; repo: string }): string {
  const bullet = (l: BriefLine, key: BriefKey) => {
    const pr = l.pr ? ` (${l.pr.url ? `[${l.pr.label}](${l.pr.url})` : l.pr.label})` : '';
    return `${l.code ? `[${l.code}] ` : ''}${l.text.replace(/\.$/, '')}${pr}${l.note ? `${key === 'blocked' ? '. Next: ' : ', '}${l.note.replace(/\.$/, '')}` : ''}`;
  };
  const rows = brief.sections
    .filter((x) => x.key !== 'other')
    .flatMap((x) => (x.lines.length ? x.lines.map((l) => `- **${x.title}:** ${bullet(l, x.key)}`) : [`- **${x.title}:** ${x.empty}`]));
  return [`**Morning report, ${head.date} | ${head.repo} | ${head.name} | ${DOT[brief.health]} ${brief.status}**`, ...rows].join('\n');
}
