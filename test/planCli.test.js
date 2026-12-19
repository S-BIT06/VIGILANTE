// @ts-check
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadDatabaseUrl } from "../src/shared/config.js";
import { createPool } from "../src/shared/db.js";
import { migrate } from "../src/shared/migrate.js";
import { EXIT_FAILED, EXIT_OK, EXIT_USAGE, formatCounts, main } from "../src/control/planCli.js";
import { buildScenario, createScenarioFetch, createTargetRepo } from "./support/fakeSonar.js";

const CLI_PATH = fileURLToPath(new URL("../src/control/planCli.js", import.meta.url));
const SONAR_TOKEN = "fake-test-token-not-a-secret";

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
    SONAR_TOKEN,
    SONAR_ORGANIZATION: "my-org",
    SONAR_PROJECT_KEY: "US-EPA-CAMD_easey-campd-ui",
    GITHUB_TOKEN: "fake-github-token",
    GITHUB_REPO: "owner/async",
    ...extra
  };
}

describe("control/planCli formatCounts", () => {
  it("prints the counts and the unsafe reasons in a stable order", () => {
    const text = formatCounts({
      found: 5,
      safe: 2,
      tasks: 1,
      deferred: 1,
      alreadyPlanned: 0,
      appended: 0,
      unsafeByReason: { no_tests: 1, excluded: 2 }
    });
    assert.equal(
      text,
      "found 5, safe 2, tasks 1, deferred 1, already planned 0\nunsafe by reason: excluded=2, no_tests=1"
    );
  });

  it("says none when nothing was unsafe", () => {
    const text = formatCounts({ found: 0, safe: 0, tasks: 0, deferred: 0, alreadyPlanned: 0, appended: 0, unsafeByReason: {} });
    assert.match(text, /unsafe by reason: none$/);
  });
});

