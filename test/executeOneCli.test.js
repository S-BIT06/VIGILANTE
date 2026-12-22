// @ts-check
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadDatabaseUrl } from "../src/shared/config.js";
import { createPool } from "../src/shared/db.js";
import { migrate } from "../src/shared/migrate.js";
import { claimTaskById, EXIT_FAILED, EXIT_OK, EXIT_RETRYABLE, EXIT_USAGE, main } from "../src/worker/executeOneCli.js";

const CLI_PATH = fileURLToPath(new URL("../src/worker/executeOneCli.js", import.meta.url));
const GITHUB_TOKEN = "ghp_" + "d".repeat(36);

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

/**
 * @param {Record<string, string>} [extra]
 * @returns {Record<string, string>}
 */
function validEnv(extra = {}) {
  return {
    DATABASE_URL: "postgres://user:pw@127.0.0.1:1/none",
    WORKER_ID: "worker-test",
    SONAR_TOKEN: "sonar-test-token",
    SONAR_ORGANIZATION: "org",
    SONAR_PROJECT_KEY: "proj",
    GITHUB_TOKEN,
    GITHUB_REPO: "owner/async",
    HEARTBEAT_MS: "5",
    ...extra
  };
}

/**
 * Executor dependencies that never touch git or Tirion. `outcome` decides the result.
 * @param {{ outcome: "pushed" | "retryable" | "failed" | "skipped", seen: any[] }} options
 * @returns {import("../src/worker/executeOneCli.js").CliOptions["createDeps"]}
 */
function depsFactory({ outcome, seen }) {
  return ({ log }) => {
    log?.("deps created", { outcome });
    return {
      repoDir: "/repo",
      baseRef: "origin/main",
      timeoutSec: 1,
      maxDiffLines: 30,
      accessArgs: [],
      tirionEnv: {},
      testCommandFor: async () => (outcome === "skipped" ? null : "npx mocha test/map.js"),
      fencedUpdate: async () => true,
      prepareWorktree: async () => ({ dir: "/repo/.worktrees/task-1-t1", branch: "fix/task-1-t1" }),
      installSettings: async () => {},
      removeWorktree: async () => {},
      loadAutofix: async () => ({}),
      autofix: async () => ({ ok: false, reason: "not used" }),
      restoreFile: async () => {},
      readWorktreeFile: async () => "var a = 1;\n",
      countChangedLines: async () => 2,
      renderFixPrompt: async (args) => {
        seen.push(args);
        return "/tmp/prompt.txt";
      },
      removePrompt: async () => {},
      runTirion: async () => {
        await new Promise((resolve) => setTimeout(resolve, 40));
        const base = { exitCode: 0, timedOut: false, finalText: "", tokens: { input: 0, output: 0 }, costUsd: 0, errorText: "", badLines: 0, outcome: "completed" };
        if (outcome === "retryable") return { ...base, kind: /** @type {const} */ ("quota"), exitCode: 1 };
        if (outcome === "failed") return { ...base, kind: /** @type {const} */ ("error"), exitCode: 1, errorText: "boom" };
        return { ...base, kind: /** @type {const} */ ("ok") };
      },
      checkDiff: async () => ({ ok: true }),
      commit: async () => "c".repeat(40),
      push: async () => {}
    };
  };
}

