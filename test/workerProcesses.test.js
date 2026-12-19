// @ts-check
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadDatabaseUrl } from "../src/shared/config.js";
import { createPool, getTask, listEvents } from "../src/shared/db.js";
import { migrate } from "../src/shared/migrate.js";
import { waitFor } from "../src/shared/time.js";
import { createFakeSonarServer, listen } from "./support/fakeSonarServer.js";
import { countWork, createFakeWorld, markAnalysisReady, readyFile, removeFakeWorldRows, workerEnv } from "./support/fakeWorld.js";

/**
 * Real worker processes (src/worker/main.js) against the real PostgreSQL, with a local bare git
 * repository as origin and fake tirion, gh and SonarQube. Nothing in the worker is replaced.
 */

const MAIN = fileURLToPath(new URL("../src/worker/main.js", import.meta.url));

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

describe("worker processes", { skip, timeout: 180_000 }, () => {
  /** @type {import("pg").Pool} */
  let pool;
  /** @type {import("node:http").Server} */
  let sonar;
  let sonarPort = 0;
  /** The fake SonarQube answers for whichever world the running test built. */
  const sonarTarget = { originDir: "", readyFile: /** @type {string|undefined} */ (undefined) };
  /** @type {string[]} */
  const tempDirs = [];
  /** @type {Array<import("node:child_process").ChildProcess>} */
  const children = [];
  /** @type {Array<import("./support/fakeWorld.js").FakeWorld>} */
  const worlds = [];

  before(async () => {
    pool = createPool(/** @type {string} */ (databaseUrl));
    await migrate(pool);
    sonar = createFakeSonarServer(sonarTarget);
    sonarPort = await listen(sonar);
  });

  after(async () => {
    for (const child of children) killGroup(child, "SIGKILL");
    await new Promise((resolve) => sonar.close(resolve));
    for (const world of worlds) await removeFakeWorldRows(pool, world);
    for (const dir of tempDirs) await rm(dir, { recursive: true, force: true });
    await pool.end();
  });

  /**
   * @param {import("node:child_process").ChildProcess} child
   * @param {NodeJS.Signals} signal
   */
  function killGroup(child, signal) {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
    try {
      process.kill(-child.pid, signal);
    } catch {
      // the group is already gone
    }
  }

  /**
   * @param {import("./support/fakeWorld.js").FakeWorld} world
   * @param {string} workerId
   * @returns {{ child: import("node:child_process").ChildProcess, exited: Promise<{ code: number|null, signal: NodeJS.Signals|null }>, output: () => string }}
   */
  function startWorker(world, workerId) {
    const child = spawn(process.execPath, [MAIN], {
      env: workerEnv(world, workerId, { sonarPort }),
      detached: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
    children.push(child);
    let text = "";
    child.stdout?.on("data", (chunk) => (text += chunk));
    child.stderr?.on("data", (chunk) => (text += chunk));
    const exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
    return { child, exited: /** @type {any} */ (exited), output: () => text };
  }

  /**
   * @param {{ taskCount: number, workerIds: string[], pushDelaySeconds?: number }} options
   */
  async function buildWorld({ taskCount, workerIds, pushDelaySeconds = 0 }) {
    const dir = await mkdtemp(path.join(tmpdir(), "worker-processes-"));
    tempDirs.push(dir);
    const world = await createFakeWorld({ pool, dir, taskCount, workerIds, pushDelaySeconds });
    worlds.push(world);
    sonarTarget.originDir = world.originDir;
    sonarTarget.readyFile = readyFile(world);
    return world;
  }

  /** @param {import("./support/fakeWorld.js").FakeWorld} world */
  const allDone = async (world) => {
    const rows = await Promise.all(world.taskIds.map((id) => getTask(pool, id)));
    return rows.every((row) => row?.status === "done");
  };

  it("two workers on one job never hold the same task: every task is claimed once and gets one PR", async () => {
    const world = await buildWorld({ taskCount: 4, workerIds: ["worker-a", "worker-b"] });
    await markAnalysisReady(world);
    const a = startWorker(world, "worker-a");
    const b = startWorker(world, "worker-b");
    try {
      await waitFor(() => allDone(world), { timeoutMs: 120_000, intervalMs: 200, what: `all tasks done\n${a.output()}\n${b.output()}` });
    } finally {
      killGroup(a.child, "SIGTERM");
      killGroup(b.child, "SIGTERM");
    }
    const [exitA, exitB] = await Promise.all([a.exited, b.exited]);
    assert.deepEqual([exitA.code, exitB.code], [0, 0], "SIGTERM ends a worker with exit code 0");

    for (const taskId of world.taskIds) {
      const row = await getTask(pool, taskId);
      assert.equal(row?.claims, 1, `task ${taskId} was claimed once`);
      assert.equal(row?.attempts, 0);
      const events = await listEvents(pool, taskId);
      assert.equal(new Set(events.map((event) => event.worker)).size, 1, `task ${taskId} was touched by one worker only`);
      assert.ok(!events.some((event) => event.kind === "fenced" || event.kind === "takeover"));
    }
    assert.deepEqual(await countWork(world), { tirionRuns: 4, prsCreated: 4 });
    const { rows } = await pool.query("SELECT id, tirion_ok, vortex_ok FROM workers WHERE id = ANY($1::text[]) ORDER BY id", [world.workerIds]);
    assert.deepEqual(rows, [
      { id: "worker-a", tirion_ok: true, vortex_ok: true },
      { id: "worker-b", tirion_ok: true, vortex_ok: true }
    ]);
  });

  it("kill -9 at step 'pushed' and a restart resume the task with one Tirion run and one PR", async () => {
    const world = await buildWorld({ taskCount: 1, workerIds: ["worker-a"], pushDelaySeconds: 2 });
    const [taskId] = world.taskIds;
    const first = startWorker(world, "worker-a");
    try {
      await waitFor(async () => (await getTask(pool, taskId))?.step === "pushed", { timeoutMs: 60_000, intervalMs: 20, what: "step pushed" });
    } catch (error) {
      throw new Error(`${error instanceof Error ? error.message : error}\nworker output:\n${first.output()}`);
    }

    killGroup(first.child, "SIGKILL");
    assert.equal((await first.exited).signal, "SIGKILL");
    assert.equal((await getTask(pool, taskId))?.step, "pushed", "the row says where the dead worker stopped");

    await markAnalysisReady(world);
    const second = startWorker(world, "worker-a");
    try {
      await waitFor(() => allDone(world), { timeoutMs: 60_000, intervalMs: 100, what: `the task done\n${second.output()}` });
    } finally {
      killGroup(second.child, "SIGTERM");
      await second.exited;
    }

    const row = await getTask(pool, taskId);
    assert.deepEqual([row?.status, row?.claims, row?.attempts], ["done", 2, 0]);
    assert.deepEqual(await countWork(world), { tirionRuns: 1, prsCreated: 1 });
    const events = await listEvents(pool, taskId);
    assert.equal(events.find((event) => event.kind === "takeover")?.detail.fromStep, "pushed");
    assert.equal(events.filter((event) => event.kind === "pr").length, 1);
    const newTicket = events.find((event) => event.kind === "takeover")?.ticket;
    assert.equal(row?.branch, `fix/task-${taskId}-t${newTicket}`, "the PR branch carries the new ticket");
  });
});
