// @ts-check
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadRules } from "../control/rules.js";
import { testPlanFor } from "../control/testMap.js";
import { fencedUpdate } from "../shared/db.js";
import { redact } from "../shared/redact.js";
import { runAutofix } from "./autofix.js";
import { changedLineCount, checkDiff, GUARD_REASONS } from "./diffGuard.js";
import { commitFile, pushBranch, runGit } from "./git.js";
import { createModelRotation, modelArgs, modelLabel } from "./modelRotation.js";
import { buildExcerpt, removePromptFile, renderFixPrompt } from "./prompt.js";
import { EXIT_CONNECTION_LOST, leanArgs, runTirion } from "./tirion.js";
import { DEFAULT_BASE_REF, installTirionSettings, prepareWorktree, removeWorktree } from "./worktree.js";

/**
 * The Executor (docs/ARCHITECTURE.md section 7). It never edits code itself: Tirion does.
 * Order of work: worktree, prompt, Tirion, diff guard, commit, record the step, push.
 *
 * Every external call is a dependency, so tests run without git, Tirion or a database.
 */

/**
 * @typedef {import("./prompt.js").PromptIssue} PromptIssue
 * @typedef {import("./tirion.js").TirionResult} TirionResult
 * @typedef {import("./diffGuard.js").GuardResult} GuardResult
 * @typedef {import("./autofix.js").AutofixResult} AutofixResult
 */

/**
 * @typedef {Object} ExecutorTask
 * @property {string|number} id
 * @property {string} file
 * @property {string|null} [commit] Last pushed commit; the base after a takeover or for a repair.
 * @property {number|string|null} [tokens] Tokens used so far.
 * @property {number|string|null} [cost_usd] Cost so far.
 */

/**
 * @typedef {Object} ExecutorDeps
 * @property {string} repoDir Checkout of the target repo.
 * @property {string} baseRef Where a fresh fix starts, normally origin/main.
 * @property {number} timeoutSec
 * @property {number} maxDiffLines
 * @property {string[]} accessArgs Tirion access arguments.
 * @property {NodeJS.ProcessEnv} tirionEnv Environment for Tirion, without secrets.
 * @property {(file: string) => Promise<string|null>} testCommandFor Null when the file has no tests.
 * @property {(args: { taskId: string|number, ticket: string|number, fields: Record<string, string|number|null> }) => Promise<boolean>} fencedUpdate False when the ticket is stale.
 * @property {(args: { repoDir: string, taskId: string|number, ticket: string|number, baseRef: string }) => Promise<{ dir: string, branch: string }>} prepareWorktree
 * @property {(dir: string) => Promise<void>} installSettings
 * @property {(dir: string) => Promise<void>} removeWorktree
 * @property {() => Promise<Readonly<Record<string, readonly string[]>>>} loadAutofix SonarQube rule -> ESLint core rules whose --fix makes the change (config/rules.json).
 * @property {(args: { dir: string, file: string, eslintRules: string[] }) => Promise<AutofixResult>} autofix Runs the target repo's ESLint --fix. Never throws.
 * @property {(args: { dir: string, file: string }) => Promise<void>} restoreFile Puts the file back to the committed content.
 * @property {(args: { dir: string, file: string }) => Promise<string>} readWorktreeFile
 * @property {(args: { dir: string, file: string }) => Promise<number>} countChangedLines
 * @property {(args: { file: string, issues: PromptIssue[], code: string, previousError?: string }) => Promise<string>} renderFixPrompt
 * @property {(promptPath: string) => Promise<void>} removePrompt
 * @property {(args: { promptPath: string, cwd: string, timeoutSec: number, accessArgs: string[], env: NodeJS.ProcessEnv }) => Promise<TirionResult>} runTirion
 * @property {(args: { dir: string, file: string, maxLines: number }) => Promise<GuardResult>} checkDiff
 * @property {(args: { dir: string, file: string, rules: string[], taskId: string|number, ticket: string|number, autofix?: boolean }) => Promise<string>} commit
 * @property {(args: { dir: string, branch: string }) => Promise<void>} push
 * @property {(message: string, fields?: Record<string, any>) => void} [log]
 * @property {import("./modelRotation.js").ModelRotation|null} [models] The worker's model list. Without it Tirion uses its own default model.
 * @property {(kind: string, detail: Record<string, any>) => Promise<void>} [recordEvent] Writes an event of this task: tirion_run, model_fallback, autofix and autofix_fallback.
 */

