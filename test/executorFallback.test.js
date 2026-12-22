// @ts-check
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/shared/config.js";
import { createExecutorDeps, execute } from "../src/worker/executor.js";
import { createModelRotation } from "../src/worker/modelRotation.js";
import { runTirion } from "../src/worker/tirion.js";

const FIXTURES = fileURLToPath(new URL("./fixtures/", import.meta.url));
const COMMIT = "b".repeat(40);
const ISSUES = [{ rule: "S3504", rule_name: "var to let or const", line: 3, message: "Unexpected var." }];
const MODELS = [
  { profile: "claude_code", model: "claude-sonnet-5-5" },
  { profile: "gemini", model: "gemini-flash-lite-latest" }
];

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
/** @type {import("../src/worker/tirion.js").TirionResult} */
const QUOTA_RUN = { ...OK_RUN, exitCode: 1, kind: "quota", errorText: "RESOURCE_EXHAUSTED", tokens: { input: 0, output: 0 }, costUsd: 0, outcome: "failed" };

/**
 * @param {Partial<import("../src/worker/executor.js").ExecutorDeps>} [overrides]
 * @returns {{ deps: import("../src/worker/executor.js").ExecutorDeps, events: Array<{ kind: string, detail: any }>, updates: any[], tirionArgs: string[][] }}
 */
function setup(overrides = {}) {
  /** @type {Array<{ kind: string, detail: any }>} */
  const events = [];
  /** @type {any[]} */
  const updates = [];
  /** @type {string[][]} */
  const tirionArgs = [];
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
      updates.push(fields);
      return true;
    },
    prepareWorktree: async () => ({ dir: "/repo/.worktrees/t", branch: "fix/task-7-t70" }),
    installSettings: async () => {},
    removeWorktree: async () => {},
    loadAutofix: async () => ({}),
    autofix: async () => ({ ok: false, reason: "not used" }),
    restoreFile: async () => {},
    readWorktreeFile: async () => "var a = 1;\n",
    countChangedLines: async () => 2,
    renderFixPrompt: async () => "/tmp/prompt.txt",
    removePrompt: async () => {},
    runTirion: async ({ accessArgs }) => {
      tirionArgs.push(accessArgs);
      return OK_RUN;
    },
    checkDiff: async () => ({ ok: true }),
    commit: async () => COMMIT,
    push: async () => {},
    recordEvent: async (kind, detail) => {
      events.push({ kind, detail });
    },
    models: createModelRotation({ models: MODELS }),
    ...overrides
  };
  return { deps, events, updates, tirionArgs };
}

/**
 * @param {import("../src/worker/executor.js").ExecutorDeps} deps
 * @param {Partial<Parameters<typeof execute>[0]>} [extra]
 */
function run(deps, extra = {}) {
  return execute({ task: { id: 7, file: "lib/map.js", commit: null, tokens: 0, cost_usd: 0 }, issues: ISSUES, ticket: 70, attempt: 1, deps, ...extra });
}

