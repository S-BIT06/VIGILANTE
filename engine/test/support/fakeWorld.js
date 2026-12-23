// @ts-check
import { execFileSync } from "node:child_process";
import { chmod, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createPool, insertTasks, listTasks } from "../../src/shared/db.js";
import { loadDatabaseUrl } from "../../src/shared/config.js";

/**
 * Test support, not a test: everything a real worker process needs to run without GitHub, SonarQube
 * or a Tirion account. A local bare git repository is the origin, `tirion` and `gh` on PATH are the
 * fakes of test/fixtures, and a job with queued tasks is written to the real PostgreSQL. The
 * command line at the bottom drives scripts/pull-the-plug.sh --fake.
 */

const FIXTURES = fileURLToPath(new URL("../fixtures/", import.meta.url));
const TIRION_JSONL = path.join(FIXTURES, "tirion-sample.jsonl");
export const FAKE_PROJECT_KEY = "fake_async";
export const FAKE_REPO = "bot/async";
const RULE = "javascript:S3504";

/**
 * @typedef {Object} FakeWorld
 * @property {string} dir
 * @property {string} originDir Bare repository: the "fork" the workers push to.
 * @property {string} jobId
 * @property {string[]} taskIds
 * @property {string[]} files Source file of each task, in task order.
 * @property {string[]} workerIds
 */

/**
 * @param {string[]} args
 * @param {string} cwd
 * @returns {string}
 */
function git(args, cwd) {
  return execFileSync("git", ["-c", "user.name=seed", "-c", "user.email=seed@example.com", "-c", "init.defaultBranch=main", ...args], {
    cwd,
    encoding: "utf8"
  });
}

/**
 * @param {string} dir
 * @param {number} count
 * @returns {Promise<string[]>} The source files written, one per task.
 */
async function seedRepository(dir, count) {
  const files = [];
  await mkdir(path.join(dir, "lib"), { recursive: true });
  await mkdir(path.join(dir, "test"), { recursive: true });
  await writeFile(path.join(dir, "package.json"), JSON.stringify({ name: "fake-async", version: "0.0.0", private: true }));
  await writeFile(path.join(dir, ".gitignore"), "node_modules/\n.worktrees/\n");
  for (let n = 1; n <= count; n++) {
    files.push(`lib/f${n}.js`);
    await writeFile(path.join(dir, `lib/f${n}.js`), `var value = ${n};\nmodule.exports = value;\n`);
    await writeFile(path.join(dir, `test/f${n}.js`), `const assert = require("node:assert");\nassert.equal(require("../lib/f${n}.js"), ${n});\n`);
  }
  return files;
}

/**
 * The target repo needs `npx mocha <test file>` to work offline: a tiny `mocha` in node_modules/.bin
 * that requires each file it is given. The Executor links node_modules into every worktree.
 * @param {string} repoDir
 */
async function installFakeMocha(repoDir) {
  const bin = path.join(repoDir, "node_modules", ".bin");
  await mkdir(bin, { recursive: true });
  const script = path.join(bin, "mocha");
  await writeFile(script, '#!/usr/bin/env node\nfor (const file of process.argv.slice(2)) require(require("node:path").resolve(file));\nconsole.log("fake mocha: ok");\n');
  await chmod(script, 0o755);
}

/**
 * Builds the origin, one clone per worker, the fake programs, and a running job with one queued task per file.
 * @param {{ pool: import("pg").Pool, dir: string, taskCount?: number, workerIds?: string[], pushDelaySeconds?: number }} options
 *   pushDelaySeconds makes every push to the origin take that long (a post-receive hook sleeps), so a
 *   run can be killed while a task is at step "pushed".
 * @returns {Promise<FakeWorld>}
 */
