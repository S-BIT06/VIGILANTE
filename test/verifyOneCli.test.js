// @ts-check
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadDatabaseUrl } from "../src/shared/config.js";
import { createPool, markIssuesVerified } from "../src/shared/db.js";
import { migrate } from "../src/shared/migrate.js";
import { EXIT_FAILED, EXIT_OK, EXIT_RETRYABLE, EXIT_USAGE, main } from "../src/worker/verifyOneCli.js";

const CLI_PATH = fileURLToPath(new URL("../src/worker/verifyOneCli.js", import.meta.url));
const GITHUB_TOKEN = "ghp_" + "e".repeat(36);
const COMMIT = "d".repeat(40);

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
    GITHUB_REPO: "bot/async",
    HEARTBEAT_MS: "5",
    ...extra
  };
}

describe("worker/verifyOneCli without a database", () => {
  it("lists every missing variable and fails, with no output and no token", async () => {
    const out = capture();
    const err = capture();
    const code = await main(["--task", "1"], { env: {}, stdout: out.stream, stderr: err.stream });
    assert.equal(code, EXIT_FAILED);
    assert.equal(out.text(), "");
    assert.equal(
      err.text(),
      "verify-one: Missing required configuration: DATABASE_URL, WORKER_ID, SONAR_TOKEN, SONAR_ORGANIZATION, SONAR_PROJECT_KEY, GITHUB_TOKEN, GITHUB_REPO\n"
    );
  });

  it("prints the usage for --help when the configuration is complete", async () => {
    const out = capture();
    const code = await main(["--help"], { env: validEnv(), stdout: out.stream, stderr: capture().stream });
    assert.equal(code, EXIT_OK);
    assert.match(out.text(), /Usage: npm run verify-one -- --task <id>/);
  });

  it("rejects unknown flags and a missing or bad task id with the usage text", async () => {
    for (const argv of [["--bogus"], [], ["--task", "abc"], ["--task", "0"], ["--task", "-3"], ["--task"]]) {
      const err = capture();
      const code = await main(argv, { env: validEnv(), stdout: capture().stream, stderr: err.stream });
      assert.equal(code, EXIT_USAGE, JSON.stringify(argv));
      assert.match(err.text(), /Usage: npm run verify-one/, JSON.stringify(argv));
    }
  });

  it("exits non-zero with the config error and no stack trace when started as a script", () => {
    const run = spawnSync(process.execPath, [CLI_PATH, "--task", "1"], { env: { PATH: process.env.PATH ?? "" }, encoding: "utf8" });
    assert.equal(run.status, EXIT_FAILED);
    assert.match(run.stderr, /^verify-one: Missing required configuration: DATABASE_URL, WORKER_ID, SONAR_TOKEN/);
    assert.doesNotMatch(run.stderr, /\n\s+at /);
    assert.equal(run.stdout, "");
    assert.ok(!run.stderr.includes("npm_config"));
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
    assert.match(err.text(), /^verify-one: connection failed for \[REDACTED\]\n$/);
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
const skip = databaseUrl ? false : "DATABASE_URL is not set: verifyOneCli database tests need a real PostgreSQL";

describe("worker/verifyOneCli main with a database", { skip }, () => {
  /** @type {import("pg").Pool} */
  let pool;
  /** @type {string} */
  let jobId;

  before(async () => {
    pool = createPool(/** @type {string} */ (databaseUrl));
    await migrate(pool);
    const { rows } = await pool.query(
      `INSERT INTO jobs (repo, window_start, window_end, budget_usd, status)
       VALUES ('bot/async', now(), now() + interval '8 hours', 10, 'running') RETURNING id`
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
   * @param {{ file: string, branch?: string|null, commit?: string|null, attempts?: number }} options
   * @returns {Promise<string>}
   */
  async function createTask({ file, branch = "fix/task-1-t1", commit = COMMIT, attempts = 0 }) {
    const { rows } = await pool.query(
      "INSERT INTO tasks (job_id, file, branch, commit, step, attempts) VALUES ($1, $2, $3, $4, 'pushed', $5) RETURNING id",
      [jobId, file, branch, commit, attempts]
    );
    const taskId = rows[0].id;
    const issues = [
      ["k1", 10, false],
      ["k2", 40, false],
      ["k3", 99, true]
    ];
    for (const [key, line, deferred] of issues) {
      await pool.query(
        `INSERT INTO task_issues (task_id, job_id, issue_key, rule, rule_name, message, file, line, deferred)
         VALUES ($1, $2, $3, 'S3504', 'var declarations', 'Replace this var.', $4, $5, $6)`,
        [taskId, jobId, `${file}:${taskId}:${key}`, file, line, deferred]
      );
    }
    return taskId;
  }

  /**
   * Fake wiring for the verifier's outside world and for GitHub. The real database is used.
   * @param {{ seen: any, prResult?: "opened"|"fenced" }} options
   * @returns {Partial<import("../src/worker/verifyOneCli.js").CliOptions>}
   */
  function wiring({ seen, prResult = "opened" }) {
    return {
      findWorktree: async (args) => {
        seen.worktree = args;
        return "/repo/.worktrees/task-1-t1";
      },
      createVerifier: ({ pool: p, task, ticket }) => {
        seen.verifierTask = { id: task.id, ticket };
        return /** @type {any} */ ({
          projectKey: "proj",
          sonar: {},
          env: {},
          testCommandFor: async () => "npx mocha",
          runTests: async () => ({ exitCode: 0, timedOut: false, output: "" }),
          markIssuesVerified: (/** @type {any} */ args) => markIssuesVerified(p, args),
          removeWorktree: async () => {},
          now: () => 0,
          sleep: async () => {}
        });
      },
      createOpenPr: ({ pool: p, task, ticket }) => {
        seen.openPrTask = { id: task.id, ticket };
        return /** @type {any} */ ({
          repo: "bot/async",
          sonarHostUrl: "https://sonarcloud.io",
          projectKey: "proj",
          workerId: "worker-test",
          github: {
            listPrsByLabel: async () => [],
            createDraftPr: async () => ({ repo: "bot/async", number: 5, url: "https://github.com/bot/async/pull/5", isDraft: true, headRefName: "fix/task-1-t1", createdAt: "" }),
            markReady: async () => {},
            closePr: async () => {}
          },
          diffStat: async () => ({ added: 1, deleted: 1 }),
          fencedUpdate: async (/** @type {any} */ args) => (prResult === "fenced" ? false : (await import("../src/shared/db.js")).fencedUpdate(p, args)),
          recordEvent: async () => {},
          readTemplate: async () => "{file}"
        });
      }
    };
  }

  /**
   * Runs the CLI with the real `verify`: it passes (tests ok and a sonar that has everything), or
   * fails at the tests step.
   * @param {string} taskId
   * @param {"pass" | "tests_fail"} mode
   * @param {any} seen
   * @param {"opened"|"fenced"} [prResult]
   */
  async function runCli(taskId, mode, seen, prResult = "opened") {
    const out = capture();
    const err = capture();
    const base = wiring({ seen, prResult });
    const createVerifier = /** @type {NonNullable<typeof base.createVerifier>} */ (base.createVerifier);
    const code = await main(["--task", taskId], {
      env: validEnv({ DATABASE_URL: /** @type {string} */ (databaseUrl) }),
      stdout: out.stream,
      stderr: err.stream,
      ...base,
      createVerifier: (args) => {
        const deps = createVerifier(args);
        if (mode === "tests_fail") {
          deps.runTests = async () => ({ exitCode: 1, timedOut: false, output: "  1 failing\n  boom" });
          return deps;
        }
        deps.sonar = fakeSonar(args.task.id);
        return deps;
      }
    });
    return { code, out: out.text(), err: err.text() };
  }

  /**
   * A SonarQube with the commit analysed, a good gate and no issues anywhere.
   * @param {string|number} _taskId
   */
  function fakeSonar(_taskId) {
    return {
      projectAnalyses: async () => [{ key: "a", date: "", revision: COMMIT }],
      qualityGateStatus: async () => ({ status: "OK", conditions: [] }),
      searchIssues: async () => [],
      ceActivity: async () => []
    };
  }

  it("verifies, marks the issues, opens one PR, and records it on the task", async () => {
    const taskId = await createTask({ file: "lib/pass.js" });
    /** @type {any} */
    const seen = {};
    const { code, out, err } = await runCli(taskId, "pass", seen);
    assert.equal(code, EXIT_OK, err);
    assert.deepEqual(JSON.parse(out), { result: "pass", pr: { number: 5, url: "https://github.com/bot/async/pull/5" }, pr_result: "opened", closed: [] });
    assert.equal(seen.worktree.branch, "fix/task-1-t1");
    assert.equal(seen.worktree.commit, COMMIT);

    const task = (await pool.query("SELECT status, step, pr_url, owner FROM tasks WHERE id = $1", [taskId])).rows[0];
    assert.deepEqual(task, { status: "done", step: "pr_open", pr_url: "https://github.com/bot/async/pull/5", owner: "worker-test" });
    const issues = (await pool.query("SELECT issue_key, verified_fixed FROM task_issues WHERE task_id = $1 ORDER BY line", [taskId])).rows;
    assert.deepEqual(issues.map((row) => row.verified_fixed), [true, true, false], "the deferred issue is not touched");
  });

  it("returns the failure code and saves the reason and error for the repair attempt", async () => {
    const taskId = await createTask({ file: "lib/fail.js" });
    const { code, out } = await runCli(taskId, "tests_fail", {});
    assert.equal(code, EXIT_FAILED);
    assert.deepEqual(JSON.parse(out), { result: "fail", reason: "tests_failed", error: "  1 failing\n  boom" });
    const task = (await pool.query("SELECT status, step, reason, error, pr_url FROM tasks WHERE id = $1", [taskId])).rows[0];
    assert.deepEqual(task, { status: "running", step: "verifying", reason: "tests_failed", error: "  1 failing\n  boom", pr_url: null });
  });

  it("returns the retryable code when SonarQube never analyses the commit", async () => {
    const taskId = await createTask({ file: "lib/retry.js" });
    const out = capture();
    const base = wiring({ seen: {} });
    const createVerifier = /** @type {NonNullable<typeof base.createVerifier>} */ (base.createVerifier);
    const code = await main(["--task", taskId], {
      env: validEnv({ DATABASE_URL: /** @type {string} */ (databaseUrl) }),
      stdout: out.stream,
      stderr: capture().stream,
      ...base,
      createVerifier: (args) => {
        const deps = createVerifier(args);
        deps.sonar = { ...fakeSonar(args.task.id), projectAnalyses: async () => [{ key: "a", date: "", revision: "0".repeat(40) }] };
        deps.analysisTimeoutMs = 1;
        deps.now = (() => {
          let t = 0;
          return () => (t += 1);
        })();
        return deps;
      }
    });
    assert.equal(code, EXIT_RETRYABLE);
    assert.deepEqual(JSON.parse(out.text()), { result: "retryable", reason: "analysis_timeout" });
  });

  it("reports a fenced write when the PR step finds the ticket stale", async () => {
    const taskId = await createTask({ file: "lib/fenced.js" });
    const { code, out } = await runCli(taskId, "pass", {}, "fenced");
    assert.equal(code, EXIT_FAILED);
    assert.deepEqual(JSON.parse(out), { result: "fail", reason: "fenced" });
  });

  it("fails for a task with no pushed commit, and for an unknown task", async () => {
    const taskId = await createTask({ file: "lib/nocommit.js", branch: null, commit: null });
    const err = capture();
    const code = await main(["--task", taskId], {
      env: validEnv({ DATABASE_URL: /** @type {string} */ (databaseUrl) }),
      stdout: capture().stream,
      stderr: err.stream
    });
    assert.equal(code, EXIT_FAILED);
    assert.match(err.text(), /has no pushed commit; run execute-one first/);

    const unknown = capture();
    const unknownCode = await main(["--task", "999999999"], {
      env: validEnv({ DATABASE_URL: /** @type {string} */ (databaseUrl) }),
      stdout: capture().stream,
      stderr: unknown.stream
    });
    assert.equal(unknownCode, EXIT_FAILED);
    assert.match(unknown.text(), /task 999999999 not found/);
  });
});

describe("shared/db markIssuesVerified", { skip }, () => {
  /** @type {import("pg").Pool} */
  let pool;
  /** @type {string} */
  let jobId;
  /** @type {string} */
  let taskId;

  before(async () => {
    pool = createPool(/** @type {string} */ (databaseUrl));
    await migrate(pool);
    jobId = (await pool.query(
      `INSERT INTO jobs (repo, window_start, window_end, budget_usd, status)
       VALUES ('bot/async', now(), now() + interval '8 hours', 10, 'running') RETURNING id`
    )).rows[0].id;
    taskId = (await pool.query("INSERT INTO tasks (job_id, file, ticket) VALUES ($1, 'lib/v.js', nextval('ticket_seq')) RETURNING id", [jobId])).rows[0].id;
    for (const key of ["a", "b"]) {
      await pool.query(
        `INSERT INTO task_issues (task_id, job_id, issue_key, rule, rule_name, message, file, line)
         VALUES ($1, $2, $3, 'S3504', 'n', 'm', 'lib/v.js', 1)`,
        [taskId, jobId, `v-${taskId}-${key}`]
      );
    }
  });

  after(async () => {
    await pool.query("DELETE FROM task_issues WHERE job_id = $1", [jobId]);
    await pool.query("DELETE FROM tasks WHERE job_id = $1", [jobId]);
    await pool.query("DELETE FROM jobs WHERE id = $1", [jobId]);
    await pool.end();
  });

  it("writes nothing for a stale ticket, and marks the named issues for the current one", async () => {
    const { ticket } = (await pool.query("SELECT ticket FROM tasks WHERE id = $1", [taskId])).rows[0];
    const keys = [`v-${taskId}-a`, `v-${taskId}-b`];
    assert.equal(await markIssuesVerified(pool, { taskId, ticket: Number(ticket) + 1, issueKeys: keys }), false);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM task_issues WHERE task_id = $1 AND verified_fixed", [taskId])).rows[0].n, 0);

    assert.equal(await markIssuesVerified(pool, { taskId, ticket, issueKeys: [keys[0]] }), true);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM task_issues WHERE task_id = $1 AND verified_fixed", [taskId])).rows[0].n, 1);
    assert.equal(await markIssuesVerified(pool, { taskId, ticket, issueKeys: [] }), true);
  });
});
