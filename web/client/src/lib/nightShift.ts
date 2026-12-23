/** Types and pure view logic for the dashboard. No React, no fetching. */

export interface TaskCounts {
  total: number;
  queued: number;
  fixing: number;
  verifying: number;
  done: number;
  skipped: number;
  needsYou: number;
  /** Blocked files the user has since dealt with. */
  handled: number;
}

export interface ShiftSummary {
  id: string;
  status: string;
  isDryRun: boolean;
  repoFullName: string;
  branch: string;
  budgetSpentUsd: number;
  config: { budgetLimitUsd: number; maxPullRequests: number };
  startedAt: string;
  endsAt: string;
  completedAt: string | null;
  errorSummary: string | null;
  taskCounts: TaskCounts;
  blocked: Array<{ id: string; filePath: string; reason: string }>;
}

export interface ShiftTask {
  id: string;
  filePath: string;
  lineNumber: number;
  sonarRule: string;
  sonarMessage: string;
  status: 'queued' | 'fixing' | 'verifying' | 'done' | 'skipped' | 'needs_you';
  attemptCount: number;
  failureReason: string | null;
  userActionHint: string | null;
  traceJson?: string;
  resolvedAt?: string | null;
  updatedAt: string;
}

export interface ShiftEvent {
  id: string;
  taskId: string | null;
  eventType: string;
  title: string;
  detail: string;
  createdAt: string;
}

export interface WorkerRecord {
  id: string;
  slotName: string;
  status: string;
  currentTaskId: string | null;
  lastHeartbeatAt: string;
}

export interface PullRequestItem {
  id: string;
  taskId: string;
  shiftId: string;
  filePath: string | null;
  branchName: string;
  rejectionReason: string | null;
  repoFullName: string;
  title: string;
  status: string;
  githubUrl: string | null;
  githubPrNumber: number | null;
  createdAt: string;
  evidence: {
    whatChanged?: string;
    whySafe?: string;
    testsPassed?: boolean;
    qualityGate?: string;
    issueGone?: boolean;
  };
}

export interface ShiftDetail {
  tasks: ShiftTask[];
  events: ShiftEvent[];
}

export const isActive = (s: Pick<ShiftSummary, 'status'>) =>
  s.status === 'running' || s.status === 'pausing';

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export const money = (n: number) => `$${n.toFixed(n > 0 && n < 0.1 ? 3 : 2)}`;

export const clock = (at: string | number) =>
  new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

export const shortDate = (at: string | number) =>
  new Date(at).toLocaleDateString([], { month: 'short', day: 'numeric' });

export function duration(ms: number): string {
  const mins = Math.max(0, Math.round(ms / 60_000));
  if (mins < 60) return `${mins} min`;
  const rest = mins % 60;
  return rest ? `${Math.floor(mins / 60)} h ${rest} min` : `${mins / 60} h`;
}

export function ago(at: string, now: number): string {
  const mins = Math.floor((now - Date.parse(at)) / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  if (mins < 60 * 24) return `${Math.floor(mins / 60)} h ago`;
  return shortDate(at);
}

export const fileName = (path: string) => path.split('/').pop() || path;

/** "fix(typescript:S1128): Remove this import" reads better without the rule prefix. */
export const plainPrTitle = (title: string) => title.replace(/^fix\([^)]*\):\s*/i, '');

/** The slice of time the arc covers: the full window while live, the real run once finished. */
export function nightSpan(shift: Pick<ShiftSummary, 'status' | 'startedAt' | 'endsAt' | 'completedAt'>): { start: number; end: number } {
  const start = Date.parse(shift.startedAt);
  const end = Date.parse(isActive(shift) ? shift.endsAt : shift.completedAt ?? shift.endsAt);
  return { start, end: Math.max(end, start + 60_000) };
}

export function headline(input: {
  latest: ShiftSummary | null;
  readyPrs: number;
  needsYou: number;
  repoCount: number;
}): string {
  const { latest, readyPrs, needsYou, repoCount } = input;
  if (!latest) {
    return repoCount === 0 ? 'Set up your first night shift' : 'Ready for your first night shift';
  }
  const { done, total } = latest.taskCounts;
  if (latest.status === 'pausing') return 'Stopping after the current step';
  if (latest.status === 'running') {
    return total === 0 ? 'Night shift is starting' : `${done} of ${plural(total, 'issue')} fixed so far`;
  }
  const prs = `${plural(readyPrs, 'pull request')} ready to review`;
  const files = `${plural(needsYou, 'file')} ${needsYou === 1 ? 'needs' : 'need'} you`;
  if (readyPrs && needsYou) return `${prs}, ${files}`;
  if (readyPrs) return prs;
  if (needsYou) return files;
  if (latest.status === 'failed') return 'The last shift stopped early';
  return 'All clear, nothing waiting for you';
}

