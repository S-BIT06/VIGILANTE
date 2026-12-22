// @ts-check
import path from "node:path";
import { spawn } from "node:child_process";
import { testPlanFor } from "../control/testMap.js";
import { markIssuesVerified, recordEvent } from "../shared/db.js";
import { redact } from "../shared/redact.js";
import { createSonarClient, SonarError } from "../shared/sonar.js";
import { removeWorktree } from "./worktree.js";

/**
 * The Verifier (docs/ARCHITECTURE.md section 8). It decides whether a pushed fix is good. Tirion's
 * own "done" is never trusted: tests run again here, and SonarQube has the last word.
 *
 * Order of checks: tests, analysis of exactly this commit, quality gate, the issues are gone,
 * no new issues in the file compared with main. Every external call is a dependency.
 */

/**
 * @typedef {Object} VerifyTask
 * @property {string|number} id
 * @property {string|number} ticket The ticket the caller holds; the fenced write checks it.
 * @property {string} file
 */

/**
 * @typedef {Object} VerifyIssue A task_issues row.
 * @property {string} issue_key
 * @property {string} rule Bare ("S3504") or full ("javascript:S3504") key.
 * @property {string} message
 * @property {number} line
 * @property {string} [file] Defaults to the task's file.
 * @property {boolean} [deferred] Deferred issues are not part of this task and are skipped.
 */

/**
 * @typedef {Object} TestRun
 * @property {number|null} exitCode Null when the process was ended by a signal.
 * @property {boolean} timedOut
 * @property {string} output Stdout and stderr together (the end of it, when it is long).
 */

/**
 * @typedef {Object} VerifierSonar
 * @property {ReturnType<typeof createSonarClient>["projectAnalyses"]} projectAnalyses
 * @property {ReturnType<typeof createSonarClient>["qualityGateStatus"]} qualityGateStatus
 * @property {ReturnType<typeof createSonarClient>["searchIssues"]} searchIssues
 * @property {ReturnType<typeof createSonarClient>["ceActivity"]} ceActivity
 */

/**
 * @typedef {Object} VerifierDeps
 * @property {string} projectKey SonarQube project key of the fork.
 * @property {string} [mainBranch] SonarQube branch to compare with. Omitted: the project's main branch.
 * @property {VerifierSonar} sonar
 * @property {NodeJS.ProcessEnv} env Worker environment. Only a few names reach the tests.
 * @property {(file: string) => Promise<string|null>} testCommandFor Null when the file has no tests.
 * @property {(args: { command: string, cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number }) => Promise<TestRun>} runTests
 * @property {(args: { taskId: string|number, ticket: string|number, issueKeys: string[] }) => Promise<boolean>} markIssuesVerified False when the ticket is stale.
 * @property {(dir: string) => Promise<void>} removeWorktree
 * @property {() => number} now Milliseconds.
 * @property {(ms: number) => Promise<void>} sleep
 * @property {(kind: string, detail: Record<string, any>) => Promise<void>} [recordEvent]
 * @property {(message: string, fields?: Record<string, any>) => void} [log]
 * @property {string[]} [secrets] Values to mask in error text.
 * @property {number} [testTimeoutMs]
 * @property {number} [analysisTimeoutMs]
 * @property {number} [pollIntervalMs]
 */

/**
 * @typedef {{ result: "pass" }
 *   | { result: "fail", reason: string, error: string }
 *   | { result: "retryable", reason: string }} VerifyResult
 * Fail reasons: tests_failed, gate_failed, issue_still_present, and "fenced" (the ticket is stale:
 * drop the task and write nothing more). Retryable reasons never use an attempt: analysis_timeout,
 * analysis_failed, sonar_unavailable. A retryable result keeps the worktree; the others remove it.
 */

