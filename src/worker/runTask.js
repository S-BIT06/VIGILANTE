// @ts-check
import { NETWORK_ERROR } from "./executor.js";
import { branchName } from "./worktree.js";

/**
 * The stages of the per-task pipeline (docs/ARCHITECTURE.md sections 5 and 6). taskWorkflow.js runs
 * them as the nodes of an Omega workflow, with checkpoints in PostgreSQL; this file holds what each
 * node does and the rules every node follows. A node starts from the step the tasks row is at, so a
 * claim after a crash or a takeover continues where the last worker stopped:
 *
 *   step null / "fixing"       Executor, from task.commit when set, else from origin/main
 *   step "pushed" / "verifying" push task.commit to our own branch if the branch is not ours, then Verifier
 *   step "pr_open"             open the PR, or find the one that exists, then done
 *
 * Rules that hold everywhere:
 * - Every write is a fenced write. When one is refused the task is abandoned and nothing more is written.
 * - An attempt is used only when a fix is judged and fails: the Verifier says "fail", or the diff guard
 *   refuses the change. A takeover, a crash, a quota pause or a retryable error never uses one.
 * - A retryable result waits 30 s, 60 s, ... at most 15 minutes, records a "pause" event, and tries the same step again.
 *
 * Every outside call is a dependency, so tests run without git, Tirion, SonarQube or GitHub.
 */

/**
 * @typedef {import("./executor.js").ExecuteResult} ExecuteResult
 * @typedef {import("./verifier.js").VerifyResult} VerifyResult
 * @typedef {import("./openPr.js").OpenPrResult} OpenPrResult
 * @typedef {import("../shared/db.js").TaskRow} TaskRow
 * @typedef {import("../shared/db.js").TaskIssueRow} TaskIssueRow
 */

/**
 * @typedef {Object} RunTaskDeps Everything runTask uses, already bound to the claimed task and its ticket.
 * @property {number} maxAttempts
 * @property {(fields: Record<string, string|number|null>) => Promise<boolean>} fencedUpdate False when the ticket is stale.
 * @property {(kind: string, detail?: Record<string, any>) => Promise<void>} recordEvent
 * @property {() => Promise<TaskIssueRow[]>} loadIssues
 * @property {(args: { issues: TaskIssueRow[], attempt: number, previousError?: string, commit: string|null }) => Promise<ExecuteResult>} execute
 * @property {(args: { commit: string, branch: string }) => Promise<boolean>} pushToNewBranch Pushes an existing commit to a new branch. False when the commit does not exist anywhere we can reach.
 * @property {(args: { branch: string, commit: string }) => Promise<string>} findWorktree
 * @property {(args: { issues: TaskIssueRow[], branch: string, commit: string, worktreeDir: string }) => Promise<VerifyResult>} verify
 * @property {(args: { issues: TaskIssueRow[], branch: string, commit: string, attempt: number }) => Promise<OpenPrResult>} openPr
 * @property {(ms: number) => Promise<void>} sleep
 * @property {() => boolean|Promise<boolean>} shouldStop The worker was asked to stop, or the job ended: finish the current step, then return.
 * @property {() => boolean} isFenced The heartbeat found that the ticket is stale.
 * @property {import("./checkpoints.js").TaskCheckpoints} checkpoints Omega checkpoints and tool journal of this task's run.
 * @property {(message: string, fields?: Record<string, any>) => void} [log]
 */

/**
 * @typedef {Object} RunTaskResult
 * @property {"done"|"skipped"|"needs_human"|"fenced"|"stopped"} outcome "stopped": the worker was asked to stop between two steps.
 * @property {string} [reason]
 * @property {string} [prUrl]
 */

export const BACKOFF_START_SEC = 30;
export const BACKOFF_MAX_SEC = 15 * 60;
/** Executor failures that are a judgement on the fix itself and therefore use an attempt. */
export const JUDGED_EXECUTOR_REASONS = Object.freeze(["diff_guard", "empty_diff", "request_limit"]);
const TRANSIENT_ERROR = new RegExp(`${NETWORK_ERROR.source}|rate limit|error connecting|HTTP 5\\d\\d|temporarily unavailable`, "i");
const ERROR_MAX_CHARS = 2000;

