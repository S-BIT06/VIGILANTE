// @ts-check
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadDatabaseUrl } from "../src/shared/config.js";
import { upsertWorker } from "../src/shared/db.js";
import { exclusionsFrom } from "../src/control/planner.js";
import { EXIT_FAILED, EXIT_OK, EXIT_USAGE, formatChecklist, main, parseSubmitArgs } from "../src/control/prescan.js";
import { buildScenario, createTargetRepo } from "./support/fakeSonar.js";
import { createPrescanFetch } from "./support/fakeSonarPrescan.js";
import { createIsolatedDatabase } from "./support/isolatedDb.js";

const FAKE_GH = fileURLToPath(new URL("./fixtures/fake-gh.js", import.meta.url));
const CLI_PATH = fileURLToPath(new URL("../src/control/prescan.js", import.meta.url));
const NOW = new Date("2026-12-20T10:00:00Z");
const SONAR_TOKEN = "fake-test-token-not-a-secret";
const GITHUB_TOKEN = "fake-github-token-not-a-secret";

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

describe("control/prescan arguments", () => {
  it("reads the repo, repeatable exclusions, the budget and the window", () => {
    const { args, help } = parseSubmitArgs([
      "bot/async", "--exclude-file", "lib/a.js", "--exclude-file", "lib/a.js", "--exclude-file", "lib/b.js",
      "--exclude-rule", "S3504", "--exclude-rule", "javascript:S7773", "--budget-usd", "7.5", "--window", "22:00-06:00"
    ]);
    assert.equal(help, false);
    assert.deepEqual(args, {
      repo: "bot/async",
      excludedFiles: ["lib/a.js", "lib/b.js"],
      excludedRules: ["S3504", "S7773"],
      budgetUsd: 7.5,
      window: "22:00-06:00",
      repoDir: undefined
    });
  });

  it("defaults the budget to the configuration and the window to 23:00-07:00", () => {
    const { args } = parseSubmitArgs(["bot/async"]);
    assert.equal(args.budgetUsd, null);
    assert.equal(args.window, "23:00-07:00");
    assert.deepEqual([args.excludedFiles, args.excludedRules], [[], []]);
  });

  it("rejects a missing or malformed repo, a bad budget, a bad window and unknown flags", () => {
    const bad = [[], ["a/b", "c/d"], ["not-a-repo"], ["a/b", "--budget-usd", "0"], ["a/b", "--budget-usd", "lots"], ["a/b", "--window", "25:00-07:00"], ["a/b", "--bogus"]];
    for (const argv of bad) assert.throws(() => parseSubmitArgs(argv), Error, JSON.stringify(argv));
  });

  it("accepts --help without a repo", () => {
    assert.equal(parseSubmitArgs(["--help"]).help, true);
  });

  it("prints one line per item", () => {
    const text = formatChecklist([{ status: "PASS", label: "a" }, { status: "WARN", label: "b", detail: "why" }]);
    assert.equal(text, "PASS  a\nWARN  b: why");
  });
});