/**
 * @typedef {{ result: "pushed", commit: string, branch: string, dir: string }
 *   | { result: "skipped", reason: string }
 *   | { result: "retryable", reason: "quota"|"network"|"timeout"|"auth", error?: string }
 *   | { result: "failed", reason: string, error: string }} ExecuteResult
 * `failed` with reason "fenced" means the ticket is stale: drop the task, write nothing more.
 * A `pushed` result keeps its worktree for the Verifier, which removes it.
 */

export const DEFAULT_ACCESS_ARGS = Object.freeze(["--access", "workspace"]);
export const DEFAULT_SETTINGS_PATH = fileURLToPath(new URL("../../config/tirion-worker-settings.toml", import.meta.url));
/** Variables Tirion must not see. Its own provider key is not in this list. */
const SECRET_ENV_NAMES = ["GITHUB_TOKEN", "GH_TOKEN", "SONAR_TOKEN", "DATABASE_URL"];
export const NETWORK_ERROR = /could not resolve host|unable to access|connection (?:timed out|reset|refused)|early eof|hung up unexpectedly|network is unreachable|ETIMEDOUT|ECONNRESET|ENOTFOUND|EAI_AGAIN|operation timed out/i;
const ERROR_MAX_CHARS = 2000;
/** GitHub refused the token (git prints "unable to access" for these too, so test them first). */
export const AUTH_ERROR = /returned error: 40[13]|authentication failed|permission to \S+ denied|invalid username or token|could not read username/i;

/**
 * @param {NodeJS.ProcessEnv} env
 * @returns {NodeJS.ProcessEnv} A copy without the worker's tokens and database URL.
 */
export function tirionEnvFrom(env) {
  const copy = { ...env };
  for (const name of SECRET_ENV_NAMES) delete copy[name];
  // Tirion ignores shared rules (tirion-settings.toml) in a folder nobody has approved.
  copy.TIRION_TRUST_WORKSPACE_PERMISSIONS = "1";
  return copy;
}

/** @type {ExecuteResult} */
const FENCED = { result: "failed", reason: "fenced", error: "ticket is no longer current" };

/**
 * @param {unknown} error
 * @returns {string}
 */
function messageOf(error) {
  return redact(error instanceof Error ? error.message : String(error)).slice(0, ERROR_MAX_CHARS);
}

/**
 * Turns an exception from git or the file system into a result. Network trouble is retryable.
 * @param {unknown} error
 * @param {string} reason Reason to use when it is not a network problem.
 * @returns {ExecuteResult}
 */
function failureFromError(error, reason) {
  const message = messageOf(error);
  // A refused token pauses the task, like the network does, but says so: it resumes on its own once
  // the token is fixed (for example given Contents: Read and write), and nothing is parked for a human.
  if (AUTH_ERROR.test(message)) return { result: "retryable", reason: "auth", error: message.slice(0, ERROR_MAX_CHARS) };
  if (NETWORK_ERROR.test(message)) return { result: "retryable", reason: "network" };
  return { result: "failed", reason, error: message };
}

/**
 * Maps a finished Tirion run to a result, or null when the run produced a fix to check.
 * @param {TirionResult} run
 * @returns {ExecuteResult|null}
 */
export function resultForRun(run) {
  if (run.timedOut) return { result: "retryable", reason: "timeout" };
  if (run.kind === "quota") return { result: "retryable", reason: "quota" };
  if (run.exitCode === EXIT_CONNECTION_LOST) return { result: "retryable", reason: "network" };
  if (run.kind === "skip") return { result: "skipped", reason: "tirion_skip" };
  if (run.kind === "limit") {
    return { result: "failed", reason: "request_limit", error: run.errorText || "Tirion stopped at the model request limit" };
  }
  if (run.kind === "error") {
    return { result: "failed", reason: "tirion_error", error: run.errorText || `tirion exited with ${run.exitCode}` };
  }
  return null;
}

/**
 * @param {string} guardReason
 * @returns {ExecuteResult}
 */
function resultForGuard(guardReason) {
  if (guardReason === GUARD_REASONS.empty) {
    return { result: "failed", reason: "empty_diff", error: "Tirion changed nothing and did not reply SKIP" };
  }
  return { result: "failed", reason: "diff_guard", error: guardReason };
}

/**
 * Adds this run's tokens and cost to the task row. Tirion bills even for a run that fails.
 * @param {ExecutorDeps} deps
 * @param {ExecutorTask} task Its token and cost sums are updated after an accepted write.
 * @param {string|number} ticket
 * @param {TirionResult} run
 * @returns {Promise<boolean>} False when fenced.
 */