/** Raw status values are never shown to people. */
const STATUS_LABELS: Record<string, string> = {
  needs_you: 'Needs you',
  ready: 'Ready to review',
  done: 'Fixed',
  pausing: 'Stopping',
};
export const statusLabel = (status: string) =>
  STATUS_LABELS[status] ?? `${status.charAt(0).toUpperCase()}${status.slice(1)}`.replace(/_/g, ' ');

export type BarKind = 'fixed' | 'needs_you' | 'handled' | 'working' | 'skipped' | 'queued';

export interface NightBar {
  id: string;
  label: string;
  message: string;
  kind: BarKind;
  start: number;
  end: number;
}

const BAR_KIND: Record<ShiftTask['status'], BarKind> = {
  done: 'fixed',
  needs_you: 'needs_you',
  fixing: 'working',
  verifying: 'working',
  skipped: 'skipped',
  queued: 'queued',
};

function firstTraceAt(task: ShiftTask): number | null {
  try {
    const at = (JSON.parse(task.traceJson || '[]') as Array<{ at?: string }>)[0]?.at;
    return at ? Date.parse(at) : null;
  } catch {
    return null;
  }
}

/**
 * Lays the night out file by file. Files are worked one at a time, so a file with no recorded
 * start begins where the previous one ended. Queued files get an estimated slot based on the
 * average so far, and are left out once they would fall past the end of the window.
 */
export function nightBars(shift: Pick<ShiftSummary, 'status' | 'startedAt' | 'endsAt' | 'completedAt'>, tasks: ShiftTask[], now: number): NightBar[] {
  const { start, end } = nightSpan(shift);
  const bars: NightBar[] = [];
  const add = (t: ShiftTask, from: number, to: number) =>
    bars.push({
      id: t.id,
      label: fileName(t.filePath),
      message: t.sonarMessage,
      kind: t.resolvedAt ? 'handled' : BAR_KIND[t.status],
      start: Math.max(start, from),
      end: Math.min(end, Math.max(to, from)),
    });

  let cursor = start;
  const started = tasks
    .filter((t) => t.status !== 'queued')
    .map((t) => ({ t, working: BAR_KIND[t.status] === 'working' }))
    .sort((a, b) => Number(a.working) - Number(b.working) || Date.parse(a.t.updatedAt) - Date.parse(b.t.updatedAt));
  for (const { t, working } of started) {
    const to = working ? now : Date.parse(t.updatedAt);
    add(t, Math.min(firstTraceAt(t) ?? cursor, to), to);
    cursor = Math.max(cursor, to);
  }
  if (isActive(shift) && bars.length > 0) {
    const finished = bars.filter((b) => b.kind !== 'working');
    const sample = finished.length ? finished : bars;
    const average = sample.reduce((n, b) => n + b.end - b.start, 0) / sample.length;
    for (const t of tasks.filter((x) => x.status === 'queued')) {
      if (average <= 0 || cursor + average > end) break;
      add(t, cursor, cursor + average);
      cursor += average;
    }
  }
  return bars;
}

export function pct(part: number, whole: number): number {
  return whole > 0 ? Math.min(100, Math.max(0, Math.round((part / whole) * 100))) : 0;
}

/** Two weeks side by side. Tonight counts towards the totals, but not the averages, until it is over. */
export function weekStats(shifts: ShiftSummary[], now: number) {
  const week = 7 * 86_400_000;
  const sum = (of: ShiftSummary[], f: (s: ShiftSummary) => number) => of.reduce((n, s) => n + f(s), 0);
  const stats = (from: number, to: number) => {
    const nights = shifts.filter((s) => !s.isDryRun && Date.parse(s.startedAt) > from && Date.parse(s.startedAt) <= to);
    const over = nights.filter((s) => !isActive(s));
    const fixes = sum(over, (s) => s.taskCounts.done);
    const spent = sum(over, (s) => s.budgetSpentUsd);
    const files = sum(over, (s) => s.taskCounts.done + s.taskCounts.needsYou + s.taskCounts.handled + s.taskCounts.skipped);
    const ran = sum(over, (s) => nightSpan(s).end - nightSpan(s).start);
    return {
      fixes: sum(nights, (s) => s.taskCounts.done),
      spent: sum(nights, (s) => s.budgetSpentUsd),
      fixesPerNight: over.length ? fixes / over.length : null,
      spentPerNight: over.length ? spent / over.length : null,
      costPerFix: fixes ? spent / fixes : null,
      minutesPerFile: files ? ran / files / 60_000 : null,
    };
  };
  return { current: stats(now - week, now), before: stats(now - 2 * week, now - week) };
}

