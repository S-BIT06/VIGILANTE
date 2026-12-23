import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { NightLog } from '../components/dashboard/NightLog';
import { briefMarkdown, buildBrief } from '../lib/brief';
import { cronToTime, timeToCron } from '../lib/schedule';
import { prChecks } from '../pages/PullRequestsPage';
import { blobShapes, THEME_KEY, switchTheme } from '../lib/theme';
import { Roll, Wave } from '../components/ui/Motion';
import { allBlocked, change, duration, headline, hourTicks, moonPath, moonPhase, nightBars, nightSpan, totals, weekStats, type PullRequestItem, type ShiftSummary, type ShiftTask } from '../lib/nightShift';

const shift = (over: Partial<ShiftSummary> = {}, counts: Partial<ShiftSummary['taskCounts']> = {}): ShiftSummary => ({
  id: 's1',
  status: 'completed',
  isDryRun: false,
  repoFullName: 'acme/api',
  branch: 'main',
  budgetSpentUsd: 1,
  config: { budgetLimitUsd: 10, maxPullRequests: 5 },
  startedAt: '2026-01-01T00:00:00Z',
  endsAt: '2026-01-01T08:00:00Z',
  completedAt: '2026-01-01T03:00:00Z',
  errorSummary: null,
  taskCounts: { total: 4, queued: 0, fixing: 0, verifying: 0, done: 0, skipped: 0, needsYou: 0, handled: 0, ...counts },
  blocked: [],
  ...over,
});

