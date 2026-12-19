// @ts-check
import os from "node:os";
import pg from "pg";

/**
 * Task list access (docs/ARCHITECTURE.md section 5). Each exported query function runs exactly
 * one SQL statement, and every time comes from the database's now(), never the worker's clock.
 * pg returns bigint and numeric columns as strings, so ids and tickets are strings here.
 */

/**
 * @typedef {Object} Queryable
 * @property {(text: string, values?: any[]) => Promise<{ rows: any[], rowCount: number | null }>} query
 */

/**
 * @typedef {Object} TaskRow
 * @property {string} id
 * @property {string} job_id
 * @property {string} type
 * @property {string} file
 * @property {"queued"|"running"|"done"|"skipped"|"needs_human"} status
 * @property {"fixing"|"pushed"|"verifying"|"pr_open"|null} step
 * @property {string|null} owner
 * @property {string|null} ticket
 * @property {Date|null} alive_until
 * @property {number} claims
 * @property {string|null} branch
 * @property {string|null} commit
 * @property {string|null} pr_url
 * @property {number} attempts
 * @property {number} tokens
 * @property {string} cost_usd
 * @property {string|null} reason
 * @property {string|null} error
 * @property {Date} updated_at
 */

/**
 * @typedef {Object} JobRow
 * @property {string} id
 * @property {string} repo
 * @property {Date} window_start
 * @property {Date} window_end
 * @property {string} budget_usd
 * @property {Record<string, any>} answers
 * @property {"pending"|"running"|"stopped"|"finished"} status
 * @property {string|null} stop_reason
 * @property {Date} created_at
 */

/**
 * @typedef {Object} IssueInput
 * @property {string} issueKey
 * @property {string} rule
 * @property {string} ruleName
 * @property {string} message
 * @property {string} [file] Defaults to the task's file.
 * @property {number} line
 */

/**
 * @typedef {Object} TaskInput
 * @property {string} file
 * @property {IssueInput[]} issues Issues the task will fix.
 * @property {IssueInput[]} [deferredIssues] Issues past the per-task limit, stored with no task.
 */

/**
 * @typedef {Object} InsertCounts
 * @property {{ inserted: number, known: number }} tasks
 * @property {{ inserted: number, known: number }} issues
 */

export const JOB_STATUSES = Object.freeze(["pending", "running", "stopped", "finished"]);

/** Task columns a worker may change through fencedUpdate. Ownership and lease columns are not here. */
export const UPDATABLE_TASK_COLUMNS = Object.freeze([
  "status",
  "step",
  "branch",
  "commit",
  "pr_url",
  "attempts",
  "tokens",
  "cost_usd",
  "reason",
  "error"
]);

/**
 * @param {string} connectionString
 * @param {import("pg").PoolConfig} [options]
 * @returns {import("pg").Pool}
 */
export function createPool(connectionString, options = {}) {
  return new pg.Pool({ connectionString, ...options });
}

/**
 * Claims the next queued task of a running job, or a task whose lease has expired.
 * The returned row keeps the step from before the claim: see isTakeover.
 * @param {Queryable} pool
 * @param {{ jobId: string|number, workerId: string, leaseSeconds: number }} args
 * @returns {Promise<TaskRow|null>}
 */
export async function claimTask(pool, { jobId, workerId, leaseSeconds }) {
  const { rows } = await pool.query(
    `UPDATE tasks t
     SET owner = $2, ticket = nextval('ticket_seq'), claims = claims + 1,
         alive_until = now() + make_interval(secs => $3::double precision),
         status = 'running', updated_at = now()
     WHERE t.id = (
       SELECT tk.id FROM tasks tk JOIN jobs j ON j.id = tk.job_id
       WHERE tk.job_id = $1 AND j.status = 'running'
         AND (tk.status = 'queued' OR (tk.status = 'running' AND tk.alive_until < now()))
       ORDER BY tk.id
       FOR UPDATE OF tk SKIP LOCKED
       LIMIT 1)
     RETURNING *`,
    [jobId, workerId, leaseSeconds]
  );
  return rows[0] ?? null;
}