/**
 * @typedef {Object} State What the run knows about the task right now.
 * @property {"fixing"|"pushed"|"verifying"|"pr_open"|null} step
 * @property {string|null} commit
 * @property {string|null} branch
 * @property {number} attempts
 * @property {string|null} lastError Error of the last judged failure, for the repair prompt.
 * @property {string|null} worktreeDir Worktree of the pushed commit, when it is known to exist.
 * @property {number} pauses Consecutive pauses, for the back-off.
 */

/**
 * @typedef {Object} Context
 * @property {Pick<TaskRow, "id"|"ticket"|"file">} task
 * @property {RunTaskDeps} deps
 * @property {State} state
 * @property {TaskIssueRow[]|null} issues Loaded once, when first needed.
 */

/** A stage returns a result that ends the run, or null to go on with the next stage. */
/** @typedef {RunTaskResult|null} StageResult */

/**
 * @param {number} pauses Pauses so far in a row.
 * @returns {number} Seconds to wait: 30, 60, 120, ... at most 900.
 */
export function backoffSeconds(pauses) {
  return Math.min(BACKOFF_START_SEC * 2 ** pauses, BACKOFF_MAX_SEC);
}

/**
 * @param {unknown} error
 * @returns {string}
 */
function messageOf(error) {
  return (error instanceof Error ? error.message : String(error)).slice(0, ERROR_MAX_CHARS);
}

/**
 * @param {Context} ctx
 * @returns {Promise<TaskIssueRow[]>}
 */
async function issuesOf(ctx) {
  ctx.issues ??= await ctx.deps.loadIssues();
  return ctx.issues;
}

/**
 * The ticket is stale: record it and drop the task. Nothing is written to the task row.
 * @param {Context} ctx
 * @param {string} where
 * @returns {Promise<RunTaskResult>}
 */
export async function abandon({ deps, state }, where) {
  await deps.recordEvent("fenced", { where, step: state.step });
  deps.log?.("fenced: task abandoned", { where, step: state.step });
  return { outcome: "fenced" };
}

/**
 * Ends the task with a final status.
 * @param {Context} ctx
 * @param {{ status: "skipped"|"needs_human", reason: string, error?: string|null, attempts?: number }} end
 * @returns {Promise<RunTaskResult>}
 */
export async function finish(ctx, { status, reason, error = null, attempts }) {
  const { deps } = ctx;
  const fields = { status, reason, error, ...(attempts === undefined ? {} : { attempts }) };
  if (!(await deps.fencedUpdate(fields))) return abandon(ctx, "finish");
  await deps.recordEvent(status, { reason, error });
  return { outcome: status, reason };
}

/**
 * Waits before the same step is tried again, and says why: quota pauses are reported, never hidden.
 * @param {Context} ctx
 * @param {string} reason
 * @param {string} [detail]
 * @returns {Promise<null>}
 */
async function pause({ deps, state }, reason, detail) {
  const delaySec = backoffSeconds(state.pauses);
  state.pauses += 1;
  await deps.recordEvent("pause", { reason, delaySec, retry: state.pauses, step: state.step, ...(detail ? { detail } : {}) });
  deps.log?.("paused", { reason, delaySec, retry: state.pauses, step: state.step });
  await deps.sleep(delaySec * 1000);
  return null;
}

/**
 * A judged failure uses one attempt. The first one sends the task back to "fixing" for a repair
 * on the same branch; the second parks the task for a human. Both are one fenced write, so a crash
 * after it never repeats the judgement.
 * @param {Context} ctx
 * @param {string} reason
 * @param {string} error
 * @returns {Promise<StageResult>}
 */
async function judgedFailure(ctx, reason, error) {
  const { deps, state } = ctx;
  const attempts = state.attempts + 1;
  const lastAttempt = attempts >= deps.maxAttempts;
  if (lastAttempt) return finish(ctx, { status: "needs_human", reason, error, attempts });

  const saved = await deps.fencedUpdate({ attempts, step: "fixing", reason, error });
  if (!saved) return abandon(ctx, "attempt_failed");
  await deps.recordEvent("attempt_failed", { attempt: attempts, reason, error });
  state.attempts = attempts;
  state.lastError = error;
  state.step = "fixing";
  state.pauses = 0;
  return null;
}

/**
 * @param {Context} ctx
 * @param {ExecuteResult} result
 * @returns {Promise<StageResult>}
 */
