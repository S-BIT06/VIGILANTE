// @ts-check
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createSonarClient } from "../src/shared/sonar.js";
import {
  ANALYSIS_TIMEOUT_MS,
  createVerifierDeps,
  describeGate,
  failureLines,
  POLL_INTERVAL_MS,
  runTestCommand,
  strippedEnv,
  TEST_TIMEOUT_MS,
  verify
} from "../src/worker/verifier.js";
import { createFakeFetch, json, pagedIssues, readFixture } from "./support/fakeSonar.js";

const PROJECT = "fork_async";
const BRANCH = "fix/task-7-t42";
const COMMIT = "a".repeat(40);
const OTHER_COMMIT = "b".repeat(40);
const FILE = "lib/map.js";
const COMPONENT = `${PROJECT}:${FILE}`;

/**
 * An issue shaped like the real ones in test/fixtures/sonar/, with only these fields changed.
 * @param {any} base
 * @param {{ key: string, rule?: string, line: number, message?: string, file?: string }} fields
 */
function issue(base, { key, rule = "javascript:S3504", line, message = "Replace this var with let or const.", file = FILE }) {
  return { ...base, key, rule, component: `${PROJECT}:${file}`, line, textRange: { ...base.textRange, startLine: line, endLine: line }, message };
}

/**
 * @typedef {Object} SonarState What the fake SonarQube answers. Change it between polls.
 * @property {(url: URL) => Response} [analyses]
 * @property {any[]} ceTasks
 * @property {any} gate
 * @property {(branch: string|null) => any[]} issues Open issues of the file on a branch (null: main).
 */

/**
 * A real Sonar client talking to a fake fetch that serves the recorded response shapes.
 * @param {Partial<SonarState>} [overrides]
 */
async function setup(overrides = {}) {
  const analysisFixture = await readFixture("project-analyses-sample.json");
  const gateFixture = await readFixture("qualitygate-status-sample.json");
  const base = (await readFixture("issues-search-maintainability.json")).issues[1];
  /** @type {SonarState} */
  const state = {
    ceTasks: [],
    gate: gateFixture.projectStatus,
    issues: (branch) => (branch === null ? [issue(base, { key: "m1", line: 3 })] : []),
    ...overrides
  };
  /** @param {string[]} revisions */
  const analysesWith = (revisions) =>
    json({ ...analysisFixture, analyses: revisions.map((revision) => ({ ...analysisFixture.analyses[0], revision })) });
  state.analyses ??= () => analysesWith([COMMIT]);
  const fake = createFakeFetch((url) => {
    switch (url.pathname) {
      case "/api/project_analyses/search":
        return /** @type {NonNullable<SonarState["analyses"]>} */ (state.analyses)(url);
      case "/api/ce/activity":
        return json({ tasks: state.ceTasks });
      case "/api/qualitygates/project_status":
        return json({ projectStatus: state.gate });
      case "/api/issues/search": {
        assert.equal(url.searchParams.get("components"), COMPONENT);
        const rules = url.searchParams.get("rules");
        const all = state.issues(url.searchParams.get("branch")).filter((found) => !rules || rules.split(",").includes(found.rule));
        return pagedIssues(url, all, 500);
      }
      default:
        return json({ errors: [{ msg: "unexpected request" }] }, 404);
    }
  });
  const sonar = createSonarClient({ hostUrl: "https://sonar.test", token: "sonar-test-token", fetch: fake.fetch, sleep: async () => {} });
  return { state, calls: fake.calls, sonar, base, analysesWith };
}

/**
 * @param {Awaited<ReturnType<typeof setup>>} sonarSetup
 * @param {Partial<import("../src/worker/verifier.js").VerifierDeps> & { testRun?: import("../src/worker/verifier.js").TestRun }} [overrides]
 */