export const TEST_TIMEOUT_MS = 10 * 60 * 1000;
export const ANALYSIS_TIMEOUT_MS = 15 * 60 * 1000;
export const POLL_INTERVAL_MS = 20_000;
/** How far a SonarQube issue may move from its recorded line and still count as the same issue. */
export const LINE_WINDOW = 3;
export const ERROR_MAX_LINES = 15;
const KILL_GRACE_MS = 5000;
const OUTPUT_KEEP_CHARS = 200_000;
/** A failed analysis task may have been submitted this long before the verification began. */
const CE_LOOKBACK_MS = 60_000;
const ENV_NAMES = ["PATH", "HOME", "LANG", "TZ"];
const SECRET_LIKE_NAME = /TOKEN|SECRET|KEY|PASSWORD|PASSWD|AUTH|CREDENTIAL/i;

/** @type {VerifyResult} */
const FENCED = { result: "fail", reason: "fenced", error: "ticket is no longer current" };

/**
 * The environment the tests get: PATH, HOME, LANG, TZ and NODE_* variables. A NODE_* name that
 * looks like a secret (NODE_AUTH_TOKEN, for one) is left out too.
 * @param {NodeJS.ProcessEnv} env
 * @returns {NodeJS.ProcessEnv}
 */
export function strippedEnv(env) {
  /** @type {NodeJS.ProcessEnv} */
  const kept = {};
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) continue;
    const isNodeSetting = name.startsWith("NODE_") && !SECRET_LIKE_NAME.test(name);
    if (ENV_NAMES.includes(name) || isNodeSetting) kept[name] = value;
  }
  return kept;
}

/**
 * Runs a test command through the shell, in its own process group, and kills the whole group
 * when it runs past the timeout. Never rejects: a command that cannot start is a failed run.
 * @param {{ command: string, cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number, killGraceMs?: number }} options
 * @returns {Promise<TestRun>}
 */
export function runTestCommand({ command, cwd, env, timeoutMs, killGraceMs = KILL_GRACE_MS }) {
  return new Promise((resolve) => {
    let output = "";
    let timedOut = false;
    let settled = false;
    /** @type {NodeJS.Timeout|undefined} */
    let killTimer;
    const child = spawn("/bin/sh", ["-c", command], { cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });

    /** @param {NodeJS.Signals} signal */
    function signalGroup(signal) {
      if (!child.pid) return;
      try {
        process.kill(-child.pid, signal);
      } catch {
        // ESRCH: nothing left in the group.
      }
    }

    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      signalGroup("SIGTERM");
      killTimer = setTimeout(() => signalGroup("SIGKILL"), killGraceMs);
    }, timeoutMs);

    /** @param {number|null} exitCode */
    function settle(exitCode) {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      clearTimeout(killTimer);
      if (timedOut) signalGroup("SIGKILL");
      resolve({ exitCode, timedOut, output });
    }

    /** @param {string} chunk */
    function collect(chunk) {
      output = (output + chunk).slice(-OUTPUT_KEEP_CHARS);
    }

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", collect);
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", collect);
    child.on("error", (error) => {
      collect(`could not start the test command: ${error.message}`);
      settle(null);
    });
    child.on("close", (code) => settle(code));
  });
}

/**
 * The first lines of the failures in test output. Mocha prints its failures after an
 * "N failing" line, so the text starts there when that line exists. Blank lines are dropped.
 * @param {string} output
 * @param {string[]} [secrets]
 * @param {number} [maxLines]
 * @returns {string}
 */
export function failureLines(output, secrets = [], maxLines = ERROR_MAX_LINES) {
  const lines = redact(output, secrets).split(/\r?\n/);
  const failing = lines.findIndex((line) => /^\s*\d+ failing\b/.test(line));
  return lines
    .slice(Math.max(failing, 0))
    .filter((line) => line.trim() !== "")
    .slice(0, maxLines)
    .join("\n");
}

/**
 * @param {string} text
 * @param {number} [maxLines]
 * @returns {string}
 */
function clipLines(text, maxLines = ERROR_MAX_LINES) {
  return text.split("\n").slice(0, maxLines).join("\n");
}

