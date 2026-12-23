// @ts-check
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { getJob, listTasks } from "../shared/db.js";
import { redact } from "../shared/redact.js";
import { addDiffs, collectFixes, duration, fixesSection } from "./fixDetails.js";
import { formatDuration, longestUnattendedStretch, parseOutages, toMinutes, totalDowntimeSeconds } from "./outages.js";

/**
 * The Reporter (docs/ARCHITECTURE.md sections 3 and 13). It writes three files for one job:
 *   runs/<job start date IST>-job<id>/report.md      the morning report
 *   runs/<job start date IST>-job<id>/timeline.md    one line per event, UTC and IST
 *   runs/<job start date IST>-job<id>/events.jsonl   every event of the job, redacted
 * Every number comes from the database. The optional model summary is added below the facts and
 * never replaces them; a missing or failing model never fails the report.
 */

/**
 * @typedef {import("../shared/db.js").JobRow} JobRow
 * @typedef {import("../shared/db.js").TaskRow} TaskRow
 * @typedef {import("../shared/db.js").EventRow} EventRow
 */

/**
 * @typedef {Object} RuleCounts
 * @property {number} found Every issue the job stored for the rule.
 * @property {number} verifiedFixed SonarQube no longer reports it on the fix branch.
 * @property {number} deferred Past the per-task limit: stored, not worked on.
 */

/**
 * @typedef {Object} ReportData
 * @property {JobRow} job
 * @property {TaskRow[]} tasks
 * @property {EventRow[]} events
 * @property {Record<string, number>} tasksByStatus
 * @property {Record<string, RuleCounts>} rules
 * @property {RuleCounts} issueTotals
 * @property {Array<{ id: string, file: string, status: string, prUrl: string }>} pullRequests
 * @property {Array<{ id: string, file: string, reason: string, error: string, attempts: number }>} needsHuman
 * @property {{ takeovers: number, restarts: number, chaosKills: number, fenced: number }} recovery
 * @property {{ count: number, minutes: number }} quotaPauses
 * @property {{ list: import("./outages.js").Outage[], totalSeconds: number }} outages Times the whole machine was away, from the 'outage' events.
 * @property {import("./outages.js").Stretch} unattended The longest span of the job's run with no outage.
 * @property {{ runs: number, tokens: number, costUsd: number, byModel: Record<string, number>, fallbacks: number }} tirion
 * @property {{ runs: number, inputTokens: number, outputTokens: number, totalTokens: number, costUsd: number, verifiedFixes: number, tokensPerFix: number|null, autofixTasks: number }} tokenUse
 * @property {import("./fixDetails.js").FixDetail[]} fixes What was wrong, how it was fixed and how long it took, per finished task.
 * @property {number} duplicateWork Tasks with more than one finished Tirion fix run for one attempt, or more than one PR opened.
 */

export const TASK_STATUSES = Object.freeze(["queued", "running", "done", "skipped", "needs_human"]);
const DETAIL_MAX_CHARS = 200;
const REASON_MAX_CHARS = 300;

/** @param {Date} date @returns {string} "2026-12-20 23:00:00" in Asia/Kolkata. */
export function formatIstStamp(date) {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  }).format(date);
}

/**
 * @param {Date} date
 * @returns {string} "2026-12-20 17:30:00Z" in UTC.
 */
export function formatUtcStamp(date) {
  return `${date.toISOString().slice(0, 19).replace("T", " ")}Z`;
}

/**
 * @param {JobRow} job
 * @returns {string} "2026-12-20-job5": the IST date of the window start, then the job id.
 */
export function reportDirName(job) {
  return `${formatIstStamp(job.window_start).slice(0, 10)}-job${job.id}`;
}

/**
 * @param {string} text
 * @param {number} max
 * @returns {string} One line, cut at max characters.
 */