function makeDeps(sonarSetup, overrides = {}) {
  let time = 0;
  /** @type {number[]} */
  const sleeps = [];
  /** @type {any[]} */
  const testCalls = [];
  /** @type {any[]} */
  const verified = [];
  /** @type {string[]} */
  const removed = [];
  /** @type {Array<{ kind: string, detail: any }>} */
  const events = [];
  const { testRun = { exitCode: 0, timedOut: false, output: "all passing" }, ...rest } = overrides;
  /** @type {import("../src/worker/verifier.js").VerifierDeps} */
  const deps = {
    projectKey: PROJECT,
    sonar: sonarSetup.sonar,
    env: { PATH: "/usr/bin", HOME: "/home/w", NODE_ENV: "test", SONAR_TOKEN: "s", GITHUB_TOKEN: "g", DATABASE_URL: "d", NODE_AUTH_TOKEN: "n" },
    testCommandFor: async () => "npx mocha test/map.js",
    runTests: async (args) => {
      testCalls.push(args);
      return testRun;
    },
    markIssuesVerified: async (args) => {
      verified.push(args);
      return true;
    },
    removeWorktree: async (dir) => {
      removed.push(dir);
    },
    now: () => time,
    sleep: async (ms) => {
      sleeps.push(ms);
      time += ms;
    },
    recordEvent: async (kind, detail) => {
      events.push({ kind, detail });
    },
    ...rest
  };
  return { deps, sleeps, testCalls, verified, removed, events, clock: () => time };
}

const TASK = { id: "7", ticket: "42", file: FILE };
const ISSUES = [
  { issue_key: "k1", rule: "S3504", rule_name: "var", message: "Replace this var with let or const.", line: 10 },
  { issue_key: "k2", rule: "S3504", rule_name: "var", message: "Replace this var with let or const.", line: 40 },
  { issue_key: "k3", rule: "S3504", rule_name: "var", message: "deferred", line: 90, deferred: true }
];

/**
 * @param {ReturnType<typeof makeDeps>} made
 * @param {any[]} [issues]
 */
function run(made, issues = ISSUES) {
  return verify({ task: TASK, issues, branch: BRANCH, commit: COMMIT, worktreeDir: "/repo/.worktrees/task-7-t42", deps: made.deps });
}

describe("worker/verifier pass", () => {
  it("passes when tests, analysis, gate and issues are all fine, marks the issues, and removes the worktree", async () => {
    const s = await setup();
    const made = makeDeps(s);
    assert.deepEqual(await run(made), { result: "pass" });

    assert.equal(made.testCalls[0].command, "npx mocha test/map.js");
    assert.equal(made.testCalls[0].cwd, "/repo/.worktrees/task-7-t42");
    assert.equal(made.testCalls[0].timeoutMs, TEST_TIMEOUT_MS);
    assert.deepEqual(made.verified, [{ taskId: "7", ticket: "42", issueKeys: ["k1", "k2"] }]);
    assert.deepEqual(made.removed, ["/repo/.worktrees/task-7-t42"]);
    assert.deepEqual(
      made.events.map((e) => e.kind),
      ["verify_step", "verify_step", "verify_step", "verify_step", "verify_step", "verify_result"]
    );
    assert.deepEqual(made.events[0].detail, { step: "tests", commit: COMMIT });
    assert.equal(made.events[5].detail.result, "pass");
    for (const call of s.calls) assert.equal(call.headers.Authorization, "Bearer sonar-test-token");
  });

  it("gives the tests an environment without any secret", async () => {
    const made = makeDeps(await setup());
    await run(made);
    assert.deepEqual(made.testCalls[0].env, { PATH: "/usr/bin", HOME: "/home/w", NODE_ENV: "test" });
  });

  it("asks SonarQube for the branch, the file and the rule", async () => {
    const s = await setup();
    await run(makeDeps(s));
    const search = s.calls.find((c) => c.url.pathname === "/api/issues/search" && c.url.searchParams.get("branch") === BRANCH);
    assert.ok(search);
    assert.equal(search.url.searchParams.get("rules"), "javascript:S3504");
    assert.equal(search.url.searchParams.get("resolved"), "false");
    const gate = s.calls.find((c) => c.url.pathname === "/api/qualitygates/project_status");
    assert.equal(gate?.url.searchParams.get("branch"), BRANCH);
  });

  it("compares with the named main branch when one is configured", async () => {
    const s = await setup();
    const made = makeDeps(s, { mainBranch: "main" });
    assert.equal((await run(made)).result, "pass");
    assert.ok(s.calls.some((c) => c.url.pathname === "/api/issues/search" && c.url.searchParams.get("branch") === "main"));
  });
});

