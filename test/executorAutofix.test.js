// @ts-check
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadConfig } from "../src/shared/config.js";
import { changedLineCount } from "../src/worker/diffGuard.js";
import { createExecutorDeps, execute } from "../src/worker/executor.js";
import { commitMessage, runGit } from "../src/worker/git.js";

const COMMIT = "c".repeat(40);
const MAP = { S3504: ["no-var", "prefer-const"], S9999: ["no-var", "eqeqeq"] };
const issue = (/** @type {string} */ rule, /** @type {number} */ line) => ({ rule, rule_name: "n", line, message: "m" });
const ISSUES = [issue("S3504", 3), issue("S3504", 9)];

/** @type {import("../src/worker/tirion.js").TirionResult} */
const OK_RUN = {
  exitCode: 0,
  timedOut: false,
  finalText: "DONE",
  tokens: { input: 100, output: 10 },
  costUsd: 0.1,
  kind: "ok",
  errorText: "",
  badLines: 0,
  outcome: "completed"
};

/**
 * @param {Partial<import("../src/worker/executor.js").ExecutorDeps>} [overrides]
 */
function setup(overrides = {}) {
  /** @type {Array<[string, any]>} */
  const calls = [];
  /** @type {Array<{ kind: string, detail: any }>} */
  const events = [];
  /** @type {string[]} */
  const logs = [];
  /** @type {import("../src/worker/executor.js").ExecutorDeps} */
  const deps = {
    repoDir: "/repo",
    baseRef: "origin/main",
    timeoutSec: 600,
    maxDiffLines: 30,
    accessArgs: ["--access", "workspace"],
    tirionEnv: {},
    testCommandFor: async () => "npx mocha test/map.js",
    fencedUpdate: async ({ fields }) => {
      calls.push(["fencedUpdate", fields]);
      return true;
    },
    prepareWorktree: async () => ({ dir: "/wt", branch: "fix/task-7-t70" }),
    installSettings: async () => {},
    removeWorktree: async (dir) => {
      calls.push(["removeWorktree", dir]);
    },
    loadAutofix: async () => MAP,
    autofix: async (args) => {
      calls.push(["autofix", args]);
      return { ok: true };
    },
    restoreFile: async (args) => {
      calls.push(["restoreFile", args]);
    },
    readWorktreeFile: async () => "var a = 1;\n",
    countChangedLines: async () => 4,
    renderFixPrompt: async (args) => {
      calls.push(["renderFixPrompt", args]);
      return "/tmp/prompt.txt";
    },
    removePrompt: async () => {},
    runTirion: async (args) => {
      calls.push(["runTirion", args]);
      return OK_RUN;
    },
    checkDiff: async (args) => {
      calls.push(["checkDiff", args]);
      return { ok: true };
    },
    commit: async (args) => {
      calls.push(["commit", args]);
      return COMMIT;
    },
    push: async (args) => {
      calls.push(["push", args]);
    },
    recordEvent: async (kind, detail) => {
      events.push({ kind, detail });
    },
    log: (message) => logs.push(message),
    ...overrides
  };
  return { deps, calls, events, logs };
}

/**
 * @param {import("../src/worker/executor.js").ExecutorDeps} deps
 * @param {Partial<Parameters<typeof execute>[0]>} [extra]
 */
function run(deps, extra = {}) {
  return execute({ task: { id: 7, file: "lib/map.js", commit: null, tokens: 0, cost_usd: 0 }, issues: ISSUES, ticket: 70, attempt: 1, deps, ...extra });
}

/** @param {Array<[string, any]>} calls */
const names = (calls) => calls.map(([name]) => name);

