// @ts-check
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { loadDatabaseUrl } from "../shared/config.js";
import {
  WORKER_ONLINE_SEC,
  createPool,
  databaseNow,
  eventsOfKind,
  getJob,
  jobSpend,
  listPullRequests,
  listWorkers,
  recentEvents,
  recordEvent,
  startJob,
  stopJob,
  taskCounts
} from "../shared/db.js";
import { createLogger } from "../shared/logger.js";
import { redact } from "../shared/redact.js";
import { formatDuration, parseOutages, totalDowntimeSeconds } from "./outages.js";

/**
 * The commands that drive one job (docs/ARCHITECTURE.md section 4):
 * `npm run start -- <job>`, `npm run stop -- <job> [--reason ...]` and `npm run status -- <job>`.
 */

export const USAGE = `Usage:
  npm run start -- <job>                    Start a submitted job (status running)
  npm run stop -- <job> [--reason <text>]   Stop a job (default reason: manual)
  npm run status -- <job>                   Tasks, workers, last events, pull requests, quota pauses, outages
`;

export const EXIT_OK = 0;
export const EXIT_FAILED = 1;
export const EXIT_USAGE = 2;

export const DEFAULT_STOP_REASON = "manual";
export const STATUS_EVENT_LIMIT = 10;
const COMMANDS = ["start", "stop", "status"];

/**
 * @typedef {Object} CliOptions
 * @property {NodeJS.ProcessEnv} [env]
 * @property {Pick<NodeJS.WritableStream, "write">} [stdout]
 * @property {Pick<NodeJS.WritableStream, "write">} [stderr]
 * @property {() => Date} [now] Replaces the database clock, for tests.
 * @property {() => Promise<void>} [beforeUpdate] Awaited between the status check and the conditional update of `start`, so a test can make another process win the race.
 */

/**
 * @typedef {Object} Context
 * @property {import("pg").Pool} pool
 * @property {string} jobId
 * @property {Pick<NodeJS.WritableStream, "write">} stdout
 * @property {Pick<NodeJS.WritableStream, "write">} stderr
 * @property {import("../shared/logger.js").LoggerInstance} logger
 * @property {() => Promise<Date>} now
 * @property {() => Promise<void>} beforeUpdate
 * @property {string|undefined} reason
 */

/**
 * @param {unknown} error
 * @returns {string}
 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * @param {string[]} argv
 * @returns {{ command: string, jobId: string, reason: string|undefined }}
 * @throws {Error} With a message fit for the user.
 */
export function parseJobArgs(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    options: { reason: { type: "string" } },
    allowPositionals: true
  });
  const [command, jobId, ...extra] = positionals;
  if (!COMMANDS.includes(command ?? "")) throw new Error(`unknown command "${command ?? ""}"`);
  if (!jobId || extra.length > 0 || !/^[1-9]\d*$/.test(jobId)) throw new Error("expected one job id (a positive integer)");
  if (values.reason !== undefined && command !== "stop") throw new Error("--reason applies to stop only");
  if (values.reason !== undefined && values.reason.trim() === "") throw new Error("--reason must not be empty");
  return { command, jobId, reason: values.reason?.trim() };
}

/**
 * @param {Date|null|undefined} date
 * @returns {string}
 */
function iso(date) {
  return date ? date.toISOString() : "-";
}

/**
 * @param {Context} context
 * @returns {Promise<number>}
 */
