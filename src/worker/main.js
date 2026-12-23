// @ts-check
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { defineHarness } from "@future-agi/omega-sdk";
import { sandboxFor } from "../sandbox/workspaceOnlyProvider.js";
import { loadConfig } from "../shared/config.js";
import {
  claimTask,
  createPool,
  exceedsMaxClaims,
  getJob,
  heartbeat,
  jobSpend,
  markCrashLoop,
  recordEvent,
  setJobStatus,
  touchWorker,
  upsertWorker,
  workerSilentSec
} from "../shared/db.js";
import { createGithub } from "../shared/github.js";
import { createLogger } from "../shared/logger.js";
import { sleepUnlessAborted } from "../shared/time.js";
import { startHeartbeat } from "./heartbeat.js";
import { listOpenRuns } from "./checkpoints.js";
import { createModelRotation } from "./modelRotation.js";
import { createRunTaskDeps } from "./runTaskDeps.js";
import { runTask } from "./taskWorkflow.js";
import { checkTirionStatus } from "./tirion.js";
import { pruneStaleWorktrees } from "./worktree.js";

/**
 * The worker process (docs/ARCHITECTURE.md sections 5 and 6): claim a task, keep its lease alive,
 * run it, repeat. It runs as an Omega agent process on the harness, so Omega records it in the
 * process table. The tasks row in PostgreSQL is the source of truth. Each task runs as an Omega
 * workflow (taskWorkflow.js) whose checkpoints are in PostgreSQL, so a worker that claims a task
 * resumes its run from the last checkpoint, whichever machine saved it.
 */

/** After SIGTERM the current step may take this long to finish; then the worker exits and the lease expires. */
export const STOP_GRACE_MS = 60_000;
/** An idle worker still writes a log line this often, as proof for the long run's log. */
export const LOG_HEARTBEAT_MS = 5 * 60_000;

/**
 * @typedef {{ info: (msg: string, fields?: Record<string, any>) => void, warn: (msg: string, fields?: Record<string, any>) => void, error: (msg: string, fields?: Record<string, any>) => void }} Log
 */

/**
 * @typedef {Object} LoopDeps What the claim loop needs. Tests replace every member.
 * @property {import("../shared/config.js").Config} config
 * @property {AbortSignal} stopSignal Aborted by SIGTERM.
 * @property {Log} log
 * @property {() => Promise<import("../shared/db.js").JobRow|null>} getJob
 * @property {() => Promise<number>} jobSpend
 * @property {(reason: string) => Promise<unknown>} stopJob
 * @property {() => Promise<import("../shared/db.js").TaskRow|null>} claimTask
 * @property {(task: import("../shared/db.js").TaskRow) => Promise<boolean>} markCrashLoop
 * @property {(kind: string, detail: Record<string, any>, task?: Pick<import("../shared/db.js").TaskRow, "id"|"ticket">) => Promise<void>} recordEvent
 * @property {(task: import("../shared/db.js").TaskRow, control: { shouldStop: () => Promise<boolean> }) => Promise<import("./runTask.js").RunTaskResult>} processTask
 * @property {(ms: number) => Promise<void>} sleep
 * @property {{ taskId: string|null }} activity What the worker is doing, for the log heartbeat.
 * @property {() => Promise<void>} [touch] Marks this worker as seen, also while idle.
 * @property {{ primary: string, afterSec: number, pollMs: number, primarySilentSec: () => Promise<number|null> }} [standby]
 *   Set on a standby worker: it claims nothing while the primary was seen within afterSec.
 */

/**
 * Why the worker must stop taking work, or null to go on. Reaching the budget stops the job.
 * @param {LoopDeps} deps
 * @returns {Promise<string|null>}
 */
export async function jobStopReason(deps) {
  const job = await deps.getJob();
  if (!job) return "job_missing";
  if (job.status === "stopped" || job.status === "finished") return `job_${job.status}`;
  if (Number(job.budget_usd) > (await deps.jobSpend())) return null;
  await deps.stopJob("budget");
  await deps.recordEvent("job_stopped", { reason: "budget", budgetUsd: job.budget_usd });
  return "budget";
}

/**
 * A task claimed more often than allowed is parked, not run: it is probably what keeps killing workers.
 * @param {LoopDeps} deps
 * @param {import("../shared/db.js").TaskRow} task
 * @returns {Promise<void>}
 */
