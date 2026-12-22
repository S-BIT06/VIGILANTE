// @ts-check
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { loadConfig } from "../shared/config.js";
import { createPool, fencedUpdate, heartbeat } from "../shared/db.js";
import { redact } from "../shared/redact.js";
import { claimTaskById, EXIT_FAILED, EXIT_OK, EXIT_RETRYABLE, EXIT_USAGE } from "./executeOneCli.js";
import { createOpenPrDeps, openOrReusePr } from "./openPr.js";
import { createVerifierDeps, verify } from "./verifier.js";
import { ensureWorktreeAt } from "./worktree.js";

export { EXIT_FAILED, EXIT_OK, EXIT_RETRYABLE, EXIT_USAGE };

export const USAGE = `Usage: npm run verify-one -- --task <id>

Verifies the pushed fix of one task and, when it passes, opens one draft PR on the fork and
marks it ready. It claims the task for this worker first, so run it after execute-one, once
the task's lease has run out. It needs the task's branch and commit to be set.

  --task <id>  Task to verify (required)
  --help       Show this text
`;

/**
 * @typedef {Object} CliOptions
 * @property {NodeJS.ProcessEnv} [env]
 * @property {Pick<NodeJS.WritableStream, "write">} [stdout]
 * @property {Pick<NodeJS.WritableStream, "write">} [stderr]
 * @property {import("../shared/db.js").Queryable & { end?: () => Promise<void> }} [pool] Replaces the real database, for tests.
 * @property {typeof createVerifierDeps} [createVerifier] Replaces the real SonarQube and test wiring, for tests.
 * @property {typeof createOpenPrDeps} [createOpenPr] Replaces the real GitHub wiring, for tests.
 * @property {typeof ensureWorktreeAt} [findWorktree] Replaces the real git worktree lookup, for tests.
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
 * @param {import("../shared/db.js").Queryable} pool
 * @param {string} taskId
 * @returns {Promise<boolean>}
 */
async function taskExists(pool, taskId) {
  const { rows } = await pool.query("SELECT 1 FROM tasks WHERE id = $1", [taskId]);
  return rows.length > 0;
}

/**
 * @param {import("../shared/db.js").Queryable} pool
 * @param {string} taskId
 * @returns {Promise<import("./verifier.js").VerifyIssue[] & import("./openPr.js").OpenPrIssue[]>}
 */
async function loadIssues(pool, taskId) {
  const { rows } = await pool.query(
    `SELECT issue_key, rule, rule_name, message, file, line, deferred
     FROM task_issues WHERE task_id = $1 AND NOT deferred ORDER BY line, issue_key`,
    [taskId]
  );
  return rows;
}

/**
 * @param {import("./verifier.js").VerifyResult} result
 * @returns {number}
 */
function exitCodeFor(result) {
  if (result.result === "retryable") return EXIT_RETRYABLE;
  return result.result === "pass" ? EXIT_OK : EXIT_FAILED;
}

/**
 * Verifies one pushed fix and prints the result as one JSON line.
 * @param {string[]} argv Arguments after the script name.
 * @param {CliOptions} [options]
 * @returns {Promise<number>} The process exit code.
 */
export async function main(argv, options = {}) {
  const { env = process.env, stdout = process.stdout, stderr = process.stderr } = options;
  // Config first: a missing variable fails the same way whatever the arguments are.
  /** @type {import("../shared/config.js").Config} */
  let config;
  try {
    config = loadConfig(env, { role: "worker" });
  } catch (error) {
    stderr.write(`verify-one: ${error instanceof Error ? error.message : String(error)}\n`);
    return EXIT_FAILED;
  }
  /** @type {ReturnType<typeof parseCliArgs>} */
  let args;
  try {
    args = parseCliArgs(argv);
  } catch (error) {
    stderr.write(`verify-one: ${error instanceof Error ? error.message : String(error)}\n\n${USAGE}`);
    return EXIT_USAGE;
  }
  if (args.help) {
    stdout.write(USAGE);
    return EXIT_OK;
  }
  if (!args.taskId || !/^[1-9]\d*$/.test(args.taskId)) {
    stderr.write(`verify-one: --task must be a positive integer\n\n${USAGE}`);
    return EXIT_USAGE;
  }
  const secrets = [config.sonar.token, config.github.token, config.databaseUrl];
  const pool = options.pool ?? createPool(config.databaseUrl);
  try {
    return await runOnce({ config, pool, taskId: args.taskId, options: { ...options, env, stdout, stderr } });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    stderr.write(`verify-one: ${redact(message, secrets)}\n`);
    return EXIT_FAILED;
  } finally {
    await pool.end?.();
  }
}