export async function createFakeWorld({ pool, dir, taskCount = 1, workerIds = ["worker-a"], pushDelaySeconds = 0 }) {
  const originDir = path.join(dir, "origin.git");
  const seedDir = path.join(dir, "seed");
  await mkdir(seedDir, { recursive: true });
  git(["init", "--bare", originDir], dir);
  git(["init"], seedDir);
  const files = await seedRepository(seedDir, taskCount);
  git(["add", "-A"], seedDir);
  git(["commit", "-m", "seed"], seedDir);
  git(["push", originDir, "HEAD:refs/heads/main"], seedDir);
  if (pushDelaySeconds > 0) {
    const hook = path.join(originDir, "hooks", "post-receive");
    await writeFile(hook, `#!/bin/sh\nsleep ${pushDelaySeconds}\n`);
    await chmod(hook, 0o755);
  }
  for (const workerId of workerIds) {
    const target = path.join(dir, workerId, "target");
    await mkdir(path.dirname(target), { recursive: true });
    git(["clone", originDir, target], dir);
    await installFakeMocha(target);
  }
  const binDir = path.join(dir, "bin");
  await mkdir(binDir, { recursive: true });
  await symlink(path.join(FIXTURES, "fake-tirion.js"), path.join(binDir, "tirion"));
  await symlink(path.join(FIXTURES, "fake-gh.js"), path.join(binDir, "gh"));

  const { rows } = await pool.query(
    `INSERT INTO jobs (repo, window_start, window_end, budget_usd, status)
     VALUES ($1, now(), now() + interval '8 hours', 10, 'running') RETURNING id`,
    [FAKE_REPO]
  );
  const jobId = rows[0].id;
  await insertTasks(
    pool,
    jobId,
    files.map((file, index) => ({
      file,
      issues: [{ issueKey: `fake-issue-${jobId}-${index + 1}`, rule: RULE, ruleName: "var should be replaced by let or const", message: "Replace this var.", line: 1 }]
    }))
  );
  const taskIds = (await listTasks(pool, jobId)).map((task) => task.id);
  const world = { dir, originDir, jobId, taskIds, files, workerIds };
  await writeFile(path.join(dir, "world.json"), JSON.stringify(world));
  return world;
}

/**
 * @param {FakeWorld} world
 * @returns {string}
 */
export function readyFile(world) {
  return path.join(world.dir, "analysis-ready");
}

/** @param {FakeWorld} world */
export async function markAnalysisReady(world) {
  await writeFile(readyFile(world), "ready\n");
}

/**
 * @param {FakeWorld} world
 * @returns {{ tirionRuns: string, ghState: string }} Files the fakes write to.
 */
export function fakeLogs(world) {
  return { tirionRuns: path.join(world.dir, "tirion-runs.jsonl"), ghState: path.join(world.dir, "gh-state.jsonl") };
}

/**
 * The environment of one worker process. The database URL comes from the caller's environment.
 * @param {FakeWorld} world
 * @param {string} workerId
 * @param {{ sonarPort: number, base?: NodeJS.ProcessEnv, extra?: Record<string, string> }} options
 * @returns {Record<string, string>}
 */
export function workerEnv(world, workerId, { sonarPort, base = process.env, extra = {} }) {
  const logs = fakeLogs(world);
  return {
    PATH: `${path.join(world.dir, "bin")}${path.delimiter}${base.PATH ?? ""}`,
    HOME: base.HOME ?? world.dir,
    // Omega's local sandbox refuses a temp folder that is a symlink (/tmp on macOS), so keep the caller's.
    ...(base.TMPDIR ? { TMPDIR: base.TMPDIR } : {}),
    DATABASE_URL: loadDatabaseUrl(base),
    WORKER_ID: workerId,
    JOB_ID: world.jobId,
    SONAR_TOKEN: "fake-sonar-token",
    SONAR_ORGANIZATION: "fake-org",
    SONAR_PROJECT_KEY: FAKE_PROJECT_KEY,
    SONAR_HOST_URL: `http://127.0.0.1:${sonarPort}`,
    GITHUB_TOKEN: "fake-github-token",
    GITHUB_REPO: FAKE_REPO,
    GITHUB_OWNER: "bot",
    TARGET_REPO_DIR: path.join(world.dir, workerId, "target"),
    OMEGA_HARNESS_DIR: path.join(world.dir, workerId, "omega"),
    LEASE_SECONDS: "3",
    HEARTBEAT_MS: "500",
    IDLE_SLEEP_MS: "300",
    ANALYSIS_POLL_MS: "300",
    PR_INTERVAL_MS: "1",
    FAKE_TIRION_JSONL: TIRION_JSONL,
    FAKE_TIRION_EDIT: "1",
    FAKE_TIRION_RUN_LOG: logs.tirionRuns,
    FAKE_GH_STATE: logs.ghState,
    ...extra
  };
}