describe("control/planCli main without a database", () => {
  it("lists every missing variable and returns a failure code, with no token printed", async () => {
    const out = capture();
    const err = capture();
    const code = await main(["--help"], { env: {}, stdout: out.stream, stderr: err.stream });
    assert.equal(code, EXIT_FAILED);
    assert.equal(out.text(), "");
    assert.equal(
      err.text(),
      "plan: Missing required configuration: DATABASE_URL, SONAR_TOKEN, SONAR_ORGANIZATION, SONAR_PROJECT_KEY, GITHUB_TOKEN, GITHUB_REPO\n"
    );
  });

  it("prints the usage for --help when the configuration is complete", async () => {
    const out = capture();
    const code = await main(["--help"], { env: validEnv(), stdout: out.stream, stderr: capture().stream });
    assert.equal(code, EXIT_OK);
    assert.match(out.text(), /Usage: npm run plan -- --job <id>/);
  });

  it("rejects unknown flags and a missing or bad job id with the usage text", async () => {
    for (const argv of [["--bogus"], [], ["--job", "abc"], ["--job", "0"], ["--job", "-3"], ["--job"]]) {
      const err = capture();
      const code = await main(argv, { env: validEnv(), stdout: capture().stream, stderr: err.stream });
      assert.equal(code, EXIT_USAGE, JSON.stringify(argv));
      assert.match(err.text(), /Usage: npm run plan/, JSON.stringify(argv));
    }
  });

  it("fails without leaking secrets when the database cannot be reached", async () => {
    const err = capture();
    const env = validEnv({ DATABASE_URL: "postgres://user:hunter2pw@127.0.0.1:1/none" });
    const code = await main(["--job", "1"], { env, stdout: capture().stream, stderr: err.stream });
    assert.equal(code, EXIT_FAILED);
    assert.match(err.text(), /^plan: /);
    assert.doesNotMatch(err.text(), /hunter2pw/);
  });

  it("exits non-zero with the config error and no stack trace when started as a script", () => {
    const run = spawnSync(process.execPath, [CLI_PATH, "--job", "1"], {
      env: { PATH: process.env.PATH ?? "" },
      encoding: "utf8"
    });
    assert.equal(run.status, EXIT_FAILED);
    assert.match(run.stderr, /^plan: Missing required configuration: DATABASE_URL, SONAR_TOKEN/);
    assert.doesNotMatch(run.stderr, /\n\s+at /);
    assert.equal(run.stdout, "");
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
const skip = databaseUrl ? false : "DATABASE_URL is not set: planCli database tests need a real PostgreSQL";

describe("control/planCli main with a database", { skip }, () => {
  /** @type {import("pg").Pool} */
  let pool;
  /** @type {string} */
  let workDir;
  /** @type {string} */
  let repoDir;
  /** @type {string[]} */
  const jobIds = [];
  /** @type {Awaited<ReturnType<typeof buildScenario>>} */
  let scenario;

  before(async () => {
    pool = createPool(/** @type {string} */ (databaseUrl));
    await migrate(pool);
    workDir = await mkdtemp(path.join(tmpdir(), "plancli-"));
    repoDir = path.join(workDir, "target");
    await createTargetRepo(repoDir);
    scenario = await buildScenario();
  });

  after(async () => {
    if (jobIds.length > 0) {
      await pool.query("DELETE FROM events WHERE job_id = ANY($1::bigint[])", [jobIds]);
      await pool.query("DELETE FROM task_issues WHERE job_id = ANY($1::bigint[])", [jobIds]);
      await pool.query("DELETE FROM tasks WHERE job_id = ANY($1::bigint[])", [jobIds]);
      await pool.query("DELETE FROM jobs WHERE id = ANY($1::bigint[])", [jobIds]);
    }
    await pool.end();
    await rm(workDir, { recursive: true, force: true });
  });

  /** @returns {Promise<string>} */
  async function createJob() {
    const { rows } = await pool.query(
      `INSERT INTO jobs (repo, window_start, window_end, budget_usd, status)
       VALUES ('owner/async', now(), now() + interval '8 hours', 10, 'running') RETURNING id`
    );
    jobIds.push(rows[0].id);
    return rows[0].id;
  }

  /**
   * @param {string[]} argv
   * @returns {Promise<{ code: number, out: string, err: string }>}
   */
  async function run(argv) {
    const out = capture();
    const err = capture();
    const code = await main(argv, {
      env: validEnv({ DATABASE_URL: /** @type {string} */ (databaseUrl) }),
      stdout: out.stream,
      stderr: err.stream,
      fetch: createScenarioFetch(scenario).fetch,
      harnessDir: path.join(workDir, "harness")
    });
    return { code, out: out.text(), err: err.text() };
  }

  it("plans a job through the Omega agent, prints the counts, and adds nothing the second time", async () => {
    const jobId = await createJob();

    const first = await run(["--job", jobId, "--repo-dir", repoDir]);
    assert.equal(first.err, "");
    assert.equal(first.code, EXIT_OK);
    assert.match(first.out, new RegExp(`^plan job ${jobId}: found 23, safe 11, tasks 4, deferred 2, already planned 0`));
    assert.match(first.out, /rule_denied=1/);
    const afterFirst = await pool.query("SELECT count(*)::int AS n FROM tasks WHERE job_id = $1", [jobId]);
    assert.equal(afterFirst.rows[0].n, 4);

    const second = await run(["--job", jobId, "--repo-dir", repoDir]);
    assert.equal(second.code, EXIT_OK);
    assert.match(second.out, /tasks 0, deferred 0, already planned 4/);
    const afterSecond = await pool.query(
      "SELECT (SELECT count(*) FROM tasks WHERE job_id = $1)::int AS tasks, (SELECT count(*) FROM task_issues WHERE job_id = $1)::int AS issues",
      [jobId]
    );
    assert.deepEqual(afterSecond.rows[0], { tasks: 4, issues: 11 });
  });

  it("reports an unknown job without a stack trace", async () => {
    const result = await run(["--job", "999999999", "--repo-dir", repoDir]);
    assert.equal(result.code, EXIT_FAILED);
    assert.equal(result.err, "plan: Job 999999999 not found\n");
  });

  it("reports a missing checkout from the agent as a failure", async () => {
    const jobId = await createJob();
    const result = await run(["--job", jobId, "--repo-dir", path.join(workDir, "missing")]);
    assert.equal(result.code, EXIT_FAILED);
    assert.match(result.err, /Target repo checkout not found/);
  });
});