describe("worker/executor model fallback", () => {
  it("runs the first model and records it on the run event", async () => {
    const { deps, events, tirionArgs } = setup();
    const result = await run(deps);

    assert.equal(result.result, "pushed");
    assert.deepEqual(tirionArgs, [["--access", "workspace", "--build-provider-profile", "claude_code", "--build-base-model", "claude-sonnet-5-5"]]);
    assert.deepEqual(events.map((e) => e.kind), ["tirion_run"]);
    assert.deepEqual(events[0].detail, {
      model: "claude_code:claude-sonnet-5-5",
      kind: "ok",
      exitCode: 0,
      timedOut: false,
      attempt: 1,
      tokensIn: 100,
      tokensOut: 10,
      costUsd: 0.1
    });
  });

  it("on quota retries the same step at once with the next model and records the fallback", async () => {
    let calls = 0;
    const { deps, events, tirionArgs, updates } = setup({
      runTirion: async ({ accessArgs }) => {
        tirionArgs.push(accessArgs);
        calls += 1;
        return calls === 1 ? QUOTA_RUN : OK_RUN;
      }
    });
    const result = await run(deps);

    assert.equal(result.result, "pushed");
    assert.equal(tirionArgs.length, 2);
    assert.deepEqual(tirionArgs[1].slice(-4), ["--build-provider-profile", "gemini", "--build-base-model", "gemini-flash-lite-latest"]);
    assert.deepEqual(events.map((e) => e.kind), ["tirion_run", "model_fallback", "tirion_run"]);
    assert.deepEqual(events[1].detail, { from: "claude_code:claude-sonnet-5-5", to: "gemini:gemini-flash-lite-latest" });
    assert.equal(events[2].detail.model, "gemini:gemini-flash-lite-latest");
    // The quota run cost nothing and wrote nothing; the good run's usage is recorded once.
    assert.deepEqual(updates.filter((u) => "tokens" in u), [{ tokens: 110, cost_usd: 0.1 }]);
  });

  it("remembers the model for the next step", async () => {
    let calls = 0;
    const { deps, tirionArgs } = setup({
      runTirion: async ({ accessArgs }) => {
        tirionArgs.push(accessArgs);
        calls += 1;
        return calls === 1 ? QUOTA_RUN : OK_RUN;
      }
    });
    await run(deps);
    await run(deps);
    assert.equal(tirionArgs.length, 3);
    assert.equal(tirionArgs[2].at(-1), "gemini-flash-lite-latest");
  });

  it("returns a retryable quota result only when every model returned quota", async () => {
    const { deps, events, tirionArgs } = setup({
      runTirion: async ({ accessArgs }) => {
        tirionArgs.push(accessArgs);
        return QUOTA_RUN;
      }
    });
    const result = await run(deps);

    assert.deepEqual(result, { result: "retryable", reason: "quota" });
    assert.equal(tirionArgs.length, MODELS.length);
    assert.deepEqual(events.map((e) => e.kind), ["tirion_run", "model_fallback", "tirion_run"]);
  });

  it("with no model list runs Tirion once with no model arguments and records a null model", async () => {
    const { deps, events, tirionArgs } = setup({
      models: createModelRotation({ models: [] }),
      runTirion: async ({ accessArgs }) => {
        tirionArgs.push(accessArgs);
        return QUOTA_RUN;
      }
    });
    const result = await run(deps);

    assert.deepEqual(result, { result: "retryable", reason: "quota" });
    assert.deepEqual(tirionArgs, [["--access", "workspace"]]);
    assert.deepEqual(events.map((e) => [e.kind, e.detail.model]), [["tirion_run", null]]);
  });

  it("does not fall back on a failure that is not quota", async () => {
    const { deps, events } = setup({ runTirion: async () => ({ ...OK_RUN, kind: "error", exitCode: 1, errorText: "boom" }) });
    const result = await run(deps);

    assert.equal(result.result, "failed");
    assert.deepEqual(events.map((e) => e.kind), ["tirion_run"]);
  });

  it("adds the usage of two runs in one step to the task's sums", async () => {
    let calls = 0;
    const { deps, updates } = setup({
      runTirion: async () => {
        calls += 1;
        return calls === 1 ? { ...QUOTA_RUN, tokens: { input: 5, output: 0 }, costUsd: 0.01 } : OK_RUN;
      }
    });
    await run(deps, { task: { id: 7, file: "lib/map.js", commit: null, tokens: 1000, cost_usd: 1 } });
    assert.deepEqual(updates.filter((u) => "tokens" in u), [
      { tokens: 1005, cost_usd: 1.01 },
      { tokens: 1115, cost_usd: 1.11 }
    ]);
  });

  it("stops at once when recording the usage shows the ticket is stale", async () => {
    const { deps, tirionArgs } = setup({
      fencedUpdate: async ({ fields }) => !("tokens" in fields),
      runTirion: async ({ accessArgs }) => {
        tirionArgs.push(accessArgs);
        return OK_RUN;
      }
    });
    const result = await run(deps);
    assert.deepEqual(result, { result: "failed", reason: "fenced", error: "ticket is no longer current" });
    assert.equal(tirionArgs.length, 1);
  });

  it("does not let a failing event write change the outcome", async () => {
    /** @type {string[]} */
    const logged = [];
    const { deps } = setup({
      recordEvent: async () => {
        throw new Error("database is down");
      },
      log: (message) => logged.push(message)
    });
    const result = await run(deps);
    assert.equal(result.result, "pushed");
    assert.ok(logged.includes("executor event failed"));
  });
});