/**
 * @param {{ status?: string, conditions?: any[] }} gate
 * @returns {string} One line per failing condition, at most 15 lines.
 */
export function describeGate(gate) {
  const failing = (gate.conditions ?? []).filter((condition) => condition.status === "ERROR");
  if (failing.length === 0) return `Quality gate status is ${gate.status ?? "unknown"}`;
  const lines = failing.map(
    (c) => `Quality gate condition failed: ${c.metricKey} is ${c.actualValue} (limit ${c.errorThreshold}, comparator ${c.comparator})`
  );
  return clipLines(lines.join("\n"));
}

/**
 * @param {number} ms
 * @returns {string} A SonarQube date-time such as "2026-12-20T10:00:00+0000".
 */
function sonarDate(ms) {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "+0000");
}

/**
 * @typedef {Object} Context
 * @property {VerifyTask} task
 * @property {VerifyIssue[]} issues
 * @property {string} branch
 * @property {string} commit
 * @property {string} worktreeDir
 * @property {VerifierDeps} deps
 * @property {number} startedAt
 */

/**
 * @param {Context} ctx
 * @returns {Promise<VerifyResult|null>} A result that ends the verification, or null to go on.
 */
async function checkTests({ task, worktreeDir, deps }) {
  const command = await deps.testCommandFor(task.file);
  if (!command) return { result: "fail", reason: "tests_failed", error: `No test command for ${task.file}` };
  const run = await deps.runTests({
    command,
    cwd: worktreeDir,
    env: strippedEnv(deps.env),
    timeoutMs: deps.testTimeoutMs ?? TEST_TIMEOUT_MS
  });
  if (run.timedOut) {
    return { result: "fail", reason: "tests_failed", error: `Tests timed out after ${(deps.testTimeoutMs ?? TEST_TIMEOUT_MS) / 60_000} minutes` };
  }
  if (run.exitCode === 0) return null;
  const text = failureLines(run.output, deps.secrets);
  return { result: "fail", reason: "tests_failed", error: text || `Tests exited with code ${run.exitCode}` };
}

/**
 * True when a failed analysis task of this branch was submitted since the verification began.
 * @param {Context} ctx
 * @returns {Promise<boolean>}
 */
async function analysisFailed({ deps, branch, startedAt }) {
  const tasks = await deps.sonar.ceActivity({
    component: deps.projectKey,
    status: ["FAILED"],
    minSubmittedAt: sonarDate(startedAt - CE_LOOKBACK_MS)
  });
  return tasks.some((task) => task.status === "FAILED" && task.branch === branch);
}

/**
 * The analyses of a branch. A branch SonarQube has not seen yet answers 404: no analyses so far.
 * @param {Context} ctx
 * @returns {Promise<Array<{ revision?: string }>>}
 */
async function analysesOfBranch({ deps, branch }) {
  try {
    return await deps.sonar.projectAnalyses({ projectKey: deps.projectKey, branch });
  } catch (error) {
    if (error instanceof SonarError && error.status === 404) return [];
    throw error;
  }
}

/**
 * Polls until SonarQube has analysed exactly the pushed commit. An analysis of another revision
 * (an older push to the branch) is not enough.
 * @param {Context} ctx
 * @returns {Promise<VerifyResult|null>}
 */
async function awaitAnalysis(ctx) {
  const { deps, commit } = ctx;
  const deadline = deps.now() + (deps.analysisTimeoutMs ?? ANALYSIS_TIMEOUT_MS);
  for (;;) {
    const analyses = await analysesOfBranch(ctx);
    if (analyses.some((analysis) => analysis.revision === commit)) return null;
    if (await analysisFailed(ctx)) return { result: "retryable", reason: "analysis_failed" };
    if (deps.now() >= deadline) return { result: "retryable", reason: "analysis_timeout" };
    await deps.sleep(deps.pollIntervalMs ?? POLL_INTERVAL_MS);
  }
}

