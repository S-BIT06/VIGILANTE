// @ts-check
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { loadDatabaseUrl } from "../src/shared/config.js";
import { loadRunSummary } from "../src/worker/checkpoints.js";
import { createPool, getTask, listEvents } from "../src/shared/db.js";
import { waitFor } from "../src/shared/time.js";

/**
 * Small database commands for scripts/pull-the-plug.sh, which is a shell script and has no SQL:
 *   wait-step   --task <id> --step <step>     wait until the task row is at that step
 *   wait-status --task <id> --status <status> wait until the task row has that status
 *   events      --task <id>                   print the task's events, one line each
 *   summary     --task <id>                   print the task row's main columns
 *   checkpoint  --task <id>                   print the task's saved Omega run: run id, last completed nodes, next nodes
 *   wait-owned  --owner <worker> --step <step> wait until a running task of that worker is at that step; print its id
 *   wait-event  --task <id> --kind <kind> --worker <worker>  wait until the worker wrote an event of that kind for the task
 * (scripts/docker-pull-the-plug.sh uses the last two.)
 */

/**
 * @param {import("../src/shared/db.js").Queryable} pool
 * @param {{ owner: string, step: string }} args
 * @returns {Promise<string|null>} The newest running task the worker owns at that step, or null.
 */
export async function findOwnedTask(pool, { owner, step }) {
  const { rows } = await pool.query(
    "SELECT id FROM tasks WHERE owner = $1 AND step = $2 AND status = 'running' ORDER BY updated_at DESC, id DESC LIMIT 1",
    [owner, step]
  );
  return rows[0]?.id ?? null;
}

/**
 * @param {import("../src/shared/db.js").Queryable} pool
 * @param {{ taskId: string, kind: string, worker: string }} args
 * @returns {Promise<boolean>} True when the worker wrote an event of that kind for the task.
 */
export async function hasTaskEvent(pool, { taskId, kind, worker }) {
  const { rowCount } = await pool.query("SELECT 1 FROM events WHERE task_id = $1 AND kind = $2 AND worker = $3 LIMIT 1", [taskId, kind, worker]);
  return rowCount === 1;
}

/**
 * @param {Awaited<ReturnType<typeof loadRunSummary>>} summary
 * @returns {string} One line.
 */
export function formatCheckpoint(summary) {
  if (!summary) return "omega checkpoint: none saved";
  return `omega checkpoint: run ${summary.runId} status=${summary.status} phase=${summary.phase} superstep=${summary.superstep} completed=[${summary.completed.join(", ")}] next=[${summary.next.join(", ")}]`;
}

/**
 * @param {Awaited<ReturnType<typeof listEvents>>} events
 * @returns {string} One line per event.
 */
export function formatEvents(events) {
  return events
    .map((event) => {
      const detail = JSON.stringify(event.detail);
      const shown = detail.length > 140 ? `${detail.slice(0, 137)}...` : detail;
      return `${event.at.toISOString()}  ${(event.worker ?? "-").padEnd(9)} t${String(event.ticket ?? "-").padEnd(3)} ${event.kind.padEnd(13)} ${shown}`;
    })
    .join("\n");
}

/**
 * @param {string[]} argv
 * @param {Pick<NodeJS.WritableStream, "write">} [out]
 * @returns {Promise<number>} Exit code: 0 done, 1 timed out or task missing, 2 usage.
 */
export async function main(argv, out = process.stdout) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      task: { type: "string" },
      step: { type: "string" },
      status: { type: "string" },
      timeout: { type: "string" },
      owner: { type: "string" },
      kind: { type: "string" },
      worker: { type: "string" }
    }
  });
  const [command] = positionals;
  const taskId = values.task;
  const usage = "usage: plug-tools.js wait-step|wait-status|events|summary|checkpoint --task <id> [--step <step>|--status <status>] [--timeout <seconds>]\n"
    + "       plug-tools.js wait-owned --owner <worker> --step <step> [--timeout <seconds>]\n"
    + "       plug-tools.js wait-event --task <id> --kind <kind> --worker <worker> [--timeout <seconds>]\n";
  const ownedOk = command === "wait-owned" && Boolean(values.owner && values.step);
  const eventOk = command === "wait-event" && Boolean(taskId && values.kind && values.worker);
  const taskOk = ["wait-step", "wait-status", "events", "summary", "checkpoint"].includes(command ?? "") && Boolean(taskId);
  if (!ownedOk && !eventOk && !taskOk) {
    out.write(usage);
    return 2;
  }
  const pool = createPool(loadDatabaseUrl());
  const timeoutMs = Number(values.timeout ?? 120) * 1000;
  try {
    if (command === "wait-owned") {
      await waitFor(async () => (await findOwnedTask(pool, { owner: String(values.owner), step: String(values.step) })) !== null, {
        timeoutMs,
        what: `a task of ${values.owner} at step ${values.step}`
      });
      out.write(`${await findOwnedTask(pool, { owner: String(values.owner), step: String(values.step) })}\n`);
      return 0;
    }
    if (!taskId) return 2;
    if (command === "wait-event") {
      await waitFor(() => hasTaskEvent(pool, { taskId, kind: String(values.kind), worker: String(values.worker) }), {
        timeoutMs,
        what: `a ${values.kind} event of ${values.worker} on task ${taskId}`
      });
    } else if (command === "wait-step") {
      await waitFor(async () => (await getTask(pool, taskId))?.step === values.step, { timeoutMs, what: `task ${taskId} at step ${values.step}` });
    } else if (command === "wait-status") {
      await waitFor(async () => (await getTask(pool, taskId))?.status === values.status, { timeoutMs, what: `task ${taskId} with status ${values.status}` });
    } else if (command === "checkpoint") {
      out.write(`${formatCheckpoint(await loadRunSummary(pool, taskId))}\n`);
    } else if (command === "events") {
      out.write(`${formatEvents(await listEvents(pool, taskId))}\n`);
    } else {
      const row = await getTask(pool, taskId);
      if (!row) return 1;
      out.write(`task ${row.id}: status=${row.status} step=${row.step} branch=${row.branch} attempts=${row.attempts} claims=${row.claims} pr=${row.pr_url}\n`);
    }
    return 0;
  } catch (error) {
    out.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