describe("worker/verifier tests step", () => {
  it("fails with the first 15 lines of the failures, and asks SonarQube nothing", async () => {
    const s = await setup();
    const output = ["  passing", "", "  3 failing", "", ...Array.from({ length: 30 }, (_, i) => `  failure line ${i}`)].join("\n");
    const made = makeDeps(s, { testRun: { exitCode: 1, timedOut: false, output } });
    const result = await run(made);
    assert.equal(result.result, "fail");
    assert.ok(result.result === "fail");
    assert.equal(result.reason, "tests_failed");
    const lines = result.error.split("\n");
    assert.equal(lines.length, 15);
    assert.equal(lines[0], "  3 failing");
    assert.equal(lines[1], "  failure line 0");
    assert.equal(s.calls.length, 0);
    assert.deepEqual(made.removed, ["/repo/.worktrees/task-7-t42"]);
    assert.equal(made.verified.length, 0);
  });

  it("masks a token that the test output printed", async () => {
    const made = makeDeps(await setup(), {
      secrets: ["super-secret-value"],
      testRun: { exitCode: 1, timedOut: false, output: "Error: bad super-secret-value" }
    });
    const result = await run(made);
    assert.ok(result.result === "fail");
    assert.equal(result.error, "Error: bad [REDACTED]");
  });

  it("fails with the exit code when the tests print nothing", async () => {
    const made = makeDeps(await setup(), { testRun: { exitCode: 2, timedOut: false, output: "" } });
    assert.deepEqual(await run(made), { result: "fail", reason: "tests_failed", error: "Tests exited with code 2" });
  });

  it("fails when the tests time out", async () => {
    const made = makeDeps(await setup(), { testRun: { exitCode: null, timedOut: true, output: "" } });
    assert.deepEqual(await run(made), { result: "fail", reason: "tests_failed", error: "Tests timed out after 10 minutes" });
  });

  it("fails when there is no test command for the file", async () => {
    const made = makeDeps(await setup(), { testCommandFor: async () => null });
    assert.deepEqual(await run(made), { result: "fail", reason: "tests_failed", error: `No test command for ${FILE}` });
    assert.equal(made.testCalls.length, 0);
  });
});

describe("worker/verifier analysis step", () => {
  it("waits through an analysis of another revision, then accepts the right one", async () => {
    let polls = 0;
    const s = await setup();
    s.state.analyses = () => {
      polls++;
      return s.analysesWith(polls < 3 ? [OTHER_COMMIT] : [OTHER_COMMIT, COMMIT]);
    };
    const made = makeDeps(s);
    assert.deepEqual(await run(made), { result: "pass" });
    assert.equal(polls, 3);
    assert.deepEqual(made.sleeps, [POLL_INTERVAL_MS, POLL_INTERVAL_MS]);
  });

  it("starts from a branch SonarQube does not know yet (404)", async () => {
    let polls = 0;
    const s = await setup();
    s.state.analyses = () => {
      polls++;
      return polls === 1 ? json({ errors: [{ msg: "Branch not found" }] }, 404) : s.analysesWith([COMMIT]);
    };
    assert.deepEqual(await run(makeDeps(s)), { result: "pass" });
    assert.equal(polls, 2);
  });

  it("gives up after 15 minutes as retryable, keeps the worktree and marks nothing", async () => {
    const s = await setup();
    s.state.analyses = () => s.analysesWith([OTHER_COMMIT]);
    const made = makeDeps(s);
    assert.deepEqual(await run(made), { result: "retryable", reason: "analysis_timeout" });
    assert.ok(made.clock() >= ANALYSIS_TIMEOUT_MS);
    assert.ok(made.sleeps.every((ms) => ms === POLL_INTERVAL_MS));
    assert.equal(made.sleeps.length, ANALYSIS_TIMEOUT_MS / POLL_INTERVAL_MS);
    assert.deepEqual(made.removed, []);
    assert.equal(made.verified.length, 0);
  });

  it("returns retryable at once when SonarQube's activity shows a failed analysis of the branch", async () => {
    const s = await setup();
    s.state.analyses = () => s.analysesWith([OTHER_COMMIT]);
    s.state.ceTasks = [{ id: "T1", status: "FAILED", branch: BRANCH, submittedAt: "2026-12-20T10:00:00+0000" }];
    const made = makeDeps(s);
    assert.deepEqual(await run(made), { result: "retryable", reason: "analysis_failed" });
    assert.deepEqual(made.sleeps, []);
    const ce = s.calls.find((c) => c.url.pathname === "/api/ce/activity");
    assert.equal(ce?.url.searchParams.get("component"), PROJECT);
    assert.equal(ce?.url.searchParams.get("status"), "FAILED");
    assert.equal(ce?.url.searchParams.get("minSubmittedAt"), "1969-12-31T23:59:00+0000");
  });

  it("ignores a failed analysis of another branch", async () => {
    const s = await setup();
    s.state.analyses = () => s.analysesWith([OTHER_COMMIT]);
    s.state.ceTasks = [{ id: "T1", status: "FAILED", branch: "fix/task-9-t1" }];
    assert.deepEqual(await run(makeDeps(s)), { result: "retryable", reason: "analysis_timeout" });
  });

  it("prefers a finished analysis of the commit over an older failed task", async () => {
    const s = await setup();
    s.state.ceTasks = [{ id: "T1", status: "FAILED", branch: BRANCH }];
    assert.deepEqual(await run(makeDeps(s)), { result: "pass" });
  });

  it("treats a SonarQube outage as retryable and keeps the worktree", async () => {
    const s = await setup();
    s.state.analyses = () => json({}, 500);
    const made = makeDeps(s);
    assert.deepEqual(await run(made), { result: "retryable", reason: "sonar_unavailable" });
    assert.deepEqual(made.removed, []);
  });
});

