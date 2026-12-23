// @ts-check
import path from "node:path";
import { pathToFileURL } from "node:url";
import { defineHarness } from "@future-agi/omega-sdk";
import { defineSchedulerAgent } from "../agents/schedulerAgent.js";
import { sandboxFor } from "../sandbox/workspaceOnlyProvider.js";
import { OUTAGE_SECONDS_DEFAULT, loadConfig } from "../shared/config.js";
import { runReporterAgent } from "../agents/reporterAgent.js";
import {
  claimPlanRun,
  claimReportRun,
  createPool,
  databaseNow,
  getControlBeat,
  jobSpend,
  listJobsNeedingReport,
  listRunningJobs,
  recordEvent,
  recordOutage,
  releasePlanRun,
  releaseReportRun,
  setControlBeat,
  stopJob
} from "../shared/db.js";
import { createLogger } from "../shared/logger.js";
import { createGithub } from "../shared/github.js";
import { redact } from "../shared/redact.js";
import { createSonarClient } from "../shared/sonar.js";
import { sleepUnlessAborted } from "../shared/time.js";
import { plan } from "./planner.js";
import { createTirionSummarizer } from "./reportSummary.js";
import { loadRules } from "./rules.js";

/**
 * The control process (docs/ARCHITECTURE.md sections 3, 4 and 6). For every running job it
 *  - runs the Planner when the job starts and then once per hour inside the window,
 *  - stops the job at the end of its window ('window_end') and when the budget is spent ('budget'),
 *  - records an 'outage' event for every running job when the machine was away for longer than OUTAGE_SECONDS,
 *  - logs a heartbeat line every 5 minutes.
 * Everything it needs to carry on after a restart is in PostgreSQL: the job row, and one plan_runs
 * row per job and hour, which is also what keeps a double wake-up from planning twice.
 */

export const TICK_MS = 30_000;
export const HEARTBEAT_MS = 5 * 60_000;
const HOUR_MS = 3_600_000;

/**
 * @typedef {{ info: (msg: string, fields?: Record<string, any>) => void, warn: (msg: string, fields?: Record<string, any>) => void, error: (msg: string, fields?: Record<string, any>) => void }} Log
 */

/**
 * @typedef {Object} SchedulerDeps What one pass needs. Tests replace the members they care about.
 * @property {import("../shared/db.js").Queryable} db
 * @property {() => Promise<Date>} now The database's clock unless a test says otherwise.
 * @property {(job: import("../shared/db.js").JobRow) => Promise<import("./planner.js").PlanCounts>} planJob
 * @property {(job: import("../shared/db.js").JobRow) => Promise<unknown>} [reportJob] Writes the report of an ended job. Without it no reports are written.
 * @property {number} [outageSeconds] A gap between two passes of more than this many seconds is an outage. Default OUTAGE_SECONDS_DEFAULT.
 * @property {Log} log
 */

/**
 * What a pass did for one job.
 * @typedef {"stopped_window_end"|"stopped_budget"|"waiting"|"planned"|"already_planned"|"plan_failed"|"gone"} TickAction
 */

/**
 * @param {Date} date
 * @returns {Date} The start of its hour (UTC).
 */
export function hourStart(date) {
  return new Date(Math.floor(date.getTime() / HOUR_MS) * HOUR_MS);
}

/**
 * @param {SchedulerDeps} deps
 * @param {import("../shared/db.js").JobRow} job
 * @param {string} reason
 * @param {Record<string, any>} detail
 * @returns {Promise<boolean>} False when someone else had stopped the job already.
 */
async function stopWithReason({ db, log }, job, reason, detail) {
  if (!(await stopJob(db, job.id, reason))) return false;
  await recordEvent(db, { jobId: job.id, worker: "control", kind: "job_stopped", detail: { reason, ...detail } });
  log.info("job_stopped", { jobId: job.id, reason, ...detail });
  return true;
}

/**
 * Runs the Planner for the hour, if nobody did yet. A failed run gives the hour back, so the next
 * pass tries again.
 * @param {SchedulerDeps} deps
 * @param {import("../shared/db.js").JobRow} job
 * @param {Date} hour
 * @returns {Promise<TickAction>}
 */
async function planOncePerHour(deps, job, hour) {
  const { db, log, planJob } = deps;
  if (!(await claimPlanRun(db, { jobId: job.id, hourStart: hour }))) return "already_planned";
  try {
    const counts = await planJob(job);
    log.info("planned", { jobId: job.id, hour: hour.toISOString(), ...counts });
    return "planned";
  } catch (error) {
    await releasePlanRun(db, { jobId: job.id, hourStart: hour });
    log.error("plan failed; will try again", { jobId: job.id, hour: hour.toISOString(), err: error });
    return "plan_failed";
  }
}

/**
 * One pass for one running job.
 * @param {SchedulerDeps} deps
 * @param {import("../shared/db.js").JobRow} job
 * @param {Date} now
 * @returns {Promise<TickAction>}
 */
