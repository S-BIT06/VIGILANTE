// @ts-check
/**
 * The "Fixes in detail" part of the morning report: for every finished task, what the issue was,
 * how it was fixed (the code change of its pull request) and how long it took. Times come from the
 * job's events; the code change comes from GitHub and is left out, with a note, when unavailable.
 */

/**
 * @typedef {import("../shared/db.js").TaskRow} TaskRow
 * @typedef {import("../shared/db.js").EventRow} EventRow
 * @typedef {{ task_id: string|null, rule: string, rule_name: string, message: string, file: string, line: number, deferred: boolean, verified_fixed: boolean }} IssueRow
 */

/**
 * @typedef {Object} FixTimes Seconds; null when the events do not say.
 * @property {Date|null} startedAt The first claim of the task.
 * @property {Date|null} finishedAt The pull request.
 * @property {number|null} total
 * @property {number|null} fixing First claim to first push.
 * @property {number|null} checking First push to the passed check.
 * @property {number|null} opening Passed check to pull request.
 */

/**
 * @typedef {Object} FixDetail
 * @property {TaskRow} task
 * @property {IssueRow[]} issues
 * @property {FixTimes} times
 * @property {string[]} models Models whose run finished.
 * @property {boolean} autofixed ESLint's autofix changed the file.
 * @property {number} claims
 * @property {number} takeovers
 * @property {string} [diff] The pull request's diff.
 */

const MAX_DIFF_LINES = 80;
const DIFF_CONCURRENCY = 4;

/** Plain words for the rules this project fixes. Other rules show SonarQube's own text only. */
const RULE_HELP = Object.freeze(
  /** @type {Record<string, { why: string, url: string }>} */ ({
    S3504: {
      why: "A `var` is visible in the whole function, even before its own line and outside its block, so a value can be reused or overwritten by mistake. `let` and `const` exist only inside their block, and `const` also cannot be reassigned.",
      url: "https://rules.sonarsource.com/javascript/RSPEC-3504/"
    }
  })
);

/** @param {string} rule @returns {string} "S3504" for "javascript:S3504". */
const shortRule = (rule) => rule.split(":").pop() ?? rule;

/** @param {Date|null} from @param {Date|null} to @returns {number|null} */
function secondsBetween(from, to) {
  return from && to && to >= from ? Math.round((to.getTime() - from.getTime()) / 1000) : null;
}

/**
 * @param {EventRow[]} events The events of one task, oldest first.
 * @returns {FixTimes}
 */
export function fixTimes(events) {
  /** @param {EventRow|undefined} event */
  const at = (event) => (event ? new Date(event.at) : null);
  const startedAt = at(events.find((event) => event.kind === "claim"));
  const pushedAt = at(events.find((event) => event.kind === "push"));
  const passedAt = at(events.findLast((event) => event.kind === "gate_pass"));
  const finishedAt = at(events.findLast((event) => event.kind === "pr"));
  return {
    startedAt,
    finishedAt,
    total: secondsBetween(startedAt, finishedAt),
    fixing: secondsBetween(startedAt, pushedAt),
    checking: secondsBetween(pushedAt, passedAt),
    opening: secondsBetween(passedAt, finishedAt)
  };
}

/**
 * @param {TaskRow[]} tasks
 * @param {EventRow[]} events
 * @param {IssueRow[]} issues
 * @returns {FixDetail[]} One entry per finished task.
 */
export function collectFixes(tasks, events, issues) {
  return tasks
    .filter((task) => task.status === "done")
    .map((task) => {
      const own = events.filter((event) => event.task_id !== null && String(event.task_id) === String(task.id));
      /** @param {string} kind */
      const count = (kind) => own.filter((event) => event.kind === kind).length;
      const finished = own.filter((event) => event.kind === "tirion_run" && event.detail?.kind === "ok");
      return {
        task,
        issues: issues.filter((issue) => !issue.deferred && String(issue.task_id) === String(task.id)).sort((a, b) => a.line - b.line),
        times: fixTimes(own),
        models: [...new Set(finished.map((event) => String(event.detail?.model ?? "default")))],
        autofixed: count("autofix") > 0,
        claims: count("claim"),
        takeovers: count("takeover")
      };
    });
}