describe("worker/verifier gate step", () => {
  it("fails with the failing conditions when the quality gate is not OK", async () => {
    const s = await setup();
    s.state.gate = {
      status: "ERROR",
      conditions: [
        { status: "OK", metricKey: "new_reliability_rating", comparator: "GT", errorThreshold: "1", actualValue: "1" },
        { status: "ERROR", metricKey: "new_coverage", comparator: "LT", errorThreshold: "80", actualValue: "61.2" }
      ]
    };
    const made = makeDeps(s);
    assert.deepEqual(await run(made), {
      result: "fail",
      reason: "gate_failed",
      error: "Quality gate condition failed: new_coverage is 61.2 (limit 80, comparator LT)"
    });
    assert.equal(made.verified.length, 0);
    assert.deepEqual(made.removed, ["/repo/.worktrees/task-7-t42"]);
  });

  it("describeGate names the status when no condition is marked as failing, and caps the lines", () => {
    assert.equal(describeGate({ status: "NONE" }), "Quality gate status is NONE");
    assert.equal(describeGate({}), "Quality gate status is unknown");
    const many = Array.from({ length: 20 }, (_, i) => ({ status: "ERROR", metricKey: `m${i}`, comparator: "GT", errorThreshold: "1", actualValue: "2" }));
    assert.equal(describeGate({ status: "ERROR", conditions: many }).split("\n").length, 15);
  });
});

describe("worker/verifier issue step", () => {
  it("fails when an open issue of the rule is within 3 lines, even if the line moved", async () => {
    const s = await setup();
    s.state.issues = (branch) => (branch === BRANCH ? [issue(s.base, { key: "x", line: 13 })] : []);
    const made = makeDeps(s);
    const result = await run(made);
    assert.ok(result.result === "fail");
    assert.equal(result.reason, "issue_still_present");
    assert.equal(result.error, `Rule javascript:S3504 is still reported at line 13 of ${FILE} (recorded at line 10): Replace this var with let or const.`);
    assert.equal(made.verified.length, 0);
  });

  it("counts an open issue without a line as still present", async () => {
    const s = await setup();
    s.state.issues = (branch) => (branch === BRANCH ? [{ ...issue(s.base, { key: "x", line: 1 }), line: undefined }] : []);
    const result = await run(makeDeps(s));
    assert.ok(result.result === "fail");
    assert.match(result.error, /still reported at line \?/);
  });

  it("accepts an open issue of the rule that is 4 lines away, and one of another rule", async () => {
    const s = await setup();
    const same = (branch) => branch === BRANCH;
    s.state.issues = (branch) =>
      same(branch)
        ? [issue(s.base, { key: "far", line: 14, message: "Replace this var with let or const." }), issue(s.base, { key: "other", rule: "javascript:S7773", line: 10, message: "x" })]
        : [issue(s.base, { key: "m", line: 14 }), issue(s.base, { key: "m2", rule: "javascript:S7773", line: 10, message: "x" })];
    const made = makeDeps(s);
    assert.deepEqual(await run(made), { result: "pass" });
    assert.equal(made.verified.length, 1);
  });

  it("looks up each file and rule once, and uses the issue's own file when it has one", async () => {
    const s = await setup();
    const made = makeDeps(s);
    const result = await run(made, [ISSUES[0], ISSUES[1]]);
    assert.equal(result.result, "pass");
    const searches = s.calls.filter((c) => c.url.pathname === "/api/issues/search" && c.url.searchParams.get("branch") === BRANCH);
    assert.equal(searches.length, 2, "one for the rule, one for the comparison with main");
  });

  it("reports a fenced write as a failure with reason fenced", async () => {
    const made = makeDeps(await setup(), { markIssuesVerified: async () => false });
    assert.deepEqual(await run(made), { result: "fail", reason: "fenced", error: "ticket is no longer current" });
  });
});