async function afterExecute(ctx, result) {
  const { state } = ctx;
  switch (result.result) {
    case "pushed":
      Object.assign(state, { step: "pushed", commit: result.commit, branch: result.branch, worktreeDir: result.dir, pauses: 0 });
      await ctx.deps.recordEvent("push", { branch: result.branch, commit: result.commit });
          return null;
    case "skipped":
      return finish(ctx, { status: "skipped", reason: result.reason });
    case "retryable":
      return pause(ctx, result.reason, "error" in result ? result.error : undefined);
    default:
      return afterFailedExecute(ctx, result);
  }
}

/**
 * @param {Context} ctx
 * @param {Extract<ExecuteResult, { result: "failed" }>} result
 * @returns {Promise<StageResult>}
 */
function afterFailedExecute(ctx, result) {
  if (result.reason === "fenced") return abandon(ctx, "execute");
  if (JUDGED_EXECUTOR_REASONS.includes(result.reason)) return judgedFailure(ctx, result.reason, result.error);
  return finish(ctx, { status: "needs_human", reason: result.reason, error: result.error });
}

/**
 * @param {Context} ctx
 * @returns {Promise<StageResult>}
 */
async function fixStage(ctx) {
  const { deps, state } = ctx;
  const issues = await issuesOf(ctx);
  const result = await deps.execute({
    issues,
    attempt: state.attempts + 1,
    previousError: state.lastError ?? undefined,
    commit: state.commit
  });
  return afterExecute(ctx, result);
}

/**
 * The previous worker recorded a commit and died before its push arrived, and no machine we can
 * reach has the commit. The fix is done again from the start; the attempts already used stay used.
 * @param {Context} ctx
 * @returns {Promise<StageResult>} Null, or a result when fenced.
 */
async function commitLost(ctx) {
  const { deps, state } = ctx;
  if (!(await deps.fencedUpdate({ step: "fixing", commit: null, branch: null }))) return abandon(ctx, "commit_lost");
  await deps.recordEvent("commit_lost", { commit: state.commit, branch: state.branch });
  Object.assign(state, { step: "fixing", commit: null, branch: null, worktreeDir: null });
  return null;
}

/**
 * After a takeover the pushed commit lives on another worker's branch. It is pushed to our own
 * branch, which carries our ticket, so a stale worker can never write to it.
 * @param {Context} ctx
 * @returns {Promise<StageResult>} A result when fenced, otherwise null.
 */
async function ownBranch(ctx) {
  const { deps, state, task } = ctx;
  const ours = branchName(task.id, /** @type {string} */ (task.ticket));
  if (state.branch === ours) return null;
  const commit = /** @type {string} */ (state.commit);
  if (!(await deps.pushToNewBranch({ commit, branch: ours }))) return commitLost(ctx);
  if (!(await deps.fencedUpdate({ branch: ours }))) return abandon(ctx, "takeover_push");
  await deps.recordEvent("push", { branch: ours, commit, previousBranch: state.branch, reason: "takeover" });
  state.branch = ours;
  state.worktreeDir = null;
  return null;
}

/**
 * @param {Context} ctx
 * @returns {Promise<StageResult>}
 */
async function beforeVerify(ctx) {
  const { deps, state } = ctx;
  const fenced = await ownBranch(ctx);
  if (fenced) return fenced;
  const branch = /** @type {string} */ (state.branch);
  const commit = /** @type {string} */ (state.commit);
  state.worktreeDir ??= await deps.findWorktree({ branch, commit });
  if (state.step !== "verifying") {
    if (!(await deps.fencedUpdate({ step: "verifying" }))) return abandon(ctx, "verifying");
    state.step = "verifying";
  }
  return null;
}

/**
 * @param {Context} ctx
 * @returns {Promise<StageResult>}
 */
async function verifyStage(ctx) {
  const { deps, state } = ctx;
  const early = await beforeVerify(ctx);
  if (early) return early;
  if (stageFor(state) !== "verify") return null; // the commit was lost: the fix starts again
  const branch = /** @type {string} */ (state.branch);
  const commit = /** @type {string} */ (state.commit);
  const result = await deps.verify({
    issues: await issuesOf(ctx),
    branch,
    commit,
    worktreeDir: /** @type {string} */ (state.worktreeDir)
  });
  if (result.result === "retryable") return pause(ctx, result.reason, "error" in result ? result.error : undefined);
  if (result.result === "pass") return afterPass(ctx);
  state.worktreeDir = null;
  if (result.reason === "fenced") return abandon(ctx, "verify");
  return judgedFailure(ctx, result.reason, result.error);
}

