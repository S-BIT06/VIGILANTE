// @ts-check
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadDatabaseUrl } from "../src/shared/config.js";
import { createJob, startJob, stopJob } from "../src/shared/db.js";
import { EXIT_FAILED, EXIT_OK, EXIT_USAGE, main, USAGE } from "../src/control/reportCli.js";
import { createIsolatedDatabase } from "./support/isolatedDb.js";

const CLI_PATH = fileURLToPath(new URL("../src/control/reportCli.js", import.meta.url));

/** @returns {{ stream: { write: (text: string) => boolean }, text: () => string }} */
function capture() {
  /** @type {string[]} */
  const chunks = [];
  return { stream: { write: (text) => (chunks.push(text), true) }, text: () => chunks.join("") };
}

describe("control/reportCli without a database", () => {
  it("lists the missing variables first, exits 1 and prints no stack trace, as a script", () => {
    const run = spawnSync(process.execPath, [CLI_PATH, "1"], { env: { PATH: process.env.PATH ?? "" }, encoding: "utf8" });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /^report: Missing required configuration: DATABASE_URL/);
    assert.doesNotMatch(run.stderr, /\n\s+at /);
  });

  const env = {
    DATABASE_URL: "postgres://u:p@127.0.0.1:1/none",
    SONAR_TOKEN: "t",
    SONAR_ORGANIZATION: "o",
    SONAR_PROJECT_KEY: "k",
    GITHUB_TOKEN: "g",
    GITHUB_REPO: "owner/repo"
  };

  it("prints the usage for --help", async () => {
    const out = capture();
    assert.equal(await main(["--help"], { env, stdout: out.stream }), EXIT_OK);
    assert.equal(out.text(), USAGE);
  });

  it("rejects a missing, a non-numeric and an unknown argument with the usage", async () => {
    for (const argv of [[], ["abc"], ["0"], ["--job", "-3"], ["--nope"]]) {
      const err = capture();
      assert.equal(await main(argv, { env, stderr: err.stream }), EXIT_USAGE, argv.join(" "));
      assert.match(err.text(), /Usage: npm run report/);
    }
  });

  it("fails with a masked message when the database cannot be reached", async () => {
    const err = capture();
    const code = await main(["1"], { env, stderr: err.stream, harnessDir: await mkdtemp(path.join(tmpdir(), "report-cli-harness-")) });
    assert.equal(code, EXIT_FAILED);
    assert.match(err.text(), /^report: /);
    assert.ok(!err.text().includes("u:p@"));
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
const skip = databaseUrl ? false : "DATABASE_URL is not set: report CLI tests need a real PostgreSQL";

describe("control/reportCli with a database", { skip }, () => {
  /** @type {Awaited<ReturnType<typeof createIsolatedDatabase>>} */
  let db;
  /** @type {string} */
  let workDir;

  before(async () => {
    db = await createIsolatedDatabase(/** @type {string} */ (databaseUrl), "report_cli_test");
    workDir = await mkdtemp(path.join(tmpdir(), "report-cli-"));
  });

  after(async () => {
    await db.drop();
    await rm(workDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await db.pool.query("TRUNCATE jobs, events, tasks, task_issues RESTART IDENTITY CASCADE");
  });

  /** @returns {NodeJS.ProcessEnv} */
  function envFor() {
    return {
      DATABASE_URL: db.url,
      SONAR_TOKEN: "t",
      SONAR_ORGANIZATION: "o",
      SONAR_PROJECT_KEY: "k",
      GITHUB_TOKEN: "g",
      GITHUB_REPO: "owner/repo",
      RUNS_DIR: path.join(workDir, "runs")
    };
  }

  /** @returns {Promise<string>} */
  async function newStoppedJob() {
    const job = await createJob(db.pool, {
      repo: "owner/async",
      windowStart: new Date("2026-12-20T17:30:00Z"),
      windowEnd: new Date("2026-12-21T01:30:00Z"),
      budgetUsd: 5,
      answers: {}
    });
    await startJob(db.pool, job.id);
    await stopJob(db.pool, job.id, "manual");
    return job.id;
  }

  it("writes the three files for the job id given as an argument, and again for --job", async () => {
    const id = await newStoppedJob();
    const harnessDir = path.join(workDir, "harness");
    for (const argv of [[id], ["--job", id]]) {
      const out = capture();
      const err = capture();
      const code = await main(argv, { env: envFor(), stdout: out.stream, stderr: err.stream, harnessDir, summarize: async () => null });
      assert.equal(code, EXIT_OK, err.text());
      assert.match(out.text(), new RegExp(`^report job ${id}: wrote 3 files to .*2026-12-20-job${id}\\n$`));
    }
    const report = await readFile(path.join(workDir, "runs", `2026-12-20-job${id}`, "report.md"), "utf8");
    assert.match(report, /Stop reason: manual/);
  });

  it("uses the summary function it is given, and not with --no-model", async () => {
    const id = await newStoppedJob();
    const harnessDir = path.join(workDir, "harness");
    const options = { env: envFor(), stdout: capture().stream, harnessDir, summarize: async () => "Summary from the test." };
    assert.equal(await main([id], options), EXIT_OK);
    const file = path.join(workDir, "runs", `2026-12-20-job${id}`, "report.md");
    assert.match(await readFile(file, "utf8"), /Summary from the test\./);
    assert.equal(await main([id, "--no-model"], options), EXIT_OK);
    assert.doesNotMatch(await readFile(file, "utf8"), /Summary from the test\./);
  });

  it("exits 1 and says so when the job does not exist", async () => {
    const err = capture();
    const code = await main(["424242"], { env: envFor(), stderr: err.stream, harnessDir: path.join(workDir, "harness") });
    assert.equal(code, EXIT_FAILED);
    assert.match(err.text(), /report: Job 424242 not found/);
  });
});
