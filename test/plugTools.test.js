// @ts-check
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { loadDatabaseUrl } from "../src/shared/config.js";
import { createJob, recordEvent, startJob } from "../src/shared/db.js";
import { findOwnedTask, hasTaskEvent, main } from "../scripts/plug-tools.js";
import { createIsolatedDatabase } from "./support/isolatedDb.js";

/** @returns {{ stream: { write: (text: string) => boolean }, text: () => string }} */
function capture() {
  /** @type {string[]} */
  const chunks = [];
  return {
    stream: {
      write(text) {
        chunks.push(text);
        return true;
      }
    },
    text: () => chunks.join("")
  };
}

describe("scripts/plug-tools usage", () => {
  it("prints the usage and returns 2 for a missing command, a missing task or missing options", async () => {
    for (const argv of [[], ["events"], ["wait-owned"], ["wait-owned", "--owner", "worker-a"], ["wait-event", "--task", "1"], ["wait-event", "--kind", "takeover", "--worker", "worker-b"], ["bogus", "--task", "1"]]) {
      const out = capture();
      assert.equal(await main(argv, out.stream), 2, JSON.stringify(argv));
      assert.match(out.text(), /^usage: plug-tools\.js/);
      assert.match(out.text(), /wait-owned --owner <worker> --step <step>/);
    }
  });
});

/** @returns {string|undefined} */
function findDatabaseUrl() {
  try {
    return loadDatabaseUrl();
  } catch {
    return undefined;
  }
}

const databaseUrl = findDatabaseUrl();
const skip = databaseUrl ? false : "DATABASE_URL is not set: plug-tools database tests need a real PostgreSQL";

describe("scripts/plug-tools queries", { skip }, () => {
  /** @type {Awaited<ReturnType<typeof createIsolatedDatabase>>} */
  let db;
  /** @type {string} */
  let jobId;

  before(async () => {
    db = await createIsolatedDatabase(/** @type {string} */ (databaseUrl), "plugtools_test");
  });

  after(async () => {
    await db.drop();
  });

  beforeEach(async () => {
    await db.pool.query("TRUNCATE jobs, workers, events, tasks, task_issues, plan_runs, control_beat RESTART IDENTITY CASCADE");
    const job = await createJob(db.pool, { repo: "bot/async", windowStart: new Date(Date.now() - 3_600_000), windowEnd: new Date(Date.now() + 3_600_000), budgetUsd: 5, answers: {} });
    jobId = job.id;
    await startJob(db.pool, jobId);
  });

  /**
   * @param {string} file
   * @param {string|null} owner
   * @param {string|null} step
   * @param {string} [status]
   * @returns {Promise<string>}
   */
  async function addTask(file, owner, step, status = "running") {
    const { rows } = await db.pool.query("INSERT INTO tasks (job_id, file, owner, step, status) VALUES ($1, $2, $3, $4, $5) RETURNING id", [jobId, file, owner, step, status]);
    return rows[0].id;
  }

  it("finds a running task of the worker at the step, and none for another worker, step or status", async () => {
    assert.equal(await findOwnedTask(db.pool, { owner: "worker-a", step: "pushed" }), null);
    await addTask("lib/a.js", "worker-a", "fixing");
    await addTask("lib/b.js", "worker-b", "pushed");
    await addTask("lib/c.js", "worker-a", "pushed", "done");
    assert.equal(await findOwnedTask(db.pool, { owner: "worker-a", step: "pushed" }), null);
    const wanted = await addTask("lib/d.js", "worker-a", "pushed");
    assert.equal(await findOwnedTask(db.pool, { owner: "worker-a", step: "pushed" }), wanted);
  });

  it("sees an event of a kind written by one worker for one task", async () => {
    const task = await addTask("lib/a.js", "worker-b", "pushed");
    const other = await addTask("lib/b.js", "worker-b", "pushed");
    assert.equal(await hasTaskEvent(db.pool, { taskId: task, kind: "takeover", worker: "worker-b" }), false);
    await recordEvent(db.pool, { jobId, taskId: task, worker: "worker-a", kind: "takeover" });
    await recordEvent(db.pool, { jobId, taskId: other, worker: "worker-b", kind: "takeover" });
    await recordEvent(db.pool, { jobId, taskId: task, worker: "worker-b", kind: "claim" });
    assert.equal(await hasTaskEvent(db.pool, { taskId: task, kind: "takeover", worker: "worker-b" }), false);
    await recordEvent(db.pool, { jobId, taskId: task, worker: "worker-b", kind: "takeover" });
    assert.equal(await hasTaskEvent(db.pool, { taskId: task, kind: "takeover", worker: "worker-b" }), true);
  });
});
