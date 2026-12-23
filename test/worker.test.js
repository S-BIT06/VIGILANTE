// @ts-check
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/shared/config.js";
import { installStopHandler, jobStopReason, main, runWorkerLoop, startLogHeartbeat, startWorker } from "../src/worker/main.js";
import { checkTirionStatus } from "../src/worker/tirion.js";
import { sleepUnlessAborted, waitFor } from "../src/shared/time.js";

const CONFIG = loadConfig(
  {
    DATABASE_URL: "postgres://user:pass@localhost:5432/db",
    WORKER_ID: "worker-t",
    JOB_ID: "5",
    SONAR_TOKEN: "t",
    SONAR_ORGANIZATION: "o",
    SONAR_PROJECT_KEY: "p",
    GITHUB_TOKEN: "g",
    GITHUB_REPO: "bot/async",
    IDLE_SLEEP_MS: "1000"
  },
  { role: "worker" }
);

/** @returns {{ log: any, lines: Array<[string, string, any]> }} */
function fakeLog() {
  /** @type {Array<[string, string, any]>} */
  const lines = [];
  return {
    lines,
    log: {
      info: (/** @type {string} */ msg, /** @type {any} */ fields) => lines.push(["info", msg, fields]),
      warn: (/** @type {string} */ msg, /** @type {any} */ fields) => lines.push(["warn", msg, fields]),
      error: (/** @type {string} */ msg, /** @type {any} */ fields) => lines.push(["error", msg, fields])
    }
  };
}

/**
 * Loop deps over a queue of tasks. Everything is recorded in `record`.
 * @param {{ tasks?: any[], job?: any, spent?: number, processTask?: any, markCrashLoop?: any }} [options]
 */
function loopDeps({ tasks = [], job = { status: "running", budget_usd: "10.00" }, spent = 0, processTask, markCrashLoop } = {}) {
  const stop = new AbortController();
  const queue = [...tasks];
  /** @type {Array<[string, any]>} */
  const record = [];
  const { log, lines } = fakeLog();
  const deps = {
    config: CONFIG,
    stopSignal: stop.signal,
    log,
    activity: { taskId: /** @type {string|null} */ (null) },
    getJob: async () => job,
    jobSpend: async () => spent,
    stopJob: async (/** @type {string} */ reason) => record.push(["stopJob", reason]),
    claimTask: async () => queue.shift() ?? null,
    markCrashLoop: markCrashLoop ?? (async (/** @type {any} */ task) => {
      record.push(["markCrashLoop", task.id]);
      return true;
    }),
    recordEvent: async (/** @type {string} */ kind, /** @type {any} */ detail, /** @type {any} */ task) => record.push(["event", { kind, detail, task: task?.id }]),
    processTask: processTask ?? (async (/** @type {any} */ task) => {
      record.push(["processTask", task.id]);
      return { outcome: "done" };
    }),
    sleep: async (/** @type {number} */ ms) => {
      record.push(["sleep", ms]);
      stop.abort(); // the first idle wait ends the test run
    }
  };
  return { deps, stop, record, lines, job };
}

/** @param {number} claims */
const task = (claims, id = "7") => ({ id, ticket: String(100 + claims), claims, step: null });