function oneLine(text, max) {
  const flat = String(text ?? "").replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/**
 * @param {import("../shared/db.js").Queryable} db
 * @param {string|number} jobId
 * @returns {Promise<EventRow[]>} Every event of the job, oldest first.
 */
async function loadEvents(db, jobId) {
  const { rows } = await db.query("SELECT * FROM events WHERE job_id = $1 ORDER BY id", [jobId]);
  return rows;
}

/**
 * @param {import("../shared/db.js").Queryable} db
 * @param {string|number} jobId
 * @returns {Promise<import("./fixDetails.js").IssueRow[]>}
 */
async function loadIssues(db, jobId) {
  const { rows } = await db.query(
    "SELECT task_id, rule, rule_name, message, file, line, deferred, verified_fixed FROM task_issues WHERE job_id = $1 ORDER BY file, line",
    [jobId]
  );
  return rows;
}

/** @returns {RuleCounts} */
function emptyCounts() {
  return { found: 0, verifiedFixed: 0, deferred: 0 };
}

/**
 * @param {Array<{ rule: string, deferred: boolean, verified_fixed: boolean }>} issues
 * @returns {{ rules: Record<string, RuleCounts>, totals: RuleCounts }}
 */
function countIssues(issues) {
  /** @type {Record<string, RuleCounts>} */
  const rules = {};
  const totals = emptyCounts();
  for (const issue of issues) {
    const row = (rules[issue.rule] ??= emptyCounts());
    for (const target of [row, totals]) {
      target.found += 1;
      if (issue.verified_fixed) target.verifiedFixed += 1;
      if (issue.deferred) target.deferred += 1;
    }
  }
  return { rules, totals };
}

/**
 * @param {EventRow[]} events
 * @param {string} kind
 * @returns {EventRow[]}
 */
function ofKind(events, kind) {
  return events.filter((event) => event.kind === kind);
}

/**
 * @param {EventRow[]} events
 * @returns {ReportData["quotaPauses"]}
 */
function countQuotaPauses(events) {
  const pauses = ofKind(events, "pause").filter((event) => event.detail?.reason === "quota");
  const seconds = pauses.reduce((sum, event) => sum + (Number(event.detail?.delaySec) || 0), 0);
  return { count: pauses.length, minutes: Math.round((seconds / 60) * 10) / 10 };
}

/**
 * @param {EventRow[]} events
 * @param {TaskRow[]} tasks
 * @returns {ReportData["tirion"]}
 */
function countTirion(events, tasks) {
  const runs = ofKind(events, "tirion_run");
  /** @type {Record<string, number>} */
  const byModel = {};
  for (const run of runs) {
    const model = run.detail?.model ?? "default";
    byModel[model] = (byModel[model] ?? 0) + 1;
  }
  return {
    runs: runs.length,
    tokens: tasks.reduce((sum, task) => sum + Number(task.tokens || 0), 0),
    costUsd: tasks.reduce((sum, task) => sum + Number(task.cost_usd || 0), 0),
    byModel,
    fallbacks: ofKind(events, "model_fallback").length
  };
}

/**
 * Token use of the night. Runs and the input/output split come from the tirion_run events, tokens and
 * cost from the task rows (Tirion bills failed runs too). A verified fix is a task that ended `done`:
 * the Verifier passed it and its PR is open. A task the ESLint autofix fixed with no Tirion run at all
 * counts as a verified fix with zero tokens, and is counted on its own.
 * @param {EventRow[]} events
 * @param {TaskRow[]} tasks
 * @returns {ReportData["tokenUse"]}
 */
export function countTokenUse(events, tasks) {
  const runs = ofKind(events, "tirion_run");
  const totalTokens = tasks.reduce((sum, task) => sum + Number(task.tokens || 0), 0);
  const verifiedFixes = tasks.filter((task) => task.status === "done").length;
  const withRuns = new Set(runs.map((run) => String(run.task_id)));
  const autofixed = new Set(ofKind(events, "autofix").map((event) => String(event.task_id)));
  const autofixTasks = tasks.filter((task) => task.status === "done" && autofixed.has(String(task.id)) && !withRuns.has(String(task.id))).length;
  return {
    runs: runs.length,
    inputTokens: runs.reduce((sum, run) => sum + (Number(run.detail?.tokensIn) || 0), 0),
    outputTokens: runs.reduce((sum, run) => sum + (Number(run.detail?.tokensOut) || 0), 0),
    totalTokens,
    costUsd: tasks.reduce((sum, task) => sum + Number(task.cost_usd || 0), 0),
    verifiedFixes,
    tokensPerFix: verifiedFixes > 0 ? Math.round(totalTokens / verifiedFixes) : null,
    autofixTasks
  };
}

/**
 * Duplicate work after restarts: a task counts when a fix attempt produced a finished Tirion run
 * more than once (a run cut short by quota, a timeout or a lost connection does not count, as it
 * produced nothing), or when more than one pull request was opened for it. Computed, never assumed.
 * @param {EventRow[]} events
 * @returns {number}
 */
export function countDuplicateWork(events) {
  /** @type {Map<string, number>} */
  const finishedRuns = new Map();
  /** @type {Map<string, number>} */
  const openedPrs = new Map();
  /** @type {Set<string>} */
  const tasks = new Set();
  for (const event of events) {
    if (event.task_id === null) continue;
    if (event.kind === "tirion_run" && event.detail?.kind === "ok") {
      const key = `${event.task_id}:${event.detail.attempt}`;
      finishedRuns.set(key, (finishedRuns.get(key) ?? 0) + 1);
      if ((finishedRuns.get(key) ?? 0) > 1) tasks.add(event.task_id);
    }
    if (event.kind === "pr" && event.detail?.result === "opened") {
      openedPrs.set(event.task_id, (openedPrs.get(event.task_id) ?? 0) + 1);
      if ((openedPrs.get(event.task_id) ?? 0) > 1) tasks.add(event.task_id);
    }
  }
  return tasks.size;
}

/**
 * The run of a job: from the later of its window start and its start, to the earlier of its window
 * end and the moment it stopped (a job that never stopped runs to its window end).
 * @param {JobRow} job
 * @param {EventRow[]} events
 * @returns {{ start: Date, end: Date }}
 */
function runSpan(job, events) {
  const started = ofKind(events, "job_start")[0];
  const stopped = ofKind(events, "job_stopped").at(-1);
  const start = started && new Date(started.at) > job.window_start ? new Date(started.at) : job.window_start;
  const end = stopped && new Date(stopped.at) < job.window_end ? new Date(stopped.at) : job.window_end;
  return { start, end };
}

/**
 * @param {TaskRow[]} tasks
 * @returns {Record<string, number>}
 */
function countByStatus(tasks) {
  /** @type {Record<string, number>} */
  const counts = Object.fromEntries(TASK_STATUSES.map((status) => [status, 0]));
  for (const task of tasks) counts[task.status] = (counts[task.status] ?? 0) + 1;
  return counts;
}

/**
 * Reads everything the report needs from the database.
 * @param {import("../shared/db.js").Queryable} db
 * @param {string|number} jobId
 * @returns {Promise<ReportData>}
 * @throws {Error} The job does not exist.
 */
export async function collectReport(db, jobId) {
  const job = await getJob(db, jobId);
  if (!job) throw new Error(`Job ${jobId} not found`);
  const [tasks, events, issues] = await Promise.all([listTasks(db, jobId), loadEvents(db, jobId), loadIssues(db, jobId)]);
  const { rules, totals } = countIssues(issues);
  const outages = parseOutages(events);
  const span = runSpan(job, events);
  return {
    job,
    tasks,
    events,
    tasksByStatus: countByStatus(tasks),
    rules,
    issueTotals: totals,
    pullRequests: tasks
      .filter((task) => task.pr_url)
      .map((task) => ({ id: task.id, file: task.file, status: task.status, prUrl: /** @type {string} */ (task.pr_url) })),
    needsHuman: tasks
      .filter((task) => task.status === "needs_human")
      .map((task) => ({ id: task.id, file: task.file, reason: task.reason ?? "unknown", error: task.error ?? "", attempts: task.attempts })),
    recovery: {
      takeovers: ofKind(events, "takeover").length,
      restarts: ofKind(events, "worker_start").length,
      chaosKills: ofKind(events, "chaos_kill").length,
      fenced: ofKind(events, "fenced").length
    },
    quotaPauses: countQuotaPauses(events),
    outages: { list: outages, totalSeconds: totalDowntimeSeconds(outages) },
    unattended: longestUnattendedStretch(span.start, span.end, outages),
    tirion: countTirion(events, tasks),
    tokenUse: countTokenUse(events, tasks),
    fixes: collectFixes(tasks, events, issues),
    duplicateWork: countDuplicateWork(events)
  };
}

/**
 * @param {string} text
 * @returns {string} Text safe inside a Markdown table cell.
 */
function cell(text) {
  return String(text).replaceAll("|", "\\|");
}

/**
 * @param {string[]} header
 * @param {string[][]} rows
 * @returns {string[]} Markdown table lines.
 */
function table(header, rows) {
  return [`| ${header.join(" | ")} |`, `|${header.map(() => " --- ").join("|")}|`, ...rows.map((row) => `| ${row.map(cell).join(" | ")} |`)];
}

/**
 * @param {ReportData} data
 * @returns {string[]}
 */
function glanceSection({ job, tasks, tasksByStatus, issueTotals, pullRequests, needsHuman, tirion, fixes }) {
  const totals = fixes.map((fix) => fix.times.total).filter((seconds) => seconds !== null).sort((a, b) => a - b);
  const median = totals.length > 0 ? totals[Math.floor((totals.length - 1) / 2)] : null;
  return [
    "## At a glance",
    ...table(
      ["What", "Result"],
      [
        ["Repository", job.repo],
        ["Files fixed", `${tasksByStatus.done} of ${tasks.length}`],
        ["Issues fixed and verified", `${issueTotals.verifiedFixed} of ${issueTotals.found}`],
        ["Pull requests to review", String(pullRequests.length)],
        ["Needs a human", String(needsHuman.length)],
        ["Median time per file", duration(median)],
        ["Model cost", `$${tirion.costUsd.toFixed(4)}`]
      ]
    ),
    "",
    "Nothing was merged. Review each pull request and merge the ones you want."
  ];
}

/**
 * @param {ReportData} data
 * @returns {string[]}
 */
function windowSection({ job }) {
  const stamp = (/** @type {Date} */ date) => `${formatUtcStamp(date)} / ${formatIstStamp(date)} IST`;
  return [
    "## Window and stop reason",
    `- Repository: ${job.repo}`,
    `- Window start: ${stamp(job.window_start)}`,
    `- Window end: ${stamp(job.window_end)}`,
    `- Job status: ${job.status}`,
    `- Stop reason: ${job.stop_reason ?? "none recorded"}`,
    `- Budget: $${Number(job.budget_usd).toFixed(2)}`
  ];
}

/**
 * @param {ReportData} data
 * @returns {string[]}
 */
function tasksSection({ tasksByStatus, tasks }) {
  const rows = TASK_STATUSES.map((status) => [status, String(tasksByStatus[status] ?? 0)]);
  return ["## Tasks by status", ...table(["Status", "Tasks"], rows), "", `Total: ${tasks.length}`];
}

/**
 * @param {ReportData} data
 * @returns {string[]}
 */
function issuesSection({ rules, issueTotals }) {
  const { found, verifiedFixed, deferred } = issueTotals;
  const rows = Object.keys(rules)
    .sort((a, b) => a.localeCompare(b))
    .map((rule) => [rule, String(rules[rule].found), String(rules[rule].verifiedFixed), String(rules[rule].deferred)]);
  return [
    "## Issues",
    `- Found (stored by the Planner): ${found}`,
    `- Verified fixed (gone on the fix branch): ${verifiedFixed}`,
    `- Deferred (past the per-task limit): ${deferred}`,
    "",
    ...(rows.length > 0 ? table(["Rule", "Found", "Verified fixed", "Deferred"], rows) : ["No issues were stored for this job."])
  ];
}

/**
 * @param {ReportData} data
 * @returns {string[]}
 */
function pullRequestSection({ pullRequests }) {
  const lines = pullRequests.map((pr) => `- ${pr.prUrl} (task ${pr.id}, ${pr.file}, ${pr.status})`);
  return ["## Pull requests", ...(lines.length > 0 ? lines : ["None."])];
}

/**
 * @param {ReportData} data
 * @returns {string[]}
 */
function needsHumanSection({ needsHuman }) {
  const lines = needsHuman.map((task) => {
    const detail = task.error ? `: ${oneLine(task.error, REASON_MAX_CHARS)}` : "";
    return `- Task ${task.id} (${task.file}), reason \`${task.reason}\`, attempts ${task.attempts}${detail}`;
  });
  return ["## Needs a human", ...(lines.length > 0 ? lines : ["None."])];
}

/**
 * @param {ReportData} data
 * @returns {string[]}
 */
function recoverySection({ recovery, quotaPauses }) {
  return [
    "## Takeovers, restarts and quota pauses",
    `- Takeovers (a worker took over a task from an earlier one): ${recovery.takeovers}`,
    `- Worker starts (first start and every restart): ${recovery.restarts}`,
    `- Chaos kills: ${recovery.chaosKills}`,
    `- Fenced writes refused (a stale worker was stopped): ${recovery.fenced}`,
    `- Quota pauses: ${quotaPauses.count}, ${quotaPauses.minutes} minutes in total`
  ];
}

/**
 * @param {ReportData} data
 * @returns {string[]}
 */
function outagesSection({ outages }) {
  const stamp = (/** @type {Date} */ date) => `${formatUtcStamp(date)} / ${formatIstStamp(date)} IST`;
  const lines = outages.list.map((outage) => `- ${stamp(outage.from)} to ${stamp(outage.to)}: ${toMinutes(outage.seconds)} minutes`);
  return [
    "## Outages",
    ...(lines.length > 0 ? lines : ["None."]),
    "",
    `Total downtime: ${toMinutes(outages.totalSeconds)} minutes (${outages.list.length} outages)`
  ];
}

/**
 * @param {ReportData} data
 * @returns {string[]}
 */
function unattendedSection({ unattended }) {
  const stamp = (/** @type {Date} */ date) => `${formatUtcStamp(date)} / ${formatIstStamp(date)} IST`;
  return [
    "## Longest stretch without an outage",
    `- ${formatDuration(unattended.seconds)} (${toMinutes(unattended.seconds)} minutes), from ${stamp(unattended.from)} to ${stamp(unattended.to)}`,
    "- This counts outages only. It is not the unattended time, because the report cannot know when a person stepped in."
  ];
}

/**
 * @param {ReportData} data
 * @returns {string[]}
 */
function tirionSection({ tirion, duplicateWork }) {
  const models = Object.entries(tirion.byModel)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([model, count]) => `${model}: ${count}`)
    .join(", ");
  return [
    "## Tirion",
    `- Tirion runs: ${tirion.runs}${models ? ` (${models})` : ""}`,
    `- Model fallbacks after a quota result: ${tirion.fallbacks}`,
    `- Tokens: ${tirion.tokens}`,
    `- Cost: $${tirion.costUsd.toFixed(4)}`,
    "",
    `Duplicate work after restarts: ${duplicateWork}`
  ];
}