/**
 * @param {string} file
 * @returns {Promise<any[]>} The JSON lines of a log file, or none when the file does not exist.
 */
export async function readJsonLines(file) {
  try {
    return (await readFile(file, "utf8")).split("\n").filter(Boolean).map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

/**
 * @param {FakeWorld} world
 * @returns {Promise<{ tirionRuns: number, prsCreated: number }>} How often the fakes were called to do work.
 */
export async function countWork(world) {
  const logs = fakeLogs(world);
  const state = await readJsonLines(logs.ghState);
  return {
    tirionRuns: (await readJsonLines(logs.tirionRuns)).length,
    prsCreated: state.filter((entry) => entry.op === "create").length
  };
}

/**
 * Removes the job and everything written for it. The workers' rows go too.
 * @param {import("pg").Pool} pool
 * @param {FakeWorld} world
 */
export async function removeFakeWorldRows(pool, world) {
  await pool.query("DELETE FROM events WHERE job_id = $1", [world.jobId]);
  await pool.query("DELETE FROM task_issues WHERE job_id = $1", [world.jobId]);
  await pool.query("DELETE FROM tasks WHERE job_id = $1", [world.jobId]);
  await pool.query("DELETE FROM jobs WHERE id = $1", [world.jobId]);
  await pool.query("DELETE FROM workers WHERE id = ANY($1::text[])", [world.workerIds]);
}

/**
 * @param {string} value
 * @returns {string} The value in single quotes, for `eval` in a shell script.
 */
function shellQuote(value) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/**
 * @param {string} dir
 * @returns {Promise<FakeWorld>}
 */
async function readWorld(dir) {
  return JSON.parse(await readFile(path.join(dir, "world.json"), "utf8"));
}

/**
 * Command line used by scripts/pull-the-plug.sh. Prints only what the script needs.
 * @param {string[]} argv
 * @param {Pick<NodeJS.WritableStream, "write">} out
 * @returns {Promise<number>}
 */
export async function cli(argv, out = process.stdout) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { dir: { type: "string" }, worker: { type: "string" }, port: { type: "string" } }
  });
  const [command] = positionals;
  const dir = /** @type {string} */ (values.dir);
  const pool = createPool(loadDatabaseUrl());
  try {
    if (command === "setup") {
      const world = await createFakeWorld({ pool, dir, taskCount: 1, workerIds: ["worker-a"], pushDelaySeconds: 4 });
      out.write(`export ORIGIN_DIR=${shellQuote(world.originDir)} JOB_ID=${world.jobId} TASK_ID=${world.taskIds[0]}\n`);
      return 0;
    }
    const world = await readWorld(dir);
    switch (command) {
      case "env": {
        const env = workerEnv(world, /** @type {string} */ (values.worker), { sonarPort: Number(values.port) });
        out.write(`${Object.entries(env).map(([name, value]) => `export ${name}=${shellQuote(value)}`).join("\n")}\n`);
        return 0;
      }
      case "ready":
        await markAnalysisReady(world);
        return 0;
      case "counts": {
        const work = await countWork(world);
        out.write(`tirion fix runs: ${work.tirionRuns}\npull requests created: ${work.prsCreated}\n`);
        return 0;
      }
      case "cleanup":
        await removeFakeWorldRows(pool, world);
        return 0;
      default:
        out.write("usage: fakeWorld.js setup|env|ready|counts|cleanup --dir <dir> [--worker <id> --port <n>]\n");
        return 2;
    }
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await cli(process.argv.slice(2));
}