/**
 * A claimed task is a takeover when an earlier worker already got past the start of the work.
 * @param {Pick<TaskRow, "step">} task A row returned by claimTask.
 * @returns {boolean}
 */
export function isTakeover(task) {
  return task.step !== null;
}

/**
 * True when a task has been claimed more often than allowed. The caller then runs markCrashLoop.
 * @param {Pick<TaskRow, "claims">} task A row returned by claimTask.
 * @param {number} maxClaims
 * @returns {boolean}
 */
export function exceedsMaxClaims(task, maxClaims) {
  return task.claims > maxClaims;
}

/**
 * Extends the lease of a task the worker still owns and records that the worker is alive.
 * The worker row is refreshed even when the ticket is stale, because the worker itself is up.
 * @param {Queryable} pool
 * @param {{ taskId: string|number, ticket: string|number, workerId: string, leaseSeconds: number, host?: string }} args
 * @returns {Promise<boolean>} False when the ticket no longer matches (the worker is fenced).
 */
export async function heartbeat(pool, { taskId, ticket, workerId, leaseSeconds, host = os.hostname() }) {
  const { rows } = await pool.query(
    `WITH beat AS (
       UPDATE tasks
       SET alive_until = now() + make_interval(secs => $4::double precision), updated_at = now()
       WHERE id = $1 AND ticket = $2
       RETURNING id
     ), seen AS (
       INSERT INTO workers (id, host, last_seen) VALUES ($3, $5, now())
       ON CONFLICT (id) DO UPDATE SET last_seen = now()
     )
     SELECT count(*)::int AS updated FROM beat`,
    [taskId, ticket, workerId, leaseSeconds, host]
  );
  return rows[0].updated === 1;
}

/**
 * Updates a task only while the caller still holds the newest ticket.
 * @param {Queryable} pool
 * @param {{ taskId: string|number, ticket: string|number, fields: Record<string, string|number|null> }} args
 * @returns {Promise<boolean>} False when 0 rows matched (the worker is fenced).
 */
export async function fencedUpdate(pool, { taskId, ticket, fields }) {
  const columns = Object.keys(fields);
  if (columns.length === 0) {
    throw new Error("fencedUpdate needs at least one field");
  }
  const unknown = columns.filter((column) => !UPDATABLE_TASK_COLUMNS.includes(column));
  if (unknown.length > 0) {
    throw new Error(`fencedUpdate cannot change: ${unknown.join(", ")}`);
  }
  if (columns.some((column) => fields[column] === undefined)) {
    throw new Error("fencedUpdate fields must not be undefined; use null to clear a column");
  }
  const assignments = columns.map((column, i) => `"${column}" = $${i + 3}`);
  const { rowCount } = await pool.query(
    `UPDATE tasks SET ${assignments.join(", ")}, updated_at = now() WHERE id = $1 AND ticket = $2`,
    [taskId, ticket, ...columns.map((column) => fields[column])]
  );
  return rowCount === 1;
}

/**
 * Marks issues of a task as verified fixed, only while the caller still holds the newest ticket.
 * @param {Queryable} pool
 * @param {{ taskId: string|number, ticket: string|number, issueKeys: string[] }} args
 * @returns {Promise<boolean>} False when the ticket is stale (the worker is fenced); nothing is written then.
 */
export async function markIssuesVerified(pool, { taskId, ticket, issueKeys }) {
  if (issueKeys.length === 0) return true;
  const { rowCount } = await pool.query(
    `UPDATE task_issues SET verified_fixed = true
     WHERE task_id = $1 AND issue_key = ANY($3::text[])
       AND EXISTS (SELECT 1 FROM tasks WHERE id = $1 AND ticket = $2)`,
    [taskId, ticket, issueKeys]
  );
  return rowCount === issueKeys.length;
}

/**
 * Parks a task that keeps being claimed (a likely crash loop) for a human.
 * @param {Queryable} pool
 * @param {Pick<TaskRow, "id"|"ticket"|"claims">} task A row returned by claimTask.
 * @returns {Promise<boolean>} Same meaning as fencedUpdate.
 */