describe("worker/executor createExecutorDeps and TIRION_MODELS", () => {
  const base = {
    DATABASE_URL: "postgres://user:pw@127.0.0.1:1/none",
    WORKER_ID: "worker-test",
    SONAR_TOKEN: "sonar-test-token",
    SONAR_ORGANIZATION: "org",
    SONAR_PROJECT_KEY: "proj",
    GITHUB_TOKEN: "github-test-token",
    GITHUB_REPO: "owner/async"
  };
  const pool = { query: async () => ({ rows: [], rowCount: 1 }) };

  it("starts every worker on the first model of TIRION_MODELS", () => {
    const config = loadConfig({ ...base, TIRION_MODELS: "claude_code:claude-sonnet-5-5,gemini:gemini-flash-lite-latest" }, { role: "worker" });
    const deps = createExecutorDeps({ config, pool });
    assert.equal(deps.models?.size, 2);
    assert.deepEqual(deps.models?.current(), MODELS[0]);
  });

  it("has no model arguments at all when TIRION_MODELS is not set", () => {
    const deps = createExecutorDeps({ config: loadConfig(base, { role: "worker" }), pool });
    assert.equal(deps.models?.size, 0);
    assert.equal(deps.models?.current(), null);
  });
});

describe("worker/executor model fallback against the fake tirion and the real quota fixture", () => {
  /** @type {string} */
  let workDir;
  /** @type {NodeJS.ProcessEnv} */
  let env;

  before(async () => {
    workDir = await mkdtemp(path.join(tmpdir(), "executor-fallback-"));
    const binDir = path.join(workDir, "bin");
    await mkdir(binDir);
    await symlink(path.join(FIXTURES, "fake-tirion.js"), path.join(binDir, "tirion"));
    env = {
      ...process.env,
      PATH: `${binDir}${path.delimiter}${process.env.PATH}`,
      FAKE_TIRION_JSONL: path.join(FIXTURES, "tirion-sample.jsonl"),
      FAKE_TIRION_QUOTA_JSONL: path.join(FIXTURES, "tirion-quota.jsonl"),
      FAKE_TIRION_QUOTA_STDERR: path.join(FIXTURES, "tirion-quota.stderr"),
      FAKE_TIRION_RUN_LOG: path.join(workDir, "runs.jsonl")
    };
  });

  after(async () => {
    await rm(workDir, { recursive: true, force: true });
  });

  /**
   * @param {string} quotaModels
   * @returns {Promise<{ result: any, events: Array<{ kind: string, detail: any }>, models: Array<string|null> }>}
   */
  async function runReplay(quotaModels) {
    await rm(path.join(workDir, "runs.jsonl"), { force: true });
    const { deps, events } = setup({
      runTirion: (args) => runTirion({ ...args, cwd: workDir, env: { ...env, FAKE_TIRION_QUOTA_MODELS: quotaModels } })
    });
    const result = await run(deps);
    const lines = (await readFile(path.join(workDir, "runs.jsonl"), "utf8")).trim().split("\n");
    return { result, events, models: lines.map((line) => JSON.parse(line).model) };
  }

  it("falls back from the model that is out of quota to the next one and pushes", async () => {
    const { result, events, models } = await runReplay("claude-sonnet-5-5");
    assert.equal(result.result, "pushed");
    assert.deepEqual(models, ["claude-sonnet-5-5", "gemini-flash-lite-latest"]);
    assert.deepEqual(events.map((e) => [e.kind, e.detail.kind ?? null]), [
      ["tirion_run", "quota"],
      ["model_fallback", null],
      ["tirion_run", "ok"]
    ]);
  });

  it("reports quota to the caller, for the back-off, when every model is out of quota", async () => {
    const { result, models } = await runReplay("claude-sonnet-5-5,gemini-flash-lite-latest");
    assert.deepEqual(result, { result: "retryable", reason: "quota" });
    assert.deepEqual(models, ["claude-sonnet-5-5", "gemini-flash-lite-latest"]);
  });
});