/** Percentage change, or null when there is nothing to compare with. */
export const change = (now: number | null, before: number | null) => (now === null || !before ? null : Math.round(((now - before) / before) * 100));

export function greeting(at: number): string {
  const hour = new Date(at).getHours();
  return hour >= 4 && hour < 12 ? 'Good morning' : hour >= 12 && hour < 18 ? 'Good afternoon' : 'Good evening';
}

/** Whole-hour marks inside the night, spaced so there are never more than `most`. */
export function hourTicks(start: number, end: number, most: number): number[] {
  const hour = 3_600_000;
  const step = [1, 2, 3, 4, 6, 12].find((h) => (end - start) / (h * hour) <= most) ?? 24;
  const first = new Date(start);
  first.setMinutes(0, 0, 0);
  const ticks: number[] = [];
  for (let t = first.getTime() + (first.getTime() < start ? hour : 0); t <= end; t += step * hour) ticks.push(t);
  return ticks;
}

/** Files still waiting for a decision, newest night first. Dry runs change nothing, so they never wait on anyone. */
export const allBlocked = (shifts: ShiftSummary[]) =>
  shifts.filter((s) => !s.isDryRun).flatMap((s) => s.blocked.map((b) => ({ ...b, shiftId: s.id, night: s.startedAt })));

/** One line on how a night went, for page headers. */
export function nightStatus(shift: Pick<ShiftSummary, 'status' | 'startedAt' | 'endsAt' | 'completedAt'>, needsYou: number): string {
  if (shift.status === 'pausing') return 'Stopping after the current step';
  if (shift.status === 'running') return `Started ${clock(shift.startedAt)}, runs until ${clock(shift.endsAt)}`;
  const ended = `${shift.status === 'failed' ? 'Stopped early' : shift.status === 'paused' ? 'Stopped' : 'Finished'} at ${clock(shift.completedAt ?? shift.endsAt)}`;
  return needsYou ? `${ended}, ${plural(needsYou, 'file')} ${needsYou === 1 ? 'needs' : 'need'} you` : ended;
}

/** Totals over real shifts. Dry runs never touch the repository, so they don't count as fixes. */
export function totals(shifts: ShiftSummary[], prs: PullRequestItem[]) {
  const real = shifts.filter((s) => !s.isDryRun);
  const fixed = real.reduce((n, s) => n + s.taskCounts.done, 0);
  const spent = real.reduce((n, s) => n + s.budgetSpentUsd, 0);
  const blocked = real.reduce((n, s) => n + s.taskCounts.needsYou + s.taskCounts.handled, 0);
  const count = (...of: string[]) => prs.filter((p) => of.includes(p.status)).length;
  return {
    fixed,
    spent,
    costPerFix: fixed ? spent / fixed : null,
    passRate: fixed + blocked ? pct(fixed, fixed + blocked) : null,
    attempted: fixed + blocked,
    prs: { merged: count('merged'), ready: count('ready', 'needs_you'), closed: count('closed', 'rejected') },
  };
}

/** 0 = new moon, 0.5 = full moon. */
export function moonPhase(at: number): number {
  const synodicMs = 29.530588853 * 86_400_000;
  const knownNewMoon = Date.UTC(2000, 0, 6, 18, 14);
  return ((((at - knownNewMoon) % synodicMs) + synodicMs) % synodicMs) / synodicMs;
}

/** SVG path for the lit part of the moon, centred on 0,0. */
export function moonPath(phase: number, r: number): string {
  const waxing = phase <= 0.5;
  const k = Math.cos(2 * Math.PI * phase);
  const rx = Math.abs(k) * r;
  const limb = waxing ? 1 : 0;
  const terminator = k > 0 ? 1 - limb : limb;
  return `M0 ${-r}A${r} ${r} 0 0 ${limb} 0 ${r}A${rx} ${r} 0 0 ${terminator} 0 ${-r}Z`;
}