/**
 * @param {ReportData} data
 * @returns {string[]}
 */
function tokenUseSection({ tokenUse }) {
  const perFix = tokenUse.tokensPerFix === null ? "n/a (no verified fix)" : String(tokenUse.tokensPerFix);
  return [
    "## Token use",
    `- Tirion runs: ${tokenUse.runs}`,
    `- Input tokens: ${tokenUse.inputTokens}`,
    `- Output tokens: ${tokenUse.outputTokens}`,
    `- Cost: $${tokenUse.costUsd.toFixed(4)}`,
    `- Tokens per verified fix (${tokenUse.totalTokens} tokens, ${tokenUse.verifiedFixes} tasks done): ${perFix}`,
    `- Tasks fixed by the ESLint autofix with zero tokens: ${tokenUse.autofixTasks}`
  ];
}

/**
 * @param {ReportData} data
 * @param {string|null} [summary] Text from the optional model call.
 * @param {{ details?: boolean }} [options] details false leaves out the per-fix part (for the model's input).
 * @returns {string} The Markdown of report.md: what needs the reader first, then each fix, then the night's figures.
 */
export function renderReport(data, summary = null, { details = true } = {}) {
  const sections = [
    [`# Morning report: job ${data.job.id}`],
    glanceSection(data),
    needsHumanSection(data),
    ...(details ? [fixesSection(data.fixes, formatIstStamp)] : []),
    pullRequestSection(data),
    windowSection(data),
    tasksSection(data),
    issuesSection(data),
    recoverySection(data),
    outagesSection(data),
    unattendedSection(data),
    tirionSection(data),
    tokenUseSection(data)
  ];
  if (summary) sections.push(["## Summary (written by a model from the facts above)", summary.trim()]);
  return `${sections.map((lines) => lines.join("\n")).join("\n\n")}\n`;
}