/**
 * @param {Context} ctx
 * @returns {Promise<VerifyResult|null>}
 */
async function checkGate({ deps, branch }) {
  const gate = await deps.sonar.qualityGateStatus({ projectKey: deps.projectKey, branch });
  if (gate.status === "OK") return null;
  return { result: "fail", reason: "gate_failed", error: describeGate(gate) };
}

/**
 * @param {Context} ctx
 * @param {VerifyIssue} issue
 * @returns {string} The SonarQube component key of the issue's file.
 */
function componentOf({ deps, task }, issue) {
  return `${deps.projectKey}:${issue.file ?? task.file}`;
}

/**
 * @param {Context} ctx
 * @returns {VerifyIssue[]} The task's own issues.
 */
function ownIssues({ issues }) {
  return issues.filter((issue) => !issue.deferred);
}

/**
 * Looks for each recorded issue on the branch: an open issue of the same rule within a few
 * lines means the fix did not remove it. When all are gone they are marked verified (fenced).
 * @param {Context} ctx
 * @returns {Promise<VerifyResult|null>}
 */
async function checkIssuesGone(ctx) {
  const { deps, branch, task } = ctx;
  const issues = ownIssues(ctx);
  /** @type {Map<string, Awaited<ReturnType<VerifierSonar["searchIssues"]>>>} */
  const openByFileAndRule = new Map();
  /** @type {string[]} */
  const stillThere = [];
  for (const issue of issues) {
    const component = componentOf(ctx, issue);
    const cacheKey = `${component}\u0000${issue.rule}`;
    if (!openByFileAndRule.has(cacheKey)) {
      openByFileAndRule.set(
        cacheKey,
        await deps.sonar.searchIssues({ projectKey: deps.projectKey, branch, components: [component], rules: [issue.rule] })
      );
    }
    const open = openByFileAndRule.get(cacheKey) ?? [];
    const match = open.find((found) => found.line === undefined || Math.abs(found.line - issue.line) <= LINE_WINDOW);
    if (match) {
      stillThere.push(`Rule ${match.rule} is still reported at line ${match.line ?? "?"} of ${issue.file ?? task.file} (recorded at line ${issue.line}): ${match.message}`);
    }
  }
  if (stillThere.length > 0) {
    return { result: "fail", reason: "issue_still_present", error: clipLines(redact(stillThere.join("\n"), deps.secrets)) };
  }
  const recorded = await deps.markIssuesVerified({ taskId: task.id, ticket: task.ticket, issueKeys: issues.map((issue) => issue.issue_key) });
  return recorded ? null : FENCED;
}

/**
 * @param {Array<{ rule: string, message: string }>} issues
 * @returns {Map<string, number>} Count of issues per rule and message.
 */
