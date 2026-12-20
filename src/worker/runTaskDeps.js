// @ts-check
import { fencedUpdate, listTaskIssues, recordEvent } from "../shared/db.js";
import { sleepUnlessAborted } from "../shared/time.js";
import { createTaskCheckpoints } from "./checkpoints.js";
import { createExecutorDeps, execute } from "./executor.js";
import { pushCommitToBranch } from "./git.js";
import { createModelRotation } from "./modelRotation.js";
import { createOpenPrDeps, openOrReusePr } from "./openPr.js";
import { createVerifierDeps, verify } from "./verifier.js";
import { ensureWorktreeAt } from "./worktree.js";

/**
 * Binds runTask to the real Executor, Verifier, GitHub and database for one claimed task. Every
 * dependency is created per task, so each one carries that task's ticket.
 */

/**
 * @typedef {Object} TaskBindings
 * @property {import("../shared/config.js").Config} config
 * @property {import("../shared/db.js").Queryable} pool
 * @property {import("../shared/db.js").TaskRow} task The row returned by claimTask.
 * @property {Pick<ReturnType<typeof import("../shared/github.js").createGithub>, "listPrsByLabel" | "createDraftPr" | "markReady" | "closePr">} github One client per worker, so the PR rate limit holds across tasks.
 * @property {AbortSignal} stopSignal Aborted when the worker is asked to stop; ends a back-off early.
 * @property {() => boolean|Promise<boolean>} shouldStop
 * @property {() => boolean} isFenced
 * @property {NodeJS.ProcessEnv} [env]
 * @property {import("./modelRotation.js").ModelRotation} [models] The worker's model rotation, shared by all its tasks. Defaults to a new one from TIRION_MODELS.
 * @property {(message: string, fields?: Record<string, any>) => void} [log]
 */

/**
 * The Executor adds each Tirion run's tokens and cost to what the task row already holds. A repair
 * runs the Executor again within one claim, so the run keeps the sums it wrote, not the ones it
 * read when the task was claimed.
 * @param {{ tokens: number, cost: number }} usage Updated in place after each accepted write.
 * @param {(fields: Record<string, string|number|null>) => Promise<boolean>} fenced
 * @returns {import("./executor.js").ExecutorDeps["fencedUpdate"]}
 */
export function trackUsage(usage, fenced) {
  return async ({ fields }) => {
    const saved = await fenced(fields);
    if (saved && typeof fields.tokens === "number") usage.tokens = fields.tokens;
    if (saved && fields.cost_usd !== undefined) usage.cost = Number(fields.cost_usd);
    return saved;
  };
}

/**
 * @param {TaskBindings} bindings
 * @returns {import("./runTask.js").RunTaskDeps}
 */
export function createRunTaskDeps({ config, pool, task, github, stopSignal, shouldStop, isFenced, env = process.env, models, log }) {
  const ticket = /** @type {string} */ (task.ticket);
  /** @param {Record<string, string|number|null>} fields */
  const fenced = (fields) => fencedUpdate(pool, { taskId: task.id, ticket, fields });
  const usage = { tokens: Number(task.tokens ?? 0), cost: Number(task.cost_usd ?? 0) };
  const executorDeps = createExecutorDeps({ config, pool, env, log });
  const verifierDeps = { ...createVerifierDeps({ config, pool, task, ticket, env, log }), pollIntervalMs: config.analysisPollMs };

  /**
   * @param {string} kind
   * @param {Record<string, any>} [detail]
   */
  const record = async (kind, detail = {}) => {
    await recordEvent(pool, { jobId: task.job_id, taskId: task.id, worker: config.workerId, ticket, kind, detail });
    log?.(`event ${kind}`, { kind, ...detail });
  };

  executorDeps.fencedUpdate = trackUsage(usage, fenced);
  executorDeps.models = models ?? createModelRotation({ models: config.tirionModels });
  executorDeps.recordEvent = record;

  return {
    maxAttempts: config.maxAttempts,
    fencedUpdate: fenced,
    recordEvent: record,
    loadIssues: () => listTaskIssues(pool, task.id),
    execute: ({ issues, attempt, previousError, commit }) =>
      execute({
        task: { id: task.id, file: task.file, commit, tokens: usage.tokens, cost_usd: usage.cost },
        issues,
        ticket,
        attempt,
        previousError,
        deps: executorDeps
      }),
    pushToNewBranch: ({ commit, branch }) =>
      pushCommitToBranch({ repoDir: config.targetRepoDir, commit, branch, token: config.github.token }),
    findWorktree: ({ branch, commit }) =>
      ensureWorktreeAt({ repoDir: config.targetRepoDir, branch, commit, token: config.github.token }),
    verify: ({ issues, branch, commit, worktreeDir }) =>
      verify({ task: { id: task.id, ticket, file: task.file }, issues, branch, commit, worktreeDir, deps: verifierDeps }),
    openPr: ({ issues, branch, commit, attempt }) =>
      openOrReusePr({
        task: { id: task.id, job_id: task.job_id, ticket, file: task.file },
        issues,
        branch,
        commit,
        attempt,
        deps: createOpenPrDeps({ config, pool, task, ticket, github, log })
      }),
    sleep: (ms) => sleepUnlessAborted(ms, stopSignal),
    shouldStop,
    isFenced,
    checkpoints: createTaskCheckpoints({ pool: /** @type {import("pg").Pool} */ (pool), taskId: task.id, ticket }),
    log
  };
}