async function parkCrashLoop(deps, task) {
  const parked = await deps.markCrashLoop(task);
  await deps.recordEvent(parked ? "crash_loop" : "fenced", { claims: task.claims }, task);
  deps.log.warn("task parked: crash loop", { task: task.id, claims: task.claims });
}

/**
 * @param {LoopDeps} deps
 * @param {import("../shared/db.js").TaskRow} task
 * @returns {Promise<void>}
 */
async function work(deps, task) {
  deps.activity.taskId = task.id;
  const shouldStop = async () => deps.stopSignal.aborted || (await jobStopReason(deps)) !== null;
  try {
    const result = await deps.processTask(task, { shouldStop });
    deps.log.info("task ended", { task: task.id, ticket: task.ticket, outcome: result.outcome, reason: result.reason });
  } catch (error) {
    deps.log.error("task failed", { task: task.id, ticket: task.ticket, err: error });
    await deps.sleep(deps.config.idleSleepMs);
  } finally {
    deps.activity.taskId = null;
  }
}

/**
 * @param {LoopDeps} deps
 * @param {import("../shared/db.js").TaskRow} task
 * @returns {Promise<void>}
 */
async function handleClaim(deps, task) {
  await deps.recordEvent("claim", { claims: task.claims, step: task.step }, task);
  if (exceedsMaxClaims(task, deps.config.maxClaims)) {
    await parkCrashLoop(deps, task);
    return;
  }
  await work(deps, task);
}

/**
 * Claims and runs tasks until the job ends, the budget is reached, or the worker is told to stop.
 * @param {LoopDeps} deps
 * @returns {Promise<string>} Why the loop ended: "sigterm", "budget", "job_stopped", "job_finished" or "job_missing".
 */
export async function runWorkerLoop(deps) {
  /** True while this standby worker is holding back because its primary is alive. */
  let standing = false;
  while (!deps.stopSignal.aborted) {
    const reason = await jobStopReason(deps);
    if (reason) return reason;
    await deps.touch?.();
    if (deps.standby) {
      const silent = await deps.standby.primarySilentSec();
      const primaryAlive = silent !== null && silent < deps.standby.afterSec;
      if (primaryAlive) {
        if (!standing) {
          standing = true;
          await deps.recordEvent("standby", { primary: deps.standby.primary });
          deps.log.info("standby: the primary worker is alive, not claiming", { primary: deps.standby.primary });
        }
        await deps.sleep(deps.standby.pollMs);
        continue;
      }
      if (standing) {
        standing = false;
        await deps.recordEvent("failover", { primary: deps.standby.primary, silentSec: silent === null ? null : Math.round(silent) });
        deps.log.warn("failover: the primary worker is silent, taking over", { primary: deps.standby.primary, silentSec: silent });
      }
    }
    const task = await deps.claimTask();
    if (task) {
      await handleClaim(deps, task);
    } else {
      await deps.sleep(deps.config.idleSleepMs);
    }
  }
  return "sigterm";
}

/**
 * Writes a log line at a fixed interval, busy or idle.
 * @param {{ log: Log, intervalMs: number, activity: { taskId: string|null } }} options
 * @returns {() => void} Stops the timer.
 */
