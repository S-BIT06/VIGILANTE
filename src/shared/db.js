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
 * @property {"pending"|"submitted"|"running"|"stopped"|"finished"} status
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

export const JOB_STATUSES = Object.freeze(["pending", "submitted", "running", "stopped", "finished"]);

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
 * Marks the worker as seen now, also while it holds no task (an idle primary must not look dead
 * to its standby).
 * @param {Queryable} pool
 * @param {string} workerId
 * @param {string} [host]
 */
export async function touchWorker(pool, workerId, host = os.hostname()) {
  await pool.query(
    `INSERT INTO workers (id, host, last_seen) VALUES ($1, $2, now())
     ON CONFLICT (id) DO UPDATE SET last_seen = now()`,
    [workerId, host]
  );
}

/**
 * Seconds since the worker was last seen, by the database's clock; null when it never was.
 * @param {Queryable} pool
 * @param {string} workerId
 * @returns {Promise<number|null>}
 */
export async function workerSilentSec(pool, workerId) {
  const { rows } = await pool.query(
    "SELECT extract(epoch FROM now() - last_seen)::float8 AS age FROM workers WHERE id = $1",
    [workerId]
  );
  return rows[0] ? Number(rows[0].age) : null;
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
 * @typedef {Object} NewJob
 * @property {string} repo "owner/name" of the target fork.
 * @property {Date|string} windowStart
 * @property {Date|string} windowEnd
 * @property {number} budgetUsd
 * @property {Record<string, any>} answers What the Planner reads: excludedFiles, excludedRules.
 */

/**
 * Creates a job in the 'submitted' state. Nothing runs until startJob.
 * @param {Queryable} pool
 * @param {NewJob} job
 * @returns {Promise<JobRow>}
 */
export async function createJob(pool, { repo, windowStart, windowEnd, budgetUsd, answers }) {
  const { rows } = await pool.query(
    `INSERT INTO jobs (repo, window_start, window_end, budget_usd, answers, status)
     VALUES ($1, $2, $3, $4, $5::jsonb, 'submitted') RETURNING *`,
    [repo, windowStart, windowEnd, budgetUsd, JSON.stringify(answers)]
  );
  return rows[0];
}

/**
 * Moves a submitted job to 'running'. A job in any other state is left alone.
 * @param {Queryable} pool
 * @param {string|number} jobId
 * @returns {Promise<JobRow|null>} The started job, or null when it was not waiting to start.
 */
export async function startJob(pool, jobId) {
  const { rows } = await pool.query(
    `UPDATE jobs SET status = 'running', stop_reason = NULL
     WHERE id = $1 AND status IN ('submitted', 'pending') RETURNING *`,
    [jobId]
  );
  return rows[0] ?? null;
}

/**
 * Stops a job that has not ended. Stopping twice changes nothing, so the first reason stays.
 * @param {Queryable} pool
 * @param {string|number} jobId
 * @param {string} reason For example "manual", "window_end" or "budget".
 * @returns {Promise<JobRow|null>} The stopped job, or null when it was already stopped or finished.
 */
export async function stopJob(pool, jobId, reason) {
  const { rows } = await pool.query(
    `UPDATE jobs SET status = 'stopped', stop_reason = $2
     WHERE id = $1 AND status IN ('pending', 'submitted', 'running') RETURNING *`,
    [jobId, reason]
  );
  return rows[0] ?? null;
}

/**
 * @param {Queryable} pool
 * @returns {Promise<JobRow[]>} Running jobs, oldest first.
 */
export async function listRunningJobs(pool) {
  const { rows } = await pool.query("SELECT * FROM jobs WHERE status = 'running' ORDER BY id");
  return rows;
}

/**
 * @param {Queryable} pool
 * @returns {Promise<Date>} The database's clock.
 */
export async function databaseNow(pool) {
  const { rows } = await pool.query("SELECT now() AS now");
  return rows[0].now;
}

/**
 * @param {Queryable} pool
 * @returns {Promise<Date|null>} The time of the control process's last pass, or null before the first one.
 */
export async function getControlBeat(pool) {
  const { rows } = await pool.query("SELECT beat_at FROM control_beat WHERE id");
  return rows[0]?.beat_at ?? null;
}

/**
 * Writes the time of the control process's pass into the one-row table.
 * @param {Queryable} pool
 * @param {Date} at The database's time (databaseNow), unless a test says otherwise.
 * @returns {Promise<void>}
 */
export async function setControlBeat(pool, at) {
  await pool.query(
    `INSERT INTO control_beat (id, beat_at) VALUES (true, $1)
     ON CONFLICT (id) DO UPDATE SET beat_at = EXCLUDED.beat_at`,
    [at]
  );
}

/**
 * Records an outage of one job once: the same start is never recorded twice, so a pass that failed
 * half way, or a second control process, repeats nothing.
 * @param {Queryable} pool
 * @param {{ jobId: string|number, from: Date, to: Date, seconds: number }} outage
 * @returns {Promise<boolean>} False when this outage was recorded before.
 */
export async function recordOutage(pool, { jobId, from, to, seconds }) {
  const detail = { from: from.toISOString(), to: to.toISOString(), seconds };
  const { rowCount } = await pool.query(
    `INSERT INTO events (job_id, worker, kind, detail)
     SELECT $1::bigint, 'control', 'outage', $2::jsonb
     WHERE NOT EXISTS (
       SELECT 1 FROM events WHERE job_id = $1::bigint AND kind = 'outage' AND detail->>'from' = $3::text
     )`,
    [jobId, JSON.stringify(detail), detail.from]
  );
  return rowCount === 1;
}

/**
 * Claims the Planner run of one job for one hour. The row is the key: whoever inserts it runs the
 * Planner, and every later caller in the same hour gets false.
 * @param {Queryable} pool
 * @param {{ jobId: string|number, hourStart: Date }} args hourStart is the start of the hour.
 * @returns {Promise<boolean>}
 */
export async function claimPlanRun(pool, { jobId, hourStart }) {
  const { rowCount } = await pool.query(
    "INSERT INTO plan_runs (job_id, hour_start) VALUES ($1, $2) ON CONFLICT (job_id, hour_start) DO NOTHING",
    [jobId, hourStart]
  );
  return rowCount === 1;
}

/**
 * Gives a claimed hour back, after a Planner run that failed, so the next wake-up tries again.
 * @param {Queryable} pool
 * @param {{ jobId: string|number, hourStart: Date }} args
 * @returns {Promise<void>}
 */
export async function releasePlanRun(pool, { jobId, hourStart }) {
  await pool.query("DELETE FROM plan_runs WHERE job_id = $1 AND hour_start = $2", [jobId, hourStart]);
}

/**
 * Claims the report of one job. The row is the key: whoever inserts it writes the report, and
 * every later caller gets false.
 * @param {Queryable} pool
 * @param {string|number} jobId
 * @returns {Promise<boolean>}
 */
export async function claimReportRun(pool, jobId) {
  const { rowCount } = await pool.query("INSERT INTO report_runs (job_id) VALUES ($1) ON CONFLICT (job_id) DO NOTHING", [jobId]);
  return rowCount === 1;
}

/**
 * Gives a claimed report back, after a failed write, so the next wake-up tries again.
 * @param {Queryable} pool
 * @param {string|number} jobId
 * @returns {Promise<void>}
 */
export async function releaseReportRun(pool, jobId) {
  await pool.query("DELETE FROM report_runs WHERE job_id = $1", [jobId]);
}

/**
 * @param {Queryable} pool
 * @returns {Promise<JobRow[]>} Jobs that ended ('stopped' or 'finished', for any reason), have no report yet and
 *   no task whose lease is still alive (a worker finishing its step), oldest first.
 */
export async function listJobsNeedingReport(pool) {
  const { rows } = await pool.query(
    `SELECT j.* FROM jobs j
     WHERE j.status IN ('stopped', 'finished')
       AND NOT EXISTS (SELECT 1 FROM report_runs r WHERE r.job_id = j.id)
       AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.job_id = j.id AND t.status = 'running' AND t.alive_until > now())
     ORDER BY j.id`
  );
  return rows;
}

/**
 * @typedef {Object} JobIssueRow
 * @property {string} issue_key
 * @property {string|null} task_id
 * @property {string} file
 * @property {boolean} deferred
 */

/**
 * Every issue the job already stores, so a re-plan can tell which ones are new.
 * @param {Queryable} pool
 * @param {string|number} jobId
 * @returns {Promise<JobIssueRow[]>}
 */
export async function listJobIssues(pool, jobId) {
  const { rows } = await pool.query("SELECT issue_key, task_id, file, deferred FROM task_issues WHERE job_id = $1", [jobId]);
  return rows;
}

/**
 * @typedef {Object} IssueAppend
 * @property {string} taskId An existing task.
 * @property {IssueInput[]} issues New issues the task will fix.
 * @property {IssueInput[]} [deferredIssues] New issues past the per-task limit, stored with no task.
 */

/**
 * Adds issues to tasks that exist already. A task that is no longer queued or running gets nothing,
 * and an issue the job already holds is left alone, so the call is safe to repeat.
 * @param {Queryable} pool
 * @param {string|number} jobId
 * @param {Array<IssueAppend & { file: string }>} appends
 * @returns {Promise<{ inserted: number }>} Rows written.
 */
export async function appendTaskIssues(pool, jobId, appends) {
  if (appends.length === 0) return { inserted: 0 };
  const payload = appends.map((append) => ({
    task_id: append.taskId,
    issues: append.issues.map((issue) => toIssueRecord(append.file, issue)),
    deferred: (append.deferredIssues ?? []).map((issue) => toIssueRecord(append.file, issue))
  }));
  const { rows } = await pool.query(
    `WITH input AS (
       SELECT * FROM jsonb_to_recordset($2::jsonb) AS x(task_id bigint, issues jsonb, deferred jsonb)
     ), live AS (
       SELECT input.* FROM input JOIN tasks t ON t.id = input.task_id
       WHERE t.job_id = $1::bigint AND t.status IN ('queued', 'running')
     ), flat AS (
       SELECT live.task_id, false AS deferred, i.*
       FROM live CROSS JOIN LATERAL jsonb_to_recordset(live.issues)
         AS i(issue_key text, rule text, rule_name text, message text, file text, line int)
       UNION ALL
       SELECT NULL::bigint, true, i.*
       FROM live CROSS JOIN LATERAL jsonb_to_recordset(live.deferred)
         AS i(issue_key text, rule text, rule_name text, message text, file text, line int)
     ), new_issues AS (
       INSERT INTO task_issues (task_id, job_id, issue_key, rule, rule_name, message, file, line, deferred)
       SELECT task_id, $1::bigint, issue_key, rule, rule_name, message, file, line, deferred FROM flat
       ON CONFLICT (job_id, issue_key) DO NOTHING
       RETURNING 1
     )
     SELECT count(*)::int AS inserted FROM new_issues`,
    [jobId, JSON.stringify(payload)]
  );
  return { inserted: rows[0].inserted };
}

/**
 * @param {Queryable} pool
 * @param {string|number} jobId
 * @returns {Promise<Array<{ status: string, step: string|null, count: number }>>} Tasks grouped by status and step.
 */
export async function taskCounts(pool, jobId) {
  const { rows } = await pool.query(
    `SELECT status, step, count(*)::int AS count FROM tasks WHERE job_id = $1
     GROUP BY status, step ORDER BY status, step NULLS FIRST`,
    [jobId]
  );
  return rows;
}

/**
 * @param {Queryable} pool
 * @param {string|number} jobId
 * @param {number} limit
 * @returns {Promise<EventRow[]>} The newest events of the job, newest first.
 */
export async function recentEvents(pool, jobId, limit) {
  const { rows } = await pool.query("SELECT * FROM events WHERE job_id = $1 ORDER BY id DESC LIMIT $2", [jobId, limit]);
  return rows;
}

/**
 * @param {Queryable} pool
 * @param {string|number} jobId
 * @param {string} kind
 * @returns {Promise<EventRow[]>} Events of one kind, oldest first.
 */
export async function eventsOfKind(pool, jobId, kind) {
  const { rows } = await pool.query("SELECT * FROM events WHERE job_id = $1 AND kind = $2 ORDER BY id", [jobId, kind]);
  return rows;
}

/**
 * @param {Queryable} pool
 * @param {string|number} jobId
 * @returns {Promise<Array<{ id: string, file: string, status: string, pr_url: string }>>} Tasks that have a pull request.
 */
export async function listPullRequests(pool, jobId) {
  const { rows } = await pool.query(
    "SELECT id, file, status, pr_url FROM tasks WHERE job_id = $1 AND pr_url IS NOT NULL ORDER BY id",
    [jobId]
  );
  return rows;
}

/**
 * @typedef {Object} WorkerRow
 * @property {string} id
 * @property {string} host
 * @property {Date} last_seen
 * @property {boolean} tirion_ok
 * @property {boolean} vortex_ok
 * @property {number} age_sec Seconds since last_seen, by the database's clock.
 */

/** A worker counts as online when it was seen this recently (seconds). */
export const WORKER_ONLINE_SEC = 60;

/**
 * @param {Queryable} pool
 * @returns {Promise<WorkerRow[]>} Every worker, most recently seen first.
 */
export async function listWorkers(pool) {
  const { rows } = await pool.query(
    `SELECT id, host, last_seen, tirion_ok, vortex_ok,
            extract(epoch FROM now() - last_seen)::float8 AS age_sec
     FROM workers ORDER BY last_seen DESC, id`
  );
  return rows;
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