/**
 * Adds each pull request's diff. A diff that cannot be read is left out; it never fails the report.
 * @param {FixDetail[]} fixes
 * @param {(prUrl: string) => Promise<string>} fetchDiff
 * @param {(message: string, fields?: Record<string, any>) => void} [log]
 * @returns {Promise<FixDetail[]>}
 */
export async function addDiffs(fixes, fetchDiff, log) {
  const result = fixes.map((fix) => ({ ...fix }));
  const waiting = result.filter((fix) => fix.task.pr_url);
  const worker = async () => {
    for (let fix = waiting.shift(); fix; fix = waiting.shift()) {
      try {
        fix.diff = await fetchDiff(/** @type {string} */ (fix.task.pr_url));
      } catch (error) {
        log?.("report diff skipped", { taskId: fix.task.id, error: error instanceof Error ? error.message : String(error) });
      }
    }
  };
  await Promise.all(Array.from({ length: DIFF_CONCURRENCY }, worker));
  return result;
}

/** @param {string} diff @returns {string[]} The hunks, without git's file header. */
function hunkLines(diff) {
  const lines = diff.replace(/\r\n/g, "\n").trimEnd().split("\n");
  const first = lines.findIndex((line) => line.startsWith("@@"));
  return first < 0 ? [] : lines.slice(first);
}

/**
 * @param {string} diff
 * @returns {string} For example "2 lines removed, 2 lines added; `var` became `const` 1 time and `let` 1 time".
 */