export function startLogHeartbeat({ log, intervalMs, activity }) {
  const timer = setInterval(() => log.info("heartbeat", { task: activity.taskId, idle: activity.taskId === null }), intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}

/**
 * Start-up work: remove worktrees an earlier process left behind, register the worker with what
 * `tirion vortex status` says, and record `worker_start` with the Omega runs this worker may resume
 * (run id, last completed nodes). A missing or unready Tirion is logged, never a crash: the row
 * says so and the Pre-scan reports it.
 * @param {{ config: import("../shared/config.js").Config, pool: import("../shared/db.js").Queryable, log: Log, prune?: typeof pruneStaleWorktrees, checkTirion?: typeof checkTirionStatus, openRuns?: (jobId: string) => Promise<import("./checkpoints.js").RunSummary[]> }} args
 * @returns {Promise<{ resumable: import("./checkpoints.js").RunSummary[] }>} The saved Omega runs of tasks that are still running.
 */
export async function startWorker({ config, pool, log, prune = pruneStaleWorktrees, checkTirion = checkTirionStatus, openRuns = (jobId) => listOpenRuns(/** @type {any} */ (pool), jobId) }) {
  const pruned = await prune(config.targetRepoDir);
  const status = await checkTirion();
  if (status.detail) log.warn("tirion is not fully ready", { tirionOk: status.tirionOk, vortexOk: status.vortexOk, reason: status.detail });
  await upsertWorker(pool, { id: config.workerId, host: os.hostname(), tirionOk: status.tirionOk, vortexOk: status.vortexOk });
  const resumable = await openRuns(/** @type {string} */ (config.jobId));
  await recordEvent(pool, {
    jobId: /** @type {string} */ (config.jobId),
    worker: config.workerId,
    kind: "worker_start",
    detail: { host: os.hostname(), pid: process.pid, pruned, tirion_ok: status.tirionOk, vortex_ok: status.vortexOk, omega_runs: resumable }
  });
  log.info("worker_start", { jobId: config.jobId, pruned, tirionOk: status.tirionOk, vortexOk: status.vortexOk, omegaRuns: resumable });
  return { resumable };
}

/**
 * Claims a task's lease heartbeat and runs the task state machine under it.
 * @param {{ config: import("../shared/config.js").Config, pool: import("../shared/db.js").Queryable, logger: import("../shared/logger.js").LoggerInstance, github: Parameters<typeof createRunTaskDeps>[0]["github"], stopSignal: AbortSignal }} args
 * @returns {LoopDeps["processTask"]}
 */
function taskProcessor({ config, pool, logger, github, stopSignal }) {
  // One rotation for the whole worker: the model in use is remembered from task to task.
  const models = createModelRotation({ models: config.tirionModels });
  return async (task, { shouldStop }) => {
    const taskLog = logger.child({ task: task.id, ticket: task.ticket });
    const beat = startHeartbeat({
      taskId: task.id,
      ticket: /** @type {string} */ (task.ticket),
      intervalMs: config.heartbeatMs,
      beat: ({ taskId, ticket }) => heartbeat(pool, { taskId, ticket, workerId: config.workerId, leaseSeconds: config.leaseSeconds }),
      onFenced: () => taskLog.warn("heartbeat refused: another worker holds a newer ticket"),
      onError: (error) => taskLog.warn("heartbeat failed", { err: error })
    });
    try {
      const deps = createRunTaskDeps({
        config,
        pool,
        task,
        github,
        stopSignal,
        shouldStop,
        isFenced: beat.isFenced,
        models,
        log: (message, fields) => taskLog.info(message, fields)
      });
      return await runTask(task, deps);
    } finally {
      beat.stop();
    }
  };
}

/**
 * Runs the worker until its loop ends. The caller owns the pool and the stop signal.
 * @param {{ config: import("../shared/config.js").Config, pool: import("../shared/db.js").Queryable, logger: import("../shared/logger.js").LoggerInstance, stopSignal: AbortSignal }} args
 * @returns {Promise<string>} Why the loop ended.
 */
export async function runWorker({ config, pool, logger, stopSignal }) {
  const jobId = /** @type {string} */ (config.jobId);
  await startWorker({ config, pool, log: logger });
  const github = createGithub({ token: config.github.token, owner: config.github.owner, minPrIntervalMs: config.prIntervalMs });
  const activity = { taskId: null };
  const stopLogging = startLogHeartbeat({ log: logger, intervalMs: LOG_HEARTBEAT_MS, activity });
  try {
    return await runWorkerLoop({
      config,
      stopSignal,
      log: logger,
      activity,
      getJob: () => getJob(pool, jobId),
      jobSpend: () => jobSpend(pool, jobId),
      stopJob: (reason) => setJobStatus(pool, jobId, "stopped", reason),
      claimTask: () => claimTask(pool, { jobId, workerId: config.workerId, leaseSeconds: config.leaseSeconds }),
      touch: () => touchWorker(pool, config.workerId),
      ...(config.standbyFor
        ? {
            standby: {
              primary: config.standbyFor,
              afterSec: config.standbyAfterSec,
              pollMs: 10_000,
              primarySilentSec: () => workerSilentSec(pool, /** @type {string} */ (config.standbyFor))
            }
          }
        : {}),
      markCrashLoop: (task) => markCrashLoop(pool, task),
      recordEvent: (kind, detail, task) =>
        recordEvent(pool, { jobId, taskId: task?.id ?? null, ticket: task?.ticket ?? null, worker: config.workerId, kind, detail }),
      processTask: taskProcessor({ config, pool, logger, github, stopSignal }),
      sleep: (ms) => sleepUnlessAborted(ms, stopSignal)
    });
  } finally {
    stopLogging();
  }
}

/**
 * Defines the worker as a governed Omega agent process on a started harness. Nothing runs until
 * `start()` is called on the returned handle.
 * @param {import("@future-agi/omega-sdk").HarnessHandle} harness
 * @param {{ config: import("../shared/config.js").Config, pool: import("../shared/db.js").Queryable, logger: import("../shared/logger.js").LoggerInstance, stopSignal: AbortSignal }} options
 */
export function defineWorkerAgent(harness, { config, pool, logger, stopSignal }) {
  return harness.defineAgentProcess({
    name: "worker",
    duty: "Claim one task at a time from the shared task list, fix it with Tirion, verify the fix against SonarQube, open one pull request, and carry on after a crash or a takeover without repeating finished work.",
    scopes: ["db:tasks:write", "db:events:write", "fs:target-repo:write", "git:push:fork", "github:pr:write", "sonar:read", "process:tirion"],
    main: async (ctx) => {
      const stop = new AbortController();
      const abort = () => stop.abort();
      stopSignal.addEventListener("abort", abort, { once: true });
      ctx.signal.addEventListener("abort", abort, { once: true });
      if (stopSignal.aborted || ctx.signal.aborted) abort();
      try {
        return await runWorker({ config, pool, logger, stopSignal: stop.signal });
      } finally {
        stopSignal.removeEventListener("abort", abort);
      }
    }
  });
}

/**
 * SIGTERM stops claiming and lets the current step finish. A step still running after the grace
 * period is left to the lease: the worker exits and another worker takes the task over.
 * @param {{ stop: AbortController, logger: Log, graceMs?: number, exit?: (code: number) => void, signals?: Pick<NodeJS.Process, "once"> }} args
 * @returns {() => void} Cancels the exit timer.
 */
export function installStopHandler({ stop, logger, graceMs = STOP_GRACE_MS, exit = process.exit, signals = process }) {
  /** @type {NodeJS.Timeout|undefined} */
  let timer;
  const onSignal = () => {
    logger.info("stop requested: finishing the current step", { graceMs });
    stop.abort();
    timer = setTimeout(() => {
      logger.warn("worker_stop", { forced: true, reason: "the current step ran past the grace period; the lease will expire" });
      exit(0);
    }, graceMs);
  };
  signals.once("SIGTERM", onSignal);
  signals.once("SIGINT", onSignal);
  return () => clearTimeout(timer);
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ stderr?: Pick<NodeJS.WritableStream, "write">, stdout?: NodeJS.WritableStream }} [io]
 * @returns {Promise<number>} The process exit code.
 */