async function runStart({ pool, jobId, stdout, stderr, logger, now, beforeUpdate }) {
  const job = await getJob(pool, jobId);
  if (!job) {
    stderr.write(`start: job ${jobId} not found\n`);
    return EXIT_FAILED;
  }
  if (job.status !== "submitted" && job.status !== "pending") {
    stderr.write(`start: job ${jobId} is ${job.status}; only a submitted job can start\n`);
    return EXIT_FAILED;
  }
  if (job.window_end.getTime() <= (await now()).getTime()) {
    stderr.write(`start: the window of job ${jobId} ended at ${iso(job.window_end)}; submit a new job\n`);
    return EXIT_FAILED;
  }
  await beforeUpdate();
  const started = await startJob(pool, jobId);
  if (!started) {
    stderr.write(`start: job ${jobId} was started or stopped by someone else just now\n`);
    return EXIT_FAILED;
  }
  const detail = { windowStart: iso(started.window_start), windowEnd: iso(started.window_end), budgetUsd: started.budget_usd };
  await recordEvent(pool, { jobId, kind: "job_start", detail });
  logger.info("job_start", { jobId, ...detail });
  stdout.write(`Job ${jobId} is running. The control process plans it inside its window (${detail.windowStart} to ${detail.windowEnd}).\n`);
  return EXIT_OK;
}

/**
 * @param {Context} context
 * @returns {Promise<number>}
 */
async function runStop({ pool, jobId, stdout, stderr, logger, reason }) {
  const why = reason ?? DEFAULT_STOP_REASON;
  const stopped = await stopJob(pool, jobId, why);
  if (!stopped) {
    const job = await getJob(pool, jobId);
    stderr.write(job ? `stop: job ${jobId} is already ${job.status}\n` : `stop: job ${jobId} not found\n`);
    return EXIT_FAILED;
  }
  await recordEvent(pool, { jobId, kind: "job_stopped", detail: { reason: why } });
  logger.info("job_stopped", { jobId, reason: why });
  stdout.write(`Job ${jobId} stopped (${why}). Workers finish their current step.\n`);
  return EXIT_OK;
}

/**
 * @param {Array<{ status: string, step: string|null, count: number }>} counts
 * @returns {string[]}
 */
function formatTaskCounts(counts) {
  if (counts.length === 0) return ["Tasks: none yet"];
  const total = counts.reduce((sum, row) => sum + row.count, 0);
  return [`Tasks: ${total}`, ...counts.map((row) => `  ${row.status}${row.step ? ` / ${row.step}` : ""}: ${row.count}`)];
}

/**
 * @param {import("../shared/db.js").WorkerRow[]} workers
 * @returns {string[]}
 */
function formatWorkers(workers) {
  if (workers.length === 0) return ["Workers: none registered"];
  return [
    "Workers:",
    ...workers.map((worker) => {
      const online = worker.age_sec < WORKER_ONLINE_SEC ? "online" : "offline";
      return `  ${worker.id} (${worker.host}) last seen ${iso(worker.last_seen)}, ${online}, tirion ${worker.tirion_ok ? "ok" : "NOT ok"}, vortex ${worker.vortex_ok ? "ok" : "NOT ok"}`;
    })
  ];
}

/**
 * @param {import("../shared/db.js").EventRow[]} events Newest first.
 * @returns {string[]}
 */
function formatEvents(events) {
  if (events.length === 0) return ["Last events: none"];
  return [
    `Last ${events.length} events:`,
    ...events.map((event) => {
      const task = event.task_id ? ` task ${event.task_id}` : "";
      const worker = event.worker ? ` ${event.worker}` : "";
      return `  ${iso(event.at)} ${event.kind}${task}${worker} ${JSON.stringify(event.detail)}`;
    })
  ];
}

/**
 * @param {import("../shared/db.js").EventRow[]} pauses Oldest first.
 * @returns {string[]}
 */
function formatPauses(pauses) {
  if (pauses.length === 0) return ["Quota pauses: none"];
  const last = pauses[pauses.length - 1];
  const reasons = /** @type {Record<string, number>} */ ({});
  for (const pause of pauses) {
    const reason = String(pause.detail.reason ?? "unknown");
    reasons[reason] = (reasons[reason] ?? 0) + 1;
  }
  const summary = Object.entries(reasons).map(([reason, n]) => `${reason}=${n}`).join(", ");
  return [`Quota pauses: ${pauses.length} (${summary}), last at ${iso(last.at)}, waited ${last.detail.delaySec ?? "?"} s`];
}