describe("worker/main: the claim loop", () => {
  it("claims a task, runs it, claims again, and sleeps when there is none", async () => {
    const t = loopDeps({ tasks: [task(1, "7"), task(1, "8")] });
    const reason = await runWorkerLoop(t.deps);
    assert.equal(reason, "sigterm");
    assert.deepEqual(t.record.filter(([kind]) => kind === "processTask" || kind === "sleep"), [
      ["processTask", "7"], ["processTask", "8"], ["sleep", 1000]
    ]);
    assert.deepEqual(t.record.filter(([kind]) => kind === "event").map(([, e]) => e.kind), ["claim", "claim"]);
    assert.equal(t.deps.activity.taskId, null);
  });

  it("as a standby, claims nothing while the primary is alive", async () => {
    const t = loopDeps({ tasks: [task(1, "7")] });
    let claimed = false;
    Object.assign(t.deps, {
      claimTask: async () => { claimed = true; return null; },
      standby: { primary: "worker-a", afterSec: 60, pollMs: 10_000, primarySilentSec: async () => 5 }
    });
    await runWorkerLoop(t.deps);
    assert.equal(claimed, false);
    assert.deepEqual(t.record.filter(([kind]) => kind === "sleep"), [["sleep", 10_000]]);
    assert.deepEqual(t.record.filter(([kind]) => kind === "event").map(([, e]) => e.kind), ["standby"]);
  });

  it("as a standby, records a failover and takes over the work once the primary is silent", async () => {
    const t = loopDeps({ tasks: [task(1, "7")] });
    const silences = [5, 75];
    let sleeps = 0;
    Object.assign(t.deps, {
      standby: { primary: "worker-a", afterSec: 60, pollMs: 10_000, primarySilentSec: async () => silences.shift() ?? 75 },
      sleep: async (/** @type {number} */ ms) => {
        t.record.push(["sleep", ms]);
        if (++sleeps === 2) t.stop.abort();
      }
    });
    await runWorkerLoop(t.deps);
    assert.deepEqual(t.record.filter(([kind]) => kind === "event").map(([, e]) => e.kind), ["standby", "failover", "claim"]);
    assert.ok(t.record.some(([kind, id]) => kind === "processTask" && id === "7"));
  });

  it("as a standby, works when the primary was never seen", async () => {
    const t = loopDeps({ tasks: [task(1, "7")] });
    Object.assign(t.deps, { standby: { primary: "worker-a", afterSec: 60, pollMs: 10_000, primarySilentSec: async () => null } });
    await runWorkerLoop(t.deps);
    assert.ok(t.record.some(([kind, id]) => kind === "processTask" && id === "7"));
  });

  it("parks a task claimed more than maxClaims times as a crash loop, and does not run it", async () => {
    const t = loopDeps({ tasks: [task(4)] });
    await runWorkerLoop(t.deps);
    assert.ok(!t.record.some(([kind]) => kind === "processTask"));
    assert.deepEqual(t.record.filter(([kind]) => kind === "markCrashLoop"), [["markCrashLoop", "7"]]);
    assert.ok(t.record.some(([kind, e]) => kind === "event" && e.kind === "crash_loop"));
  });

  it("still runs a task at exactly maxClaims claims", async () => {
    const t = loopDeps({ tasks: [task(CONFIG.maxClaims)] });
    await runWorkerLoop(t.deps);
    assert.ok(t.record.some(([kind]) => kind === "processTask"));
  });

  it("records 'fenced' instead of 'crash_loop' when another worker already took the parked task", async () => {
    const t = loopDeps({ tasks: [task(4)], markCrashLoop: async () => false });
    await runWorkerLoop(t.deps);
    assert.ok(t.record.some(([kind, e]) => kind === "event" && e.kind === "fenced"));
  });

  it("logs a failed task, waits and goes on with the loop", async () => {
    const t = loopDeps({
      tasks: [task(1)],
      processTask: async () => {
        throw new Error("database went away");
      }
    });
    t.deps.sleep = async (ms) => {
      t.record.push(["sleep", ms]);
      t.stop.abort();
    };
    await runWorkerLoop(t.deps);
    assert.ok(t.lines.some(([level, msg]) => level === "error" && msg === "task failed"));
    assert.deepEqual(t.record.filter(([kind]) => kind === "sleep"), [["sleep", 1000]]);
  });

  it("exits at once when the job is stopped or finished, without claiming", async () => {
    for (const status of ["stopped", "finished"]) {
      const t = loopDeps({ tasks: [task(1)], job: { status, budget_usd: "10" } });
      assert.equal(await runWorkerLoop(t.deps), `job_${status}`);
      assert.equal(t.record.length, 0);
    }
  });

  it("exits when the job row is gone", async () => {
    const t = loopDeps();
    t.deps.getJob = async () => null;
    assert.equal(await runWorkerLoop(t.deps), "job_missing");
  });

  it("stops the job with reason 'budget' when the spend reaches the budget", async () => {
    const t = loopDeps({ tasks: [task(1)], spent: 10, job: { status: "running", budget_usd: "10.00" } });
    assert.equal(await runWorkerLoop(t.deps), "budget");
    assert.deepEqual(t.record.filter(([kind]) => kind === "stopJob"), [["stopJob", "budget"]]);
    assert.ok(!t.record.some(([kind]) => kind === "processTask"));
    assert.ok(t.record.some(([kind, e]) => kind === "event" && e.kind === "job_stopped" && e.detail.reason === "budget"));
  });

  it("lets a running task finish its step when the job stops, then exits", async () => {
    let status = "running";
    const t = loopDeps({
      tasks: [task(1)],
      processTask: async (/** @type {any} */ _task, /** @type {{ shouldStop: () => Promise<boolean> }} */ control) => {
        assert.equal(await control.shouldStop(), false);
        status = "stopped";
        assert.equal(await control.shouldStop(), true);
        return { outcome: "stopped" };
      }
    });
    t.deps.getJob = async () => ({ ...t.job, status });
    assert.equal(await runWorkerLoop(t.deps), "job_stopped");
  });

  it("stops claiming after SIGTERM, and a running task is told to stop", async () => {
    const t = loopDeps({
      tasks: [task(1), task(1, "8")],
      processTask: async (/** @type {any} */ _task, /** @type {{ shouldStop: () => Promise<boolean> }} */ control) => {
        t.stop.abort();
        assert.equal(await control.shouldStop(), true);
        return { outcome: "stopped" };
      }
    });
    assert.equal(await runWorkerLoop(t.deps), "sigterm");
    assert.equal(t.record.filter(([kind]) => kind === "event").length, 1, "the second task was never claimed");
  });

  it("jobStopReason lets a running job with budget left go on", async () => {
    const t = loopDeps({ spent: 9.99 });
    assert.equal(await jobStopReason(t.deps), null);
  });
});