export async function main(env = process.env, { stderr = process.stderr, stdout = process.stdout } = {}) {
  /** @type {import("../shared/config.js").Config} */
  let config;
  try {
    config = loadConfig(env, { role: "worker" });
    if (!config.jobId) throw new Error("Missing required configuration: JOB_ID");
  } catch (error) {
    stderr.write(`worker: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
  const logger = createLogger({
    component: "worker",
    workerId: config.workerId,
    stream: stdout,
    secrets: [config.sonar.token, config.github.token, config.databaseUrl]
  });
  const pool = createPool(config.databaseUrl);
  const stop = new AbortController();
  const cancelExit = installStopHandler({ stop, logger });
  const harnessDir = path.resolve(config.harnessDir);
  const harness = await defineHarness({ name: `sharik-layla-${config.workerId}`, rootDir: harnessDir, sandbox: sandboxFor(harnessDir) }).start();
  try {
    const result = await defineWorkerAgent(harness, { config, pool, logger, stopSignal: stop.signal }).start();
    if (result.error || result.record.status !== "stopped") {
      logger.error("worker_stop", { status: result.record.status, err: result.error });
      return 1;
    }
    logger.info("worker_stop", { reason: result.value, forced: false });
    return 0;
  } finally {
    cancelExit();
    await harness.stop();
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}