export async function tickJob(deps, job, now) {
  if (job.window_end.getTime() <= now.getTime()) {
    const stopped = await stopWithReason(deps, job, "window_end", { windowEnd: job.window_end.toISOString() });
    return stopped ? "stopped_window_end" : "gone";
  }
  const spent = await jobSpend(deps.db, job.id);
  if (spent >= Number(job.budget_usd)) {
    const stopped = await stopWithReason(deps, job, "budget", { budgetUsd: job.budget_usd, spentUsd: spent });
    return stopped ? "stopped_budget" : "gone";
  }
  if (job.window_start.getTime() > now.getTime()) return "waiting";
  return planOncePerHour(deps, job, hourStart(now));
}

/**
 * Writes the report of every ended job that has none, once per job: the claim in report_runs is the
 * key, so a second control process or a restart never writes it twice. A failed report gives the
 * claim back, so the next pass tries again.
 * @param {SchedulerDeps} deps
 * @returns {Promise<number>} How many reports were written.
 */
export async function reportEndedJobs(deps) {
  const { db, log, reportJob } = deps;
  if (!reportJob) return 0;
  let written = 0;
  for (const job of await listJobsNeedingReport(db)) {
    if (!(await claimReportRun(db, job.id))) continue;
    try {
      await reportJob(job);
      written += 1;
      await recordEvent(db, { jobId: job.id, worker: "control", kind: "report_written", detail: { status: job.status } });
    } catch (error) {
      await releaseReportRun(db, job.id);
      log.error("report failed; will try again", { jobId: job.id, err: error });
    }
  }
  return written;
}

/**
 * Compares the last beat with this pass. A gap longer than `outageSeconds` means the whole machine was
 * away: one 'outage' event is recorded for each running job, with the database times of the gap. Only
 * then is the beat moved on, so a pass that fails half way records the rest on the next one (an
 * outage is never recorded twice). The window check of the pass that follows still stops a job whose
 * window ended during the outage.
 * @param {SchedulerDeps} deps
 * @param {import("../shared/db.js").JobRow[]} jobs The running jobs.
 * @param {Date} now
 * @returns {Promise<number>} How many outage events this pass wrote.
 */
export async function recordOutages(deps, jobs, now) {
  const { db, log } = deps;
  const previous = await getControlBeat(db);
  let written = 0;
  if (previous && now.getTime() - previous.getTime() > (deps.outageSeconds ?? OUTAGE_SECONDS_DEFAULT) * 1000) {
    const seconds = Math.round((now.getTime() - previous.getTime()) / 1000);
    for (const job of jobs) {
      const added = await recordOutage(db, { jobId: job.id, from: previous, to: now, seconds });
      if (added) written += 1;
      log.warn("outage", { jobId: job.id, from: previous.toISOString(), to: now.toISOString(), seconds });
    }
  }
  await setControlBeat(db, now);
  return written;
}

/**
 * Marks the end of a pass, so a long pass (a slow Planner run, a report) is not taken for an outage
 * by the next one. A failure is logged: the worst case is a missing beat, and the next pass writes it.
 * @param {SchedulerDeps} deps
 * @returns {Promise<void>}
 */
async function beatAtEnd(deps) {
  try {
    await setControlBeat(deps.db, await deps.now());
  } catch (error) {
    deps.log.error("control beat failed", { err: error });
  }
}

/**
 * One pass over every running job, then the reports of ended jobs. A failure for one job is logged
 * and does not stop the others. The pass starts by checking for an outage and ends by writing the beat.
 * @param {SchedulerDeps} deps
 * @returns {Promise<Array<{ jobId: string, action: TickAction|"error" }>>}
 */
export async function runTick(deps) {
  const now = await deps.now();
  const results = [];
  const jobs = await listRunningJobs(deps.db);
  let outageChecked = true;
  try {
    await recordOutages(deps, jobs, now);
  } catch (error) {
    // The beat stays where it was, so the next pass sees the same gap and records it.
    outageChecked = false;
    deps.log.error("outage check failed; will try again", { err: error });
  }
  for (const job of jobs) {
    try {
      results.push({ jobId: job.id, action: await tickJob(deps, job, now) });
    } catch (error) {
      deps.log.error("tick failed for job", { jobId: job.id, err: error });
      results.push({ jobId: job.id, action: /** @type {"error"} */ ("error") });
    }
  }
  try {
    await reportEndedJobs(deps);
  } catch (error) {
    deps.log.error("reporting failed", { err: error });
  }
  if (outageChecked) await beatAtEnd(deps);
  return results;
}

/**
 * @typedef {Object} LoopOptions
 * @property {AbortSignal} stopSignal
 * @property {number} [tickMs]
 * @property {number} [heartbeatMs]
 * @property {() => number} [clock] Milliseconds, for the heartbeat timer only.
 * @property {(ms: number) => Promise<void>} [sleep]
 */

/**
 * Runs passes until the signal aborts, and logs a heartbeat line every `heartbeatMs`.
 * @param {SchedulerDeps} deps
 * @param {LoopOptions} options
 * @returns {Promise<string>} Why the loop ended.
 */