describe("worker/executor autofix before Tirion", () => {
  it("commits and pushes the autofix, records the event, and runs no Tirion", async () => {
    const { deps, calls, events } = setup();
    const result = await run(deps);

    assert.deepEqual(result, { result: "pushed", commit: COMMIT, branch: "fix/task-7-t70", dir: "/wt" });
    assert.deepEqual(names(calls), ["fencedUpdate", "autofix", "checkDiff", "commit", "fencedUpdate", "push"]);
    assert.deepEqual(calls[1][1], { dir: "/wt", file: "lib/map.js", eslintRules: ["no-var", "prefer-const"] });
    assert.deepEqual(calls[2][1], { dir: "/wt", file: "lib/map.js", maxLines: 30 }, "the same diff guard judges it");
    assert.deepEqual(calls[3][1], { dir: "/wt", file: "lib/map.js", rules: ["S3504", "S3504"], taskId: 7, ticket: 70, autofix: true });
    assert.deepEqual(calls[4][1], { step: "pushed", commit: COMMIT, branch: "fix/task-7-t70" });
    assert.deepEqual(events, [{ kind: "autofix", detail: { rules: ["S3504"], eslintRules: ["no-var", "prefer-const"], linesChanged: 4 } }]);
    assert.ok(!names(calls).includes("removeWorktree"), "the worktree goes on to the Verifier");
  });

  it("uses the ESLint rules of every rule of the task once", async () => {
    const { deps, calls, events } = setup();
    await run(deps, { issues: [issue("S3504", 3), issue("S9999", 5)] });
    assert.deepEqual(calls[1][1].eslintRules, ["no-var", "prefer-const", "eqeqeq"]);
    assert.deepEqual(events[0].detail.rules, ["S3504", "S9999"]);
  });

  it("restores the file and goes on to Tirion when ESLint fails", async () => {
    const { deps, calls, events } = setup({ autofix: async () => ({ ok: false, reason: "eslint_missing" }) });
    const result = await run(deps);

    assert.equal(result.result, "pushed");
    const order = names(calls);
    assert.ok(order.indexOf("restoreFile") < order.indexOf("runTirion"), "restored by the Executor before Tirion starts");
    assert.deepEqual(calls[order.indexOf("restoreFile")][1], { dir: "/wt", file: "lib/map.js" });
    assert.deepEqual(events.map((e) => e.kind), ["autofix_fallback", "tirion_run"]);
    assert.deepEqual(events[0].detail, { reason: "eslint_missing" });
    const commit = calls.find(([name]) => name === "commit");
    assert.ok(commit && !("autofix" in commit[1]), "a Tirion fix is not labelled as an autofix");
  });

  it("falls back when the diff guard refuses the autofix, whatever the reason", async () => {
    for (const reason of ["empty_diff", "too_many_lines", "other_file"]) {
      /** @type {number} */
      let guards = 0;
      const { deps, calls, events } = setup({
        checkDiff: async () => (++guards === 1 ? { ok: false, reason } : { ok: true })
      });
      const result = await run(deps);
      assert.equal(result.result, "pushed", reason);
      assert.deepEqual(events[0], { kind: "autofix_fallback", detail: { reason } }, reason);
      assert.ok(names(calls).includes("restoreFile"), reason);
      assert.ok(names(calls).includes("runTirion"), reason);
      assert.ok(!events.some((e) => e.kind === "autofix"), reason);
    }
  });

  it("records no autofix when the push fails", async () => {
    const { deps, events } = setup({
      push: async () => {
        throw new Error("git push failed: rejected");
      }
    });
    const result = await run(deps);
    assert.equal(result.result, "failed");
    assert.equal(/** @type {any} */ (result).reason, "push_failed");
    assert.deepEqual(events, []);
  });

  it("stops when the ticket is stale while recording the autofix commit", async () => {
    let writes = 0;
    const { deps, calls, events } = setup({ fencedUpdate: async () => ++writes < 2 });
    const result = await run(deps);
    assert.equal(/** @type {any} */ (result).reason, "fenced");
    assert.ok(!names(calls).includes("push"));
    assert.deepEqual(events, []);
    assert.ok(names(calls).includes("removeWorktree"));
  });

  it("does not try the autofix when one issue has no entry", async () => {
    const { deps, calls } = setup();
    await run(deps, { issues: [issue("S3504", 3), issue("S1481", 5)] });
    assert.ok(!names(calls).includes("autofix"));
    assert.ok(names(calls).includes("runTirion"));
  });

  it("does not take a name from Object.prototype for an entry", async () => {
    const { deps, calls } = setup();
    await run(deps, { issues: [issue("toString", 3)] });
    assert.ok(!names(calls).includes("autofix"));
  });

  it("does not try the autofix for a task without issues or with an empty entry", async () => {
    const none = setup();
    await run(none.deps, { issues: [] }).catch(() => {});
    assert.ok(!names(none.calls).includes("autofix"));
    const empty = setup({ loadAutofix: async () => ({ S3504: [] }) });
    await run(empty.deps);
    assert.ok(!names(empty.calls).includes("autofix"));
  });

  it("always uses Tirion for a repair attempt", async () => {
    const { deps, calls, events } = setup();
    await run(deps, { attempt: 2, previousError: "tests failed" });
    assert.ok(!names(calls).includes("autofix"));
    assert.ok(names(calls).includes("runTirion"));
    assert.deepEqual(events.map((e) => e.kind), ["tirion_run"]);
  });

  it("goes to Tirion, and logs it, when the rules cannot be read", async () => {
    const { deps, calls, logs } = setup({
      loadAutofix: async () => {
        throw new Error("rules.json is broken");
      }
    });
    await run(deps);
    assert.ok(!names(calls).includes("autofix"));
    assert.ok(names(calls).includes("runTirion"));
    assert.ok(logs.includes("autofix rules unavailable"));
  });

  it("works without an event sink", async () => {
    const { deps } = setup({ recordEvent: undefined });
    assert.equal((await run(deps)).result, "pushed");
  });
});