export function describeDiff(diff) {
  const lines = hunkLines(diff);
  const removed = lines.filter((line) => line.startsWith("-"));
  const added = lines.filter((line) => line.startsWith("+"));
  const plural = (/** @type {number} */ n, /** @type {string} */ word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const text = `${plural(removed.length, "line")} removed, ${plural(added.length, "line")} added`;
  /** @type {Record<string, number>} */
  const became = {};
  for (const line of removed) {
    const old = line.slice(1);
    if (!/\bvar\b/.test(old)) continue;
    const word = ["const", "let"].find((keyword) => added.some((next) => next.slice(1) === old.replace(/\bvar\b/, keyword)));
    if (word) became[word] = (became[word] ?? 0) + 1;
  }
  const changes = Object.entries(became).map(([word, n]) => `\`${word}\` ${plural(n, "time")}`);
  return changes.length > 0 ? `${text}; \`var\` became ${changes.join(" and ")}` : text;
}

/** @param {string} diff @param {string} prUrl @returns {string[]} */
function diffBlock(diff, prUrl) {
  const lines = hunkLines(diff);
  if (lines.length === 0) return [];
  const longest = Math.max(2, ...[...diff.matchAll(/`+/g)].map((match) => match[0].length));
  const fence = "`".repeat(longest + 1);
  const block = [`${fence}diff`, ...lines.slice(0, MAX_DIFF_LINES), fence];
  if (lines.length > MAX_DIFF_LINES) block.push("", `The first ${MAX_DIFF_LINES} of ${lines.length} lines. [See the full change](${prUrl}/files).`);
  return block;
}

/**
 * @param {number|null} seconds
 * @returns {string} "4 min 16 s", "42 s" or "1 h 5 min".
 */
export function duration(seconds) {
  if (seconds === null) return "not recorded";
  if (seconds < 60) return `${seconds} s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
  return `${Math.floor(seconds / 3600)} h ${Math.floor((seconds % 3600) / 60)} min`;
}

/** @param {string} text @returns {string} */
const cell = (text) => text.replace(/\s+/g, " ").replaceAll("|", "\\|");

/** @param {string|null} url @returns {string} */
function prLink(url) {
  const number = /\/pull\/(\d+)/.exec(url ?? "")?.[1];
  return url ? `[#${number ?? "PR"}](${url})` : "none";
}

/** @param {FixDetail} fix @returns {string} */
function fixedBy({ models, autofixed }) {
  const parts = [];
  if (autofixed) parts.push("ESLint autofix");
  if (models.length > 0) parts.push(`Tirion (${models.join(", ")})`);
  return parts.join(", then ") || "not recorded";
}

/**
 * @param {FixDetail} fix
 * @param {number} index
 * @param {(date: Date) => string} stamp
 * @returns {string[]}
 */
function fixSection(fix, index, stamp) {
  const { task, issues, times, diff, claims, takeovers } = fix;
  const rules = [...new Set(issues.map((issue) => shortRule(issue.rule)))];
  const lines = [`### ${index + 1}. ${task.file}`, "", "**What the issue was**", ""];
  for (const issue of issues) lines.push(`- Line ${issue.line}, rule ${shortRule(issue.rule)} (${cell(issue.rule_name)}): ${cell(issue.message)}`);
  if (issues.length === 0) lines.push("- No issue was stored for this task.");
  for (const rule of rules) {
    if (RULE_HELP[rule]) lines.push(`- Why it matters: ${RULE_HELP[rule].why} [Rule ${rule}](${RULE_HELP[rule].url})`);
  }

  lines.push("", "**How it was fixed**", "", `- Fixed by: ${fixedBy(fix)}`);
  if (diff) lines.push(`- Change: ${describeDiff(diff)}`, "", ...diffBlock(diff, task.pr_url ?? ""));
  else lines.push("- The code change could not be read for this report. It is in the pull request.");

  const gone = issues.filter((issue) => issue.verified_fixed).length;
  lines.push("", "**How it was checked**", "");
  lines.push(times.checking === null ? "- The check result was not recorded." : "- The tests passed and SonarQube passed the commit.");
  lines.push(`- SonarQube no longer reports ${gone} of ${issues.length} issues on the fix branch.`);
  lines.push(`- Pull request: ${prLink(task.pr_url)}${task.commit ? `, commit \`${task.commit.slice(0, 7)}\`` : ""}`);

  lines.push("", "**Time taken**", "", "| Step | Time |", "| --- | --- |");
  lines.push(`| Writing the fix | ${duration(times.fixing)} |`, `| Tests and SonarQube | ${duration(times.checking)} |`);
  lines.push(`| Opening the pull request | ${duration(times.opening)} |`, `| **Total** | **${duration(times.total)}** |`, "");
  if (times.startedAt && times.finishedAt) lines.push(`Started ${stamp(times.startedAt)} IST, pull request at ${stamp(times.finishedAt)} IST.`);
  if (claims > 1) {
    const why = takeovers > 0 ? `, including ${takeovers} takeover${takeovers === 1 ? "" : "s"} from an earlier worker` : "";
    lines.push(`This task was picked up ${claims} times${why}, so the total includes the waiting in between.`);
  }
  return lines;
}

/**
 * @param {FixDetail[]} fixes
 * @param {(date: Date) => string} stamp Formats a time in IST.
 * @returns {string[]}
 */
export function fixesSection(fixes, stamp) {
  if (fixes.length === 0) return ["## Fixes in detail", "None."];
  const rows = fixes.map(
    ({ task, issues, times }, index) =>
      `| ${index + 1} | ${cell(task.file)} | ${issues.length} | ${[...new Set(issues.map((issue) => shortRule(issue.rule)))].join(", ")} | ${duration(times.total)} | ${prLink(task.pr_url)} |`
  );
  return [
    "## Fixes in detail",
    "Issues in the same file are fixed together, so the time is for the whole file.",
    "",
    "| # | File | Issues | Rule | Time taken | Pull request |",
    "| --- | --- | --- | --- | --- | --- |",
    ...rows,
    ...fixes.flatMap((fix, index) => ["", ...fixSection(fix, index, stamp)])
  ];
}