/**
 * @param {EventRow} event
 * @returns {string}
 */
function timelineLine(event) {
  const at = new Date(event.at);
  const who = [event.worker, event.task_id ? `task ${event.task_id}` : null, event.ticket ? `ticket ${event.ticket}` : null].filter(Boolean).join(" ");
  const detail = Object.keys(event.detail ?? {}).length > 0 ? ` ${oneLine(JSON.stringify(event.detail), DETAIL_MAX_CHARS)}` : "";
  return `- ${formatUtcStamp(at)} | ${formatIstStamp(at)} IST | ${event.kind}${who ? ` | ${who}` : ""}${detail}`;
}

/**
 * @param {EventRow[]} events
 * @param {JobRow} job
 * @returns {string} The Markdown of timeline.md: one line per event, in time order (events of one instant keep their order).
 */
export function renderTimeline(events, job) {
  const inTimeOrder = [...events].sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
  const lines = inTimeOrder.map(timelineLine);
  return `# Timeline: job ${job.id}\n\n${lines.length > 0 ? lines.join("\n") : "No events."}\n`;
}

/**
 * @param {EventRow[]} events
 * @returns {string} One JSON object per line.
 */
export function renderEventsJsonl(events) {
  return events.map((event) => JSON.stringify({ ...event, at: new Date(event.at).toISOString() })).join("\n") + (events.length > 0 ? "\n" : "");
}