describe("worker/git commit message of an autofix", () => {
  it("says it was an ESLint autofix, and a Tirion fix keeps its message", () => {
    const args = { rules: ["S3504"], file: "lib/map.js", taskId: 7, ticket: 70 };
    assert.equal(commitMessage(args), "fix(sonar): S3504 in lib/map.js [task 7, ticket 70]");
    assert.equal(commitMessage({ ...args, autofix: true }), "fix(sonar): S3504 in lib/map.js (ESLint autofix) [task 7, ticket 70]");
  });
});

describe("worker/executor real wiring of the autofix helpers", () => {
  const config = loadConfig(
    {
      DATABASE_URL: "postgres://user:pw@127.0.0.1:1/none",
      WORKER_ID: "worker-test",
      SONAR_TOKEN: "sonar-test-token",
      SONAR_ORGANIZATION: "org",
      SONAR_PROJECT_KEY: "proj",
      GITHUB_TOKEN: "github-test-token",
      GITHUB_REPO: "owner/async",
      TIRION_MAX_REQUESTS: "5",
      TIRION_REASONING_EFFORT: "medium"
    },
    { role: "worker" }
  );
  /** @type {string} */
  let dir;

  /** @param {string[]} args */
  const git = (args) => runGit(["-c", "user.name=t", "-c", "user.email=t@example.test", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...args], { cwd: dir });

  before(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "executor-autofix-"));
    await git(["init", "-b", "main"]);
    await writeFile(path.join(dir, "a.js"), "var a = 1;\nvar b = 2;\n");
    await git(["add", "a.js"]);
    await git(["commit", "-m", "seed"]);
  });

  after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("restoreFile puts back the committed content and changedLineCount counts the guard's lines", async () => {
    const deps = createExecutorDeps({ config, pool: { query: async () => ({ rows: [], rowCount: 1 }) }, repoDir: dir, env: { PATH: "/bin" } });
    await writeFile(path.join(dir, "a.js"), "let a = 1;\nvar b = 2;\n");
    assert.equal(await changedLineCount({ dir, file: "a.js" }), 2);
    assert.equal(await deps.countChangedLines({ dir, file: "a.js" }), 2);
    await deps.restoreFile({ dir, file: "a.js" });
    // A Windows checkout may turn the line ends into CRLF; the content is what matters here.
    assert.equal((await readFile(path.join(dir, "a.js"), "utf8")).replaceAll("\r\n", "\n"), "var a = 1;\nvar b = 2;\n");
    assert.equal(await changedLineCount({ dir, file: "a.js" }), 0);
  });

  it("starts Tirion lean, with the configured limits after the access arguments", () => {
    const deps = createExecutorDeps({ config, pool: { query: async () => ({ rows: [], rowCount: 1 }) }, repoDir: dir, env: {} });
    assert.deepEqual(deps.accessArgs, [
      "--access", "workspace",
      "--no-subagents", "--no-memory-auto-save", "--max-model-requests", "5", "--reasoning-effort", "medium"
    ]);
  });

  it("reports a missing ESLint as a result through the real autofix wiring", async () => {
    const deps = createExecutorDeps({ config, pool: { query: async () => ({ rows: [], rowCount: 1 }) }, repoDir: dir, env: {} });
    assert.deepEqual(await deps.autofix({ dir, file: "a.js", eslintRules: ["no-var"] }), { ok: false, reason: "eslint_missing" });
  });
});