async function recordUsage(deps, task, ticket, run) {
  const used = run.tokens.input + run.tokens.output;
  if (used === 0 && run.costUsd === 0) return true;
  const tokens = Number(task.tokens ?? 0) + used;
  const costUsd = Number((Number(task.cost_usd ?? 0) + run.costUsd).toFixed(4));
  const saved = await deps.fencedUpdate({ taskId: task.id, ticket, fields: { tokens, cost_usd: costUsd } });
  // The sums are carried on, so a second run in the same step (a model fallback) adds to this one.
  if (saved) Object.assign(task, { tokens, cost_usd: costUsd });
  return saved;
}

/**
 * Writes an event. The event log must not decide the outcome of a fix, so a failed write is only logged.
 * @param {ExecutorDeps} deps
 * @param {string} kind
 * @param {Record<string, any>} detail
 * @returns {Promise<void>}
 */
async function note(deps, kind, detail) {
  if (!deps.recordEvent) return;
  try {
    await deps.recordEvent(kind, detail);
  } catch (error) {
    deps.log?.("executor event failed", { kind, error: messageOf(error) });
  }
}

/**
 * @typedef {Object} TirionStep
 * @property {string} promptPath
 * @property {string} dir
 * @property {number} attempt
 * @property {ExecutorTask} task
 * @property {string|number} ticket
 */

/**
 * Runs Tirion with the worker's current model. On a quota result it retries the same step at once
 * with the next model, until every model has answered quota; only then is the quota result returned
 * (and the caller backs off). Every run is recorded with the model it used.
 * @param {ExecutorDeps} deps
 * @param {TirionStep} step
 * @returns {Promise<TirionResult|null>} Null when the ticket is stale.
 */
async function runWithFallback(deps, { promptPath, dir, attempt, task: taskRow, ticket }) {
  const task = { ...taskRow };
  const rotation = deps.models ?? null;
  const tries = Math.max(1, rotation?.size ?? 1);
  /** @type {TirionResult|null} */
  let run = null;
  for (let i = 0; i < tries; i += 1) {
    const model = rotation?.current() ?? null;
    run = await deps.runTirion({
      promptPath,
      cwd: dir,
      timeoutSec: deps.timeoutSec,
      accessArgs: [...deps.accessArgs, ...modelArgs(model)],
      env: deps.tirionEnv
    });
    const label = model ? modelLabel(model) : null;
    deps.log?.("tirion finished", { kind: run.kind, exitCode: run.exitCode, timedOut: run.timedOut, tokens: run.tokens, costUsd: run.costUsd, model: label });
    await note(deps, "tirion_run", {
      model: label,
      kind: run.kind,
      exitCode: run.exitCode,
      timedOut: run.timedOut,
      attempt,
      tokensIn: run.tokens.input,
      tokensOut: run.tokens.output,
      costUsd: run.costUsd
    });
    if (!(await recordUsage(deps, task, ticket, run))) return null;
    if (run.kind !== "quota" || !rotation || i === tries - 1) break;
    const next = rotation.advance();
    await note(deps, "model_fallback", { from: label, to: next ? modelLabel(next) : null });
  }
  return run;
}

/**
 * Records the commit before pushing it, as the design doc orders, and pushes. If the push
 * fails the record is taken back, so a retry never starts from a commit that was not pushed.
 * @param {ExecutorDeps} deps
 * @param {{ task: ExecutorTask, ticket: string|number, dir: string, branch: string, commit: string }} args
 * @returns {Promise<ExecuteResult>}
 */
async function recordAndPush(deps, { task, ticket, dir, branch, commit }) {
  const recorded = await deps.fencedUpdate({ taskId: task.id, ticket, fields: { step: "pushed", commit, branch } });
  if (!recorded) return FENCED;
  try {
    await deps.push({ dir, branch });
  } catch (error) {
    await deps.fencedUpdate({ taskId: task.id, ticket, fields: { step: "fixing", commit: null, branch: null } });
    return failureFromError(error, "push_failed");
  }
  return { result: "pushed", commit, branch, dir };
}

/**
 * Commits the one changed file and pushes it. The commit message says when it was an ESLint autofix.
 * @param {ExecutorDeps} deps
 * @param {{ task: ExecutorTask, issues: PromptIssue[], ticket: string|number, dir: string, branch: string, autofix?: boolean }} args
 * @returns {Promise<ExecuteResult>}
 */
async function commitAndPush(deps, { task, issues, ticket, dir, branch, autofix = false }) {
  const rules = issues.map((issue) => issue.rule);
  const commit = await deps.commit({ dir, file: task.file, rules, taskId: task.id, ticket, ...(autofix ? { autofix: true } : {}) });
  return recordAndPush(deps, { task, ticket, dir, branch, commit });
}

