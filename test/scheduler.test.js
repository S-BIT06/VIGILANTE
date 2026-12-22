// @ts-check
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadDatabaseUrl } from "../src/shared/config.js";
import { createJob, startJob } from "../src/shared/db.js";
import { hourStart, main, runSchedulerLoop, runTick, tickJob } from "../src/control/scheduler.js";
import { waitFor } from "../src/shared/time.js";
import { buildScenario, createScenarioFetch, createTargetRepo } from "./support/fakeSonar.js";
import { createIsolatedDatabase } from "./support/isolatedDb.js";

const CLI_PATH = fileURLToPath(new URL("../src/control/scheduler.js", import.meta.url));
const HOUR = 3_600_000;
const T0 = new Date("2026-12-20T17:30:00Z"); // 23:00 IST, the window start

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

/** @param {number} ms @returns {Date} */
function at(ms) {
  return new Date(T0.getTime() + ms);
}

describe("control/scheduler hourStart", () => {
  it("rounds down to the start of the UTC hour", () => {
    assert.equal(hourStart(new Date("2026-12-20T17:59:59.999Z")).toISOString(), "2026-12-20T17:00:00.000Z");
    assert.equal(hourStart(new Date("2026-12-20T18:00:00Z")).toISOString(), "2026-12-20T18:00:00.000Z");
  });
});