describe("worker/verifier new issues step", () => {
  it("fails with gate_failed when the file has more issues than on main", async () => {
    const s = await setup();
    s.state.issues = (branch) =>
      branch === BRANCH
        ? [issue(s.base, { key: "n1", line: 70, message: "New problem." }), issue(s.base, { key: "n2", line: 71, message: "New problem." }), issue(s.base, { key: "o1", line: 72, rule: "javascript:S1", message: "Old." })]
        : [issue(s.base, { key: "m1", line: 72, rule: "javascript:S1", message: "Old." }), issue(s.base, { key: "m2", line: 80, message: "New problem." })];
    // S3504 at lines 70 and 71 is far from the recorded lines 10 and 40, so the issue step passes.
    const made = makeDeps(s);
    assert.deepEqual(await run(made), {
      result: "fail",
      reason: "gate_failed",
      error: `New issue in ${FILE}: javascript:S3504 New problem. (2 on the branch, 1 on main)`
    });
    assert.equal(made.verified.length, 1, "the original issues are gone, which stays recorded");
  });

  it("accepts the same or fewer issues than main", async () => {
    const s = await setup();
    s.state.issues = (branch) => (branch === BRANCH ? [issue(s.base, { key: "a", line: 70, message: "Same." })] : [issue(s.base, { key: "b", line: 80, message: "Same." }), issue(s.base, { key: "c", line: 90, message: "Same." })]);
    assert.deepEqual(await run(makeDeps(s)), { result: "pass" });
  });
});

describe("worker/verifier errors and cleanup", () => {
  it("rethrows an error that is not SonarQube's and keeps the worktree", async () => {
    const made = makeDeps(await setup(), {
      testCommandFor: async () => {
        throw new Error("disk gone");
      }
    });
    await assert.rejects(run(made), /disk gone/);
    assert.deepEqual(made.removed, []);
  });

  it("returns the verdict even when removing the worktree fails, and logs it masked", async () => {
    /** @type {any[]} */
    const logs = [];
    const made = makeDeps(await setup(), {
      secrets: ["tok-123"],
      log: (message, fields) => logs.push({ message, ...fields }),
      removeWorktree: async () => {
        throw new Error("cannot remove tok-123");
      }
    });
    assert.deepEqual(await run(made), { result: "pass" });
    const failed = logs.find((entry) => entry.message === "verifier cleanup failed");
    assert.equal(failed.error, "cannot remove [REDACTED]");
  });

  it("works without event or log hooks", async () => {
    const made = makeDeps(await setup(), { recordEvent: undefined, log: undefined });
    assert.deepEqual(await run(made), { result: "pass" });
  });
});

describe("worker/verifier helpers", () => {
  it("strippedEnv keeps PATH, HOME, LANG, TZ and harmless NODE_* names only", () => {
    const env = strippedEnv({
      PATH: "/bin", HOME: "/h", LANG: "C", TZ: "UTC", NODE_ENV: "test", NODE_OPTIONS: "--no-warnings",
      NODE_AUTH_TOKEN: "t", NODE_SECRET_THING: "s", GITHUB_TOKEN: "g", GH_TOKEN: "g", SONAR_TOKEN: "s", DATABASE_URL: "d", USER: "u", AWS_SECRET_ACCESS_KEY: "k"
    });
    assert.deepEqual(env, { PATH: "/bin", HOME: "/h", LANG: "C", TZ: "UTC", NODE_ENV: "test", NODE_OPTIONS: "--no-warnings" });
  });

  it("failureLines starts at the failing summary, drops blank lines and masks secrets", () => {
    assert.equal(failureLines("ok\n\n  2 failing\n\n  1) a\n\n  2) b tok-xyz\n", ["tok-xyz"]), "  2 failing\n  1) a\n  2) b [REDACTED]");
    assert.equal(failureLines("line1\nline2\nline3", [], 2), "line1\nline2");
  });
});