describe("control/prescan without a database", () => {
  it("lists every missing variable and exits 1 without a stack trace", () => {
    const run = spawnSync(process.execPath, [CLI_PATH, "bot/async"], { env: { PATH: process.env.PATH ?? "" }, encoding: "utf8" });
    assert.equal(run.status, EXIT_FAILED);
    assert.match(run.stderr, /^submit: Missing required configuration: DATABASE_URL, SONAR_TOKEN/);
    assert.doesNotMatch(run.stderr, /\n\s+at /);
    assert.equal(run.stdout, "");
  });

  it("reports usage errors with the usage text, after the configuration check", async () => {
    const env = {
      DATABASE_URL: "postgres://user:pw@127.0.0.1:1/none", SONAR_TOKEN, SONAR_ORGANIZATION: "o",
      SONAR_PROJECT_KEY: "k", GITHUB_TOKEN, GITHUB_REPO: "bot/async"
    };
    const err = capture();
    assert.equal(await main([], { env, stdout: capture().stream, stderr: err.stream }), EXIT_USAGE);
    assert.match(err.text(), /^submit: expected exactly one repo argument[\s\S]*Usage: npm run submit/);

    const out = capture();
    assert.equal(await main(["--help"], { env, stdout: out.stream, stderr: capture().stream }), EXIT_OK);
    assert.match(out.text(), /--exclude-file/);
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
const skip = databaseUrl ? false : "DATABASE_URL is not set: prescan database tests need a real PostgreSQL";

describe("control/prescan with a database", { skip }, () => {
  /** @type {Awaited<ReturnType<typeof createIsolatedDatabase>>} */
  let db;
  /** @type {string} */
  let workDir;
  /** @type {string} */
  let repoDir;
  /** @type {string} */
  let binDir;
  /** @type {Awaited<ReturnType<typeof buildScenario>>} */
  let scenario;

  before(async () => {
    db = await createIsolatedDatabase(/** @type {string} */ (databaseUrl), "prescan_test");
    workDir = await mkdtemp(path.join(tmpdir(), "prescan-"));
    repoDir = path.join(workDir, "target");
    await createTargetRepo(repoDir);
    binDir = path.join(workDir, "bin");
    await mkdir(binDir);
    await symlink(FAKE_GH, path.join(binDir, "gh"));
    scenario = await buildScenario();
  });

  after(async () => {
    await db.drop();
    await rm(workDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await db.pool.query("TRUNCATE jobs, workers, events, tasks, task_issues, plan_runs RESTART IDENTITY CASCADE");
  });

  /**
   * @param {{ id: string, tirionOk?: boolean, vortexOk?: boolean, ageSec?: number }} worker
   */
  async function addWorker({ id, tirionOk = true, vortexOk = true, ageSec = 0 }) {
    await upsertWorker(db.pool, { id, host: `host-${id}`, tirionOk, vortexOk });
    await db.pool.query("UPDATE workers SET last_seen = now() - make_interval(secs => $2) WHERE id = $1", [id, ageSec]);
  }

  async function addTwoWorkers() {
    await addWorker({ id: "worker-a" });
    await addWorker({ id: "worker-b" });
  }

  /**
   * @param {string[]} argv
   * @param {{ sonar?: Parameters<typeof createPrescanFetch>[1], gh?: Record<string, string>, env?: Record<string, string> }} [options]
   */
  async function submit(argv, { sonar, gh = {}, env = {} } = {}) {
    const out = capture();
    const err = capture();
    const code = await main(argv, {
      env: {
        DATABASE_URL: db.url, SONAR_TOKEN, SONAR_ORGANIZATION: "my-org", SONAR_PROJECT_KEY: scenario.projectKey,
        GITHUB_TOKEN, GITHUB_REPO: "bot/async", ...env
      },
      stdout: out.stream,
      stderr: err.stream,
      fetch: createPrescanFetch(scenario, sonar).fetch,
      ghEnv: { ...process.env, PATH: `${binDir}${path.delimiter}${process.env.PATH}`, ...gh },
      harnessDir: path.join(workDir, "harness"),
      now: () => NOW
    });
    return { code, out: out.text(), err: err.text() };
  }

  /** @returns {Promise<any[]>} */
  async function jobs() {
    return (await db.pool.query("SELECT * FROM jobs ORDER BY id")).rows;
  }

  it("prints a checklist and creates a submitted job with the answers the Planner reads", async () => {
    await addTwoWorkers();
    const result = await submit([
      "bot/async", "--repo-dir", repoDir, "--exclude-file", "lib/excluded.js", "--exclude-rule", "S7773",
      "--budget-usd", "4.5", "--window", "23:00-07:00"
    ]);

    assert.equal(result.code, EXIT_OK, result.out + result.err);
    for (const line of [
      /^PASS {2}Target is a fork owned by us: bot\/async$/m,
      /^PASS {2}Token can push to the fork$/m,
      /^PASS {2}GitHub Actions is enabled on the fork$/m,
      /^PASS {2}\.github\/workflows\/sonar\.yml exists on main$/m,
      /^PASS {2}SonarQube token is valid$/m,
      /^PASS {2}SonarQube project exists: /m,
      /^PASS {2}SonarQube has an analysis of main: 3 analyses$/m,
      /^WARN {2}Automatic Analysis: cannot be read through the API — confirm it is OFF in SonarQube Cloud \(Administration > Analysis Method\), or CI analyses will be rejected$/m,
      /^PASS {2}Planner dry run: would create 3 tasks from 10 safe issues \(23 found\), 2 deferred$/m,
      /^PASS {2}Worker worker-a is online: .*Tirion and Vortex ok$/m,
      /^PASS {2}Worker worker-b is online/m,
      /^PASS {2}Answers recorded: 1 excluded files, 1 excluded rules, budget \$4\.5, window 23:00-07:00 IST/m
    ]) {
      assert.match(result.out, line);
    }
    assert.doesNotMatch(result.out, /^FAIL/m);
    assert.equal(result.out.match(/^WARN/gm)?.length, 1, "the Automatic Analysis reminder is the only warning");

    const [job] = await jobs();
    assert.match(result.out, new RegExp(`Job ${job.id} submitted for bot/async\\. Start it with: npm run start -- ${job.id}`));
    assert.equal(job.status, "submitted");
    assert.equal(job.repo, "bot/async");
    assert.equal(Number(job.budget_usd), 4.5);
    assert.equal(job.window_start.toISOString(), "2026-12-20T17:30:00.000Z");
    assert.equal(job.window_end.toISOString(), "2026-12-21T01:30:00.000Z");
    assert.deepEqual(job.answers.excludedFiles, ["lib/excluded.js"]);
    assert.deepEqual(job.answers.excludedRules, ["S7773"]);
    const exclusions = exclusionsFrom(job.answers);
    assert.ok(exclusions.files.has("lib/excluded.js") && exclusions.rules.has("S7773"));

    const written = await db.pool.query("SELECT (SELECT count(*) FROM tasks)::int AS tasks, (SELECT count(*) FROM task_issues)::int AS issues, (SELECT count(*) FROM events)::int AS events");
    assert.deepEqual(written.rows[0], { tasks: 0, issues: 0, events: 0 }, "the dry run writes nothing");

    const log = JSON.parse(result.err.trim().split("\n").pop() ?? "");
    assert.equal(log.msg, "prescan");
    assert.equal(log.jobId, job.id);
    assert.equal(log.fail, 0);
    assert.ok(!result.out.includes(SONAR_TOKEN) && !result.err.includes(GITHUB_TOKEN));
  });

  it("uses the configured budget when --budget-usd is not given", async () => {
    await addTwoWorkers();
    const result = await submit(["bot/async", "--repo-dir", repoDir], { env: { BUDGET_USD: "12.5" } });
    assert.equal(result.code, EXIT_OK);
    assert.equal(Number((await jobs())[0].budget_usd), 12.5);
  });

  it("honours the excluded rule in the dry run and warns when nothing would be planned", async () => {
    await addTwoWorkers();
    const result = await submit(["bot/async", "--repo-dir", repoDir, "--exclude-rule", "S3504"]);
    assert.equal(result.code, EXIT_OK);
    assert.match(result.out, /^WARN {2}Planner dry run: would create 0 tasks from 0 safe issues \(23 found\), 0 deferred; the night would have nothing to do$/m);
    assert.equal((await jobs()).length, 1, "a warning does not block the job");
  });

  it("passes the Actions check from workflow runs when the token cannot read the Actions settings", async () => {
    await addTwoWorkers();
    const result = await submit(["bot/async", "--repo-dir", repoDir], { gh: { FAKE_GH_ACTIONS: "403", FAKE_GH_RUNS: '{"total_count":4}' } });
    assert.equal(result.code, EXIT_OK);
    assert.match(result.out, /^PASS {2}GitHub Actions is enabled on the fork: workflows have run/m);
    assert.equal((await jobs()).length, 1);
  });

  it("only warns about Actions when the token can read neither the settings nor the runs", async () => {
    await addTwoWorkers();
    const result = await submit(["bot/async", "--repo-dir", repoDir], { gh: { FAKE_GH_ACTIONS: "403" } });
    assert.equal(result.code, EXIT_OK);
    assert.match(result.out, /^WARN {2}GitHub Actions is enabled on the fork: the token cannot read the Actions settings/m);
    assert.equal((await jobs()).length, 1, "a warning does not block the job");
  });

  /** @type {Array<[string, Parameters<typeof submit>[1], RegExp]>} */
  const failures = [
    ["no worker is online", {}, /^FAIL {2}Workers online: none seen in the last 60 s/m],
    ["the fork check fails", { gh: { FAKE_GH_REPO_JSON: JSON.stringify({ isFork: false, parent: null, owner: { login: "caolan" } }) } }, /^FAIL {2}Target is a fork owned by us: Refusing bot\/async: it is not a fork$/m],
    ["the token cannot push", { gh: { FAKE_GH_REPO_API: '{"permissions":{"push":false}}' } }, /^FAIL {2}Token can push to the fork: the token has no push permission/m],
    ["gh cannot read the repo", { gh: { FAKE_GH_FAIL: "api repos/bot/async", FAKE_GH_FAIL_MESSAGE: "HTTP 403" } }, /^FAIL {2}Token can push to the fork: gh api repos\/bot\/async failed: HTTP 403$/m],
    ["Actions is disabled", { gh: { FAKE_GH_ACTIONS: '{"enabled":false}' } }, /^FAIL {2}GitHub Actions is enabled on the fork: Actions is off/m],
    ["SonarQube rejects the token", { sonar: { tokenValid: false } }, /^FAIL {2}SonarQube token is valid: SonarQube rejected the token$/m],
    ["the SonarQube project is missing", { sonar: { projectExists: false } }, /^FAIL {2}SonarQube project exists: .* not found for this token$/m],
    ["main has no analysis", { sonar: { analyses: 0 } }, /^FAIL {2}SonarQube has an analysis of main: none yet/m],
    ["GITHUB_REPO names another repo", { env: { GITHUB_REPO: "bot/other" } }, /^FAIL {2}Repo matches GITHUB_REPO: workers use bot\/other, not bot\/async$/m]
  ];
  for (const [name, options, expected] of failures) {
    it(`fails and creates no job when ${name}`, async () => {
      if (name !== "no worker is online") await addTwoWorkers();
      const result = await submit(["bot/async", "--repo-dir", repoDir], options);
      assert.equal(result.code, EXIT_FAILED, result.out);
      assert.match(result.out, expected);
      assert.match(result.out, /No job created: fix the FAIL lines/);
      assert.equal((await jobs()).length, 0);
    });
  }

  it("fails when the Planner cannot read the target checkout", async () => {
    await addTwoWorkers();
    const result = await submit(["bot/async", "--repo-dir", path.join(workDir, "missing")]);
    assert.equal(result.code, EXIT_FAILED);
    assert.match(result.out, /^FAIL {2}Planner dry run: Target repo checkout not found/m);
  });

  it("fails on a worker whose Tirion is not ready, and ignores workers last seen over a minute ago", async () => {
    await addWorker({ id: "worker-a", tirionOk: false });
    await addWorker({ id: "worker-old", ageSec: 300 });
    const result = await submit(["bot/async", "--repo-dir", repoDir]);
    assert.equal(result.code, EXIT_FAILED);
    assert.match(result.out, /^FAIL {2}Worker worker-a is online: .*Tirion is not ready on host-worker-a$/m);
    assert.doesNotMatch(result.out, /worker-old/);
  });

  it("warns, and still creates the job, for the soft problems", async () => {
    await addWorker({ id: "worker-a", vortexOk: false });
    const result = await submit(["bot/async", "--repo-dir", repoDir], {
      gh: { FAKE_GH_NO_WORKFLOW: "1" }
    });
    assert.equal(result.code, EXIT_OK, result.out);
    assert.match(result.out, /^WARN {2}\.github\/workflows\/sonar\.yml exists on main: missing; copy it from deploy\/target-ci\/ \(see deploy\/target-ci\/README\.md\)$/m);
    assert.match(result.out, /^WARN {2}Worker worker-a is online: .*Vortex is not set up/m);
    assert.match(result.out, /^WARN {2}Two workers share the work: only one is online/m);
    assert.equal((await jobs()).length, 1);
  });

  it("fails when the workflow file cannot be read for a reason other than missing", async () => {
    await addTwoWorkers();
    const result = await submit(["bot/async", "--repo-dir", repoDir], { gh: { FAKE_GH_FAIL: "api repos/bot/async/contents/.github/workflows/sonar.yml?ref=main", FAKE_GH_FAIL_MESSAGE: "HTTP 500" } });
    assert.equal(result.code, EXIT_FAILED);
    assert.match(result.out, /^FAIL {2}\.github\/workflows\/sonar\.yml exists on main: gh api repos\/bot\/async\/contents.* failed: HTTP 500$/m);
  });

  it("reports a database that cannot be reached on stderr without the connection string", async () => {
    const result = await submit(["bot/async", "--repo-dir", repoDir], { env: { DATABASE_URL: "postgres://user:secretpw@127.0.0.1:1/none" } });
    assert.equal(result.code, EXIT_FAILED);
    assert.doesNotMatch(result.out + result.err, /secretpw/);
  });
});