export function markCrashLoop(pool, task) {
  return fencedUpdate(pool, {
    taskId: task.id,
    ticket: /** @type {string} */ (task.ticket),
    fields: { status: "needs_human", reason: "crash_loop", error: `claimed ${task.claims} times` }
  });
}

/**
 * @param {Queryable} pool
 * @param {{ jobId: string|number, taskId?: string|number|null, worker?: string|null, ticket?: string|number|null, kind: string, detail?: Record<string, any> }} event
 * @returns {Promise<void>}
 */
export async function recordEvent(pool, { jobId, taskId = null, worker = null, ticket = null, kind, detail = {} }) {
  await pool.query(
    `INSERT INTO events (job_id, task_id, worker, ticket, kind, detail)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [jobId, taskId, worker, ticket, kind, JSON.stringify(detail)]
  );
}

/**
 * @param {string} taskFile
 * @param {IssueInput} issue
 */
function toIssueRecord(taskFile, issue) {
  return {
    issue_key: issue.issueKey,
    rule: issue.rule,
    rule_name: issue.ruleName,
    message: issue.message,
    file: issue.file ?? taskFile,
    line: issue.line
  };
}

/**
 * Inserts tasks and their issues. Rows that already exist are left alone, so the call is safe to repeat.
 * Deferred issues are stored with no task. An issue is matched by (job, issue key), a task by (job, file).
 * @param {Queryable} pool
 * @param {string|number} jobId
 * @param {TaskInput[]} tasksWithIssues
 * @returns {Promise<InsertCounts>}
 */
export async function insertTasks(pool, jobId, tasksWithIssues) {
  if (tasksWithIssues.length === 0) {
    return { tasks: { inserted: 0, known: 0 }, issues: { inserted: 0, known: 0 } };
  }
  const payload = tasksWithIssues.map((task, position) => ({
    position,
    file: task.file,
    issues: task.issues.map((issue) => toIssueRecord(task.file, issue)),
    deferred: (task.deferredIssues ?? []).map((issue) => toIssueRecord(task.file, issue))
  }));
  const { rows } = await pool.query(
    `WITH input AS (
       SELECT * FROM jsonb_to_recordset($2::jsonb) AS x(position int, file text, issues jsonb, deferred jsonb)
     ), new_tasks AS (
       INSERT INTO tasks (job_id, file)
       SELECT $1::bigint, file FROM input GROUP BY file ORDER BY min(position)
       ON CONFLICT (job_id, file) DO NOTHING
       RETURNING id, file
     ), all_tasks AS (
       SELECT id, file FROM new_tasks
       UNION ALL
       SELECT id, file FROM tasks WHERE job_id = $1::bigint AND file IN (SELECT file FROM input)
     ), flat AS (
       SELECT t.id AS task_id, false AS deferred, i.*
       FROM input JOIN all_tasks t ON t.file = input.file
       CROSS JOIN LATERAL jsonb_to_recordset(input.issues)
         AS i(issue_key text, rule text, rule_name text, message text, file text, line int)
       UNION ALL
       SELECT NULL::bigint, true, i.*
       FROM input
       CROSS JOIN LATERAL jsonb_to_recordset(input.deferred)
         AS i(issue_key text, rule text, rule_name text, message text, file text, line int)
     ), new_issues AS (
       INSERT INTO task_issues (task_id, job_id, issue_key, rule, rule_name, message, file, line, deferred)
       SELECT task_id, $1::bigint, issue_key, rule, rule_name, message, file, line, deferred FROM flat
       ON CONFLICT (job_id, issue_key) DO NOTHING
       RETURNING 1
     )
     SELECT (SELECT count(DISTINCT file) FROM input)::int AS tasks_total,
            (SELECT count(*) FROM new_tasks)::int AS tasks_inserted,
            (SELECT count(*) FROM flat)::int AS issues_total,
            (SELECT count(*) FROM new_issues)::int AS issues_inserted`,
    [jobId, JSON.stringify(payload)]
  );
  const row = rows[0];
  return {
    tasks: { inserted: row.tasks_inserted, known: row.tasks_total - row.tasks_inserted },
    issues: { inserted: row.issues_inserted, known: row.issues_total - row.issues_inserted }
  };
}

/**
 * @param {Queryable} pool
 * @param {string|number} jobId
 * @returns {Promise<JobRow|null>}
 */
export async function getJob(pool, jobId) {
  const { rows } = await pool.query("SELECT * FROM jobs WHERE id = $1", [jobId]);
  return rows[0] ?? null;
}

/**
 * @param {Queryable} pool
 * @param {string|number} jobId
 * @param {JobRow["status"]} status
 * @param {string|null} [stopReason] Why the job stopped; cleared when omitted.
 * @returns {Promise<boolean>} False when the job does not exist.
 */
export async function setJobStatus(pool, jobId, status, stopReason = null) {
  if (!JOB_STATUSES.includes(status)) {
    throw new Error(`Invalid job status: ${status}`);
  }
  const { rowCount } = await pool.query("UPDATE jobs SET status = $2, stop_reason = $3 WHERE id = $1", [
    jobId,
    status,
    stopReason
  ]);
  return rowCount === 1;
}

/**
 * @param {Queryable} pool
 * @param {string|number} taskId
 * @returns {Promise<TaskRow|null>}
 */
export async function getTask(pool, taskId) {
  const { rows } = await pool.query("SELECT * FROM tasks WHERE id = $1", [taskId]);
  return rows[0] ?? null;
}

/**
 * @typedef {Object} EventRow
 * @property {string} id
 * @property {string} job_id
 * @property {string|null} task_id
 * @property {string|null} worker
 * @property {string|null} ticket
 * @property {string} kind
 * @property {Record<string, any>} detail
 * @property {Date} at
 */

/**
 * The events of one task, oldest first.
 * @param {Queryable} pool
 * @param {string|number} taskId
 * @returns {Promise<EventRow[]>}
 */
export async function listEvents(pool, taskId) {
  const { rows } = await pool.query("SELECT * FROM events WHERE task_id = $1 ORDER BY id", [taskId]);
  return rows;
}

/**
 * @typedef {Object} TaskIssueRow
 * @property {string} issue_key
 * @property {string} rule
 * @property {string} rule_name
 * @property {string} message
 * @property {string} file
 * @property {number} line
 * @property {boolean} deferred
 */

/**
 * The issues a task fixes (deferred ones belong to no task).
 * @param {Queryable} pool
 * @param {string|number} taskId
 * @returns {Promise<TaskIssueRow[]>}
 */
export async function listTaskIssues(pool, taskId) {
  const { rows } = await pool.query(
    `SELECT issue_key, rule, rule_name, message, file, line, deferred
     FROM task_issues WHERE task_id = $1 AND NOT deferred ORDER BY line, issue_key`,
    [taskId]
  );
  return rows;
}

/**
 * What the tasks of a job have cost so far, for the budget check.
 * @param {Queryable} pool
 * @param {string|number} jobId
 * @returns {Promise<number>} US dollars.
 */
export async function jobSpend(pool, jobId) {
  const { rows } = await pool.query("SELECT COALESCE(sum(cost_usd), 0)::float8 AS spent FROM tasks WHERE job_id = $1", [jobId]);
  return rows[0].spent;
}

/**
 * Registers a worker, or refreshes its row after a restart.
 * @param {Queryable} pool
 * @param {{ id: string, host?: string, tirionOk: boolean, vortexOk: boolean }} worker
 * @returns {Promise<void>}
 */
export async function upsertWorker(pool, { id, host = os.hostname(), tirionOk, vortexOk }) {
  await pool.query(
    `INSERT INTO workers (id, host, last_seen, tirion_ok, vortex_ok) VALUES ($1, $2, now(), $3, $4)
     ON CONFLICT (id) DO UPDATE
       SET host = EXCLUDED.host, last_seen = now(), tirion_ok = EXCLUDED.tirion_ok, vortex_ok = EXCLUDED.vortex_ok`,
    [id, host, tirionOk, vortexOk]
  );
}

/**
 * @param {Queryable} pool
 * @param {string|number} jobId
 * @returns {Promise<TaskRow[]>}
 */
export async function listTasks(pool, jobId) {
  const { rows } = await pool.query("SELECT * FROM tasks WHERE job_id = $1 ORDER BY id", [jobId]);
  return rows;
}