describe("control/scheduler without a database", () => {
  it("lists the missing variables and exits 1 without a stack trace, as a script", () => {
    const run = spawnSync(process.execPath, [CLI_PATH], { env: { PATH: process.env.PATH ?? "" }, encoding: "utf8" });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /^control: Missing required configuration: DATABASE_URL, SONAR_TOKEN/);
    assert.doesNotMatch(run.stderr, /\n\s+at /);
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
const skip = databaseUrl ? false : "DATABASE_URL is not set: scheduler tests need a real PostgreSQL";

describe("control/scheduler with a database", { skip }, () => {
  /** @type {Awaited<ReturnType<typeof createIsolatedDatabase>>} */
  let db;
  /** @type {string} */
  let workDir;

  before(async () => {
    db = await createIsolatedDatabase(/** @type {string} */ (databaseUrl), "scheduler_test");
    workDir = await mkdtemp(path.join(tmpdir(), "scheduler-"));
  });

  after(async () => {
    await db.drop();
    await rm(workDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await db.pool.query("TRUNCATE jobs, workers, events, tasks, task_issues, plan_runs, control_beat RESTART IDENTITY CASCADE");
  });

  /** @returns {{ log: any, lines: Array<[string, string, any]> }} */
  function fakeLog() {
    /** @type {Array<[string, string, any]>} */
    const lines = [];
    const log = Object.fromEntries(["info", "warn", "error"].map((level) => [level, (/** @type {string} */ msg, /** @type {any} */ f) => lines.push([level, msg, f])]));
    return { log, lines };
  }

  /**
   * Deps with a clock the test moves and a Planner that only counts its runs.
   * @param {{ now: Date, fail?: () => boolean }} state
   */
  function makeDeps(state) {
    const { log, lines } = fakeLog();
    const planned = /** @type {string[]} */ ([]);
    const deps = {
      db: db.pool,
      now: async () => state.now,
      planJob: async (/** @type {{ id: string }} */ job) => {
        if (state.fail?.()) throw new Error("sonar down");
        planned.push(job.id);
        return /** @type {any} */ ({ found: 0, safe: 0, tasks: 0, deferred: 0, alreadyPlanned: 0, appended: 0, unsafeByReason: {} });
      },
      log
    };
    return { deps, planned, lines };
  }

  /**
   * @param {{ budgetUsd?: number, start?: Date, end?: Date, run?: boolean }} [options]
   * @returns {Promise<string>}
   */
  async function newJob({ budgetUsd = 5, start = T0, end = at(8 * HOUR), run = true } = {}) {
    const job = await createJob(db.pool, { repo: "bot/async", windowStart: start, windowEnd: end, budgetUsd, answers: {} });
    if (run) await startJob(db.pool, job.id);
    return job.id;
  }

  /** @param {string} id */
  async function status(id) {
    return (await db.pool.query("SELECT status, stop_reason FROM jobs WHERE id = $1", [id])).rows[0];
  }

  it("plans a running job at start, then once per hour, even when two wake-ups race", async () => {
    const id = await newJob();
    const state = { now: at(5_000) };
    const { deps, planned } = makeDeps(state);

    // Two control processes (or two timers) waking at once.
    const racing = await Promise.all([runTick(deps), runTick(deps)]);
    assert.deepEqual(racing.flat().map((r) => r.action).sort(), ["already_planned", "planned"]);
    assert.equal(planned.length, 1);

    state.now = at(20 * 60_000);
    assert.equal((await runTick(deps))[0].action, "already_planned");
    assert.equal(planned.length, 1);

    state.now = at(40 * 60_000);
    assert.equal((await runTick(deps))[0].action, "planned");
    state.now = at(41 * 60_000);
    assert.equal((await runTick(deps))[0].action, "already_planned");
    assert.equal(planned.length, 2);

    const rows = await db.pool.query("SELECT count(*)::int AS n FROM plan_runs WHERE job_id = $1", [id]);
    assert.equal(rows.rows[0].n, 2);
  });

  it("carries on after a restart from the database alone", async () => {
    await newJob();
    const first = makeDeps({ now: at(10 * 60_000) });
    assert.equal((await runTick(first.deps))[0].action, "planned");

    // A new process: new deps, nothing in memory.
    const second = makeDeps({ now: at(20 * 60_000) });
    assert.equal((await runTick(second.deps))[0].action, "already_planned");
    assert.equal(second.planned.length, 0);

    const third = makeDeps({ now: at(40 * 60_000) });
    assert.equal((await runTick(third.deps))[0].action, "planned");
    assert.equal(third.planned.length, 1);
  });

  it("gives the hour back when the Planner fails, so the next wake-up retries", async () => {
    await newJob();
    let failing = true;
    const state = { now: at(1000), fail: () => failing };
    const { deps, planned, lines } = makeDeps(state);

    assert.equal((await runTick(deps))[0].action, "plan_failed");
    assert.ok(lines.some(([level, msg]) => level === "error" && msg.startsWith("plan failed")));
    failing = false;
    state.now = at(31_000);
    assert.equal((await runTick(deps))[0].action, "planned");
    assert.equal(planned.length, 1);
  });

  it("waits before the window opens and ignores jobs that are not running", async () => {
    const waiting = await newJob({ start: at(2 * HOUR), end: at(10 * HOUR) });
    await newJob({ run: false });
    const { deps, planned } = makeDeps({ now: at(1000) });
    const results = await runTick(deps);
    assert.deepEqual(results, [{ jobId: waiting, action: "waiting" }]);
    assert.equal(planned.length, 0);
  });

  it("stops the job at the end of its window with reason window_end, once", async () => {
    const id = await newJob({ end: at(HOUR) });
    const state = { now: at(30 * 60_000) };
    const { deps, planned, lines } = makeDeps(state);
    assert.equal((await runTick(deps))[0].action, "planned");

    state.now = at(HOUR);
    assert.equal((await runTick(deps))[0].action, "stopped_window_end");
    assert.deepEqual(await status(id), { status: "stopped", stop_reason: "window_end" });
    assert.equal(planned.length, 1, "no plan at the window end");
    assert.deepEqual(await runTick(deps), [], "a stopped job is not visited again");
    const events = (await db.pool.query("SELECT detail FROM events WHERE job_id = $1 AND kind = 'job_stopped'", [id])).rows;
    assert.equal(events.length, 1);
    assert.equal(events[0].detail.reason, "window_end");
    assert.ok(lines.some(([, msg, f]) => msg === "job_stopped" && f.reason === "window_end"));
  });

  it("stops the job at the budget with reason budget, before planning", async () => {
    const id = await newJob({ budgetUsd: 1 });
    await db.pool.query("INSERT INTO tasks (job_id, file, status, cost_usd) VALUES ($1, 'lib/a.js', 'running', 0.6), ($1, 'lib/b.js', 'done', 0.4)", [id]);
    const { deps, planned } = makeDeps({ now: at(1000) });
    assert.equal((await runTick(deps))[0].action, "stopped_budget");
    assert.deepEqual(await status(id), { status: "stopped", stop_reason: "budget" });
    assert.equal(planned.length, 0);
  });

  it("leaves a job alone that someone stopped between the read and the stop", async () => {
    const id = await newJob({ end: at(HOUR) });
    const job = (await db.pool.query("SELECT * FROM jobs WHERE id = $1", [id])).rows[0];
    await db.pool.query("UPDATE jobs SET status = 'stopped', stop_reason = 'manual' WHERE id = $1", [id]);
    const { deps } = makeDeps({ now: at(2 * HOUR) });
    assert.equal(await tickJob(deps, job, at(2 * HOUR)), "gone");
    assert.equal((await status(id)).stop_reason, "manual");
  });

  /**
   * A db whose jobSpend query fails once, to reach the per-job error handler.
   * @param {import("pg").Pool} pool
   */
  function failingFirstQuery(pool) {
    let failed = false;
    return {
      query: async (/** @type {string} */ text, /** @type {any[]} */ values) => {
        if (!failed && text.includes("sum(cost_usd)")) {
          failed = true;
          throw new Error("db hiccup");
        }
        return pool.query(text, values);
      }
    };
  }

  it("records a per-job error and still visits the next job", async () => {
    const first = await newJob();
    const second = await newJob();
    const { deps, lines, planned } = makeDeps({ now: at(1000) });
    const results = await runTick({ ...deps, db: failingFirstQuery(db.pool) });
    assert.deepEqual(results.map((r) => [r.jobId, r.action]), [[first, "error"], [second, "planned"]]);
    assert.equal(planned.length, 1);
    assert.ok(lines.some(([level, msg]) => level === "error" && msg === "tick failed for job"));
  });

  it("loops until the signal aborts and logs a heartbeat every interval", async () => {
    await newJob();
    const { deps, lines } = makeDeps({ now: at(1000) });
    const stop = new AbortController();
    let clock = 0;
    let sleeps = 0;
    const reason = await runSchedulerLoop(deps, {
      stopSignal: stop.signal,
      tickMs: 1,
      heartbeatMs: 300_000,
      clock: () => clock,
      sleep: async () => {
        sleeps += 1;
        clock += 100_000;
        if (sleeps === 7) stop.abort();
      }
    });
    assert.equal(reason, "sigterm");
    const beats = lines.filter(([, msg]) => msg === "heartbeat");
    assert.equal(beats.length, 3, "at 0, 300 s and 600 s of the fake clock");
    assert.deepEqual(beats[0][2].actions.length, 1);
  });

  describe("outages", () => {
    /** @param {string} id */
    async function outagesOf(id) {
      return (await db.pool.query("SELECT worker, detail FROM events WHERE job_id = $1 AND kind = 'outage' ORDER BY id", [id])).rows;
    }

    /** @returns {Promise<Date|null>} */
    async function beat() {
      return (await db.pool.query("SELECT beat_at FROM control_beat")).rows[0]?.beat_at ?? null;
    }

    it("writes the beat on the first pass and records no outage", async () => {
      const id = await newJob();
      const { deps } = makeDeps({ now: at(1000) });
      assert.equal(await beat(), null);
      await runTick(deps);
      assert.equal((await beat())?.toISOString(), at(1000).toISOString());
      assert.deepEqual(await outagesOf(id), []);
    });

    it("records one outage event for each running job when the gap is longer than OUTAGE_SECONDS", async () => {
      const first = await newJob();
      const second = await newJob();
      const stopped = await newJob({ run: false });
      const state = { now: at(0) };
      const { deps, lines } = makeDeps(state);
      await runTick(deps);

      state.now = at(10 * 60_000);
      await runTick(deps);
      for (const id of [first, second]) {
        const events = await outagesOf(id);
        assert.equal(events.length, 1);
        assert.equal(events[0].worker, "control");
        assert.deepEqual(events[0].detail, { from: at(0).toISOString(), to: at(10 * 60_000).toISOString(), seconds: 600 });
      }
      assert.deepEqual(await outagesOf(stopped), [], "a job that is not running has no outage");
      assert.equal((await beat())?.toISOString(), at(10 * 60_000).toISOString());
      assert.ok(lines.some(([level, msg]) => level === "warn" && msg === "outage"));

      state.now = at(10 * 60_000 + 30_000);
      await runTick(deps);
      assert.equal((await outagesOf(first)).length, 1, "the next pass is on time");
    });

    it("takes a gap of exactly OUTAGE_SECONDS as no outage, and honours another limit", async () => {
      const id = await newJob();
      const state = { now: at(0) };
      const { deps } = makeDeps(state);
      await runTick(deps);
      state.now = at(120_000);
      await runTick(deps);
      assert.deepEqual(await outagesOf(id), []);
      state.now = at(120_000 + 120_001);
      await runTick(deps);
      assert.equal((await outagesOf(id)).length, 1);

      state.now = at(120_000 + 120_001 + 599_000);
      await runTick({ ...deps, outageSeconds: 600 });
      assert.equal((await outagesOf(id)).length, 1, "599 s is under a limit of 600 s");
      state.now = at(120_000 + 120_001 + 599_000 + 601_000);
      await runTick({ ...deps, outageSeconds: 600 });
      assert.equal((await outagesOf(id)).length, 2);
    });

    it("records an outage that crossed the window end, then stops the job as before", async () => {
      const id = await newJob({ end: at(HOUR) });
      const state = { now: at(30 * 60_000) };
      const { deps } = makeDeps(state);
      await runTick(deps);

      state.now = at(3 * HOUR);
      assert.equal((await runTick(deps))[0].action, "stopped_window_end");
      assert.deepEqual(await status(id), { status: "stopped", stop_reason: "window_end" });
      const kinds = (await db.pool.query("SELECT kind FROM events WHERE job_id = $1 AND kind IN ('outage', 'job_stopped') ORDER BY id", [id])).rows.map((row) => row.kind);
      assert.deepEqual(kinds, ["outage", "job_stopped"]);
      assert.equal((await outagesOf(id))[0].detail.seconds, 9000);
    });

    it("does not take a long pass for an outage", async () => {
      const id = await newJob();
      const state = { now: at(0) };
      const { deps } = makeDeps(state);
      // The Planner takes ten minutes: the pass ends at minute 10, and the next one starts 30 s later.
      const slow = { ...deps, planJob: async () => {
        state.now = at(10 * 60_000);
        return /** @type {any} */ ({});
      } };
      await runTick(slow);
      state.now = at(10 * 60_000 + 30_000);
      await runTick(slow);
      assert.deepEqual(await outagesOf(id), []);
    });

    /** @param {import("pg").Pool} pool @param {{ armed: boolean }} gate */
    function failingBeat(pool, gate) {
      return {
        query: async (/** @type {string} */ text, /** @type {any[]} */ values) => {
          if (gate.armed && text.includes("INSERT INTO control_beat")) {
            gate.armed = false;
            throw new Error("db hiccup");
          }
          return pool.query(text, values);
        }
      };
    }

    it("keeps the old beat when the check fails, and the next pass records the outage once", async () => {
      const id = await newJob();
      const state = { now: at(0) };
      const gate = { armed: false };
      const { deps, lines } = makeDeps(state);
      const flaky = { ...deps, db: failingBeat(db.pool, gate) };
      await runTick(flaky);

      state.now = at(10 * 60_000);
      gate.armed = true;
      await runTick(flaky);
      assert.ok(lines.some(([level, msg]) => level === "error" && msg.startsWith("outage check failed")));
      assert.equal((await beat())?.toISOString(), at(0).toISOString(), "the beat did not move");
      assert.equal((await outagesOf(id)).length, 1);

      state.now = at(10 * 60_000 + 30_000);
      await runTick(flaky);
      assert.equal((await outagesOf(id)).length, 1, "the same outage is not recorded twice");
      assert.equal((await beat())?.toISOString(), at(10 * 60_000 + 30_000).toISOString());
    });

    it("logs a failing end-of-pass beat and carries on", async () => {
      await newJob();
      const state = { now: at(0) };
      const gate = { armed: false };
      const { deps, lines } = makeDeps(state);
      const flaky = {
        ...deps,
        db: failingBeat(db.pool, gate),
        planJob: async () => {
          gate.armed = true; // the next beat write, at the end of the pass, fails
          return /** @type {any} */ ({});
        }
      };
      await runTick(flaky);
      assert.ok(lines.some(([level, msg]) => level === "error" && msg === "control beat failed"));
    });
  });

  it("runs as the control process: plans through the Omega agent, then stops on the signal", async () => {
    const repoDir = path.join(workDir, "target");
    await createTargetRepo(repoDir);
    const scenario = await buildScenario();
    const id = await newJob();
    const stop = new AbortController();
    const out = capture();
    const err = capture();
    const running = main(
      {
        DATABASE_URL: db.url,
        SONAR_TOKEN: "fake-test-token-not-a-secret",
        SONAR_ORGANIZATION: "my-org",
        SONAR_PROJECT_KEY: scenario.projectKey,
        GITHUB_TOKEN: "fake-github-token",
        GITHUB_REPO: "bot/async",
        TARGET_REPO_DIR: repoDir,
        OMEGA_HARNESS_DIR: path.join(workDir, "harness")
      },
      {
        stdout: out.stream,
        stderr: err.stream,
        fetch: createScenarioFetch(scenario).fetch,
        stopSignal: stop.signal,
        tickMs: 20,
        now: () => at(1000)
      }
    );
    await waitFor(async () => (await db.pool.query("SELECT 1 FROM events WHERE job_id = $1 AND kind = 'plan'", [id])).rowCount === 1, { timeoutMs: 20_000, what: "the plan event" });
    stop.abort();
    assert.equal(await running, 0, err.text());

    const tasks = await db.pool.query("SELECT count(*)::int AS n FROM tasks WHERE job_id = $1", [id]);
    assert.equal(tasks.rows[0].n, 4);
    const lines = out.text().trim().split("\n").map((line) => JSON.parse(line));
    assert.deepEqual(lines.map((l) => l.msg).filter((m) => ["control_start", "planned", "heartbeat", "control_stop"].includes(m)).slice(0, 2), ["control_start", "planned"]);
    assert.equal(lines.at(-1).msg, "control_stop");
    assert.ok(lines.every((l) => l.component === "control"));
    assert.ok(!out.text().includes("fake-test-token-not-a-secret"));
  });
});
