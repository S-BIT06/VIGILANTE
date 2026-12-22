// @ts-check
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadDatabaseUrl } from "../src/shared/config.js";
import { createJob, recordEvent } from "../src/shared/db.js";
import { DEFAULT_STOP_REASON, EXIT_FAILED, EXIT_OK, EXIT_USAGE, main, parseJobArgs } from "../src/control/jobCli.js";
import { createIsolatedDatabase } from "./support/isolatedDb.js";

const CLI_PATH = fileURLToPath(new URL("../src/control/jobCli.js", import.meta.url));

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

describe("control/jobCli arguments", () => {
  it("reads the command, the job id and the stop reason", () => {
    assert.deepEqual(parseJobArgs(["start", "12"]), { command: "start", jobId: "12", reason: undefined });
    assert.deepEqual(parseJobArgs(["stop", "3", "--reason", " too costly "]), { command: "stop", jobId: "3", reason: "too costly" });
    assert.equal(parseJobArgs(["status", "7"]).command, "status");
  });

  it("rejects unknown commands, bad ids, extra arguments and a misplaced or empty reason", () => {
    const bad = [[], ["go", "1"], ["start"], ["start", "abc"], ["start", "0"], ["start", "1", "2"], ["start", "1", "--reason", "x"], ["stop", "1", "--reason", "  "], ["stop", "1", "--bogus"]];
    for (const argv of bad) assert.throws(() => parseJobArgs(argv), Error, JSON.stringify(argv));
  });
});

