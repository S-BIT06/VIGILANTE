// @ts-check
import { stat } from "node:fs/promises";
import { insertTasks, listTasks, recordEvent } from "../shared/db.js";
import { toBareRuleKey } from "../shared/sonar.js";
import { isSafe } from "./safety.js";
import { testPlanFor } from "./testMap.js";

/**
 * The Planner (docs/ARCHITECTURE.md sections 3 and 4): fetch open issues, keep the safe ones,
 * group them by file, rank the files and write one task per file.
 *
 * The first half of this file is pure logic and needs no database. `plan` at the end does the I/O.
 */

/**
 * @typedef {import("../shared/sonar.js").SonarIssue} SonarIssue
 * @typedef {import("../shared/db.js").IssueInput} IssueInput
 * @typedef {import("../shared/db.js").TaskInput} TaskInput
 */

/**
 * @typedef {Object} Candidate
 * @property {string} file Path inside the repo.
 * @property {SonarIssue} issue
 */

/**
 * @typedef {Object} Exclusions
 * @property {ReadonlySet<string>} files Paths the developer excluded at pre-scan.
 * @property {ReadonlySet<string>} rules Bare rule keys the developer excluded at pre-scan.
 */

/**
 * @typedef {Object} PlanCounts
 * @property {number} found Open issues returned by SonarQube.
 * @property {number} safe Issues that passed every safety check.
 * @property {number} tasks Tasks planned in this run.
 * @property {number} deferred Safe issues past the per-task limit.
 * @property {Record<string, number>} unsafeByReason
 * @property {number} alreadyPlanned Files skipped because they already have a task.
 */

export const DEFAULT_MAX_ISSUES_PER_TASK = 5;

/**
 * @param {string} component "<projectKey>:<path>".
 * @param {string} projectKey
 * @returns {string} The path inside the repo.
 */
export function componentPath(component, projectKey) {
  const prefix = `${projectKey}:`;
  return component.startsWith(prefix) ? component.slice(prefix.length) : component;
}

/**
 * @param {unknown} answers The job's pre-scan answers.
 * @returns {Exclusions}
 */
export function exclusionsFrom(answers) {
  const { excludedFiles, excludedRules } = /** @type {Record<string, unknown>} */ (answers ?? {});
  return {
    files: new Set(Array.isArray(excludedFiles) ? excludedFiles : []),
    rules: new Set(Array.isArray(excludedRules) ? excludedRules : [])
  };
}

/**
 * Splits issues into safe candidates and a count of unsafe ones per reason.
 * @param {SonarIssue[]} issues
 * @param {{ rules: import("./safety.js").Rules, projectKey: string, filesWithTests: ReadonlySet<string>, exclusions: Exclusions }} context
 * @returns {{ safe: Candidate[], unsafeByReason: Record<string, number> }}
 */
export function classifyIssues(issues, { rules, projectKey, filesWithTests, exclusions }) {
  /** @type {Candidate[]} */
  const safe = [];
  /** @type {Record<string, number>} */
  const unsafeByReason = {};
  for (const issue of issues) {
    const file = componentPath(issue.component, projectKey);
    const excluded = exclusions.files.has(file) || exclusions.rules.has(toBareRuleKey(issue.rule));
    const verdict = isSafe(issue, { rules, testsExist: filesWithTests.has(file), excluded });
    if (verdict.safe) {
      safe.push({ file, issue });
    } else {
      unsafeByReason[verdict.reason] = (unsafeByReason[verdict.reason] ?? 0) + 1;
    }
  }
  return { safe, unsafeByReason };
}

/**
 * @param {string} a
 * @param {string} b
 * @returns {number} Code point order, so the result never depends on the machine's locale.
 */