export async function runSchedulerLoop(deps, { stopSignal, tickMs = TICK_MS, heartbeatMs = HEARTBEAT_MS, clock = Date.now, sleep }) {
  const wait = sleep ?? ((/** @type {number} */ ms) => sleepUnlessAborted(ms, stopSignal));
  let lastBeat = -Infinity;
  while (!stopSignal.aborted) {
    const results = await runTick(deps);
    if (clock() - lastBeat >= heartbeatMs) {
      lastBeat = clock();
      deps.log.info("heartbeat", { runningJobs: results.length, actions: results.map((r) => `${r.jobId}:${r.action}`) });
    }
    await wait(tickMs);
  }
  return "sigterm";
}

/**
 * @typedef {Object} MainOptions
 * @property {Pick<NodeJS.WritableStream, "write">} [stdout] Receives the JSON log lines.
 * @property {Pick<NodeJS.WritableStream, "write">} [stderr]
 * @property {typeof fetch} [fetch] Replaces the real network, for tests.
 * @property {AbortSignal} [stopSignal] Stops the loop, as SIGTERM does.
 * @property {number} [tickMs]
 * @property {number} [heartbeatMs]
 * @property {() => Date} [now]
 * @property {NodeJS.Process} [signals] Where SIGTERM and SIGINT arrive.
 */

/**
 * @param {unknown} error
 * @returns {string}
 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * @param {import("../shared/config.js").Config} config
 * @param {import("pg").Pool} pool
 * @param {typeof fetch|undefined} fetchImpl
 * @returns {Promise<SchedulerDeps["planJob"]>}
 */
async function plannerFor(config, pool, fetchImpl) {
  const rules = await loadRules();
  const sonar = createSonarClient({ ...config.sonar, fetch: fetchImpl });
  return async (job) => {
    const { counts } = await plan({
      db: pool,
      sonar,
      job,
      rules,
      repoDir: path.resolve(config.targetRepoDir),
      projectKey: config.sonar.targetProjectKey,
      maxIssuesPerTask: config.maxIssuesPerTask,
      workerId: config.workerId
    });
    return counts;
  };
}

/**
 * `npm run control`: runs until SIGTERM or SIGINT.
 * @param {NodeJS.ProcessEnv} [env]
 * @param {MainOptions} [options]
 * @returns {Promise<number>} The process exit code.
 */
export async function main(env = process.env, options = {}) {
  const { stdout = process.stdout, stderr = process.stderr, signals = process } = options;

  /** @type {import("../shared/config.js").Config} */
  let config;
  try {
    config = loadConfig(env, { role: "control" });
  } catch (error) {
    stderr.write(`control: ${messageOf(error)}\n`);
    return 1;
  }

  const secrets = [config.sonar.token, config.github.token, config.databaseUrl];
  const logger = createLogger({ component: "control", workerId: config.workerId, stream: /** @type {any} */ (stdout), secrets });
  const pool = createPool(config.databaseUrl);
  const github = createGithub({ token: config.github.token, env });
  const stop = new AbortController();
  const onSignal = () => stop.abort();
  signals.once("SIGTERM", onSignal);
  signals.once("SIGINT", onSignal);
  options.stopSignal?.addEventListener("abort", onSignal, { once: true });
  try {
    const rootDir = path.resolve(config.harnessDir);
    const harness = await defineHarness({ name: "sharik-layla-control", rootDir, sandbox: sandboxFor(rootDir) }).start();
    try {
      const deps = {
        db: pool,
        now: options.now ? async () => /** @type {() => Date} */ (options.now)() : () => databaseNow(pool),
        outageSeconds: config.outageSeconds,
        planJob: await plannerFor(config, pool, options.fetch),
        reportJob: (/** @type {import("../shared/db.js").JobRow} */ job) =>
          runReporterAgent(harness, {
            db: pool,
            jobId: job.id,
            runsDir: path.resolve(config.runsDir),
            summarize: createTirionSummarizer({ models: config.tirionModels, env }),
            fetchDiff: (prUrl) => github.getPrDiff(job.repo, prUrl),
            secrets
          }),
        log: logger
      };
      logger.info("control_start", { windowTz: config.jobWindowTz });
      const result = await defineSchedulerAgent(harness, {
        run: (signal) => runSchedulerLoop(deps, { stopSignal: signal, tickMs: options.tickMs, heartbeatMs: options.heartbeatMs }),
        stopSignal: stop.signal
      }).start();
      if (result.error || result.record.status !== "stopped") {
        logger.error("control_stop", { status: result.record.status, err: result.error });
        return 1;
      }
      logger.info("control_stop", { reason: result.value });
      return 0;
    } finally {
      await harness.stop();
    }
  } catch (error) {
    stderr.write(`control: ${redact(messageOf(error), secrets)}\n`);
    return 1;
  } finally {
    signals.removeListener("SIGTERM", onSignal);
    signals.removeListener("SIGINT", onSignal);
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}