/**
 * @param {import("../shared/db.js").EventRow[]} events The 'outage' events of the job.
 * @returns {string[]} One line.
 */
function formatOutages(events) {
  const outages = parseOutages(events);
  if (outages.length === 0) return ["Outages: none"];
  return [`Outages: ${outages.length}, total downtime ${formatDuration(totalDowntimeSeconds(outages))}`];
}

/**
 * @param {Array<{ id: string, file: string, status: string, pr_url: string }>} prs
 * @returns {string[]}
 */
function formatPullRequests(prs) {
  if (prs.length === 0) return ["Pull requests: none"];
  return ["Pull requests:", ...prs.map((pr) => `  task ${pr.id} ${pr.file} (${pr.status}) ${pr.pr_url}`)];
}

/**
 * @param {Context} context
 * @returns {Promise<number>}
 */
async function runStatus({ pool, jobId, stdout, stderr }) {
  const job = await getJob(pool, jobId);
  if (!job) {
    stderr.write(`status: job ${jobId} not found\n`);
    return EXIT_FAILED;
  }
  const [counts, workers, events, pauses, outageEvents, prs, spent] = await Promise.all([
    taskCounts(pool, jobId),
    listWorkers(pool),
    recentEvents(pool, jobId, STATUS_EVENT_LIMIT),
    eventsOfKind(pool, jobId, "pause"),
    eventsOfKind(pool, jobId, "outage"),
    listPullRequests(pool, jobId),
    jobSpend(pool, jobId)
  ]);
  const stop = job.stop_reason ? `, stopped: ${job.stop_reason}` : "";
  const lines = [
    `Job ${job.id} ${job.repo}: ${job.status}${stop}`,
    `Window: ${iso(job.window_start)} to ${iso(job.window_end)}`,
    `Budget: $${job.budget_usd}, spent $${spent.toFixed(4)}`,
    ...formatTaskCounts(counts),
    ...formatWorkers(workers),
    ...formatPauses(pauses),
    ...formatOutages(outageEvents),
    ...formatPullRequests(prs),
    ...formatEvents(events)
  ];
  stdout.write(`${lines.join("\n")}\n`);
  return EXIT_OK;
}

const HANDLERS = { start: runStart, stop: runStop, status: runStatus };

/**
 * @param {string[]} argv Arguments after the script name: the command, then the job id.
 * @param {CliOptions} [options]
 * @returns {Promise<number>} The process exit code.
 */
export async function main(argv, options = {}) {
  const { env = process.env, stdout = process.stdout, stderr = process.stderr } = options;
  const name = argv[0] ?? "job";

  /** @type {string} */
  let databaseUrl;
  try {
    databaseUrl = loadDatabaseUrl(env);
  } catch (error) {
    stderr.write(`${name}: ${messageOf(error)}\n`);
    return EXIT_FAILED;
  }

  /** @type {ReturnType<typeof parseJobArgs>} */
  let parsed;
  try {
    parsed = parseJobArgs(argv);
  } catch (error) {
    stderr.write(`${name}: ${messageOf(error)}\n\n${USAGE}`);
    return EXIT_USAGE;
  }

  const secrets = [databaseUrl];
  const pool = createPool(databaseUrl);
  try {
    const logger = createLogger({ component: "jobcli", stream: /** @type {any} */ (stderr), secrets });
    const now = async () => options.now?.() ?? databaseNow(pool);
    const beforeUpdate = async () => options.beforeUpdate?.();
    return await HANDLERS[/** @type {keyof typeof HANDLERS} */ (parsed.command)]({ pool, stdout, stderr, logger, now, beforeUpdate, ...parsed });
  } catch (error) {
    stderr.write(`${parsed.command}: ${redact(messageOf(error), secrets)}\n`);
    return EXIT_FAILED;
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