describe("control/jobCli without a database", () => {
  it("fails cleanly when DATABASE_URL is missing, as a script", () => {
    const run = spawnSync(process.execPath, [CLI_PATH, "start", "1"], { env: { PATH: process.env.PATH ?? "" }, encoding: "utf8" });
    assert.equal(run.status, EXIT_FAILED);
    assert.equal(run.stderr, "start: Missing required configuration: DATABASE_URL\n");
    assert.equal(run.stdout, "");
  });

  it("reports usage errors with the usage text", async () => {
    const err = capture();
    const code = await main(["start", "x"], { env: { DATABASE_URL: "postgres://user:pw@127.0.0.1:1/none" }, stdout: capture().stream, stderr: err.stream });
    assert.equal(code, EXIT_USAGE);
    assert.match(err.text(), /^start: expected one job id[\s\S]*Usage:/);
  });

  it("fails without the connection string when the database cannot be reached", async () => {
    const err = capture();
    const env = { DATABASE_URL: "postgres://user:secretpw@127.0.0.1:1/none" };
    const code = await main(["status", "1"], { env, stdout: capture().stream, stderr: err.stream });
    assert.equal(code, EXIT_FAILED);
    assert.match(err.text(), /^status: /);
    assert.doesNotMatch(err.text(), /secretpw/);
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
const skip = databaseUrl ? false : "DATABASE_URL is not set: jobCli database tests need a real PostgreSQL";

describe("control/jobCli with a database", { skip }, () => {
  /** @type {Awaited<ReturnType<typeof createIsolatedDatabase>>} */
  let db;

  before(async () => {
    db = await createIsolatedDatabase(/** @type {string} */ (databaseUrl), "jobcli_test");
  });

  after(async () => {
    await db.drop();
  });

  beforeEach(async () => {
    await db.pool.query("TRUNCATE jobs, workers, events, tasks, task_issues, plan_runs, control_beat RESTART IDENTITY CASCADE");
  });

  /**
   * @param {{ windowEndMs?: number }} [options] Offset of the window end from now.
   * @returns {Promise<string>} The id of a new submitted job.
   */
  async function submitted({ windowEndMs = 8 * 3_600_000 } = {}) {
    const job = await createJob(db.pool, {
      repo: "bot/async",
      windowStart: new Date(Date.now() - 3_600_000),
      windowEnd: new Date(Date.now() + windowEndMs),
      budgetUsd: 5,
      answers: {}
    });
    return job.id;
  }

  /**
   * @param {string[]} argv
   * @param {{ now?: () => Date, beforeUpdate?: () => Promise<void> }} [options]
   */
  async function run(argv, options = {}) {
    const out = capture();
    const err = capture();
    const code = await main(argv, { env: { DATABASE_URL: db.url }, stdout: out.stream, stderr: err.stream, ...options });
    return { code, out: out.text(), err: err.text() };
  }

  /** @param {string} jobId */
  async function jobRow(jobId) {
    return (await db.pool.query("SELECT * FROM jobs WHERE id = $1", [jobId])).rows[0];
  }

  /** @param {string} jobId @param {string} kind */
  async function eventsOf(jobId, kind) {
    return (await db.pool.query("SELECT * FROM events WHERE job_id = $1 AND kind = $2 ORDER BY id", [jobId, kind])).rows;
  }

  it("start runs a submitted job, records job_start and logs a JSON line", async () => {
    const id = await submitted();
    const result = await run(["start", id]);
    assert.equal(result.code, EXIT_OK, result.err);
    assert.match(result.out, new RegExp(`^Job ${id} is running\\.`));
    assert.equal((await jobRow(id)).status, "running");
    const [event] = await eventsOf(id, "job_start");
    assert.equal(event.detail.budgetUsd, "5.00");
    assert.equal(JSON.parse(result.err.trim()).msg, "job_start");
  });

  it("start refuses an unknown job, a job already running or stopped, and an ended window", async () => {
    assert.match((await run(["start", "999999"])).err, /^start: job 999999 not found$/m);

    const id = await submitted();
    await run(["start", id]);
    const again = await run(["start", id]);
    assert.equal(again.code, EXIT_FAILED);
    assert.match(again.err, /is running; only a submitted job can start/);
    assert.equal((await eventsOf(id, "job_start")).length, 1);

    const ended = await submitted({ windowEndMs: -1000 });
    const late = await run(["start", ended]);
    assert.equal(late.code, EXIT_FAILED);
    assert.match(late.err, /the window of job \d+ ended at/);
    assert.equal((await jobRow(ended)).status, "submitted");
  });

  it("start honours a replaced clock", async () => {
    const id = await submitted();
    const result = await run(["start", id], { now: () => new Date(Date.now() + 24 * 3_600_000) });
    assert.equal(result.code, EXIT_FAILED);
  });

  it("start refuses a job another process started between the check and the update", async () => {
    const id = await submitted();
    // The hook runs after the status check and is awaited, so the competing update always lands first.
    const result = await run(["start", id], {
      beforeUpdate: async () => {
        await db.pool.query("UPDATE jobs SET status = 'stopped' WHERE id = $1", [id]);
      }
    });
    assert.equal(result.code, EXIT_FAILED);
    assert.match(result.err, /^start: job \d+ was started or stopped by someone else just now$/m);
    assert.equal((await jobRow(id)).status, "stopped");
    assert.equal((await eventsOf(id, "job_start")).length, 0);
  });

  it("stop records the reason, defaults it to manual, and refuses a second stop", async () => {
    const first = await submitted();
    await run(["start", first]);
    const result = await run(["stop", first, "--reason", "demo over"]);
    assert.equal(result.code, EXIT_OK);
    assert.equal((await jobRow(first)).stop_reason, "demo over");
    assert.equal((await eventsOf(first, "job_stopped"))[0].detail.reason, "demo over");

    const again = await run(["stop", first]);
    assert.equal(again.code, EXIT_FAILED);
    assert.match(again.err, /already stopped/);
    assert.equal((await jobRow(first)).stop_reason, "demo over", "the first reason stays");

    const second = await submitted();
    await run(["stop", second]);
    assert.equal((await jobRow(second)).stop_reason, DEFAULT_STOP_REASON);

    assert.match((await run(["stop", "999999"])).err, /^stop: job 999999 not found$/m);
  });

  it("status shows an empty job", async () => {
    const id = await submitted();
    const result = await run(["status", id]);
    assert.equal(result.code, EXIT_OK);
    for (const line of [`Job ${id} bot/async: submitted`, "Budget: $5.00, spent $0.0000", "Tasks: none yet", "Workers: none registered", "Quota pauses: none", "Outages: none", "Pull requests: none", "Last events: none"]) {
      assert.ok(result.out.includes(line), line);
    }
    assert.match((await run(["status", "999999"])).err, /^status: job 999999 not found$/m);
  });

  it("status shows one line with the number of outages and the total downtime", async () => {
    const id = await submitted();
    await recordEvent(db.pool, { jobId: id, worker: "control", kind: "outage", detail: { from: "2026-12-20T19:00:00.000Z", to: "2026-12-20T19:30:00.000Z", seconds: 1800 } });
    await recordEvent(db.pool, { jobId: id, worker: "control", kind: "outage", detail: { from: "2026-12-20T22:00:00.000Z", to: "2026-12-20T23:12:00.000Z", seconds: 4320 } });
    const { out } = await run(["status", id]);
    assert.ok(out.includes("Outages: 2, total downtime 1 h 42 min\n"), out);
    assert.equal(out.split("\n").filter((line) => line.startsWith("Outages:")).length, 1);
  });

  it("status shows counts by status and step, workers, pauses, pull requests, the last 10 events and the stop reason", async () => {
    const id = await submitted();
    const insert = async (/** @type {string} */ file, /** @type {string} */ status, /** @type {string|null} */ step, /** @type {string|null} */ pr, cost = 0) =>
      (await db.pool.query("INSERT INTO tasks (job_id, file, status, step, pr_url, cost_usd) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id", [id, file, status, step, pr, cost])).rows[0].id;
    await insert("lib/a.js", "queued", null, null);
    await insert("lib/b.js", "running", "fixing", null, 0.25);
    const done = await insert("lib/c.js", "done", "pr_open", "https://github.com/bot/async/pull/4", 0.5);
    await db.pool.query("INSERT INTO workers (id, host, last_seen, tirion_ok, vortex_ok) VALUES ('w-live','h1',now(),true,true), ('w-dead','h2',now() - interval '10 minutes',true,false)");
    await recordEvent(db.pool, { jobId: id, taskId: done, worker: "w-live", kind: "pause", detail: { reason: "quota", delaySec: 60 } });
    await recordEvent(db.pool, { jobId: id, kind: "pause", detail: { reason: "network", delaySec: 30 } });
    for (let i = 0; i < 12; i++) await recordEvent(db.pool, { jobId: id, kind: `step${i}` });
    await run(["stop", id, "--reason", "budget"]);

    const { out } = await run(["status", id]);
    for (const line of [
      `Job ${id} bot/async: stopped, stopped: budget`,
      "Budget: $5.00, spent $0.7500",
      "Tasks: 3",
      "  done / pr_open: 1",
      "  queued: 1",
      "  running / fixing: 1",
      "w-live (h1) last seen",
      "online, tirion ok, vortex ok",
      "w-dead (h2) last seen",
      "offline, tirion ok, vortex NOT ok",
      "Quota pauses: 2 (quota=1, network=1), last at",
      "waited 30 s",
      `  task ${done} lib/c.js (done) https://github.com/bot/async/pull/4`,
      "Last 10 events:"
    ]) {
      assert.ok(out.includes(line), `${line}\n${out}`);
    }
    const listed = out.split("Last 10 events:\n")[1].trim().split("\n");
    assert.equal(listed.length, 10);
    assert.match(listed[0], /job_stopped/, "newest first");
  });
});
