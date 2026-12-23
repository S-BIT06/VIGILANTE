// @ts-check
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { loadDatabaseUrl } from "../src/shared/config.js";
import { claimTask, createPool, fencedUpdate, getTask, insertTasks, listEvents, listTaskIssues, recordEvent } from "../src/shared/db.js";
import { migrate } from "../src/shared/migrate.js";
import { createTaskCheckpoints, loadRunSummary } from "../src/worker/checkpoints.js";
import { runTask } from "../src/worker/taskWorkflow.js";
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
const never = () => new Promise(() => {});
const POLL_MS = 20;
const SETTLE_TIMEOUT_MS = 5000;

describe("taskWorkflow checkpoints in PostgreSQL", { skip }, () => {
  /** @type {import("pg").Pool} */
  let pool;
  /** @type {string[]} */
  const jobIds = [];

  /**
   * @param {() => boolean} condition
   * @param {string} what
   * @returns {Promise<void>}
   */
  async function waitUntil(condition, what) {
    const deadline = Date.now() + SETTLE_TIMEOUT_MS;
    while (!condition()) {
      if (Date.now() > deadline) assert.fail(`timed out after ${SETTLE_TIMEOUT_MS} ms waiting for ${what}`);
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
  }

  /**
   * Waits until worker A's checkpoint says that `node` runs next, so the test never depends on how
   * fast A gets there. Fails with a clear message after 5 s.
   * @param {string} taskId
   * @param {string} node
   * @returns {Promise<void>}
   */
  async function settle(taskId, node) {
    const deadline = Date.now() + SETTLE_TIMEOUT_MS;
    let last = null;
    for (;;) {
      last = (await loadRunSummary(pool, taskId))?.next ?? null;
      if (last && last.length === 1 && last[0] === node) return;
      if (Date.now() > deadline) {
        assert.fail(`worker A's checkpoint did not reach next=[${node}] within ${SETTLE_TIMEOUT_MS} ms (last seen: ${JSON.stringify(last)})`);
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
  }

  before(async () => {
    pool = createPool(/** @type {string} */ (databaseUrl));
    await migrate(pool);
  });

  after(async () => {
    if (jobIds.length > 0) {
      await pool.query("DELETE FROM events WHERE job_id = ANY($1::bigint[])", [jobIds]);
      await pool.query("DELETE FROM task_issues WHERE job_id = ANY($1::bigint[])", [jobIds]);
      await pool.query("DELETE FROM omega_workflow_runs WHERE id IN (SELECT 'task-' || id FROM tasks WHERE job_id = ANY($1::bigint[]))", [jobIds]);
      await pool.query("DELETE FROM omega_tool_journal WHERE task_id IN (SELECT 'task-' || id FROM tasks WHERE job_id = ANY($1::bigint[]))", [jobIds]);
      await pool.query("DELETE FROM tasks WHERE job_id = ANY($1::bigint[])", [jobIds]);
      await pool.query("DELETE FROM jobs WHERE id = ANY($1::bigint[])", [jobIds]);
    }
    await pool.end();
  });

  /** @returns {Promise<{ jobId: string, taskId: string }>} A running job with one queued task. */
  async function createTask() {
    const { rows } = await pool.query(
      `INSERT INTO jobs (repo, window_start, window_end, budget_usd, status)
       VALUES ('bot/async', now(), now() + interval '8 hours', '10', 'running') RETURNING id`
    );
    const jobId = rows[0].id;
    jobIds.push(jobId);
    await insertTasks(pool, jobId, [{ file: "lib/f1.js", issues: [{ issueKey: `wf-${jobId}`, rule: "S3504", ruleName: "var", message: "Replace this var.", line: 3 }] }]);
    const { rows: tasks } = await pool.query("SELECT id FROM tasks WHERE job_id = $1", [jobId]);
    return { jobId, taskId: tasks[0].id };
  }

  /** @param {string} jobId @param {string} worker */
  const claim = async (jobId, worker) =>
    /** @type {import("../src/shared/db.js").TaskRow} */ (await claimTask(pool, { jobId, workerId: `wf-${worker}-${process.pid}`, leaseSeconds: LEASE }));
  const expireLease = (/** @type {string} */ taskId) => pool.query("UPDATE tasks SET alive_until = now() - interval '1 second' WHERE id = $1", [taskId]);

  /**
   * runTask deps over the real database and the real checkpoint store. Only the outside systems are fake.
   * @param {import("../src/shared/db.js").TaskRow} task
   * @param {ReturnType<typeof createOutside>} outside
   * @param {Array<[string, any]>} calls
   * @param {Partial<import("../src/worker/runTask.js").RunTaskDeps>} [overrides]
   * @returns {import("../src/worker/runTask.js").RunTaskDeps}
   */
  function realDeps(task, outside, calls, overrides = {}) {
    const ticket = /** @type {string} */ (task.ticket);
    const branch = `fix/task-${task.id}-t${ticket}`;
    /** @param {Record<string, string|number|null>} fields */
    const write = (fields) => fencedUpdate(pool, { taskId: task.id, ticket, fields });
    return {
      maxAttempts: 2,
      fencedUpdate: write,
      recordEvent: (kind, detail = {}) => recordEvent(pool, { jobId: task.job_id, taskId: task.id, worker: task.owner, ticket, kind, detail }),
      loadIssues: () => listTaskIssues(pool, task.id),
      execute: async () => {
        calls.push(["execute", ticket]);
        outside.tirionRuns += 1;
        await write({ step: "pushed", commit: "c1", branch });
        return { result: "pushed", commit: "c1", branch, dir: "/wt" };
      },
      pushToNewBranch: async () => true,
      findWorktree: async () => "/wt",
      verify: async () => {
        calls.push(["verify", ticket]);
        return { result: "pass" };
      },
      openPr: async (args) => {
        calls.push(["openPr", ticket]);
        const opened = await outside.github.openPr(args);
        const saved = await write({ pr_url: opened.pr.url, step: "pr_open", status: "done" });
        return saved ? opened : { result: "fenced" };
      },
      sleep: async () => {},
      shouldStop: () => false,
      isFenced: () => false,
      checkpoints: createTaskCheckpoints({ pool, taskId: task.id, ticket }),
      ...overrides
    };
  }

  /**
   * @param {string} taskId
   * @param {string} kind
   */
  async function eventsOfKind(taskId, kind) {
    return (await listEvents(pool, taskId)).filter((event) => event.kind === kind);
  }

  for (const [dying, node, others] of /** @type {const} */ ([
    ["execute", "fix", []],
    ["verify", "verify", ["execute"]],
    ["openPr", "open_pr", ["execute", "verify"]]
  ])) {
    it(`a worker killed in ${node}: the next worker resumes the same Omega run at ${node}`, async () => {
      const { jobId, taskId } = await createTask();
      const outside = createOutside();
      /** @type {Array<[string, any]>} */
      const callsA = [];
      /** @type {Array<[string, any]>} */
      const callsB = [];

      const a = await claim(jobId, "a");
      void runTask(a, realDeps(a, outside, callsA, { [dying]: never }));
      await settle(taskId, node);
      const saved = await loadRunSummary(pool, taskId);
      assert.equal(saved?.runId, `task-${taskId}`);
      assert.deepEqual(saved?.next, [node], "the checkpoint says which node runs next");

      await expireLease(taskId);
      const b = await claim(jobId, "b");
      const result = await runTask(b, realDeps(b, outside, callsB));
      assert.equal(result.outcome, "done");

      const [resume] = await eventsOfKind(taskId, "workflow_resume");
      assert.equal(resume.detail.runId, `task-${taskId}`);
      assert.deepEqual(resume.detail.next, [node]);
      for (const done of others) assert.equal(callsB.filter(([name]) => name === done).length, 0, `${done} is not run again`);
      assert.equal(outside.prs.length, 1, "exactly one PR");
      assert.equal((await getTask(pool, taskId))?.status, "done");
      assert.equal((await loadRunSummary(pool, taskId))?.status, "succeeded");
    });
  }

  it("a checkpoint that disagrees with the tasks row is dropped and logged; the row wins", async () => {
    const { jobId, taskId } = await createTask();
    const outside = createOutside();
    /** @type {Array<[string, any]>} */
    const callsB = [];
    const a = await claim(jobId, "a");
    let verifyStarted = false;
    void runTask(a, realDeps(a, outside, [], { verify: () => { verifyStarted = true; return never(); } }));
    await settle(taskId, "verify");
    // A writes step 'verifying' before it calls verify; change the row only after that, or A would overwrite it.
    await waitUntil(() => verifyStarted, "worker A to reach verify");
    await pool.query("UPDATE tasks SET step = 'pr_open' WHERE id = $1", [taskId]); // the row is ahead of the checkpoint (next: verify)

    await expireLease(taskId);
    const b = await claim(jobId, "b");
    const result = await runTask(b, realDeps(b, outside, callsB));
    assert.equal(result.outcome, "done");
    const [mismatch] = await eventsOfKind(taskId, "checkpoint_mismatch");
    assert.equal(mismatch.detail.row.node, "open_pr");
    assert.deepEqual(mismatch.detail.checkpoint.next, ["verify"]);
    assert.equal((await eventsOfKind(taskId, "workflow_resume")).length, 0);
    assert.equal(callsB.filter(([name]) => name === "verify").length, 0);
  });

  it("a worker whose ticket went stale cannot overwrite the checkpoint, and its run stops with 'fenced'", async () => {
    const { jobId, taskId } = await createTask();
    const outside = createOutside();
    /** @type {Array<[string, any]>} */
    const callsA = [];
    /** @type {Array<[string, any]>} */
    const callsB = [];
    const a = await claim(jobId, "a");
    /** @type {(value: any) => void} */
    let release = () => {};
    let verifyStarted = false;
    const runA = runTask(a, realDeps(a, outside, callsA, { verify: () => new Promise((resolve) => ((verifyStarted = true), (release = resolve))) }));
    await settle(taskId, "verify");
    await waitUntil(() => verifyStarted, "worker A to reach verify");

    await expireLease(taskId);
    const b = await claim(jobId, "b");
    const resultB = await runTask(b, realDeps(b, outside, callsB));
    assert.equal(resultB.outcome, "done");
    const finished = await loadRunSummary(pool, taskId);

    const stale = createTaskCheckpoints({ pool, taskId, ticket: /** @type {string} */ (a.ticket) });
    const record = await stale.load();
    assert.equal(await stale.save(/** @type {any} */ ({ workflow: record?.workflow, input: record?.input, run: record?.run })), false, "the stale ticket's checkpoint write is refused");
    assert.deepEqual(await loadRunSummary(pool, taskId), finished, "B's checkpoint is untouched");

    release({ result: "pass" });
    assert.equal((await runA).outcome, "fenced", "the fenced write stopped A");
    assert.equal(callsA.filter(([name]) => name === "openPr").length, 0, "A never opened the PR");
    assert.equal(callsB.filter(([name]) => name === "execute").length, 0);
    assert.equal(outside.prs.length, 1);
  });
});