describe("worker/verifier runTestCommand", () => {
  it("returns the exit code and the output of a passing and a failing command", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "verifier-run-"));
    try {
      const env = { PATH: process.env.PATH ?? "" };
      const ok = await runTestCommand({ command: "echo hello; echo oops 1>&2", cwd, env, timeoutMs: 10_000 });
      assert.equal(ok.exitCode, 0);
      assert.equal(ok.timedOut, false);
      assert.match(ok.output, /hello/);
      assert.match(ok.output, /oops/);
      const bad = await runTestCommand({ command: "echo '2 failing'; exit 3", cwd, env, timeoutMs: 10_000 });
      assert.equal(bad.exitCode, 3);
      assert.match(bad.output, /2 failing/);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it("runs in the given folder with only the given environment", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "verifier-run-"));
    try {
      const result = await runTestCommand({ command: "pwd; echo \"[$SECRET_THING]\"", cwd, env: { PATH: process.env.PATH ?? "" }, timeoutMs: 10_000 });
      assert.match(result.output, /verifier-run-/);
      assert.match(result.output, /\[\]/);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it("kills the whole process group on timeout, even a command that ignores SIGTERM", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "verifier-run-"));
    try {
      const started = Date.now();
      const result = await runTestCommand({
        command: "trap '' TERM; sleep 30 & wait",
        cwd,
        env: { PATH: process.env.PATH ?? "" },
        timeoutMs: 200,
        killGraceMs: 200
      });
      assert.equal(result.timedOut, true);
      assert.ok(Date.now() - started < 10_000);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it("reports a folder that does not exist as a failed run", async () => {
    const result = await runTestCommand({ command: "true", cwd: "/no/such/folder/anywhere", env: {}, timeoutMs: 1000 });
    assert.equal(result.exitCode, null);
    assert.match(result.output, /could not start the test command/);
  });
});

describe("worker/verifier createVerifierDeps", () => {
  it("wires the project key, the test command from the test map, and the database", async () => {
    /** @type {any[]} */
    const queries = [];
    const pool = {
      query: async (/** @type {string} */ text, /** @type {any[]} */ values) => {
        queries.push({ text, values });
        return { rows: [], rowCount: 2 };
      }
    };
    const dir = await mkdtemp(path.join(tmpdir(), "verifier-deps-"));
    try {
      const { mkdir, writeFile } = await import("node:fs/promises");
      await mkdir(path.join(dir, "test"), { recursive: true });
      await writeFile(path.join(dir, "test", "map.js"), "// tests\n");
      const config = /** @type {any} */ ({
        targetRepoDir: dir,
        workerId: "w1",
        databaseUrl: "postgres://x",
        sonar: { hostUrl: "https://sonar.test", token: "tok", organization: "org", targetProjectKey: PROJECT },
        github: { token: "gh" }
      });
      const deps = createVerifierDeps({ config, pool, task: { id: "7", job_id: "3" }, ticket: "42", env: {} });
      assert.equal(deps.projectKey, PROJECT);
      assert.equal(await deps.testCommandFor("lib/map.js"), "npx mocha test/map.js");
      assert.equal(await deps.testCommandFor("lib/none.js"), "npx mocha", "no test of its own: the whole suite");
      assert.deepEqual(deps.secrets, ["tok", "gh", "postgres://x"]);
      assert.ok(deps.now() > 0);
      await deps.sleep(1);
      await deps.recordEvent?.("verify_step", { step: "tests" });
      assert.equal(await deps.markIssuesVerified({ taskId: "7", ticket: "42", issueKeys: ["a", "b"] }), true);
      assert.match(queries[0].text, /INSERT INTO events/);
      assert.deepEqual(queries[0].values.slice(0, 5), ["3", "7", "w1", "42", "verify_step"]);
      assert.match(queries[1].text, /UPDATE task_issues/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
