// @ts-check
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadConfig, loadDatabaseUrl } from "../src/shared/config.js";
import {
  claimTask, createPool, fencedUpdate, getTask, heartbeat, insertTasks, jobSpend, listEvents, listTaskIssues, markCrashLoop, recordEvent, setJobStatus, upsertWorker
} from "../src/shared/db.js";
import { migrate } from "../src/shared/migrate.js";
import { createLocalState } from "../src/worker/localState.js";
import { runWorkerLoop } from "../src/worker/main.js";
import { runTask } from "../src/worker/runTask.js";
import { createRunTaskDeps, trackUsage } from "../src/worker/runTaskDeps.js";
import { createOutside } from "./support/fakeTaskStore.js";

/** @returns {string|undefined} */
function findDatabaseUrl() {
  try {
    return loadDatabaseUrl();
  } catch {
    return undefined;
  }
}

const databaseUrl = findDatabaseUrl();
const skip = databaseUrl ? false : "DATABASE_URL is not set: these tests need a real PostgreSQL (CI always sets it)";
const LEASE = 45;

describe("worker against PostgreSQL", { skip }, () => {
  /** @type {import("pg").Pool} */
  let pool;
  /** @type {string[]} */
  const jobIds = [];
  /** @type {string[]} */
  const workerIds = [];
  /** @type {string[]} */
  const tempDirs = [];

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
    await pool.query("DELETE FROM workers WHERE id = ANY($1::text[])", [workerIds]);
    for (const dir of tempDirs) await rm(dir, { recursive: true, force: true });
    await pool.end();
  });

  /**
   * A running job with `count` queued tasks that each have one issue.
   * @param {number} count
   * @param {string} [budget]
   * @returns {Promise<{ jobId: string, taskIds: string[] }>}
   */
  async function createJobWithTasks(count, budget = "10") {
    const { rows } = await pool.query(
      `INSERT INTO jobs (repo, window_start, window_end, budget_usd, status)
       VALUES ('bot/async', now(), now() + interval '8 hours', $1, 'running') RETURNING id`,
      [budget]
    );
    const jobId = rows[0].id;
    jobIds.push(jobId);
    await insertTasks(
      pool,
      jobId,
      Array.from({ length: count }, (_, n) => ({
        file: `lib/f${n + 1}.js`,
        issues: [{ issueKey: `i-${jobId}-${n + 1}`, rule: "S3504", ruleName: "var", message: "Replace this var.", line: 3 }]
      }))
    );
    const { rows: tasks } = await pool.query("SELECT id FROM tasks WHERE job_id = $1 ORDER BY id", [jobId]);
    return { jobId, taskIds: tasks.map((row) => row.id) };
  }

  /** @returns {string} */
  function workerName(/** @type {string} */ label) {
    const name = `test-${label}-${process.pid}-${workerIds.length}`;
    workerIds.push(name);
    return name;
  }

  /** @param {string} taskId */
  const expireLease = (taskId) => pool.query("UPDATE tasks SET alive_until = now() - interval '1 second' WHERE id = $1", [taskId]);

  /**
   * @param {string} workerId
   * @param {string} jobId
   */
  function configFor(workerId, jobId) {
    return loadConfig(
      {
        DATABASE_URL: /** @type {string} */ (databaseUrl), WORKER_ID: workerId, JOB_ID: jobId, SONAR_TOKEN: "t",
        SONAR_ORGANIZATION: "o", SONAR_PROJECT_KEY: "p", GITHUB_TOKEN: "g", GITHUB_REPO: "bot/async", IDLE_SLEEP_MS: "5"
      },
      { role: "worker" }
    );
  }

  describe("the new queries", () => {
    it("lists a task's own issues, not the deferred ones", async () => {
      const { jobId, taskIds } = await createJobWithTasks(1);
      await pool.query(
        `INSERT INTO task_issues (task_id, job_id, issue_key, rule, rule_name, message, file, line, deferred)
         VALUES (NULL, $1, 'deferred-1', 'S3504', 'var', 'm', 'lib/f1.js', 1, true)`,
        [jobId]
      );
      const issues = await listTaskIssues(pool, taskIds[0]);
      assert.equal(issues.length, 1);
      assert.deepEqual([issues[0].rule, issues[0].line, issues[0].deferred], ["S3504", 3, false]);
    });

    it("adds up what the tasks of a job cost", async () => {
      const { jobId, taskIds } = await createJobWithTasks(2);
      assert.equal(await jobSpend(pool, jobId), 0);
      await pool.query("UPDATE tasks SET cost_usd = 1.25 WHERE id = $1", [taskIds[0]]);
      await pool.query("UPDATE tasks SET cost_usd = 2.5 WHERE id = $1", [taskIds[1]]);
      assert.equal(await jobSpend(pool, jobId), 3.75);
    });

    it("registers a worker and updates the same row after a restart", async () => {
      const id = workerName("reg");
      await upsertWorker(pool, { id, host: "box", tirionOk: true, vortexOk: false });
      await upsertWorker(pool, { id, host: "box2", tirionOk: true, vortexOk: true });
      const { rows } = await pool.query("SELECT host, tirion_ok, vortex_ok FROM workers WHERE id = $1", [id]);
      assert.deepEqual(rows, [{ host: "box2", tirion_ok: true, vortex_ok: true }]);
    });

    it("reads one task and lists its events in order", async () => {
      const { jobId, taskIds } = await createJobWithTasks(1);
      assert.equal((await getTask(pool, taskIds[0]))?.status, "queued");
      assert.equal(await getTask(pool, "999999999"), null);
      await recordEvent(pool, { jobId, taskId: taskIds[0], kind: "claim" });
      await recordEvent(pool, { jobId, taskId: taskIds[0], kind: "push", detail: { a: 1 } });
      assert.deepEqual((await listEvents(pool, taskIds[0])).map((event) => event.kind), ["claim", "push"]);
    });
  });

  describe("takeover", () => {
    /**
     * runTask deps over the real database. Only the outside systems are fake.
     * @param {import("../src/shared/db.js").TaskRow} task
     * @param {string} workerId
     * @param {ReturnType<typeof createOutside>} outside
     * @param {Partial<import("../src/worker/runTask.js").RunTaskDeps>} [overrides]
     * @returns {import("../src/worker/runTask.js").RunTaskDeps}
     */
    function realDeps(task, workerId, outside, overrides = {}) {
      const ticket = /** @type {string} */ (task.ticket);
      const branch = `fix/task-${task.id}-t${ticket}`;
      /** @param {Record<string, string|number|null>} fields */
      const write = (fields) => fencedUpdate(pool, { taskId: task.id, ticket, fields });
      return {
        maxAttempts: 2,
        fencedUpdate: write,
        recordEvent: (kind, detail = {}) => recordEvent(pool, { jobId: task.job_id, taskId: task.id, worker: workerId, ticket, kind, detail }),
        loadIssues: () => listTaskIssues(pool, task.id),
        execute: async () => {
          outside.tirionRuns += 1;
          await write({ step: "pushed", commit: "c1", branch });
          return { result: "pushed", commit: "c1", branch, dir: "/wt" };
        },
        pushToNewBranch: async () => true,
        findWorktree: async () => "/wt",
        verify: async () => ({ result: "pass" }),
        openPr: async (args) => {
          const opened = await outside.github.openPr(args);
          const saved = await write({ pr_url: opened.pr.url, step: "pr_open", status: "done" });
          return saved ? opened : { result: "fenced" };
        },
        sleep: async () => {},
        shouldStop: () => false,
        isFenced: () => false,
        saveProgress: async () => {},
        ...overrides
      };
    }

    it("worker A's lease expires, B takes over and finishes; A is fenced; exactly one PR", async () => {
      const { jobId, taskIds } = await createJobWithTasks(1);
      const [workerA, workerB] = [workerName("a"), workerName("b")];
      const outside = createOutside();

      const claimedByA = /** @type {import("../src/shared/db.js").TaskRow} */ (await claimTask(pool, { jobId, workerId: workerA, leaseSeconds: LEASE }));
      /** @type {(result: import("../src/worker/verifier.js").VerifyResult) => void} */
      let releaseA = () => {};
      let aOpenedPr = false;
      const runA = runTask(claimedByA, realDeps(claimedByA, workerA, outside, {
        verify: () => new Promise((resolve) => (releaseA = resolve)),
        openPr: async () => {
          aOpenedPr = true;
          return { result: "fenced" };
        }
      }));
      await waitFor(async () => (await getTask(pool, taskIds[0]))?.step === "verifying");

      await expireLease(taskIds[0]);
      const claimedByB = /** @type {import("../src/shared/db.js").TaskRow} */ (await claimTask(pool, { jobId, workerId: workerB, leaseSeconds: LEASE }));
      assert.equal(claimedByB.id, taskIds[0]);
      assert.ok(BigInt(claimedByB.ticket ?? 0) > BigInt(claimedByA.ticket ?? 0), "B has the newer ticket");
      assert.equal(claimedByB.step, "verifying");
      assert.equal(claimedByB.claims, 2);

      assert.equal(await fencedUpdate(pool, { taskId: taskIds[0], ticket: /** @type {string} */ (claimedByA.ticket), fields: { step: "verifying" } }), false, "A's next write is refused");
      const resultB = await runTask(claimedByB, realDeps(claimedByB, workerB, outside));
      assert.equal(resultB.outcome, "done");

      releaseA({ result: "pass" });
      const resultA = await runA;
      assert.equal(resultA.outcome, "fenced");
      assert.equal(aOpenedPr, false, "A never reached the PR step");

      const row = /** @type {import("../src/shared/db.js").TaskRow} */ (await getTask(pool, taskIds[0]));
      assert.equal(row.status, "done");
      assert.equal(row.owner, workerB);
      assert.equal(row.step, "pr_open");
      assert.equal(row.attempts, 0, "a takeover uses no attempt");
      assert.equal(outside.prs.length, 1, "exactly one PR");
      assert.equal(outside.tirionRuns, 1, "Tirion ran once");

      const events = await listEvents(pool, taskIds[0]);
      const fenced = events.filter((event) => event.kind === "fenced");
      assert.deepEqual(fenced.map((event) => event.worker), [workerA]);
      assert.ok(events.some((event) => event.kind === "takeover" && event.worker === workerB && event.detail.fromStep === "verifying"));
    });
  });

  describe("crash loop", () => {
    it("parks a task as needs_human 'crash_loop' on its 4th claim, and never runs it again", async () => {
      const { jobId, taskIds } = await createJobWithTasks(1);
      const workerId = workerName("loop");
      const config = configFor(workerId, jobId);
      const stop = new AbortController();
      /** @type {string[]} */
      const ran = [];
      const reason = await runWorkerLoop({
        config,
        stopSignal: stop.signal,
        log: { info() {}, warn() {}, error() {} },
        activity: { taskId: null },
        getJob: async () => (await pool.query("SELECT * FROM jobs WHERE id = $1", [jobId])).rows[0],
        jobSpend: () => jobSpend(pool, jobId),
        stopJob: (why) => setJobStatus(pool, jobId, "stopped", why),
        claimTask: () => claimTask(pool, { jobId, workerId, leaseSeconds: LEASE }),
        markCrashLoop: (task) => markCrashLoop(pool, task),
        recordEvent: (kind, detail, task) => recordEvent(pool, { jobId, taskId: task?.id ?? null, ticket: task?.ticket ?? null, worker: workerId, kind, detail }),
        // Each run "crashes": it ends without finishing, and the lease runs out.
        processTask: async (task) => {
          ran.push(task.claims.toString());
          await expireLease(task.id);
          return { outcome: "stopped" };
        },
        sleep: async () => stop.abort()
      });
      assert.equal(reason, "sigterm");
      assert.deepEqual(ran, ["1", "2", "3"]);
      const row = /** @type {import("../src/shared/db.js").TaskRow} */ (await getTask(pool, taskIds[0]));
      assert.deepEqual([row.status, row.reason, row.claims], ["needs_human", "crash_loop", 4]);
      assert.match(String(row.error), /claimed 4 times/);
      const kinds = (await listEvents(pool, taskIds[0])).map((event) => event.kind);
      assert.deepEqual(kinds, ["claim", "claim", "claim", "claim", "crash_loop"]);
    });

    it("stops the job with reason 'budget' once the tasks have cost the budget", async () => {
      const { jobId, taskIds } = await createJobWithTasks(2, "1.00");
      await pool.query("UPDATE tasks SET cost_usd = 1.00 WHERE id = $1", [taskIds[0]]);
      const workerId = workerName("budget");
      const stop = new AbortController();
      const reason = await runWorkerLoop({
        config: configFor(workerId, jobId),
        stopSignal: stop.signal,
        log: { info() {}, warn() {}, error() {} },
        activity: { taskId: null },
        getJob: async () => (await pool.query("SELECT * FROM jobs WHERE id = $1", [jobId])).rows[0],
        jobSpend: () => jobSpend(pool, jobId),
        stopJob: (why) => setJobStatus(pool, jobId, "stopped", why),
        claimTask: () => claimTask(pool, { jobId, workerId, leaseSeconds: LEASE }),
        markCrashLoop: (task) => markCrashLoop(pool, task),
        recordEvent: (kind, detail, task) => recordEvent(pool, { jobId, taskId: task?.id ?? null, worker: workerId, kind, detail }),
        processTask: async () => assert.fail("no task may start once the budget is spent"),
        sleep: async () => stop.abort()
      });
      assert.equal(reason, "budget");
      const { rows } = await pool.query("SELECT status, stop_reason FROM jobs WHERE id = $1", [jobId]);
      assert.deepEqual(rows[0], { status: "stopped", stop_reason: "budget" });
    });
  });

  describe("runTaskDeps", () => {
    it("binds every write, event and issue lookup to the claimed task and its ticket", async () => {
      const { jobId, taskIds } = await createJobWithTasks(1);
      const workerId = workerName("deps");
      const config = configFor(workerId, jobId);
      await pool.query("UPDATE tasks SET file = 'docs/readme.md' WHERE id = $1", [taskIds[0]]); // a file with no tests: the Executor skips it
      const task = /** @type {import("../src/shared/db.js").TaskRow} */ (await claimTask(pool, { jobId, workerId, leaseSeconds: LEASE }));
      const dir = await mkdtemp(path.join(tmpdir(), "run-task-deps-"));
      tempDirs.push(dir);
      const localState = createLocalState(dir);
      const stop = new AbortController();
      /** @type {string[]} */
      const logged = [];
      const deps = createRunTaskDeps({
        config, pool, task, localState, stopSignal: stop.signal, shouldStop: () => false, isFenced: () => false, sameMachine: true,
        github: /** @type {any} */ ({}), log: (message) => logged.push(message)
      });

      assert.equal(deps.maxAttempts, 2);
      assert.equal(deps.sameMachine, true);
      assert.equal(await deps.fencedUpdate({ step: "fixing" }), true);
      assert.equal((await getTask(pool, taskIds[0]))?.step, "fixing");
      await deps.recordEvent("push", { branch: "b" });
      const [event] = await listEvents(pool, taskIds[0]);
      assert.deepEqual([event.kind, event.worker, event.ticket, event.detail], ["push", workerId, task.ticket, { branch: "b" }]);
      assert.deepEqual(logged, ["event push"], "every event is also a log line");
      assert.equal((await deps.loadIssues()).length, 1);

      await deps.saveProgress({ step: "pushed", branch: "b", commit: "c" });
      assert.equal((await localState.load())?.ticket, task.ticket);
      await deps.saveProgress(null);
      assert.equal(await localState.load(), null);

      const skipped = await deps.execute({ issues: await deps.loadIssues(), attempt: 1, commit: null });
      assert.deepEqual(skipped, { result: "skipped", reason: "no_tests" }, "a file outside lib/ has no tests");

      stop.abort();
      await deps.sleep(60_000); // returns at once: the worker is stopping

      await expireLease(taskIds[0]);
      await claimTask(pool, { jobId, workerId, leaseSeconds: LEASE });
      assert.equal(await deps.fencedUpdate({ step: "verifying" }), false, "bound to the old ticket");
      assert.equal(await heartbeat(pool, { taskId: taskIds[0], ticket: /** @type {string} */ (task.ticket), workerId, leaseSeconds: LEASE }), false);
    });

    it("keeps the token and cost sums the Executor wrote", async () => {
      const usage = { tokens: 10, cost: 0.5 };
      let accept = true;
      const wrapped = trackUsage(usage, async () => accept);
      await wrapped({ taskId: "1", ticket: "2", fields: { tokens: 110, cost_usd: 0.75 } });
      assert.deepEqual(usage, { tokens: 110, cost: 0.75 });
      accept = false;
      await wrapped({ taskId: "1", ticket: "2", fields: { tokens: 999, cost_usd: 9 } });
      assert.deepEqual(usage, { tokens: 110, cost: 0.75 }, "a refused write changes nothing");
      accept = true;
      await wrapped({ taskId: "1", ticket: "2", fields: { step: "pushed" } });
      assert.deepEqual(usage, { tokens: 110, cost: 0.75 });
    });
  });
});

/**
 * @param {() => Promise<boolean>} condition
 * @returns {Promise<void>}
 */
async function waitFor(condition) {
  const { waitFor: wait } = await import("../src/shared/time.js");
  await wait(condition, { timeoutMs: 5000, intervalMs: 10 });
}