/**
 * @param {ExecutorDeps} deps
 * @returns {Promise<Readonly<Record<string, readonly string[]>>>} Empty when the rules cannot be read: then every fix goes to Tirion.
 */
async function autofixMap(deps) {
  try {
    return await deps.loadAutofix();
  } catch (error) {
    deps.log?.("autofix rules unavailable", { error: messageOf(error) });
    return {};
  }
}

/**
 * The autofix applies only when every issue of the task has an entry.
 * @param {PromptIssue[]} issues
 * @param {Readonly<Record<string, readonly string[]>>} map
 * @returns {{ rules: string[], eslintRules: string[] }|null}
 */
function autofixPlan(issues, map) {
  if (issues.length === 0) return null;
  const rules = [...new Set(issues.map((issue) => issue.rule))];
  /** @type {Set<string>} */
  const eslintRules = new Set();
  for (const rule of rules) {
    const entry = Object.hasOwn(map, rule) ? map[rule] : undefined;
    if (!entry || entry.length === 0) return null;
    for (const name of entry) eslintRules.add(name);
  }
  return { rules, eslintRules: [...eslintRules] };
}

/**
 * Runs ESLint --fix and the diff guard on the result.
 * @param {ExecutorDeps} deps
 * @param {{ task: ExecutorTask, dir: string, eslintRules: string[] }} args
 * @returns {Promise<{ ok: true, linesChanged: number } | { ok: false, reason: string }>}
 */
async function applyAutofix(deps, { task, dir, eslintRules }) {
  const run = await deps.autofix({ dir, file: task.file, eslintRules });
  if (!run.ok) return run;
  const guard = await deps.checkDiff({ dir, file: task.file, maxLines: deps.maxDiffLines });
  if (!guard.ok) return guard;
  return { ok: true, linesChanged: await deps.countChangedLines({ dir, file: task.file }) };
}

/**
 * Free fix before Tirion (attempt 1 only). It needs every issue of the task to have an autofix entry.
 * If the file changed and the diff guard passes, it is committed and pushed like a Tirion fix and no
 * Tirion run is recorded. Otherwise the file is restored here, not by Tirion, and Tirion goes on.
 * @param {ExecutorDeps} deps
 * @param {{ task: ExecutorTask, issues: PromptIssue[], ticket: string|number, dir: string, branch: string }} args
 * @returns {Promise<ExecuteResult|null>} Null when the task goes on to Tirion.
 */
async function tryAutofix(deps, { task, issues, ticket, dir, branch }) {
  const plan = autofixPlan(issues, await autofixMap(deps));
  if (!plan) return null;
  const applied = await applyAutofix(deps, { task, dir, eslintRules: plan.eslintRules });
  if (!applied.ok) {
    await deps.restoreFile({ dir, file: task.file });
    await note(deps, "autofix_fallback", { reason: applied.reason });
    return null;
  }
  const result = await commitAndPush(deps, { task, issues, ticket, dir, branch, autofix: true });
  if (result.result === "pushed") {
    await note(deps, "autofix", { rules: plan.rules, eslintRules: plan.eslintRules, linesChanged: applied.linesChanged });
  }
  return result;
}

/**
 * @typedef {Object} RunState What the cleanup in `execute` has to remove.
 * @property {string|null} dir
 * @property {string|null} promptPath
 * @property {boolean} keepWorktree
 */

/**
 * @param {{ task: ExecutorTask, issues: PromptIssue[], ticket: string|number, attempt: number, previousError?: string, deps: ExecutorDeps }} args
 * @param {RunState} state
 * @returns {Promise<ExecuteResult>}
 */
async function runPipeline({ task, issues, ticket, attempt, previousError, deps }, state) {
  const testCommand = await deps.testCommandFor(task.file);
  if (!testCommand) return { result: "skipped", reason: "no_tests" };
  if (!(await deps.fencedUpdate({ taskId: task.id, ticket, fields: { step: "fixing" } }))) return FENCED;

  const baseRef = task.commit || deps.baseRef;
  const { dir, branch } = await deps.prepareWorktree({ repoDir: deps.repoDir, taskId: task.id, ticket, baseRef });
  state.dir = dir;
  await deps.installSettings(dir);

  if (attempt === 1) {
    const fixed = await tryAutofix(deps, { task, issues, ticket, dir, branch });
    if (fixed) {
      state.keepWorktree = fixed.result === "pushed";
      return fixed;
    }
  }

  const code = buildExcerpt(await deps.readWorktreeFile({ dir, file: task.file }), issues.map((issue) => issue.line));
  state.promptPath = await deps.renderFixPrompt({ file: task.file, issues, code, previousError });

  const run = await runWithFallback(deps, { promptPath: state.promptPath, dir, attempt, task, ticket });
  if (!run) return FENCED;
  const early = resultForRun(run);
  if (early) return early;

  const guard = await deps.checkDiff({ dir, file: task.file, maxLines: deps.maxDiffLines });
  if (!guard.ok) return resultForGuard(guard.reason);

  const result = await commitAndPush(deps, { task, issues, ticket, dir, branch });
  state.keepWorktree = result.result === "pushed";
  return result;
}

