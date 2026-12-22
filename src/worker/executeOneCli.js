// @ts-check
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { loadConfig } from "../shared/config.js";
import { createPool, heartbeat } from "../shared/db.js";
import { redact } from "../shared/redact.js";
import { createExecutorDeps, execute } from "./executor.js";

export const USAGE = `Usage: npm run execute-one -- --task <id>

Runs the Executor once for one task: worktree, Tirion, diff guard, commit, push.
It claims the task for this worker first, so it needs a queued task (or one whose lease ran out).
The Verifier is not run; a pushed fix stays at step "pushed".

  --task <id>  Task to run (required)
  --help       Show this text
`;

export const EXIT_OK = 0;
export const EXIT_FAILED = 1;
export const EXIT_USAGE = 2;
export const EXIT_RETRYABLE = 3;

/**
 * @typedef {Object} CliOptions
 * @property {NodeJS.ProcessEnv} [env]
 * @property {Pick<NodeJS.WritableStream, "write">} [stdout]
 * @property {Pick<NodeJS.WritableStream, "write">} [stderr]
 * @property {import("../shared/db.js").Queryable & { end?: () => Promise<void> }} [pool] Replaces the real database, for tests.
 * @property {typeof createExecutorDeps} [createDeps] Replaces the real git and Tirion wiring, for tests.
 */

/**
 * @param {string[]} argv
 * @returns {{ taskId?: string, help: boolean }}
 */
function parseCliArgs(argv) {
  const { values } = parseArgs({
    args: argv,
    options: { task: { type: "string" }, help: { type: "boolean", default: false } },
    allowPositionals: false
  });
  return { taskId: values.task, help: values.help ?? false };
}

/**
 * Claims one named task, whatever its place in the queue. Same rules as claimTask: it must be
 * queued, or running with an expired lease. The new ticket comes from the shared sequence.
 * @param {import("../shared/db.js").Queryable} pool
 * @param {{ taskId: string, workerId: string, leaseSeconds: number }} args
 * @returns {Promise<import("../shared/db.js").TaskRow|null>}
 */
export async function claimTaskById(pool, { taskId, workerId, leaseSeconds }) {
  const { rows } = await pool.query(
    `UPDATE tasks
     SET owner = $2, ticket = nextval('ticket_seq'), claims = claims + 1,
         alive_until = now() + make_interval(secs => $3::double precision),
         status = 'running', updated_at = now()
     WHERE id = $1 AND (status = 'queued' OR (status = 'running' AND alive_until < now()))
     RETURNING *`,
    [taskId, workerId, leaseSeconds]
  );
  return rows[0] ?? null;
}

/**
 * @param {import("../shared/db.js").Queryable} pool
 * @param {string} taskId
 * @returns {Promise<import("./prompt.js").PromptIssue[]>}
 */
async function loadIssues(pool, taskId) {
  const { rows } = await pool.query(
    "SELECT rule, rule_name, message, line FROM task_issues WHERE task_id = $1 AND NOT deferred ORDER BY line, issue_key",
    [taskId]
  );
  return rows;
}

/**
 * @param {import("../shared/db.js").Queryable} pool
 * @param {string} taskId
 * @returns {Promise<boolean>}
 */
async function taskExists(pool, taskId) {
  const { rows } = await pool.query("SELECT 1 FROM tasks WHERE id = $1", [taskId]);
  return rows.length > 0;
}

/**
 * @param {import("./executor.js").ExecuteResult} result
 * @returns {number}
 */
function exitCodeFor(result) {
  if (result.result === "retryable") return EXIT_RETRYABLE;
  return result.result === "failed" ? EXIT_FAILED : EXIT_OK;
}

/**
 * Runs the Executor for one task and prints the result as one JSON line.
 * @param {string[]} argv Arguments after the script name.
 * @param {CliOptions} [options]
 * @returns {Promise<number>} The process exit code.
 */
export async function main(argv, options = {}) {
  const { env = process.env, stdout = process.stdout, stderr = process.stderr, createDeps = createExecutorDeps } = options;
  // Config first: a missing variable fails the same way whatever the arguments are.
  /** @type {import("../shared/config.js").Config} */
  let config;
  try {
    config = loadConfig(env, { role: "worker" });
  } catch (error) {
    stderr.write(`execute-one: ${error instanceof Error ? error.message : String(error)}\n`);
    return EXIT_FAILED;
  }
  /** @type {ReturnType<typeof parseCliArgs>} */
  let args;
  try {
    args = parseCliArgs(argv);
  } catch (error) {
    stderr.write(`execute-one: ${error instanceof Error ? error.message : String(error)}\n\n${USAGE}`);
    return EXIT_USAGE;
  }
  if (args.help) {
    stdout.write(USAGE);
    return EXIT_OK;
  }
  if (!args.taskId || !/^[1-9]\d*$/.test(args.taskId)) {
    stderr.write(`execute-one: --task must be a positive integer\n\n${USAGE}`);
    return EXIT_USAGE;
  }
  const secrets = [config.sonar.token, config.github.token, config.databaseUrl];
  const pool = options.pool ?? createPool(config.databaseUrl);
  try {
    return await runOnce({ config, pool, taskId: args.taskId, createDeps, stdout, stderr, env });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    stderr.write(`execute-one: ${redact(message, secrets)}\n`);
    return EXIT_FAILED;
  } finally {
    await pool.end?.();
  }
}

/**
 * @param {{ config: import("../shared/config.js").Config, pool: import("../shared/db.js").Queryable, taskId: string, createDeps: typeof createExecutorDeps, stdout: Pick<NodeJS.WritableStream, "write">, stderr: Pick<NodeJS.WritableStream, "write">, env: NodeJS.ProcessEnv }} args
 * @returns {Promise<number>}
 */
async function runOnce({ config, pool, taskId, createDeps, stdout, stderr, env }) {
  if (!(await taskExists(pool, taskId))) {
    stderr.write(`execute-one: task ${taskId} not found\n`);
    return EXIT_FAILED;
  }
  const task = await claimTaskById(pool, { taskId, workerId: config.workerId, leaseSeconds: config.leaseSeconds });
  if (!task || task.ticket === null) {
    stderr.write(`execute-one: task ${taskId} is not claimable (it is done, parked or held by a live worker)\n`);
    return EXIT_FAILED;
  }
  const ticket = task.ticket;
  const issues = await loadIssues(pool, taskId);
  const deps = createDeps({ config, pool, env, log: (message, fields) => stderr.write(`${JSON.stringify({ msg: message, ...fields })}\n`) });
  // A real run takes minutes; keep the lease so no other worker takes the task meanwhile.
  const beat = setInterval(() => {
    heartbeat(pool, { taskId, ticket, workerId: config.workerId, leaseSeconds: config.leaseSeconds }).catch(() => {});
  }, config.heartbeatMs);
  try {
    const result = await execute({
      task,
      issues,
      ticket,
      attempt: task.attempts + 1,
      previousError: task.attempts > 0 ? (task.error ?? undefined) : undefined,
      deps
    });
    stdout.write(`${JSON.stringify(result)}\n`);
    return exitCodeFor(result);
  } finally {
    clearInterval(beat);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
