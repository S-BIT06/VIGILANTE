// @ts-check
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { loadDatabaseUrl } from "../src/shared/config.js";
import {
  claimTask,
  createPool,
  exceedsMaxClaims,
  fencedUpdate,
  getJob,
  heartbeat,
  insertTasks,
  isTakeover,
  listTasks,
  markCrashLoop,
  recordEvent,
  setJobStatus
} from "../src/shared/db.js";
import { migrate } from "../src/shared/migrate.js";

/** @returns {string|undefined} */
function findDatabaseUrl() {
  try {
    return loadDatabaseUrl();
  } catch {
    return undefined;
  }
}

const databaseUrl = findDatabaseUrl();
const skip = databaseUrl ? false : "DATABASE_URL is not set: db tests need a real PostgreSQL (CI always sets it)";

const LEASE = 45;

describe("shared/db", { skip }, () => {
  /** @type {import("pg").Pool} */
  let pool;
  /** @type {string[]} */
  const jobIds = [];
  /** @type {string[]} */
  const workerIds = [];

  before(async () => {
    pool = createPool(/** @type {string} */ (databaseUrl));
    await migrate(pool);
  });

  after(async () => {
    if (jobIds.length > 0) {
      await pool.query("DELETE FROM events WHERE job_id = ANY($1::bigint[])", [jobIds]);
      await pool.query("DELETE FROM task_issues WHERE job_id = ANY($1::bigint[])", [jobIds]);
      await pool.query("DELETE FROM tasks WHERE job_id = ANY($1::bigint[])", [jobIds]);
      await pool.query("DELETE FROM jobs WHERE id = ANY($1::bigint[])", [jobIds]);
    }
    if (workerIds.length > 0) {
      await pool.query("DELETE FROM workers WHERE id = ANY($1::text[])", [workerIds]);
    }
    await pool.end();
  });

  /**
   * Each test owns a job row, so tests never see each other's tasks.
   * @param {string} [status]
   * @returns {Promise<string>}
   */
  async function createJob(status = "running") {
    const { rows } = await pool.query(
      `INSERT INTO jobs (repo, window_start, window_end, budget_usd, status)
       VALUES ('owner/repo', now(), now() + interval '8 hours', 10, $1) RETURNING id`,
      [status]
    );
    jobIds.push(rows[0].id);
    return rows[0].id;
  }

  /**
   * @param {string} jobId
   * @param {number} count
   * @returns {Promise<string[]>} Task ids in claim order.
   */
  async function createTasks(jobId, count) {
    const { rows } = await pool.query(
      `INSERT INTO tasks (job_id, file)
       SELECT $1, 'src/file-' || n || '.js' FROM generate_series(1, $2::int) AS n
       RETURNING id`,
      [jobId, count]
    );
    return rows.map((row) => row.id);
  }

  /**
   * @param {string} jobId
   * @returns {string}
   */
  function workerName(jobId) {
    const name = `test-worker-${jobId}-${workerIds.length}`;
    workerIds.push(name);
    return name;
  }

  /** @param {string} taskId */
  async function expireLease(taskId) {
    await pool.query("UPDATE tasks SET alive_until = now() - interval '1 second' WHERE id = $1", [taskId]);
  }

  /** @param {string} taskId */
  async function readTask(taskId) {
    const { rows } = await pool.query("SELECT * FROM tasks WHERE id = $1", [taskId]);
    return rows[0];
  }

  /**
   * @param {string} jobId
   * @param {string} worker
   * @returns {Promise<import("../src/shared/db.js").TaskRow[]>}
   */
  async function claimAll(jobId, worker) {
    /** @type {import("../src/shared/db.js").TaskRow[]} */
    const claimed = [];
    for (;;) {
      const task = await claimTask(pool, { jobId, workerId: worker, leaseSeconds: LEASE });
      if (!task) return claimed;
      claimed.push(task);
    }
  }

  describe("claimTask", () => {
    it("concurrent claims never return the same task", async () => {
      const jobId = await createJob();
      const taskIds = await createTasks(jobId, 20);
      const [a, b] = await Promise.all([claimAll(jobId, workerName(jobId)), claimAll(jobId, workerName(jobId))]);
      const claimedIds = [...a, ...b].map((task) => task.id);
      assert.equal(new Set(claimedIds).size, claimedIds.length, "a task was claimed twice");
      assert.deepEqual([...claimedIds].sort(), [...taskIds].sort());
      const tickets = [...a, ...b].map((task) => task.ticket);
      assert.equal(new Set(tickets).size, tickets.length, "a ticket was handed out twice");
    });

    it("claims the lowest id first and marks the task running with a lease", async () => {
      const jobId = await createJob();
      const [first] = await createTasks(jobId, 3);
      const task = await claimTask(pool, { jobId, workerId: "w-1", leaseSeconds: LEASE });
      assert.ok(task);
      assert.equal(task.id, first);
      assert.equal(task.status, "running");
      assert.equal(task.owner, "w-1");
      assert.equal(task.claims, 1);
      assert.ok(task.ticket);
      assert.ok(task.alive_until);
      const { rows } = await pool.query("SELECT $1::timestamptz > now() AS in_future", [task.alive_until]);
      assert.equal(rows[0].in_future, true);
    });

    it("returns null when nothing is claimable, including tasks with a live lease", async () => {
      const jobId = await createJob();
      assert.equal(await claimTask(pool, { jobId, workerId: "w-1", leaseSeconds: LEASE }), null);
      await createTasks(jobId, 1);
      assert.ok(await claimTask(pool, { jobId, workerId: "w-1", leaseSeconds: LEASE }));
      assert.equal(await claimTask(pool, { jobId, workerId: "w-2", leaseSeconds: LEASE }), null);
    });

    it("lets another worker claim an expired lease with a higher ticket", async () => {
      const jobId = await createJob();
      const [taskId] = await createTasks(jobId, 1);
      const first = await claimTask(pool, { jobId, workerId: "w-1", leaseSeconds: LEASE });
      assert.ok(first);
      await expireLease(taskId);
      const second = await claimTask(pool, { jobId, workerId: "w-2", leaseSeconds: LEASE });
      assert.ok(second);
      assert.equal(second.id, taskId);
      assert.equal(second.owner, "w-2");
      assert.ok(BigInt(second.ticket ?? 0) > BigInt(first.ticket ?? 0));
    });

    it("increments claims on every claim", async () => {
      const jobId = await createJob();
      const [taskId] = await createTasks(jobId, 1);
      for (let expected = 1; expected <= 3; expected += 1) {
        const task = await claimTask(pool, { jobId, workerId: "w-1", leaseSeconds: LEASE });
        assert.equal(task?.claims, expected);
        await expireLease(taskId);
      }
      assert.equal((await readTask(taskId)).claims, 3);
    });

    it("never claims tasks of a job that is not running", async () => {
      for (const status of ["pending", "stopped", "finished"]) {
        const jobId = await createJob(status);
        await createTasks(jobId, 2);
        assert.equal(await claimTask(pool, { jobId, workerId: "w-1", leaseSeconds: LEASE }), null, status);
      }
    });

    it("stops handing out tasks once the job is stopped", async () => {
      const jobId = await createJob();
      await createTasks(jobId, 2);
      assert.ok(await claimTask(pool, { jobId, workerId: "w-1", leaseSeconds: LEASE }));
      await setJobStatus(pool, jobId, "stopped", "budget");
      assert.equal(await claimTask(pool, { jobId, workerId: "w-1", leaseSeconds: LEASE }), null);
    });

    it("does not claim done, skipped or needs_human tasks, even with an old lease", async () => {
      const jobId = await createJob();
      const taskIds = await createTasks(jobId, 3);
      const statuses = ["done", "skipped", "needs_human"];
      for (const [i, status] of statuses.entries()) {
        await pool.query("UPDATE tasks SET status = $2, alive_until = now() - interval '1 hour' WHERE id = $1", [
          taskIds[i],
          status
        ]);
      }
      assert.equal(await claimTask(pool, { jobId, workerId: "w-1", leaseSeconds: LEASE }), null);
    });
  });

  describe("takeover and crash loop", () => {
    it("reports a takeover only when the earlier worker had started the work", async () => {
      const jobId = await createJob();
      const [taskId] = await createTasks(jobId, 1);
      const first = await claimTask(pool, { jobId, workerId: "w-1", leaseSeconds: LEASE });
      assert.ok(first);
      assert.equal(isTakeover(first), false);
      await pool.query("UPDATE tasks SET step = 'pushed' WHERE id = $1", [taskId]);
      await expireLease(taskId);
      const second = await claimTask(pool, { jobId, workerId: "w-2", leaseSeconds: LEASE });
      assert.ok(second);
      assert.equal(isTakeover(second), true);
      assert.equal(second.step, "pushed");
    });

    it("compares claims with the allowed maximum", () => {
      assert.equal(exceedsMaxClaims({ claims: 3 }, 3), false);
      assert.equal(exceedsMaxClaims({ claims: 4 }, 3), true);
    });

    it("parks a task that was claimed too often as needs_human with reason crash_loop", async () => {
      const jobId = await createJob();
      const [taskId] = await createTasks(jobId, 1);
      /** @type {import("../src/shared/db.js").TaskRow|null} */
      let task = null;
      for (let i = 0; i < 4; i += 1) {
        task = await claimTask(pool, { jobId, workerId: "w-1", leaseSeconds: LEASE });
        await expireLease(taskId);
      }
      assert.ok(task);
      assert.equal(exceedsMaxClaims(task, 3), true);
      assert.equal(await markCrashLoop(pool, task), true);
      const row = await readTask(taskId);
      assert.equal(row.status, "needs_human");
      assert.equal(row.reason, "crash_loop");
      assert.equal(row.error, "claimed 4 times");
      assert.equal(await claimTask(pool, { jobId, workerId: "w-2", leaseSeconds: LEASE }), null);
    });
  });

  describe("fencedUpdate", () => {
    it("updates the task and updated_at when the ticket matches", async () => {
      const jobId = await createJob();
      await createTasks(jobId, 1);
      const task = await claimTask(pool, { jobId, workerId: "w-1", leaseSeconds: LEASE });
      assert.ok(task?.ticket);
      const ok = await fencedUpdate(pool, {
        taskId: task.id,
        ticket: task.ticket,
        fields: { step: "fixing", branch: "fix/x", tokens: 12, cost_usd: "0.5" }
      });
      assert.equal(ok, true);
      const row = await readTask(task.id);
      assert.equal(row.step, "fixing");
      assert.equal(row.branch, "fix/x");
      assert.equal(row.tokens, 12);
      assert.equal(row.cost_usd, "0.5000");
      assert.ok(row.updated_at >= task.updated_at);
      await fencedUpdate(pool, { taskId: task.id, ticket: task.ticket, fields: { step: null } });
      assert.equal((await readTask(task.id)).step, null);
    });

    it("returns false and changes nothing when the ticket is old", async () => {
      const jobId = await createJob();
      const [taskId] = await createTasks(jobId, 1);
      const old = await claimTask(pool, { jobId, workerId: "w-1", leaseSeconds: LEASE });
      await expireLease(taskId);
      const current = await claimTask(pool, { jobId, workerId: "w-2", leaseSeconds: LEASE });
      assert.ok(old?.ticket && current);
      const before = await readTask(taskId);
      const ok = await fencedUpdate(pool, {
        taskId,
        ticket: old.ticket,
        fields: { status: "done", step: "pr_open", pr_url: "https://example.test/pr/1" }
      });
      assert.equal(ok, false);
      assert.deepEqual(await readTask(taskId), before);
    });

    it("rejects columns outside the whitelist before touching the database", async () => {
      const jobId = await createJob();
      await createTasks(jobId, 1);
      const task = await claimTask(pool, { jobId, workerId: "w-1", leaseSeconds: LEASE });
      assert.ok(task?.ticket);
      for (const column of ["owner", "ticket", "alive_until", "claims", "id", "job_id", "file", 'status" = \'done\' --']) {
        await assert.rejects(
          fencedUpdate(pool, { taskId: task.id, ticket: task.ticket, fields: { [column]: "x" } }),
          /cannot change/,
          column
        );
      }
      const row = await readTask(task.id);
      assert.equal(row.owner, "w-1");
      assert.equal(row.status, "running");
    });

    it("rejects empty and undefined fields", async () => {
      await assert.rejects(fencedUpdate(pool, { taskId: "1", ticket: "1", fields: {} }), /at least one field/);
      await assert.rejects(
        fencedUpdate(pool, { taskId: "1", ticket: "1", fields: { step: undefined } }),
        /must not be undefined/
      );
    });
  });

  describe("heartbeat", () => {
    it("extends the lease and records the worker when the ticket matches", async () => {
      const jobId = await createJob();
      const [taskId] = await createTasks(jobId, 1);
      const worker = workerName(jobId);
      const task = await claimTask(pool, { jobId, workerId: worker, leaseSeconds: 5 });
      assert.ok(task?.ticket);
      assert.equal(await heartbeat(pool, { taskId, ticket: task.ticket, workerId: worker, leaseSeconds: LEASE, host: "host-a" }), true);
      const row = await readTask(taskId);
      assert.ok(row.alive_until > task.alive_until);
      const workers = await pool.query("SELECT * FROM workers WHERE id = $1", [worker]);
      assert.equal(workers.rowCount, 1);
      assert.equal(workers.rows[0].host, "host-a");
      const firstSeen = workers.rows[0].last_seen;
      await heartbeat(pool, { taskId, ticket: task.ticket, workerId: worker, leaseSeconds: LEASE });
      const again = await pool.query("SELECT * FROM workers WHERE id = $1", [worker]);
      assert.equal(again.rowCount, 1);
      assert.ok(again.rows[0].last_seen >= firstSeen);
    });

    it("returns false and leaves the lease alone when the ticket is old", async () => {
      const jobId = await createJob();
      const [taskId] = await createTasks(jobId, 1);
      const worker = workerName(jobId);
      const old = await claimTask(pool, { jobId, workerId: worker, leaseSeconds: LEASE });
      await expireLease(taskId);
      await claimTask(pool, { jobId, workerId: "w-2", leaseSeconds: LEASE });
      assert.ok(old?.ticket);
      const before = await readTask(taskId);
      assert.equal(await heartbeat(pool, { taskId, ticket: old.ticket, workerId: worker, leaseSeconds: 600 }), false);
      assert.deepEqual(await readTask(taskId), before);
      const workers = await pool.query("SELECT 1 FROM workers WHERE id = $1", [worker]);
      assert.equal(workers.rowCount, 1, "a fenced worker is still alive");
    });
  });

  describe("insertTasks", () => {
    /**
     * @param {string} key
     * @param {string} [file]
     */
    function issue(key, file) {
      return { issueKey: key, rule: "js:S1481", ruleName: "Unused variables", message: "Remove this", file, line: 10 };
    }

    it("inserts tasks and issues once and reports known rows the second time", async () => {
      const jobId = await createJob();
      const input = [
        { file: "src/a.js", issues: [issue("A-1"), issue("A-2")], deferredIssues: [issue("A-3")] },
        { file: "src/b.js", issues: [issue("B-1")] }
      ];
      const first = await insertTasks(pool, jobId, input);
      assert.deepEqual(first, { tasks: { inserted: 2, known: 0 }, issues: { inserted: 4, known: 0 } });
      const second = await insertTasks(pool, jobId, input);
      assert.deepEqual(second, { tasks: { inserted: 0, known: 2 }, issues: { inserted: 0, known: 4 } });
      assert.equal((await listTasks(pool, jobId)).length, 2);
      const { rows } = await pool.query("SELECT count(*)::int AS n FROM task_issues WHERE job_id = $1", [jobId]);
      assert.equal(rows[0].n, 4);
    });

    it("links issues to their task, and stores deferred issues with no task", async () => {
      const jobId = await createJob();
      await insertTasks(pool, jobId, [
        { file: "src/a.js", issues: [issue("A-1", "src/a.js")], deferredIssues: [issue("A-2")] }
      ]);
      const [task] = await listTasks(pool, jobId);
      const { rows } = await pool.query("SELECT * FROM task_issues WHERE job_id = $1 ORDER BY issue_key", [jobId]);
      assert.equal(rows[0].task_id, task.id);
      assert.equal(rows[0].deferred, false);
      assert.equal(rows[0].file, "src/a.js");
      assert.equal(rows[1].task_id, null);
      assert.equal(rows[1].deferred, true);
      assert.equal(rows[1].file, "src/a.js");
    });

    it("adds new issues to a task that already exists", async () => {
      const jobId = await createJob();
      await insertTasks(pool, jobId, [{ file: "src/a.js", issues: [issue("A-1")] }]);
      const counts = await insertTasks(pool, jobId, [{ file: "src/a.js", issues: [issue("A-1"), issue("A-2")] }]);
      assert.deepEqual(counts, { tasks: { inserted: 0, known: 1 }, issues: { inserted: 1, known: 1 } });
      const [task] = await listTasks(pool, jobId);
      const { rows } = await pool.query("SELECT task_id FROM task_issues WHERE job_id = $1", [jobId]);
      assert.deepEqual(rows.map((row) => row.task_id), [task.id, task.id]);
    });

    it("does not mix up jobs that plan the same file", async () => {
      const jobA = await createJob();
      const jobB = await createJob();
      const input = [{ file: "src/a.js", issues: [issue("A-1")] }];
      await insertTasks(pool, jobA, input);
      const counts = await insertTasks(pool, jobB, input);
      assert.deepEqual(counts, { tasks: { inserted: 1, known: 0 }, issues: { inserted: 1, known: 0 } });
    });

    it("returns zero counts for an empty plan", async () => {
      const jobId = await createJob();
      assert.deepEqual(await insertTasks(pool, jobId, []), {
        tasks: { inserted: 0, known: 0 },
        issues: { inserted: 0, known: 0 }
      });
    });
  });

  describe("jobs and events", () => {
    it("reads a job and returns null for an unknown one", async () => {
      const jobId = await createJob("pending");
      const job = await getJob(pool, jobId);
      assert.equal(job?.id, jobId);
      assert.equal(job?.status, "pending");
      assert.equal(await getJob(pool, "0"), null);
    });

    it("sets the job status and stop reason, and clears the reason on a later change", async () => {
      const jobId = await createJob();
      assert.equal(await setJobStatus(pool, jobId, "stopped", "budget"), true);
      let job = await getJob(pool, jobId);
      assert.equal(job?.status, "stopped");
      assert.equal(job?.stop_reason, "budget");
      await setJobStatus(pool, jobId, "running");
      job = await getJob(pool, jobId);
      assert.equal(job?.stop_reason, null);
    });

    it("rejects an invalid job status and reports a missing job", async () => {
      const jobId = await createJob();
      await assert.rejects(setJobStatus(pool, jobId, /** @type {any} */ ("paused")), /Invalid job status/);
      assert.equal(await setJobStatus(pool, "0", "running"), false);
    });

    it("lists the tasks of one job in id order", async () => {
      const jobId = await createJob();
      const other = await createJob();
      const ids = await createTasks(jobId, 3);
      await createTasks(other, 2);
      const tasks = await listTasks(pool, jobId);
      assert.deepEqual(tasks.map((task) => task.id), ids);
    });

    it("records events with their detail and defaults", async () => {
      const jobId = await createJob();
      const [taskId] = await createTasks(jobId, 1);
      await recordEvent(pool, { jobId, taskId, worker: "w-1", ticket: "7", kind: "claim", detail: { takeover: false } });
      await recordEvent(pool, { jobId, kind: "plan" });
      const { rows } = await pool.query("SELECT * FROM events WHERE job_id = $1 ORDER BY id", [jobId]);
      assert.equal(rows.length, 2);
      assert.equal(rows[0].task_id, taskId);
      assert.equal(rows[0].worker, "w-1");
      assert.equal(rows[0].ticket, "7");
      assert.deepEqual(rows[0].detail, { takeover: false });
      assert.equal(rows[1].task_id, null);
      assert.deepEqual(rows[1].detail, {});
      assert.ok(rows[1].at instanceof Date);
    });
  });
});
