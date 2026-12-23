// @ts-check
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { loadDatabaseUrl } from "../src/shared/config.js";
import { createPool } from "../src/shared/db.js";
import { redact } from "../src/shared/redact.js";

const SIX_HOURS_MS = 6 * 3_600_000;

/**
 * Parses ISO timestamps safely, returning epoch ms or null.
 * @param {string|Date|null|undefined} raw
 * @returns {number|null}
 */
function toEpochMs(raw) {
  if (!raw) return null;
  const ms = raw instanceof Date ? raw.getTime() : Date.parse(String(raw));
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Computes auditable continuous runtime & outcomes from PostgreSQL rows and optional log lines.
 * @param {{
 *   job: { id: string|number, repo: string, status: string, window_start: string|Date, window_end: string|Date, budget_usd: string|number, stop_reason?: string|null, created_at?: string|Date },
 *   tasks?: Array<{ id: string|number, file: string, status: string, step?: string|null, attempts?: number, pr_url?: string|null, cost_usd?: string|number|null, updated_at?: string|Date }>,
 *   events?: Array<{ id?: string|number, kind: string, worker?: string|null, at: string|Date }>,
 *   workers?: Array<{ id: string, host?: string|null, last_seen: string|Date, tirion_ok?: boolean, vortex_ok?: boolean }>,
 *   logLines?: string[]
 * }} input
 */
export function buildProofReport(input) {
  const { job, tasks = [], events = [], workers = [], logLines = [] } = input;
  /** @type {number[]} */
  const timestamps = [];

  for (const raw of [job.created_at, job.window_start]) {
    const ms = toEpochMs(raw);
    if (ms !== null) timestamps.push(ms);
  }
  for (const evt of events) {
    const ms = toEpochMs(evt.at);
    if (ms !== null) timestamps.push(ms);
  }
  for (const task of tasks) {
    const ms = toEpochMs(task.updated_at);
    if (ms !== null) timestamps.push(ms);
  }
  for (const worker of workers) {
    const ms = toEpochMs(worker.last_seen);
    if (ms !== null) timestamps.push(ms);
  }

  let logHeartbeats = 0;
  for (const line of logLines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      const parsed = JSON.parse(trimmed);
      const ms = toEpochMs(parsed.at || parsed.timestamp);
      if (ms !== null) timestamps.push(ms);
      if (String(parsed.msg || parsed.kind || "").includes("heartbeat")) {
        logHeartbeats += 1;
      }
    } catch {
      // Ignore non-JSON log lines safely
    }
  }

  timestamps.sort((a, b) => a - b);
  const firstMs = timestamps[0] ?? null;
  const lastMs = timestamps[timestamps.length - 1] ?? null;
  const elapsedMs = firstMs !== null && lastMs !== null ? Math.max(0, lastMs - firstMs) : 0;

  const taskCounts = {
    total: tasks.length,
    done: tasks.filter((t) => t.status === "done").length,
    skipped: tasks.filter((t) => t.status === "skipped").length,
    needsHuman: tasks.filter((t) => t.status === "needs_human").length,
    running: tasks.filter((t) => t.status === "running").length,
    queued: tasks.filter((t) => t.status === "queued").length
  };

  const prsOpened = tasks
    .filter((t) => Boolean(t.pr_url))
    .map((t) => ({ id: String(t.id), file: t.file, prUrl: String(t.pr_url) }));

  const totalCostUsd = tasks.reduce((acc, t) => acc + (Number(t.cost_usd) || 0), 0);

  return {
    jobId: String(job.id),
    repo: job.repo,
    status: job.status,
    stopReason: job.stop_reason || null,
    budgetUsd: Number(job.budget_usd) || 0,
    totalCostUsd: Number(totalCostUsd.toFixed(4)),
    earliestTimestamp: firstMs !== null ? new Date(firstMs).toISOString() : null,
    latestTimestamp: lastMs !== null ? new Date(lastMs).toISOString() : null,
    elapsedMs,
    elapsedHours: Number((elapsedMs / 3_600_000).toFixed(2)),
    reachedSixHours: elapsedMs >= SIX_HOURS_MS,
    eventCount: events.length,
    logHeartbeatCount: logHeartbeats,
    workerCount: workers.length,
    taskCounts,
    prsOpened
  };
}