/**
 * Runs one fix attempt for one task.
 * @param {{ task: ExecutorTask, issues: PromptIssue[], ticket: string|number, attempt: number, previousError?: string, deps: ExecutorDeps }} args
 * @returns {Promise<ExecuteResult>}
 */
export async function execute({ task, issues, ticket, attempt, previousError, deps }) {
  /** @type {RunState} */
  const state = { dir: null, promptPath: null, keepWorktree: false };
  deps.log?.("executor start", { task: task.id, ticket, attempt, file: task.file });
  try {
    return await runPipeline({ task, issues, ticket, attempt, previousError, deps }, state);
  } catch (error) {
    return failureFromError(error, "executor_error");
  } finally {
    await cleanup(deps, state);
  }
}

/**
 * Removes the prompt file, and the worktree unless a pushed result hands it on. Cleanup must
 * not hide the real result, so its failures are only logged.
 * @param {ExecutorDeps} deps
 * @param {RunState} state
 */
async function cleanup(deps, state) {
  try {
    if (state.promptPath) await deps.removePrompt(state.promptPath);
    if (state.dir && !state.keepWorktree) await deps.removeWorktree(state.dir);
  } catch (error) {
    deps.log?.("executor cleanup failed", { error: messageOf(error) });
  }
}

/**
 * Wires the real git, Tirion and database calls.
 * @param {{ config: import("../shared/config.js").Config, pool: import("../shared/db.js").Queryable, repoDir?: string, settingsPath?: string, env?: NodeJS.ProcessEnv, log?: ExecutorDeps["log"] }} args
 * @returns {ExecutorDeps}
 */
export function createExecutorDeps({ config, pool, repoDir = config.targetRepoDir, settingsPath = DEFAULT_SETTINGS_PATH, env = process.env, log }) {
  const resolvedRepo = path.resolve(repoDir);
  const token = config.github.token;
  const identity = { name: config.github.botName, email: config.github.botEmail };
  const tirionEnv = tirionEnvFrom(env);
  /** @type {Promise<Readonly<Record<string, readonly string[]>>>|null} */
  let autofixRules = null;
  // Read once per process: config/rules.json does not change during a night.
  const loadAutofixRules = () => (autofixRules ??= loadRules().then((rules) => rules.autofix ?? {}));
  return {
    repoDir: resolvedRepo,
    baseRef: DEFAULT_BASE_REF,
    timeoutSec: config.tirionTimeoutSec,
    maxDiffLines: config.maxDiffLines,
    accessArgs: [...DEFAULT_ACCESS_ARGS, ...leanArgs({ maxRequests: config.tirionMaxRequests, reasoningEffort: config.tirionReasoningEffort })],
    tirionEnv,
    testCommandFor: async (file) => {
      const plan = await testPlanFor({ repoDir: resolvedRepo, file });
      return plan.exists ? plan.command : null;
    },
    fencedUpdate: (args) => fencedUpdate(pool, args),
    prepareWorktree: (args) => prepareWorktree({ ...args, token }),
    installSettings: (dir) => installTirionSettings({ dir, settingsPath }),
    removeWorktree,
    loadAutofix: loadAutofixRules,
    autofix: (args) => runAutofix({ ...args, env: tirionEnv }),
    restoreFile: async ({ dir, file }) => {
      await runGit(["checkout", "--", file], { cwd: dir });
    },
    readWorktreeFile: ({ dir, file }) => readFile(path.join(dir, file), "utf8"),
    countChangedLines: changedLineCount,
    renderFixPrompt: (args) => renderFixPrompt({ ...args, secrets: [token, config.sonar.token, config.databaseUrl] }),
    removePrompt: removePromptFile,
    runTirion,
    checkDiff,
    commit: (args) => commitFile({ ...args, identity }),
    push: (args) => pushBranch({ ...args, token }),
    models: createModelRotation({ models: config.tirionModels }),
    log
  };
}
