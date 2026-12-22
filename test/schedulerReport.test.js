// @ts-check
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadDatabaseUrl } from "../src/shared/config.js";
import { claimReportRun, createJob, listJobsNeedingReport, releaseReportRun, startJob, stopJob } from "../src/shared/db.js";
import { main, reportEndedJobs, runTick } from "../src/control/scheduler.js";
import { waitFor } from "../src/shared/time.js";
import { createIsolatedDatabase } from "./support/isolatedDb.js";

const WINDOW_START = new Date("2026-12-20T17:30:00Z");
const WINDOW_END = new Date("2026-12-21T01:30:00Z");

/** @returns {string|undefined} */
function findDatabaseUrl() {
  try {
    return loadDatabaseUrl();
  } catch {
    return undefined;
  }
}

const databaseUrl = findDatabaseUrl();
const skip = databaseUrl ? false : "DATABASE_URL is not set: scheduler report tests need a real PostgreSQL";

describe("control/scheduler reports of ended jobs", { skip }, () => {
  /** @type {Awaited<ReturnType<typeof createIsolatedDatabase>>} */
  let db;
  /** @type {string} */
  let workDir;

  before(async () => {
    db = await createIsolatedDatabase(/** @type {string} */ (databaseUrl), "scheduler_report_test");
    workDir = await mkdtemp(path.join(tmpdir(), "scheduler-report-"));
  });

  after(async () => {
    await db.drop();
    await rm(workDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await db.pool.query("TRUNCATE jobs, workers, events, tasks, task_issues, plan_runs, report_runs, control_beat RESTART IDENTITY CASCADE");
  });

  /**
   * @param {{ status?: "submitted"|"running"|"stopped", reason?: string }} [options]
   * @returns {Promise<string>}
   */
  async function newJob({ status = "stopped", reason = "window_end" } = {}) {
    const job = await createJob(db.pool, { repo: "bot/async", windowStart: WINDOW_START, windowEnd: WINDOW_END, budgetUsd: 5, answers: {} });
    if (status !== "submitted") await startJob(db.pool, job.id);
    if (status === "stopped") await stopJob(db.pool, job.id, reason);
    return job.id;
  }

  /** @returns {{ log: any, errors: string[] }} */
  function fakeLog() {
    /** @type {string[]} */
    const errors = [];
    const noop = () => {};
    return { log: { info: noop, warn: noop, error: (/** @type {string} */ msg) => errors.push(msg) }, errors };
  }

  it("lists only ended jobs that have no report and no live task lease", async () => {
    const stopped = await newJob();
    await newJob({ status: "running" });
    await newJob({ status: "submitted" });
    const finished = await newJob({ reason: "manual" });
    await db.pool.query("UPDATE jobs SET status = 'finished' WHERE id = $1", [finished]);
    const busy = await newJob({ reason: "budget" });
    await db.pool.query("INSERT INTO tasks (job_id, file, status, alive_until) VALUES ($1, 'lib/a.js', 'running', now() + interval '30 seconds')", [busy]);

    assert.deepEqual((await listJobsNeedingReport(db.pool)).map((job) => job.id), [stopped, finished]);

    await db.pool.query("UPDATE tasks SET alive_until = now() - interval '1 second' WHERE job_id = $1", [busy]);
    assert.deepEqual((await listJobsNeedingReport(db.pool)).map((job) => job.id), [stopped, finished, busy]);
  });

  it("claims a report once, and gives it back on request", async () => {
    const id = await newJob();
    assert.deepEqual(await Promise.all([claimReportRun(db.pool, id), claimReportRun(db.pool, id)]).then((r) => r.sort()), [false, true]);
    assert.deepEqual(await listJobsNeedingReport(db.pool), []);
    await releaseReportRun(db.pool, id);
    assert.equal((await listJobsNeedingReport(db.pool)).length, 1);
  });

  it("reports a stopped job once, whatever the stop reason, and records the event", async () => {
    const [a, b] = [await newJob({ reason: "window_end" }), await newJob({ reason: "manual" })];
    /** @type {string[]} */
    const reported = [];
    const { log } = fakeLog();
    const deps = { db: db.pool, now: async () => WINDOW_END, planJob: async () => /** @type {any} */ ({}), reportJob: async (/** @type {{ id: string }} */ job) => void reported.push(job.id), log };

    assert.equal(await reportEndedJobs(deps), 2);
    assert.equal(await reportEndedJobs(deps), 0);
    assert.deepEqual(reported, [a, b]);
    const events = await db.pool.query("SELECT job_id, detail FROM events WHERE kind = 'report_written' ORDER BY job_id");
    assert.deepEqual(events.rows.map((row) => [row.job_id, row.detail]), [[a, { status: "stopped" }], [b, { status: "stopped" }]]);
  });

  it("does nothing without a reportJob, and does not report a running job", async () => {
    await newJob();
    await newJob({ status: "running" });
    const { log } = fakeLog();
    assert.equal(await reportEndedJobs({ db: db.pool, now: async () => WINDOW_END, planJob: async () => /** @type {any} */ ({}), log }), 0);
    assert.equal((await listJobsNeedingReport(db.pool)).length, 1);
  });

  it("gives the report back after a failure, logs it, and tries again on the next pass", async () => {
    await newJob();
    let calls = 0;
    const { log, errors } = fakeLog();
    const deps = {
      db: db.pool,
      now: async () => WINDOW_END,
      planJob: async () => /** @type {any} */ ({}),
      reportJob: async () => {
        calls += 1;
        if (calls === 1) throw new Error("disk full");
      },
      log
    };
    assert.equal(await reportEndedJobs(deps), 0);
    assert.deepEqual(errors, ["report failed; will try again"]);
    assert.equal(await reportEndedJobs(deps), 1);
    assert.equal(await reportEndedJobs(deps), 0);
  });

  it("runTick writes the reports after the pass over running jobs, and a failing list does not break the pass", async () => {
    const id = await newJob();
    /** @type {string[]} */
    const reported = [];
    const { log, errors } = fakeLog();
    const deps = { db: db.pool, now: async () => WINDOW_END, planJob: async () => /** @type {any} */ ({}), reportJob: async (/** @type {{ id: string }} */ job) => void reported.push(job.id), log };
    assert.deepEqual(await runTick(deps), []);
    assert.deepEqual(reported, [id]);

    const broken = { ...deps, db: { query: async () => { throw new Error("db gone"); } } };
    await assert.rejects(runTick(/** @type {any} */ (broken)));
    assert.deepEqual(errors, []);
  });

  it("the control process writes the report of a job that stopped, through the Reporter agent", async () => {
    const id = await newJob({ reason: "manual" });
    const runsDir = path.join(workDir, "runs");
    const stop = new AbortController();
    const chunks = /** @type {string[]} */ ([]);
    const err = /** @type {string[]} */ ([]);
    const running = main(
      {
        DATABASE_URL: db.url,
        SONAR_TOKEN: "fake-test-token-not-a-secret",
        SONAR_ORGANIZATION: "my-org",
        SONAR_PROJECT_KEY: "proj",
        GITHUB_TOKEN: "fake-github-token",
        GITHUB_REPO: "bot/async",
        RUNS_DIR: runsDir,
        OMEGA_HARNESS_DIR: path.join(workDir, "harness")
      },
      {
        stdout: { write: (text) => (chunks.push(text), true) },
        stderr: { write: (text) => (err.push(text), true) },
        stopSignal: stop.signal,
        tickMs: 20
      }
    );
    const report = path.join(runsDir, `2026-12-20-job${id}`, "report.md");
    await waitFor(async () => access(report).then(() => true, () => false), { timeoutMs: 20_000, what: "report.md" });
    await waitFor(async () => (await db.pool.query("SELECT 1 FROM events WHERE job_id = $1 AND kind = 'report_written'", [id])).rowCount === 1, { timeoutMs: 20_000, what: "the report event" });
    stop.abort();
    assert.equal(await running, 0, err.join(""));
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM report_runs WHERE job_id = $1", [id])).rows[0].n, 1);
  });
});