/**
 * Formats a proof summary as clean, submission-ready Markdown text.
 * @param {ReturnType<typeof buildProofReport>} summary
 * @returns {string}
 */
export function formatProofMarkdown(summary) {
  const lines = [
    `# Vigilante Engine Run Proof — Job #${summary.jobId}`,
    ``,
    `- **Repository:** ${summary.repo}`,
    `- **Status:** ${summary.status}${summary.stopReason ? ` (${summary.stopReason})` : ""}`,
    `- **First Timestamp:** ${summary.earliestTimestamp ?? "n/a"}`,
    `- **Latest Timestamp:** ${summary.latestTimestamp ?? "n/a"}`,
    `- **Continuous Duration:** ${summary.elapsedHours} hours (${summary.reachedSixHours ? ">= 6h PASSED" : "< 6h"})`,
    `- **PostgreSQL Events Recorded:** ${summary.eventCount}`,
    `- **Log Heartbeats Parsed:** ${summary.logHeartbeatCount}`,
    `- **Total Spend:** $${summary.totalCostUsd} / $${summary.budgetUsd.toFixed(2)}`,
    ``,
    `## Task Summary`,
    `- Total: ${summary.taskCounts.total}`,
    `- Done: ${summary.taskCounts.done}`,
    `- Needs Human: ${summary.taskCounts.needsHuman}`,
    `- Skipped: ${summary.taskCounts.skipped}`,
    ``,
    `## Verified Pull Requests`
  ];

  if (summary.prsOpened.length === 0) {
    lines.push(`- No pull requests recorded for this job.`);
  } else {
    for (const pr of summary.prsOpened) {
      lines.push(`- \`${pr.file}\` → ${pr.prUrl}`);
    }
  }
  lines.push("");
  return lines.join("\n");
}

async function readOptionalLogLines(runsDir, filename) {
  try {
    const raw = await readFile(path.join(runsDir, filename), "utf8");
    return raw.split(/\r?\n/);
  } catch {
    return [];
  }
}

/**
 * CLI entry point: `npm run proof -- <jobId>`
 */
export async function main(argv = process.argv.slice(2), env = process.env) {
  const databaseUrl = loadDatabaseUrl(env);
  const runsDir = path.resolve(env.RUNS_DIR || "runs");
  const requestedJobId = argv[0];

  const pool = createPool(databaseUrl);
  try {
    const jobRes = requestedJobId
      ? await pool.query(`SELECT * FROM jobs WHERE id = $1 LIMIT 1`, [Number(requestedJobId)])
      : await pool.query(`SELECT * FROM jobs ORDER BY id DESC LIMIT 1`);
    const job = jobRes.rows[0];
    if (!job) {
      throw new Error(requestedJobId ? `Job #${requestedJobId} not found.` : "No jobs found in PostgreSQL.");
    }

    const [tasksRes, eventsRes, workersRes, workerLogs, controlLogs] = await Promise.all([
      pool.query(`SELECT id, file, status, step, attempts, pr_url, cost_usd, updated_at FROM tasks WHERE job_id = $1 ORDER BY id ASC`, [job.id]),
      pool.query(`SELECT id, kind, worker, at FROM events WHERE job_id = $1 ORDER BY id ASC`, [job.id]),
      pool.query(`SELECT id, host, last_seen, tirion_ok, vortex_ok FROM workers`),
      readOptionalLogLines(runsDir, "systemd-vigilante-worker.log"),
      readOptionalLogLines(runsDir, "systemd-vigilante-control.log")
    ]);

    const summary = buildProofReport({
      job,
      tasks: tasksRes.rows,
      events: eventsRes.rows,
      workers: workersRes.rows,
      logLines: [...controlLogs, ...workerLogs]
    });

    const md = redact(formatProofMarkdown(summary), [databaseUrl, env.GITHUB_TOKEN || "", env.SONAR_TOKEN || ""]);
    await mkdir(runsDir, { recursive: true });
    const outPath = path.join(runsDir, `proof-job-${summary.jobId}.md`);
    await writeFile(outPath, md, "utf8");
    console.log(md);
    console.log(`Saved proof report: ${outPath}`);
    return summary;
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error("proof export failed:", err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
