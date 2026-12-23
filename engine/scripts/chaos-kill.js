// @ts-check
import { execFile } from "node:child_process";
import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { loadDatabaseUrl } from "../src/shared/config.js";
import { createPool, listRunningJobs, recordEvent } from "../src/shared/db.js";

/**
 * Chaos kill for the overnight run (deploy/systemd/vigilante-chaos.service). It sends SIGKILL to the
 * whole control group of the worker unit, which is what a power cut does to the worker and
 * everything it started (Tirion, git, the tests), then records the kill:
 *   - one line "chaos kill at <UTC>" in runs/chaos.log
 *   - one 'chaos_kill' event in the events table, so the morning report counts it.
 * The kill comes first: nothing is recorded for a kill that did not happen.
 */

const execFileAsync = promisify(execFile);
export const DEFAULT_UNIT = "vigilante-worker";

/**
 * @typedef {Object} ChaosOptions
 * @property {string} unit systemd unit whose control group is killed.
 * @property {string} runsDir
 * @property {(file: string, args: string[]) => Promise<unknown>} exec Runs a program. Rejects when it exits non-zero.
 * @property {() => Date} now
 * @property {import("../src/shared/db.js").Queryable} [pool] Without a database the kill is only logged to the file.
 * @property {string|null} [jobId] The job the event belongs to. Defaults to the only running job.
 */

/**
 * @param {import("../src/shared/db.js").Queryable} pool
 * @param {string|null|undefined} jobId
 * @returns {Promise<string|null>} The job to record the event for, or null when there is none to pick.
 */
async function jobForEvent(pool, jobId) {
  if (jobId) return jobId;
  const running = await listRunningJobs(pool);
  return running.length === 1 ? running[0].id : null;
}

/**
 * @param {ChaosOptions} options
 * @returns {Promise<{ line: string, eventRecorded: boolean }>}
 * @throws {Error} The kill failed; nothing was recorded.
 */
export async function chaosKill({ unit, runsDir, exec, now, pool, jobId }) {
  await exec("systemctl", ["kill", "-s", "KILL", unit]);
  const line = `chaos kill at ${now().toISOString()}`;
  await mkdir(runsDir, { recursive: true });
  await appendFile(path.join(runsDir, "chaos.log"), `${line}\n`);
  const job = pool ? await jobForEvent(pool, jobId) : null;
  if (!pool || !job) return { line, eventRecorded: false };
  await recordEvent(pool, { jobId: job, worker: "chaos", kind: "chaos_kill", detail: { unit, at: now().toISOString() } });
  return { line, eventRecorded: true };
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ stdout?: Pick<NodeJS.WritableStream, "write">, stderr?: Pick<NodeJS.WritableStream, "write">, exec?: ChaosOptions["exec"] }} [io]
 * @returns {Promise<number>} The process exit code.
 */
export async function main(env = process.env, { stdout = process.stdout, stderr = process.stderr, exec = execFileAsync } = {}) {
  const pool = env.DATABASE_URL ? createPool(loadDatabaseUrl(env)) : undefined;
  try {
    const result = await chaosKill({
      unit: env.CHAOS_TARGET_UNIT || DEFAULT_UNIT,
      runsDir: env.RUNS_DIR || "runs",
      exec,
      now: () => new Date(),
      pool,
      jobId: env.JOB_ID || null
    });
    stdout.write(`${result.line}\n`);
    if (!result.eventRecorded) stderr.write("chaos-kill: no event recorded (no DATABASE_URL, or no single running job; set JOB_ID)\n");
    return 0;
  } catch (error) {
    stderr.write(`chaos-kill: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  } finally {
    await pool?.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}