describe("worker/main: start-up", () => {
  /**
   * @param {Partial<Parameters<typeof startWorker>[0]>} [overrides]
   */
  async function start(overrides = {}) {
    /** @type {Array<{ text: string, values: any[] }>} */
    const queries = [];
    const pool = {
      query: async (/** @type {string} */ text, /** @type {any[]} */ values) => {
        queries.push({ text, values });
        return { rows: [], rowCount: 1 };
      }
    };
    const { log, lines } = fakeLog();
    /** @type {string[]} */
    const pruned = [];
    const result = await startWorker({
      config: CONFIG,
      pool,
      log,
      openRuns: async () => [],
      prune: async (repoDir) => {
        pruned.push(repoDir);
        return ["task-1-t1"];
      },
      checkTirion: async () => ({ tirionOk: true, vortexOk: true, detail: "" }),
      ...overrides
    });
    return { result, queries, lines, pruned };
  }

  it("prunes stale worktrees, registers the worker with tirion_ok and vortex_ok, and records worker_start", async () => {
    const { queries, pruned, lines } = await start();
    assert.deepEqual(pruned, [CONFIG.targetRepoDir]);
    const upsert = queries.find((q) => /INSERT INTO workers/.test(q.text));
    assert.deepEqual([upsert?.values[0], upsert?.values[2], upsert?.values[3]], ["worker-t", true, true]);
    const event = queries.find((q) => /INSERT INTO events/.test(q.text));
    assert.equal(event?.values[0], "5");
    assert.equal(event?.values[4], "worker_start");
    assert.deepEqual(JSON.parse(event?.values[5]).pruned, ["task-1-t1"]);
    assert.ok(lines.some(([, msg]) => msg === "worker_start"));
  });

  it("starts with vortex_ok false and a logged reason when `tirion vortex status` fails", async () => {
    const { queries, lines } = await start({
      checkTirion: async () => ({ tirionOk: false, vortexOk: false, detail: "could not run tirion: ENOENT" })
    });
    const upsert = queries.find((q) => /INSERT INTO workers/.test(q.text));
    assert.deepEqual([upsert?.values[2], upsert?.values[3]], [false, false]);
    const warning = lines.find(([level]) => level === "warn");
    assert.equal(warning?.[2].reason, "could not run tirion: ENOENT");
  });

  it("logs the Omega runs it may resume: run id and completed nodes", async () => {
    const run = { runId: "task-7", status: "waiting", phase: "after_superstep", superstep: 2, completed: ["start", "route", "fix"], next: ["verify"] };
    const { queries, lines } = await start({ openRuns: async () => [run] });
    const event = queries.find((q) => /INSERT INTO events/.test(q.text));
    assert.deepEqual(JSON.parse(event?.values[5]).omega_runs, [run]);
    assert.deepEqual(lines.find(([, msg]) => msg === "worker_start")?.[2].omegaRuns, [run]);
  });
});

