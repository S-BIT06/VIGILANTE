// @ts-check
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chaosKill, DEFAULT_UNIT, main } from "../scripts/chaos-kill.js";
import { loadDatabaseUrl } from "../src/shared/config.js";
import { createJob, startJob } from "../src/shared/db.js";
import { createIsolatedDatabase } from "./support/isolatedDb.js";

const NOW = new Date("2026-12-20T20:15:30.000Z");

/** @returns {{ stream: { write: (text: string) => boolean }, text: () => string }} */
function capture() {
  /** @type {string[]} */
  const chunks = [];
  return { stream: { write: (text) => (chunks.push(text), true) }, text: () => chunks.join("") };
}

/** @returns {{ exec: (file: string, args: string[]) => Promise<void>, calls: Array<[string, string[]]> }} */
function fakeExec() {
  /** @type {Array<[string, string[]]>} */
  const calls = [];
  return { calls, exec: async (file, args) => void calls.push([file, args]) };
}

describe("scripts/chaos-kill without a database", () => {
  /** @type {string} */
  let runsDir;

  before(async () => {
    runsDir = await mkdtemp(path.join(tmpdir(), "chaos-"));
  });

  after(async () => {
    await rm(runsDir, { recursive: true, force: true });
  });

  it("kills the whole cgroup of the worker unit and writes the line to runs/chaos.log", async () => {
    const { exec, calls } = fakeExec();
    const result = await chaosKill({ unit: "vigilante-worker", runsDir, exec, now: () => NOW });
    assert.deepEqual(calls, [["systemctl", ["kill", "-s", "KILL", "vigilante-worker"]]]);
    assert.deepEqual(result, { line: "chaos kill at 2026-12-20T20:15:30.000Z", eventRecorded: false });
    assert.equal(await readFile(path.join(runsDir, "chaos.log"), "utf8"), "chaos kill at 2026-12-20T20:15:30.000Z\n");
  });

  it("appends to the log on the next kill", async () => {
    await chaosKill({ unit: "vigilante-worker", runsDir, exec: fakeExec().exec, now: () => new Date("2026-12-20T21:00:00Z") });
    const lines = (await readFile(path.join(runsDir, "chaos.log"), "utf8")).trim().split("\n");
    assert.deepEqual(lines, ["chaos kill at 2026-12-20T20:15:30.000Z", "chaos kill at 2026-12-20T21:00:00.000Z"]);
  });

  it("records nothing when the kill itself fails", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "chaos-fail-"));
    try {
      await assert.rejects(
        chaosKill({
          unit: "vigilante-worker",
          runsDir: dir,
          exec: async () => {
            throw new Error("Failed to kill unit: access denied");
          },
          now: () => NOW
        }),
        /access denied/
      );
      await assert.rejects(readFile(path.join(dir, "chaos.log")), { code: "ENOENT" });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("main prints the line and warns that no event was recorded without DATABASE_URL", async () => {
    const out = capture();
    const err = capture();
    const { exec, calls } = fakeExec();
    const code = await main({ RUNS_DIR: runsDir, CHAOS_TARGET_UNIT: "other-unit" }, { stdout: out.stream, stderr: err.stream, exec });
    assert.equal(code, 0);
    assert.match(out.text(), /^chaos kill at \d{4}-\d\d-\d\dT[\d:.]+Z\n$/);
    assert.match(err.text(), /no event recorded/);
    assert.deepEqual(calls[0][1], ["kill", "-s", "KILL", "other-unit"]);
  });

  it("main uses vigilante-worker by default and exits 1 with the reason when the kill fails", async () => {
    const err = capture();
    /** @type {string[][]} */
    const seen = [];
    const code = await main(
      { RUNS_DIR: runsDir },
      {
        stdout: capture().stream,
        stderr: err.stream,
        exec: async (_file, args) => {
          seen.push(args);
          throw new Error("Unit vigilante-worker.service not loaded.");
        }
      }
    );
    assert.equal(code, 1);
    assert.equal(DEFAULT_UNIT, "vigilante-worker");
    assert.deepEqual(seen[0].at(-1), "vigilante-worker");
    assert.match(err.text(), /^chaos-kill: Unit vigilante-worker\.service not loaded\.\n$/);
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
const skip = databaseUrl ? false : "DATABASE_URL is not set: chaos tests need a real PostgreSQL";

describe("scripts/chaos-kill with a database", { skip }, () => {
  /** @type {Awaited<ReturnType<typeof createIsolatedDatabase>>} */
  let db;
  /** @type {string} */
  let runsDir;

  before(async () => {
    db = await createIsolatedDatabase(/** @type {string} */ (databaseUrl), "chaos_test");
    runsDir = await mkdtemp(path.join(tmpdir(), "chaos-db-"));
  });

  after(async () => {
    await db.drop();
    await rm(runsDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await db.pool.query("TRUNCATE jobs, events, tasks, task_issues RESTART IDENTITY CASCADE");
  });

  /** @returns {Promise<string>} */
  async function runningJob() {
    const job = await createJob(db.pool, { repo: "o/r", windowStart: NOW, windowEnd: new Date(NOW.getTime() + 3_600_000), budgetUsd: 1, answers: {} });
    await startJob(db.pool, job.id);
    return job.id;
  }

  it("records a chaos_kill event for the job given", async () => {
    const id = await runningJob();
    const result = await chaosKill({ unit: "vigilante-worker", runsDir, exec: fakeExec().exec, now: () => NOW, pool: db.pool, jobId: id });
    assert.equal(result.eventRecorded, true);
    const { rows } = await db.pool.query("SELECT worker, detail FROM events WHERE job_id = $1 AND kind = 'chaos_kill'", [id]);
    assert.deepEqual(rows, [{ worker: "chaos", detail: { unit: "vigilante-worker", at: "2026-12-20T20:15:30.000Z" } }]);
  });

  it("picks the only running job when no job id is given", async () => {
    const id = await runningJob();
    const result = await chaosKill({ unit: "vigilante-worker", runsDir, exec: fakeExec().exec, now: () => NOW, pool: db.pool });
    assert.equal(result.eventRecorded, true);
    assert.equal((await db.pool.query("SELECT 1 FROM events WHERE job_id = $1 AND kind = 'chaos_kill'", [id])).rowCount, 1);
  });

  it("still kills and logs, but records no event, when it cannot tell which job", async () => {
    await runningJob();
    await runningJob();
    const { exec, calls } = fakeExec();
    const result = await chaosKill({ unit: "vigilante-worker", runsDir, exec, now: () => NOW, pool: db.pool });
    assert.equal(calls.length, 1);
    assert.equal(result.eventRecorded, false);
    assert.equal((await db.pool.query("SELECT 1 FROM events WHERE kind = 'chaos_kill'")).rowCount, 0);
  });

  it("main reads DATABASE_URL and JOB_ID from the environment", async () => {
    const id = await runningJob();
    const out = capture();
    const code = await main({ DATABASE_URL: db.url, JOB_ID: id, RUNS_DIR: runsDir }, { stdout: out.stream, stderr: capture().stream, exec: fakeExec().exec });
    assert.equal(code, 0);
    assert.equal((await db.pool.query("SELECT 1 FROM events WHERE job_id = $1 AND kind = 'chaos_kill'", [id])).rowCount, 1);
  });
});