/**
 * @typedef {Object} WriteOptions
 * @property {import("../shared/db.js").Queryable} db
 * @property {string|number} jobId
 * @property {string} runsDir
 * @property {(facts: string) => Promise<string|null>} [summarize] The optional model call. It gets the facts as text.
 * @property {(prUrl: string) => Promise<string>} [fetchDiff] Reads the diff of a pull request, for "Fixes in detail".
 * @property {string[]} [secrets] Values to mask in everything written.
 * @property {(message: string, fields?: Record<string, any>) => void} [log]
 */

/**
 * @param {WriteOptions["summarize"]} summarize
 * @param {string} facts
 * @param {WriteOptions["log"]} log
 * @returns {Promise<string|null>} Null when there is no model or the call failed.
 */
async function trySummarize(summarize, facts, log) {
  if (!summarize) return null;
  try {
    return await summarize(facts);
  } catch (error) {
    log?.("report summary skipped", { error: error instanceof Error ? error.message : String(error) });
    return null;
  }
}

/**
 * Writes report.md, timeline.md and events.jsonl for a job. Running it again rewrites the same files.
 * @param {WriteOptions} options
 * @returns {Promise<{ dir: string, files: string[] }>}
 */
export async function writeReport({ db, jobId, runsDir, summarize, fetchDiff, secrets = [], log }) {
  const data = await collectReport(db, jobId);
  if (fetchDiff) data.fixes = await addDiffs(data.fixes, fetchDiff, log);
  const facts = renderReport(data, null, { details: false });
  const summary = await trySummarize(summarize, redact(facts, secrets), log);
  const dir = path.join(runsDir, reportDirName(data.job));
  await mkdir(dir, { recursive: true });
  const outputs = {
    "report.md": renderReport(data, summary),
    "timeline.md": renderTimeline(data.events, data.job),
    "events.jsonl": renderEventsJsonl(data.events)
  };
  const files = [];
  for (const [name, text] of Object.entries(outputs)) {
    const file = path.join(dir, name);
    await writeFile(file, redact(text, secrets));
    files.push(file);
  }
  log?.("report written", { jobId, dir });
  return { dir, files };
}