function compareText(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/**
 * @param {SonarIssue} a
 * @param {SonarIssue} b
 * @returns {number} Line order, then key.
 */
function compareIssues(a, b) {
  return (a.line ?? 0) - (b.line ?? 0) || compareText(a.key, b.key);
}

/**
 * Groups candidates by file and ranks the files: most issues first, then path.
 * @param {Candidate[]} candidates
 * @returns {Array<{ file: string, issues: SonarIssue[] }>}
 */
export function rankFiles(candidates) {
  /** @type {Map<string, SonarIssue[]>} */
  const byFile = new Map();
  for (const { file, issue } of candidates) {
    byFile.set(file, [...(byFile.get(file) ?? []), issue]);
  }
  return [...byFile.entries()]
    .map(([file, issues]) => ({ file, issues: issues.sort(compareIssues) }))
    .sort((a, b) => b.issues.length - a.issues.length || compareText(a.file, b.file));
}

/**
 * @param {SonarIssue} issue
 * @param {string} file
 * @param {ReadonlyMap<string, string>} ruleNames Bare rule key -> rule name.
 * @returns {IssueInput}
 */
function toIssueInput(issue, file, ruleNames) {
  const rule = toBareRuleKey(issue.rule);
  return {
    issueKey: issue.key,
    rule,
    ruleName: ruleNames.get(rule) ?? rule,
    message: issue.message,
    file,
    // A file-level issue has no line; 0 keeps the column filled.
    line: issue.line ?? 0
  };
}

/**
 * The first `limit` issues of a file become the task; the rest are deferred.
 * @param {Array<{ file: string, issues: SonarIssue[] }>} rankedFiles
 * @param {ReadonlyMap<string, string>} ruleNames
 * @param {number} limit
 * @returns {TaskInput[]}
 */
export function buildTaskInputs(rankedFiles, ruleNames, limit) {
  return rankedFiles.map(({ file, issues }) => ({
    file,
    issues: issues.slice(0, limit).map((issue) => toIssueInput(issue, file, ruleNames)),
    deferredIssues: issues.slice(limit).map((issue) => toIssueInput(issue, file, ruleNames))
  }));
}

/**
 * @param {string} repoDir
 * @returns {Promise<void>}
 */
async function assertDirectory(repoDir) {
  const info = await stat(repoDir).catch(() => null);
  if (!info?.isDirectory()) {
    throw new Error(`Target repo checkout not found: ${repoDir} (set TARGET_REPO_DIR or pass --repo-dir)`);
  }
}

/**
 * @param {string[]} files
 * @param {string} repoDir
 * @returns {Promise<Set<string>>} The files that have tests.
 */
async function findFilesWithTests(files, repoDir) {
  const withTests = new Set();
  for (const file of new Set(files)) {
    if ((await testPlanFor({ repoDir, file })).exists) withTests.add(file);
  }
  return withTests;
}

/**
 * @param {Pick<ReturnType<typeof import("../shared/sonar.js").createSonarClient>, "getRule">} sonar
 * @param {Array<{ issues: SonarIssue[] }>} rankedFiles
 * @returns {Promise<Map<string, string>>} Bare rule key -> rule name.
 */
async function loadRuleNames(sonar, rankedFiles) {
  const keys = new Set(rankedFiles.flatMap(({ issues }) => issues.map((issue) => toBareRuleKey(issue.rule))));
  const names = new Map();
  for (const key of keys) {
    names.set(key, (await sonar.getRule(key)).name);
  }
  return names;
}

/**
 * Plans one pass for a job and writes the new tasks. Safe to repeat: files that already have a
 * task are left alone, and the database ignores rows it already holds.
 * @param {Object} args
 * @param {import("../shared/db.js").Queryable} args.db
 * @param {Pick<ReturnType<typeof import("../shared/sonar.js").createSonarClient>, "searchIssues" | "getRule">} args.sonar
 * @param {import("../shared/db.js").JobRow} args.job
 * @param {import("./safety.js").Rules} args.rules
 * @param {string} args.repoDir Checkout of the target repo.
 * @param {string} args.projectKey SonarQube project key.
 * @param {string} [args.branch] Branch to read issues from; the main branch when omitted.
 * @param {number} [args.maxIssuesPerTask]
 * @param {string} [args.workerId] Recorded on the plan event.
 * @returns {Promise<{ counts: PlanCounts, tasks: TaskInput[], inserted: import("../shared/db.js").InsertCounts }>}
 */
export async function plan({
  db,
  sonar,
  job,
  rules,
  repoDir,
  projectKey,
  branch,
  maxIssuesPerTask = DEFAULT_MAX_ISSUES_PER_TASK,
  workerId = "control"
}) {
  if (job.status === "stopped" || job.status === "finished") {
    throw new Error(`Job ${job.id} is ${job.status}; nothing to plan`);
  }
  await assertDirectory(repoDir);

  // Server-side impact filter keeps the result under SonarQube's 10,000 issue limit; isSafe checks again.
  const issues = await sonar.searchIssues({
    projectKey,
    branch,
    impactSoftwareQualities: ["MAINTAINABILITY"],
    impactSeverities: ["LOW", "MEDIUM"],
    resolved: false
  });
  const filesWithTests = await findFilesWithTests(
    issues.map((issue) => componentPath(issue.component, projectKey)),
    repoDir
  );
  const { safe, unsafeByReason } = classifyIssues(issues, {
    rules,
    projectKey,
    filesWithTests,
    exclusions: exclusionsFrom(job.answers)
  });

  const plannedFiles = new Set((await listTasks(db, job.id)).map((task) => task.file));
  const ranked = rankFiles(safe);
  const newFiles = ranked.filter(({ file }) => !plannedFiles.has(file));
  const tasks = buildTaskInputs(newFiles, await loadRuleNames(sonar, newFiles), maxIssuesPerTask);
  const inserted = await insertTasks(db, job.id, tasks);

  /** @type {PlanCounts} */
  const counts = {
    found: issues.length,
    safe: safe.length,
    tasks: tasks.length,
    deferred: tasks.reduce((sum, task) => sum + (task.deferredIssues?.length ?? 0), 0),
    unsafeByReason,
    alreadyPlanned: ranked.length - newFiles.length
  };
  await recordEvent(db, { jobId: job.id, worker: workerId, kind: "plan", detail: { ...counts, inserted } });
  return { counts, tasks, inserted };
}