describe("worker/executeOneCli without a database", () => {
  it("lists every missing variable and fails, with no output and no token", async () => {
    const out = capture();
    const err = capture();
    const code = await main(["--task", "1"], { env: {}, stdout: out.stream, stderr: err.stream });
    assert.equal(code, EXIT_FAILED);
    assert.equal(out.text(), "");
    assert.equal(
      err.text(),
      "execute-one: Missing required configuration: DATABASE_URL, WORKER_ID, SONAR_TOKEN, SONAR_ORGANIZATION, SONAR_PROJECT_KEY, GITHUB_TOKEN, GITHUB_REPO\n"
    );
  });

  it("prints the usage for --help when the configuration is complete", async () => {
    const out = capture();
    const code = await main(["--help"], { env: validEnv(), stdout: out.stream, stderr: capture().stream });
    assert.equal(code, EXIT_OK);
    assert.match(out.text(), /Usage: npm run execute-one -- --task <id>/);
  });

  it("rejects unknown flags and a missing or bad task id with the usage text", async () => {
    for (const argv of [["--bogus"], [], ["--task", "abc"], ["--task", "0"], ["--task", "-3"], ["--task"]]) {
      const err = capture();
      const code = await main(argv, { env: validEnv(), stdout: capture().stream, stderr: err.stream });
      assert.equal(code, EXIT_USAGE, JSON.stringify(argv));
      assert.match(err.text(), /Usage: npm run execute-one/, JSON.stringify(argv));
    }
  });

  it("exits non-zero with the config error and no stack trace when started as a script", () => {
    const run = spawnSync(process.execPath, [CLI_PATH, "--task", "1"], { env: { PATH: process.env.PATH ?? "" }, encoding: "utf8" });
    assert.equal(run.status, EXIT_FAILED);
    assert.match(run.stderr, /^execute-one: Missing required configuration: DATABASE_URL, WORKER_ID, SONAR_TOKEN/);
    assert.doesNotMatch(run.stderr, /\n\s+at /);
    assert.equal(run.stdout, "");
  });

  it("masks the token when the database fails with a message that contains it", async () => {
    const err = capture();
    const pool = {
      query: async () => {
        throw new Error(`connection failed for ${GITHUB_TOKEN}`);
      },
      end: async () => {}
    };
    const code = await main(["--task", "1"], { env: validEnv(), stdout: capture().stream, stderr: err.stream, pool });
    assert.equal(code, EXIT_FAILED);
    assert.match(err.text(), /^execute-one: connection failed for \[REDACTED\]\n$/);
  });

  it("fails when the task does not exist, and when it cannot be claimed", async () => {
    const missing = capture();
    const noRows = { query: async () => ({ rows: [], rowCount: 0 }), end: async () => {} };
    assert.equal(await main(["--task", "5"], { env: validEnv(), stdout: capture().stream, stderr: missing.stream, pool: noRows }), EXIT_FAILED);
    assert.match(missing.text(), /task 5 not found/);

    const held = capture();
    const existsButNotClaimable = {
      query: async (/** @type {string} */ text) => (text.startsWith("SELECT 1") ? { rows: [{}], rowCount: 1 } : { rows: [], rowCount: 0 }),
      end: async () => {}
    };
    assert.equal(await main(["--task", "5"], { env: validEnv(), stdout: capture().stream, stderr: held.stream, pool: existsButNotClaimable }), EXIT_FAILED);
    assert.match(held.text(), /task 5 is not claimable/);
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
const skip = databaseUrl ? false : "DATABASE_URL is not set: executeOneCli database tests need a real PostgreSQL";

describe("worker/executeOneCli main with a database", { skip }, () => {
  /** @type {import("pg").Pool} */
  let pool;
  /** @type {string} */
  let jobId;
  /** @type {string[]} */
  const taskIds = [];

  before(async () => {
    pool = createPool(/** @type {string} */ (databaseUrl));
    await migrate(pool);
    const { rows } = await pool.query(
      `INSERT INTO jobs (repo, window_start, window_end, budget_usd, status)
       VALUES ('owner/async', now(), now() + interval '8 hours', 10, 'running') RETURNING id`
    );
    jobId = rows[0].id;
  });

  after(async () => {
    await pool.query("DELETE FROM events WHERE job_id = $1", [jobId]);
    await pool.query("DELETE FROM task_issues WHERE job_id = $1", [jobId]);
    await pool.query("DELETE FROM tasks WHERE job_id = $1", [jobId]);
    await pool.query("DELETE FROM jobs WHERE id = $1", [jobId]);
    await pool.end();
  });

  /**
   * @param {{ file: string, attempts?: number, error?: string|null }} options
   * @returns {Promise<string>}
   */
  async function createTask({ file, attempts = 0, error = null }) {
    const { rows } = await pool.query(
      "INSERT INTO tasks (job_id, file, attempts, error) VALUES ($1, $2, $3, $4) RETURNING id",
      [jobId, file, attempts, error]
    );
    const taskId = rows[0].id;
    taskIds.push(taskId);
    const issues = [
      ["k2", "S3504", "later", "Second.", 20, false],
      ["k1", "S3504", "first", "First.", 5, false],
      ["k3", "S3504", "deferred", "Deferred.", 99, true]
    ];
    for (const [key, rule, ruleName, message, line, deferred] of issues) {
      await pool.query(
        `INSERT INTO task_issues (task_id, job_id, issue_key, rule, rule_name, message, file, line, deferred)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [taskId, jobId, `${file}:${taskId}:${key}`, rule, ruleName, message, file, line, deferred]
      );
    }
    return taskId;
  }

  it("claimTaskById claims a queued task once, with a new ticket, and not a task held by a live worker", async () => {
    const taskId = await createTask({ file: "lib/claim.js" });
    const first = await claimTaskById(pool, { taskId, workerId: "w1", leaseSeconds: 45 });
    assert.ok(first);
    assert.equal(first.status, "running");
    assert.equal(first.owner, "w1");
    assert.equal(first.claims, 1);
    assert.ok(first.ticket);
    assert.equal(await claimTaskById(pool, { taskId, workerId: "w2", leaseSeconds: 45 }), null);

    await pool.query("UPDATE tasks SET alive_until = now() - interval '1 second' WHERE id = $1", [taskId]);
    const takeover = await claimTaskById(pool, { taskId, workerId: "w2", leaseSeconds: 45 });
    assert.equal(takeover?.owner, "w2");
    assert.equal(takeover?.claims, 2);
    assert.ok(Number(takeover?.ticket) > Number(first.ticket));
  });

  it("claims the task, passes its issues in line order without the deferred one, and prints the result", async () => {
    const taskId = await createTask({ file: "lib/pushed.js" });
    /** @type {any[]} */
    const seen = [];
    const out = capture();
    const err = capture();
    const code = await main(["--task", taskId], {
      env: validEnv({ DATABASE_URL: /** @type {string} */ (databaseUrl) }),
      stdout: out.stream,
      stderr: err.stream,
      createDeps: depsFactory({ outcome: "pushed", seen })
    });
    assert.equal(code, EXIT_OK, err.text());
    assert.deepEqual(JSON.parse(out.text()), { result: "pushed", commit: "c".repeat(40), branch: "fix/task-1-t1", dir: "/repo/.worktrees/task-1-t1" });
    assert.equal(seen[0].file, "lib/pushed.js");
    assert.deepEqual(seen[0].issues.map((/** @type {any} */ i) => i.line), [5, 20]);
    assert.equal(seen[0].previousError, undefined);
    assert.match(err.text(), /"msg":"deps created"/);

    const { rows } = await pool.query("SELECT status, owner, claims FROM tasks WHERE id = $1", [taskId]);
    assert.deepEqual(rows[0], { status: "running", owner: "worker-test", claims: 1 });
  });

  it("returns the retryable code for quota and the failure code for a failed fix", async () => {
    const quotaTask = await createTask({ file: "lib/quota.js" });
    const quota = await main(["--task", quotaTask], {
      env: validEnv({ DATABASE_URL: /** @type {string} */ (databaseUrl) }),
      stdout: capture().stream,
      stderr: capture().stream,
      createDeps: depsFactory({ outcome: "retryable", seen: [] })
    });
    assert.equal(quota, EXIT_RETRYABLE);

    const failedTask = await createTask({ file: "lib/failed.js" });
    const failed = await main(["--task", failedTask], {
      env: validEnv({ DATABASE_URL: /** @type {string} */ (databaseUrl) }),
      stdout: capture().stream,
      stderr: capture().stream,
      createDeps: depsFactory({ outcome: "failed", seen: [] })
    });
    assert.equal(failed, EXIT_FAILED);

    const skippedTask = await createTask({ file: "lib/skipped.js" });
    const skipped = await main(["--task", skippedTask], {
      env: validEnv({ DATABASE_URL: /** @type {string} */ (databaseUrl) }),
      stdout: capture().stream,
      stderr: capture().stream,
      createDeps: depsFactory({ outcome: "skipped", seen: [] })
    });
    assert.equal(skipped, EXIT_OK);
  });

  it("gives a repair attempt the error of the first one", async () => {
    const taskId = await createTask({ file: "lib/repair.js", attempts: 1, error: "tests failed: 3 passing, 1 failing" });
    /** @type {any[]} */
    const seen = [];
    const code = await main(["--task", taskId], {
      env: validEnv({ DATABASE_URL: /** @type {string} */ (databaseUrl) }),
      stdout: capture().stream,
      stderr: capture().stream,
      createDeps: depsFactory({ outcome: "pushed", seen })
    });
    assert.equal(code, EXIT_OK);
    assert.equal(seen[0].previousError, "tests failed: 3 passing, 1 failing");
  });

  it("fails for a task id that is not in the database", async () => {
    const err = capture();
    const code = await main(["--task", "999999999"], {
      env: validEnv({ DATABASE_URL: /** @type {string} */ (databaseUrl) }),
      stdout: capture().stream,
      stderr: err.stream,
      createDeps: depsFactory({ outcome: "pushed", seen: [] })
    });
    assert.equal(code, EXIT_FAILED);
    assert.match(err.text(), /task 999999999 not found/);
  });
});