/**
 * The step is written before the PR is opened, so a crash in between resumes at the PR, not at the Verifier.
 * @param {Context} ctx
 * @returns {Promise<StageResult>}
 */
async function afterPass(ctx) {
  const { deps, state } = ctx;
  if (!(await deps.fencedUpdate({ step: "pr_open", reason: null, error: null }))) return abandon(ctx, "pr_open");
  state.step = "pr_open";
  state.pauses = 0;
  await deps.recordEvent("gate_pass", { commit: state.commit, branch: state.branch });
  return null;
}

/**
 * @param {Context} ctx
 * @returns {Promise<StageResult>}
 */
async function prStage(ctx) {
  const { deps, state } = ctx;
  const result = await deps.openPr({
    issues: await issuesOf(ctx),
    branch: /** @type {string} */ (state.branch),
    commit: /** @type {string} */ (state.commit),
    attempt: state.attempts + 1
  });
  if (result.result === "fenced") return abandon(ctx, "pr");
  await deps.recordEvent("pr", { result: result.result, number: result.pr.number, url: result.pr.url, closed: result.closed });
  return { outcome: "done", prUrl: result.pr.url };
}

/**
 * @param {State} state
 * @returns {"fix"|"verify"|"pr"}
 */
export function stageFor({ step, commit, branch }) {
  if (step === "pr_open" && commit && branch) return "pr";
  if ((step === "pushed" || step === "verifying") && commit && branch) return "verify";
  return "fix";
}

const STAGES = { fix: fixStage, verify: verifyStage, pr: prStage };

/**
 * Runs one stage. A network or rate-limit error is a pause; any other error parks the task for a human
 * with the error text, so a bug or a refused repo cannot loop through claims.
 * @param {Context} ctx
 * @returns {Promise<StageResult>}
 */
async function runStage(ctx) {
  try {
    return await STAGES[stageFor(ctx.state)](ctx);
  } catch (error) {
    const message = messageOf(error);
    if (TRANSIENT_ERROR.test(message)) return pause(ctx, "network", message);
    ctx.deps.log?.("stage failed", { step: ctx.state.step, error: message });
    return finish(ctx, { status: "needs_human", reason: "worker_error", error: message });
  }
}

/**
 * @param {Pick<TaskRow, "id"|"ticket"|"file"|"step"|"commit"|"branch"|"attempts"|"error">} task The row returned by claimTask.
 * @param {RunTaskDeps} deps
 * @returns {Context} What the run knows, read from the tasks row.
 */
export function createContext(task, deps) {
  return {
    task,
    deps,
    issues: null,
    state: {
      step: task.step,
      commit: task.commit,
      branch: task.branch,
      attempts: task.attempts,
      lastError: task.attempts > 0 ? task.error : null,
      worktreeDir: null,
      pauses: 0
    }
  };
}

/**
 * @typedef {Object} NodeResult What a workflow node hands on.
 * @property {RunTaskResult} [result] The task ended: the run is over.
 * @property {"fix"|"verify"|"pr"} [next] The stage the task is at now.
 * @property {boolean} [stopped] The worker was asked to stop after this node; the task goes on at `next` on a later claim.
 */

/** A node stopped on a stop request while still at its own stage: a later claim runs the node again. */
export class StopRequested extends Error {
  constructor() {
    super("the worker was asked to stop");
    this.name = "StopRequested";
  }
}

/**
 * One node of the workflow. It runs the stage the task is at, and again while that stage is still
 * the right one (a pause, a repair by the Executor), until the task ends or moves on to another
 * stage. Between two runs it looks at the heartbeat and at stop requests, as the claim loop does.
 * A node whose stage is not the task's stage runs nothing and hands the task on.
 * @param {Context} ctx
 * @param {"fix"|"verify"|"pr"} stage The stage this node stands for.
 * @returns {Promise<NodeResult>}
 * @throws {StopRequested} A stop was requested while the task is still at this node's stage.
 */
export async function runNode(ctx, stage) {
  const { deps, state } = ctx;
  for (;;) {
    if (stageFor(state) !== stage) return { next: stageFor(state) };
    if (deps.isFenced()) return { result: await abandon(ctx, "heartbeat") };
    const result = await runStage(ctx);
    if (result) return { result };
    const next = stageFor(state);
    if (await deps.shouldStop()) {
      if (next === stage) throw new StopRequested();
      return { next, stopped: true };
    }
    if (next !== stage) return { next };
  }
}