describe('dashboard view logic', () => {
  it('leads with whatever the user has to act on', () => {
    const say = (latest: ShiftSummary | null, readyPrs = 0, needsYou = 0, repoCount = 1) => headline({ latest, readyPrs, needsYou, repoCount });
    expect(say(null, 0, 0, 0)).toBe('Set up your first night shift');
    expect(say(shift(), 2, 1)).toBe('2 pull requests ready to review, 1 file needs you');
    expect(say(shift(), 0, 2)).toBe('2 files need you');
    expect(say(shift({ status: 'running' }, { done: 1 }), 3)).toBe('1 of 4 issues fixed so far');
    expect(say(shift({ status: 'failed' }))).toBe('The last shift stopped early');
    expect(say(shift())).toBe('All clear, nothing waiting for you');
  });

  it('spans the full window while live and the real run once finished', () => {
    const hours = (s: ShiftSummary) => (nightSpan(s).end - nightSpan(s).start) / 3_600_000;
    expect(hours(shift({ status: 'running', completedAt: null }))).toBe(8);
    expect(hours(shift())).toBe(3);
  });

  it('lays files end to end and estimates queued work inside the window', () => {
    const at = (h: number) => `2026-01-01T0${h}:00:00Z`;
    const task = (id: string, status: ShiftTask['status'], updatedAt: string, traceJson?: string): ShiftTask => ({
      id, status, updatedAt, traceJson, filePath: `src/${id}.ts`, lineNumber: 1, sonarRule: 'r', sonarMessage: 'm', attemptCount: 1, failureReason: null, userActionHint: null,
    });
    const live = shift({ status: 'running', completedAt: null, endsAt: at(6) });
    const bars = nightBars(
      live,
      [
        task('q1', 'queued', at(0)), task('q2', 'queued', at(0)), task('q3', 'queued', at(0)),
        task('b', 'done', at(3), JSON.stringify([{ at: at(2) }])), task('a', 'done', at(1)), task('c', 'fixing', at(3)),
      ],
      Date.parse(at(4)),
    );
    const h = (ms: number) => (ms - Date.parse(live.startedAt)) / 3_600_000;
    // q3 would run past 6:00, so it isn't promised.
    expect(bars.map((b) => [b.id, b.kind, h(b.start), h(b.end)])).toEqual([
      ['a', 'fixed', 0, 1], ['b', 'fixed', 2, 3], ['c', 'working', 3, 4], ['q1', 'queued', 4, 5], ['q2', 'queued', 5, 6],
    ]);
  });

  it('lists what needs a decision first, says why, and owns up to files it never reached', () => {
    const task = (id: string, status: ShiftTask['status'], hour: number, failureReason: string | null = null): ShiftTask => ({
      id, status, failureReason, updatedAt: `2026-01-01T0${hour}:00:00Z`, filePath: `src/${id}.ts`, lineNumber: 1, sonarRule: 'typescript:S1128', sonarMessage: 'Remove this unused import of x.', attemptCount: 1, userActionHint: null,
    });
    render(<MemoryRouter><NightLog shift={shift()} tasks={[task('a', 'done', 1), task('b', 'needs_you', 2, 'Tests failed'), task('c', 'queued', 0)]} now={0} /></MemoryRouter>);
    expect(screen.getAllByRole('link').map((l) => [l.textContent, l.getAttribute('href')])).toEqual([
      ['Needs you: b.tsTests failed1 h', '/night-shifts/s1/tasks/b'],
      ['Fixed: a.tsRemove unused imports1 h', '/night-shifts/s1/tasks/a'],
    ]);
    expect(screen.getByText('1 more file in the queue when the night ended.')).toBeTruthy();
  });

  it('compares this week with last, only when there is something to compare', () => {
    const now = Date.parse('2026-01-15T12:00:00Z');
    const night = (day: string, done: number, over: Partial<ShiftSummary> = {}) => shift({ startedAt: `2026-01-${day}T00:00:00Z`, completedAt: `2026-01-${day}T03:00:00Z`, endsAt: `2026-01-${day}T08:00:00Z`, ...over }, { done });
    expect(weekStats([night('14', 6)], now)).toMatchObject({ current: { fixes: 6, fixesPerNight: 6, minutesPerFile: 30 }, before: { fixesPerNight: null, costPerFix: null } });
    // Twice the nights with the same results each night is not an improvement.
    const two = weekStats([night('14', 6), night('13', 6), night('05', 6)], now);
    expect(two.current.fixes).toBe(12);
    expect(change(two.current.fixesPerNight, two.before.fixesPerNight)).toBe(0);
    // Tonight isn't over, so it can't drag the average down. Dry runs don't count at all.
    const live = weekStats([night('15', 1, { status: 'running' }), night('14', 6), night('13', 9, { isDryRun: true })], now);
    expect(live.current).toMatchObject({ fixes: 7, fixesPerNight: 6 });
    expect(change(3, null)).toBeNull();
    expect(change(3, 4)).toBe(-25);
  });

  it('reads animated headings and numbers as plain text', () => {
    render(<><h1><Wave>Good morning, Sam</Wave></h1><p data-testid="n"><Roll value="$4.20" /></p></>);
    expect(screen.getByRole('heading', { name: 'Good morning, Sam' })).toBeTruthy();
    expect(screen.getByTestId('n').querySelector('.sr-only')?.textContent).toBe('$4.20');
    expect(screen.getByTestId('n').querySelectorAll('.roll-d')).toHaveLength(3);
  });

  it('switches theme and remembers it, even where the animation cannot be drawn', () => {
    document.head.insertAdjacentHTML('beforeend', '<link rel="icon" href="/owl-dark.svg">');
    switchTheme('light', document.body);
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(window.localStorage.getItem(THEME_KEY)).toBe('light');
    expect(document.querySelector('link[rel="icon"]')?.getAttribute('href')).toBe('/owl-light.svg');
    switchTheme('dark', document.body);
    expect(document.documentElement.dataset.theme).toBe('dark');
  });

  it('spreads the new theme past every corner of the window, from any button', () => {
    for (const [x, y] of [[70, 180], [1200, 30], [700, 450]]) {
      const shape = blobShapes(x, y, 1440, 900).at(-1)!.match(/-?[\d.]+px -?[\d.]+px/g)!.map((p) => p.split(' ').map(parseFloat));
      expect(shape).toHaveLength(72);
      for (const [cx, cy] of [[0, 0], [1440, 0], [0, 900], [1440, 900]]) {
        let inside = false;
        shape.forEach(([ax, ay], i) => {
          const [bx, by] = shape[(i + 71) % 72];
          if (ay > cy !== by > cy && cx < ((bx - ax) * (cy - ay)) / (by - ay) + ax) inside = !inside;
        });
        expect(inside).toBe(true);
      }
    }
  });

  it('keeps undecided files from every night, and marks whole hours', () => {
    const file = { id: 't', filePath: 'src/a.ts', reason: 'Tests failed' };
    expect(allBlocked([shift(), shift({ id: 'old', blocked: [file] })])).toEqual([{ ...file, shiftId: 'old', night: '2026-01-01T00:00:00Z' }]);
    const at = (h: number, m = 0) => new Date(2026, 0, 1, h, m).getTime();
    expect(hourTicks(at(1, 20), at(5, 10), 7)).toEqual([at(2), at(3), at(4), at(5)]);
    expect(hourTicks(at(1), at(9), 4)).toEqual([at(1), at(3), at(5), at(7), at(9)]);
  });

  it('never shows failed or missing evidence as a pass', () => {
    const states = (e: Parameters<typeof prChecks>[0]) => prChecks(e).map((c) => c.state);
    expect(states({ testsPassed: true, qualityGate: 'OK', issueGone: true })).toEqual(['pass', 'pass', 'pass']);
    expect(states({ testsPassed: false, qualityGate: 'ERROR', issueGone: false })).toEqual(['fail', 'fail', 'fail']);
    expect(states({})).toEqual(['unknown', 'unknown', 'unknown']);
  });

  it('leaves dry runs out of totals and never divides by zero', () => {
    const t = totals([shift({}, { done: 4 }), shift({ isDryRun: true, budgetSpentUsd: 5 }, { done: 9 })], []);
    expect(t).toMatchObject({ fixed: 4, spent: 1, costPerFix: 0.25 });
    expect(totals([], []).costPerFix).toBeNull();
  });

  it('writes a standup report from live state, not the snapshot', () => {
    const fix = (taskId: string) => ({ taskId, filePath: `src/${taskId}.ts`, sonarRule: 'typescript:S1128', attempts: 1 });
    const stuck = (taskId: string, status = 'needs_you') => ({ ...fix(taskId), status, reason: 'Tests failed.', userActionHint: 'Tests failed. Pick a total.' });
    const pr = (taskId: string, status: string, n: number | null = null) => ({ id: `p-${taskId}`, taskId, status, githubPrNumber: n, githubUrl: n ? `https://github.com/acme/api/pull/${n}` : null, branchName: `fix/${taskId}` }) as PullRequestItem;
    const summary = { repoFullName: 'acme/api', isDryRun: false, beforeIssueCount: 7, verifiedFixedOnBranchCount: 4, totalCostUsd: 1, successes: [fix('a'), fix('b'), fix('c'), fix('d')], attentionFirst: [stuck('e'), stuck('f'), stuck('g', 'skipped')] };
    const night = shift({ blocked: [{ id: 'e', filePath: 'src/e.ts', reason: 'Tests failed.' }] });
    const prs = [pr('a', 'merged', 12), pr('b', 'ready'), pr('c', 'rejected')];
    const brief = buildBrief({ shiftId: 's1', summary, shifts: [night], prs });
    const ids = Object.fromEntries(brief.sections.map((x) => [x.key, x.lines.map((l) => l.id)]));
    // f was handled since the snapshot; d never got a pull request.
    expect(ids).toEqual({ done: ['a'], review: ['b', 'd'], blocked: ['e'], today: ['unblock', 'review', 'start'], other: ['c', 'f', 'g'] });
    expect(brief.health).toBe('yellow');
    expect(briefMarkdown(brief, { name: 'Sam', date: 'Jan 1', repo: 'acme/api' }).split('\n')).toEqual([
      '**Morning report, Jan 1 | acme/api | Sam | 🟡 1 blocked**',
      '- **Done:** [S1128] a.ts: remove unused imports ([#12](https://github.com/acme/api/pull/12)), merged',
      '- **In review:** [S1128] b.ts: remove unused imports (fix/b), needs your review',
      '- **In review:** [S1128] d.ts: remove unused imports, no pull request yet',
      '- **Blocked:** [S1128] e.ts: Tests failed. Next: Pick a total',
      '- **Today:** Unblock e.ts', '- **Today:** Review 1 fix', '- **Today:** Start tonight’s shift',
    ]);
    // An older night has no "today", and with nothing stuck it is on track.
    const old = buildBrief({ shiftId: 's1', summary, shifts: [shift({ id: 'new' }), shift()], prs });
    expect(old.sections.some((x) => x.key === 'today')).toBe(false);
    expect(old.health).toBe('green');
  });

  it('turns the stored schedule into a time and back', () => {
    expect(cronToTime('0 1 * * *')).toBe('01:00');
    expect(timeToCron('23:30')).toBe('30 23 * * *');
    expect(cronToTime('0 1 * * 1-5')).toBeNull();
  });

  it('formats durations and draws the right moon', () => {
    expect(duration(45 * 60_000)).toBe('45 min');
    expect(duration(120 * 60_000)).toBe('2 h');
    expect(duration(135 * 60_000)).toBe('2 h 15 min');
    // Full moon of 21 Jan 2000, 04:40 UTC
    expect(Math.abs(moonPhase(Date.UTC(2000, 0, 21, 4, 40)) - 0.5)).toBeLessThan(0.03);
    expect(moonPath(0.5, 10)).toBe('M0 -10A10 10 0 0 1 0 10A10 10 0 0 1 0 -10Z');
  });
});