function countByRuleAndMessage(issues) {
  /** @type {Map<string, number>} */
  const counts = new Map();
  for (const issue of issues) {
    const key = `${issue.rule}\u0000${issue.message}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/**
 * Compares the file's open issues on the branch with those on main, by rule and message.
 * @param {Context} ctx
 * @returns {Promise<VerifyResult|null>}
 */
async function checkNoNewIssues(ctx) {
  const { deps, branch, task } = ctx;
  const components = [`${deps.projectKey}:${task.file}`];
  const onBranch = countByRuleAndMessage(await deps.sonar.searchIssues({ projectKey: deps.projectKey, branch, components }));
  const onMain = countByRuleAndMessage(await deps.sonar.searchIssues({ projectKey: deps.projectKey, branch: deps.mainBranch, components }));
  /** @type {string[]} */
  const added = [];
  for (const [key, count] of onBranch) {
    const before = onMain.get(key) ?? 0;
    if (count <= before) continue;
    const [rule, message] = key.split("\u0000");
    added.push(`New issue in ${task.file}: ${rule} ${message} (${count} on the branch, ${before} on main)`);
  }
  if (added.length === 0) return null;
  return { result: "fail", reason: "gate_failed", error: clipLines(redact(added.join("\n"), deps.secrets)) };
}

/**
 * @param {Context} ctx
 * @param {string} kind
 * @param {Record<string, any>} detail
 */
async function emit({ deps }, kind, detail) {
  await deps.recordEvent?.(kind, detail);
}

const STEPS = /** @type {const} */ ([
  ["tests", checkTests],
  ["analysis", awaitAnalysis],
  ["gate", checkGate],
  ["issues_gone", checkIssuesGone],
  ["no_new_issues", checkNoNewIssues]
]);

/**
 * @param {Context} ctx
 * @returns {Promise<VerifyResult>}
 */
async function runChecks(ctx) {
  for (const [name, check] of STEPS) {
    const outcome = await check(ctx);
    if (outcome) return outcome;
    await emit(ctx, "verify_step", { step: name, commit: ctx.commit });
  }
  return { result: "pass" };
}

/**
 * Verifies one pushed fix. The worktree is removed afterwards, except after a retryable result
 * or an exception, because the caller will verify again.
 * @param {{ task: VerifyTask, issues: VerifyIssue[], branch: string, commit: string, worktreeDir: string, deps: VerifierDeps }} args
 * @returns {Promise<VerifyResult>} Never throws for a SonarQube outage: that is retryable.
 */
export async function verify({ task, issues, branch, commit, worktreeDir, deps }) {
  /** @type {Context} */
  const ctx = { task, issues, branch, commit, worktreeDir, deps, startedAt: deps.now() };
  deps.log?.("verify start", { task: task.id, branch, commit });
  let keepWorktree = true;
  try {
    const result = await runChecks(ctx);
    keepWorktree = result.result === "retryable";
    await emit(ctx, "verify_result", { ...result, commit });
    return result;
  } catch (error) {
    if (!(error instanceof SonarError)) throw error;
    deps.log?.("sonar unavailable", { endpoint: error.endpoint, status: error.status });
    return { result: "retryable", reason: "sonar_unavailable" };
  } finally {
    if (!keepWorktree) await removeQuietly(deps, worktreeDir);
  }
}

/**
 * Cleanup must not hide the verdict, so a failure to remove the worktree is only logged.
 * @param {VerifierDeps} deps
 * @param {string} dir
 */
async function removeQuietly(deps, dir) {
  try {
    await deps.removeWorktree(dir);
  } catch (error) {
    deps.log?.("verifier cleanup failed", { error: redact(error instanceof Error ? error.message : String(error), deps.secrets) });
  }
}

/**
 * Wires the real SonarQube client, test runner and database calls.
 * @param {{ config: import("../shared/config.js").Config, pool: import("../shared/db.js").Queryable, task: { id: string|number, job_id: string|number }, ticket: string|number, repoDir?: string, env?: NodeJS.ProcessEnv, log?: VerifierDeps["log"] }} args
 * @returns {VerifierDeps}
 */
export function createVerifierDeps({ config, pool, task, ticket, repoDir = config.targetRepoDir, env = process.env, log }) {
  const resolvedRepo = path.resolve(repoDir);
  return {
    projectKey: config.sonar.targetProjectKey,
    sonar: createSonarClient({ hostUrl: config.sonar.hostUrl, token: config.sonar.token, organization: config.sonar.organization }),
    env,
    testCommandFor: async (file) => {
      const plan = await testPlanFor({ repoDir: resolvedRepo, file });
      return plan.exists ? plan.command : null;
    },
    runTests: runTestCommand,
    markIssuesVerified: (args) => markIssuesVerified(pool, args),
    removeWorktree,
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    recordEvent: (kind, detail) => recordEvent(pool, { jobId: task.job_id, taskId: task.id, worker: config.workerId, ticket, kind, detail }),
    log,
    secrets: [config.sonar.token, config.github.token, config.databaseUrl]
  };
}