/**
 * @param {{ config: import("../shared/config.js").Config, pool: import("../shared/db.js").Queryable, taskId: string, options: CliOptions & { env: NodeJS.ProcessEnv, stdout: Pick<NodeJS.WritableStream, "write">, stderr: Pick<NodeJS.WritableStream, "write"> } }} args
 * @returns {Promise<number>}
 */
async function runOnce({ config, pool, taskId, options }) {
  const { env, stdout, stderr } = options;
  if (!(await taskExists(pool, taskId))) {
    stderr.write(`verify-one: task ${taskId} not found\n`);
    return EXIT_FAILED;
  }
  const task = await claimTaskById(pool, { taskId, workerId: config.workerId, leaseSeconds: config.leaseSeconds });
  if (!task || task.ticket === null) {
    stderr.write(`verify-one: task ${taskId} is not claimable (it is done, parked or held by a live worker)\n`);
    return EXIT_FAILED;
  }
  if (!task.branch || !task.commit) {
    stderr.write(`verify-one: task ${taskId} has no pushed commit; run execute-one first\n`);
    return EXIT_FAILED;
  }
  const ticket = task.ticket;
  const log = /** @type {(message: string, fields?: Record<string, any>) => void} */ (
    (message, fields) => stderr.write(`${JSON.stringify({ msg: message, ...fields })}\n`)
  );
  // A real run waits minutes for SonarQube; keep the lease so no other worker takes the task meanwhile.
  const beat = setInterval(() => {
    heartbeat(pool, { taskId, ticket, workerId: config.workerId, leaseSeconds: config.leaseSeconds }).catch(() => {});
  }, config.heartbeatMs);
  try {
    const result = await verifyAndOpen({ config, pool, task, ticket, log, options });
    stdout.write(`${JSON.stringify(result.output)}\n`);
    return result.exitCode;
  } finally {
    clearInterval(beat);
  }
}

/**
 * @param {{ config: import("../shared/config.js").Config, pool: import("../shared/db.js").Queryable, task: import("../shared/db.js").TaskRow, ticket: string, log: (message: string, fields?: Record<string, any>) => void, options: CliOptions & { env: NodeJS.ProcessEnv } }} args
 * @returns {Promise<{ output: Record<string, any>, exitCode: number }>}
 */
async function verifyAndOpen({ config, pool, task, ticket, log, options }) {
  const branch = /** @type {string} */ (task.branch);
  const commit = /** @type {string} */ (task.commit);
  const { env, createVerifier = createVerifierDeps, createOpenPr = createOpenPrDeps, findWorktree = ensureWorktreeAt } = options;
  const issues = await loadIssues(pool, task.id);
  const worktreeDir = await findWorktree({ repoDir: config.targetRepoDir, branch, commit, token: config.github.token });
  if (!(await fencedUpdate(pool, { taskId: task.id, ticket, fields: { step: "verifying" } }))) {
    return { output: { result: "fail", reason: "fenced" }, exitCode: EXIT_FAILED };
  }

  const verifyTask = { id: task.id, ticket, file: task.file };
  const result = await verify({
    task: verifyTask,
    issues,
    branch,
    commit,
    worktreeDir,
    deps: createVerifier({ config, pool, task, ticket, env, log })
  });
  if (result.result === "fail" && result.reason !== "fenced") {
    await fencedUpdate(pool, { taskId: task.id, ticket, fields: { reason: result.reason, error: result.error } });
  }
  if (result.result !== "pass") return { output: result, exitCode: exitCodeFor(result) };

  const opened = await openOrReusePr({
    task: { id: task.id, job_id: task.job_id, ticket, file: task.file },
    issues,
    branch,
    commit,
    attempt: task.attempts + 1,
    deps: createOpenPr({ config, pool, task, ticket, log })
  });
  if (opened.result === "fenced") return { output: { result: "fail", reason: "fenced" }, exitCode: EXIT_FAILED };
  return { output: { result: "pass", pr: opened.pr, pr_result: opened.result, closed: opened.closed }, exitCode: EXIT_OK };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