describe("worker/main: heartbeat log, stop handler, entry point", () => {
  it("writes a log line at every interval, busy or idle", async () => {
    const { log, lines } = fakeLog();
    const activity = { taskId: /** @type {string|null} */ (null) };
    const stop = startLogHeartbeat({ log, intervalMs: 5, activity });
    await waitFor(async () => lines.length >= 2, { what: "two log heartbeats" });
    activity.taskId = "9";
    const before = lines.length;
    await waitFor(async () => lines.length > before + 1, { what: "heartbeats while busy" });
    stop();
    assert.deepEqual(lines[0], ["info", "heartbeat", { task: null, idle: true }]);
    assert.deepEqual(lines.at(-1)?.[2], { task: "9", idle: false });
  });

  it("SIGTERM aborts the stop signal, and the process exits once the grace period is over", async () => {
    const stop = new AbortController();
    const { log, lines } = fakeLog();
    const signals = new EventEmitter();
    /** @type {number[]} */
    const exits = [];
    installStopHandler({ stop, logger: log, graceMs: 10, exit: (code) => exits.push(code), signals });
    assert.equal(stop.signal.aborted, false);
    signals.emit("SIGTERM");
    assert.equal(stop.signal.aborted, true);
    await waitFor(async () => exits.length > 0, { what: "the forced exit" });
    assert.deepEqual(exits, [0]);
    assert.ok(lines.some(([, msg, fields]) => msg === "worker_stop" && fields.forced === true));
  });

  it("does not force an exit when the loop ended inside the grace period", async () => {
    const stop = new AbortController();
    const { log } = fakeLog();
    const signals = new EventEmitter();
    /** @type {number[]} */
    const exits = [];
    const cancel = installStopHandler({ stop, logger: log, graceMs: 20, exit: (code) => exits.push(code), signals });
    signals.emit("SIGTERM");
    cancel();
    await sleepUnlessAborted(60);
    assert.deepEqual(exits, []);
  });

  it("refuses to start without its configuration or without a job", async () => {
    /** @type {string[]} */
    const written = [];
    const stderr = { write: (/** @type {string} */ text) => written.push(text) && true };
    assert.equal(await main({}, { stderr }), 1);
    assert.match(written[0], /Missing required configuration: DATABASE_URL/);

    const env = {
      DATABASE_URL: "postgres://user:pass@localhost:5432/db", WORKER_ID: "w", SONAR_TOKEN: "t", SONAR_ORGANIZATION: "o",
      SONAR_PROJECT_KEY: "p", GITHUB_TOKEN: "g", GITHUB_REPO: "bot/async"
    };
    assert.equal(await main(env, { stderr }), 1);
    assert.match(written[1], /JOB_ID/);
  });
});

describe("worker/tirion: checkTirionStatus", () => {
  const FAKE_TIRION = fileURLToPath(new URL("./fixtures/fake-tirion.js", import.meta.url));

  it("reports tirion and vortex ready when `tirion vortex status` exits 0", async () => {
    const status = await checkTirionStatus({ command: FAKE_TIRION, env: { ...process.env, FAKE_TIRION_VORTEX_EXIT: "0" } });
    assert.deepEqual(status, { tirionOk: true, vortexOk: true, detail: "" });
  });

  it("reports vortex not ready, with a reason, when the status command fails", async () => {
    const status = await checkTirionStatus({ command: FAKE_TIRION, env: { ...process.env, FAKE_TIRION_VORTEX_EXIT: "3" } });
    assert.equal(status.tirionOk, true);
    assert.equal(status.vortexOk, false);
    assert.match(status.detail, /vortex is not ready/);
  });

  it("reports both not ready, never throws, when the program is missing", async () => {
    const status = await checkTirionStatus({ command: "/nonexistent/tirion" });
    assert.deepEqual([status.tirionOk, status.vortexOk], [false, false]);
    assert.match(status.detail, /could not run/);
  });

  it("reports a timeout", async () => {
    const status = await checkTirionStatus({ command: FAKE_TIRION, env: { ...process.env, FAKE_TIRION_SLEEP_MS: "0", FAKE_TIRION_IGNORE_SIGTERM: "0" }, timeoutMs: 1 });
    assert.equal(status.vortexOk, false);
  });
});
