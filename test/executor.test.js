// @ts-check
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadConfig } from "../src/shared/config.js";
import { createExecutorDeps, execute, resultForRun, tirionEnvFrom } from "../src/worker/executor.js";

const ISSUES = [{ rule: "S3504", rule_name: "var to let or const", line: 3, message: "Unexpected var." }];
const TASK = { id: 7, file: "lib/map.js", commit: null, tokens: 100, cost_usd: "0.5" };
const COMMIT = "a".repeat(40);
const FILE_TEXT = "const a = 1;\nconst b = 2;\nvar c = 3;\nconst d = 4;\n";

/** @type {import("../src/worker/tirion.js").TirionResult} */
const OK_RUN = {
  exitCode: 0,
  timedOut: false,
  finalText: "DONE",
  tokens: { input: 1000, output: 50 },
  costUsd: 0.25,
  kind: "ok",
  errorText: "",
  badLines: 0,
  outcome: "completed"
};

/**
 * Deps that record every call in order. Override any of them per test.
 * @param {Partial<import("../src/worker/executor.js").ExecutorDeps>} [overrides]
 * @returns {{ deps: import("../src/worker/executor.js").ExecutorDeps, calls: Array<[string, any]> }}
 */
function fakeDeps(overrides = {}) {
  /** @type {Array<[string, any]>} */
  const calls = [];
  /** @type {import("../src/worker/executor.js").ExecutorDeps} */
  const deps = {
    repoDir: "/repo",
    baseRef: "origin/main",
    timeoutSec: 600,
    maxDiffLines: 30,
    accessArgs: ["--access", "workspace"],
    tirionEnv: { PATH: "/bin" },
    testCommandFor: async (file) => {
      calls.push(["testCommandFor", file]);
      return "npx mocha test/map.js";
    },
    fencedUpdate: async (args) => {
      calls.push(["fencedUpdate", args.fields]);
      return true;
    },
    prepareWorktree: async (args) => {
      calls.push(["prepareWorktree", args]);
      return { dir: "/repo/.worktrees/task-7-t70", branch: "fix/task-7-t70" };
    },
    installSettings: async (dir) => {
      calls.push(["installSettings", dir]);
    },
    removeWorktree: async (dir) => {
      calls.push(["removeWorktree", dir]);
    },
    loadAutofix: async () => ({}),
    autofix: async () => ({ ok: false, reason: "not used" }),
    restoreFile: async () => {},
    readWorktreeFile: async (args) => {
      calls.push(["readWorktreeFile", args]);
      return FILE_TEXT;
    },
    countChangedLines: async () => 2,
    renderFixPrompt: async (args) => {
      calls.push(["renderFixPrompt", args]);
      return "/tmp/prompt/prompt.txt";
    },
    removePrompt: async (promptPath) => {
      calls.push(["removePrompt", promptPath]);
    },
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
    ...overrides
  };
  return { deps, calls };
}

/**
 * @param {import("../src/worker/executor.js").ExecutorDeps} deps
 * @param {Partial<Parameters<typeof execute>[0]>} [extra]
 */
function run(deps, extra = {}) {
  return execute({ task: TASK, issues: ISSUES, ticket: 70, attempt: 1, deps, ...extra });
}

/**
 * @param {Array<[string, any]>} calls
 * @returns {string[]}
 */
const names = (calls) => calls.map(([name]) => name);

describe("worker/executor execute: the happy path", () => {
  it("runs worktree, prompt, tirion, guard, commit, record, push in that order and keeps the worktree", async () => {
    const { deps, calls } = fakeDeps();
    const result = await run(deps);

    assert.deepEqual(result, { result: "pushed", commit: COMMIT, branch: "fix/task-7-t70", dir: "/repo/.worktrees/task-7-t70" });
    assert.deepEqual(names(calls), [
      "testCommandFor",
      "fencedUpdate", // step fixing
      "prepareWorktree",
      "installSettings",
      "readWorktreeFile",
      "renderFixPrompt",
      "runTirion",
      "fencedUpdate", // tokens and cost
      "checkDiff",
      "commit",
      "fencedUpdate", // step pushed, before the push
      "push",
      "removePrompt"
    ]);
    const updates = calls.filter(([name]) => name === "fencedUpdate").map(([, fields]) => fields);
    assert.deepEqual(updates[0], { step: "fixing" });
    assert.deepEqual(updates[1], { tokens: 1150, cost_usd: 0.75 });
    assert.deepEqual(updates[2], { step: "pushed", commit: COMMIT, branch: "fix/task-7-t70" });
  });

  it("hands each step the right inputs", async () => {
    const { deps, calls } = fakeDeps();
    await run(deps, { previousError: "tests failed" });
    const byName = Object.fromEntries(calls.map(([name, args]) => [name, args]));

    assert.deepEqual(byName.prepareWorktree, { repoDir: "/repo", taskId: 7, ticket: 70, baseRef: "origin/main" });
    assert.deepEqual(byName.renderFixPrompt, {
      file: "lib/map.js",
      issues: ISSUES,
      code: "1: const a = 1;\n2: const b = 2;\n3: var c = 3;\n4: const d = 4;",
      previousError: "tests failed"
    });
    assert.deepEqual(byName.readWorktreeFile, { dir: "/repo/.worktrees/task-7-t70", file: "lib/map.js" });
    assert.deepEqual(byName.runTirion, {
      promptPath: "/tmp/prompt/prompt.txt",
      cwd: "/repo/.worktrees/task-7-t70",
      timeoutSec: 600,
      accessArgs: ["--access", "workspace"],
      env: { PATH: "/bin" }
    });
    assert.deepEqual(byName.checkDiff, { dir: "/repo/.worktrees/task-7-t70", file: "lib/map.js", maxLines: 30 });
    assert.deepEqual(byName.commit, { dir: "/repo/.worktrees/task-7-t70", file: "lib/map.js", rules: ["S3504"], taskId: 7, ticket: 70 });
    assert.deepEqual(byName.push, { dir: "/repo/.worktrees/task-7-t70", branch: "fix/task-7-t70" });
  });

  it("starts from the task's last pushed commit after a takeover", async () => {
    const { deps, calls } = fakeDeps();
    await run(deps, { task: { ...TASK, commit: "b".repeat(40) } });
    const prepared = calls.find(([name]) => name === "prepareWorktree");
    assert.equal(prepared?.[1].baseRef, "b".repeat(40));
  });

  it("skips the usage update when Tirion reported nothing", async () => {
    const { deps, calls } = fakeDeps({
      runTirion: async () => ({ ...OK_RUN, tokens: { input: 0, output: 0 }, costUsd: 0 })
    });
    await run(deps);
    assert.equal(calls.filter(([name]) => name === "fencedUpdate").length, 2);
  });
});

describe("worker/executor execute: results without a fix", () => {
  it("skips a file with no tests before touching git", async () => {
    const { deps, calls } = fakeDeps({ testCommandFor: async () => null });
    assert.deepEqual(await run(deps), { result: "skipped", reason: "no_tests" });
    assert.deepEqual(names(calls), []);
  });

  it("maps a SKIP reply to skipped and removes the worktree and prompt", async () => {
    const { deps, calls } = fakeDeps({ runTirion: async () => ({ ...OK_RUN, kind: "skip", finalText: "SKIP: unclear" }) });
    assert.deepEqual(await run(deps), { result: "skipped", reason: "tirion_skip" });
    assert.ok(names(calls).includes("removeWorktree"));
    assert.ok(names(calls).includes("removePrompt"));
    assert.ok(!names(calls).includes("commit"));
  });

  it("maps quota, timeout and a lost connection to retryable, never to a failure", async () => {
    const cases = /** @type {const} */ ([
      [{ kind: "quota", exitCode: 1 }, "quota"],
      [{ kind: "error", timedOut: true, exitCode: null }, "timeout"],
      [{ kind: "error", exitCode: 75 }, "network"]
    ]);
    for (const [change, reason] of cases) {
      const { deps, calls } = fakeDeps({ runTirion: async () => ({ ...OK_RUN, ...change }) });
      assert.deepEqual(await run(deps), { result: "retryable", reason }, reason);
      assert.ok(!names(calls).includes("checkDiff"), reason);
      assert.ok(names(calls).includes("removeWorktree"), reason);
    }
  });

  it("maps a run stopped by the request limit to a failed fix, never to quota", async () => {
    const { deps, calls } = fakeDeps({ runTirion: async () => ({ ...OK_RUN, kind: "limit", exitCode: 1, errorText: "model request limit reached" }) });
    assert.deepEqual(await run(deps), { result: "failed", reason: "request_limit", error: "model request limit reached" });
    assert.ok(!names(calls).includes("checkDiff"));
    assert.ok(names(calls).includes("removeWorktree"));

    const plain = fakeDeps({ runTirion: async () => ({ ...OK_RUN, kind: "limit", exitCode: 1, errorText: "" }) });
    assert.deepEqual(await run(plain.deps), { result: "failed", reason: "request_limit", error: "Tirion stopped at the model request limit" });
  });

  it("maps a Tirion error to failed with the masked error text", async () => {
    const { deps } = fakeDeps({ runTirion: async () => ({ ...OK_RUN, kind: "error", exitCode: 1, errorText: "permission denied: git push" }) });
    assert.deepEqual(await run(deps), { result: "failed", reason: "tirion_error", error: "permission denied: git push" });
  });

  it("explains an error that has no text", async () => {
    const { deps } = fakeDeps({ runTirion: async () => ({ ...OK_RUN, kind: "error", exitCode: 3, errorText: "" }) });
    assert.deepEqual(await run(deps), { result: "failed", reason: "tirion_error", error: "tirion exited with 3" });
  });

  it("maps an empty diff to empty_diff and any other guard failure to diff_guard", async () => {
    const empty = fakeDeps({ checkDiff: async () => ({ ok: false, reason: "empty_diff" }) });
    const emptyResult = await run(empty.deps);
    assert.equal(emptyResult.result, "failed");
    assert.equal(/** @type {any} */ (emptyResult).reason, "empty_diff");
    assert.ok(!names(empty.calls).includes("commit"));

    const other = fakeDeps({ checkDiff: async () => ({ ok: false, reason: "other_file" }) });
    assert.deepEqual(await run(other.deps), { result: "failed", reason: "diff_guard", error: "other_file" });
    assert.ok(names(other.calls).includes("removeWorktree"));
  });
});

describe("worker/executor execute: fencing, push and errors", () => {
  it("stops at once when the ticket is stale before starting", async () => {
    const { deps, calls } = fakeDeps({ fencedUpdate: async () => false });
    const result = await run(deps);
    assert.equal(/** @type {any} */ (result).reason, "fenced");
    assert.ok(!names(calls).includes("prepareWorktree"));
  });

  it("stops when the ticket goes stale while Tirion ran, and never commits", async () => {
    let count = 0;
    const { deps, calls } = fakeDeps({ fencedUpdate: async () => ++count < 2 });
    const result = await run(deps);
    assert.equal(/** @type {any} */ (result).reason, "fenced");
    assert.ok(!names(calls).includes("commit"));
  });

  it("does not push when recording the commit is refused", async () => {
    let count = 0;
    const { deps, calls } = fakeDeps({ fencedUpdate: async () => ++count < 3 });
    const result = await run(deps);
    assert.equal(/** @type {any} */ (result).reason, "fenced");
    assert.ok(!names(calls).includes("push"));
    assert.ok(names(calls).includes("removeWorktree"));
  });

  it("takes the record back and reports a network failure as retryable when the push cannot connect", async () => {
    const { deps, calls } = fakeDeps({
      push: async () => {
        throw new Error("git push failed: fatal: unable to access 'https://example.test/': Could not resolve host: example.test");
      }
    });
    assert.deepEqual(await run(deps), { result: "retryable", reason: "network" });
    const updates = calls.filter(([name]) => name === "fencedUpdate").map(([, fields]) => fields);
    assert.deepEqual(updates.at(-1), { step: "fixing", commit: null, branch: null });
    assert.ok(names(calls).includes("removeWorktree"));
  });

  it("pauses with reason auth, not network, when GitHub refuses the token", async () => {
    const token = "github_pat_" + "d".repeat(40);
    const { deps, calls } = fakeDeps({
      push: async () => {
        throw new Error(`git push failed: remote: Permission to bot/async.git denied to bot. fatal: unable to access https://github.com/bot/async/: The requested URL returned error: 403 ${token}`);
      }
    });
    const result = /** @type {any} */ (await run(deps));
    assert.equal(result.result, "retryable");
    assert.equal(result.reason, "auth");
    assert.match(result.error, /returned error: 403/);
    assert.ok(!result.error.includes(token), "the token is masked");
    const updates = calls.filter(([name]) => name === "fencedUpdate").map(([, fields]) => fields);
    assert.deepEqual(updates.at(-1), { step: "fixing", commit: null, branch: null });
  });

  it("reports any other push failure as failed with the masked message", async () => {
    const token = "ghp_" + "c".repeat(36);
    const { deps } = fakeDeps({
      push: async () => {
        throw new Error(`git push failed: rejected ${token}`);
      }
    });
    const result = /** @type {any} */ (await run(deps));
    assert.equal(result.result, "failed");
    assert.equal(result.reason, "push_failed");
    assert.ok(!result.error.includes(token));
  });

  it("turns an exception into a failed result and still cleans up", async () => {
    const { deps, calls } = fakeDeps({
      runTirion: async () => {
        throw new Error("spawn exploded");
      }
    });
    assert.deepEqual(await run(deps), { result: "failed", reason: "executor_error", error: "spawn exploded" });
    assert.ok(names(calls).includes("removeWorktree"));
    assert.ok(names(calls).includes("removePrompt"));
  });

  it("treats a non-Error throw and a network error from git as such", async () => {
    const thrown = fakeDeps({ installSettings: async () => Promise.reject("plain string") });
    assert.deepEqual(await run(thrown.deps), { result: "failed", reason: "executor_error", error: "plain string" });

    const offline = fakeDeps({ prepareWorktree: async () => Promise.reject(new Error("git fetch failed: ECONNRESET")) });
    assert.deepEqual(await run(offline.deps), { result: "retryable", reason: "network" });
  });

  it("does not let a cleanup failure hide the result, and logs it", async () => {
    /** @type {string[]} */
    const logs = [];
    const { deps } = fakeDeps({
      runTirion: async () => ({ ...OK_RUN, kind: "skip" }),
      removeWorktree: async () => Promise.reject(new Error("busy")),
      log: (message) => logs.push(message)
    });
    assert.deepEqual(await run(deps), { result: "skipped", reason: "tirion_skip" });
    assert.ok(logs.includes("executor cleanup failed"));
  });
});

describe("worker/executor helpers", () => {
  it("tirionEnvFrom removes the worker's secrets, keeps the rest and trusts the workspace rules", () => {
    const env = tirionEnvFrom({ PATH: "/bin", GITHUB_TOKEN: "a", GH_TOKEN: "b", SONAR_TOKEN: "c", DATABASE_URL: "d", GEMINI_API_KEY: "kept" });
    assert.deepEqual(env, { PATH: "/bin", GEMINI_API_KEY: "kept", TIRION_TRUST_WORKSPACE_PERMISSIONS: "1" });
    for (const name of ["GITHUB_TOKEN", "GH_TOKEN", "SONAR_TOKEN", "DATABASE_URL"]) {
      assert.ok(!(name in env), `${name} is stripped`);
    }
  });

  it("tirionEnvFrom overrides a trust setting that the worker's own environment has", () => {
    assert.equal(tirionEnvFrom({ TIRION_TRUST_WORKSPACE_PERMISSIONS: "0" }).TIRION_TRUST_WORKSPACE_PERMISSIONS, "1");
  });

  it("resultForRun returns null only for a run that produced a fix", () => {
    assert.equal(resultForRun(OK_RUN), null);
  });
});

describe("worker/executor createExecutorDeps", () => {
  const config = loadConfig(
    {
      DATABASE_URL: "postgres://user:pw@127.0.0.1:1/none",
      WORKER_ID: "worker-test",
      SONAR_TOKEN: "sonar-test-token",
      SONAR_ORGANIZATION: "org",
      SONAR_PROJECT_KEY: "proj",
      GITHUB_TOKEN: "github-test-token",
      GITHUB_REPO: "owner/async"
    },
    { role: "worker" }
  );

  it("wires config values and the test map, and keeps secrets out of Tirion's environment", async () => {
    const repoDir = await mkdtemp(path.join(tmpdir(), "executor-deps-"));
    try {
      await mkdir(path.join(repoDir, "test"));
      await writeFile(path.join(repoDir, "test", "map.js"), "");
      /** @type {any[]} */
      const queries = [];
      const pool = {
        query: async (/** @type {string} */ text, /** @type {any[]} */ values) => {
          queries.push({ text, values });
          return { rows: [], rowCount: 1 };
        }
      };
      const deps = createExecutorDeps({
        config,
        pool,
        repoDir,
        env: { PATH: "/bin", GITHUB_TOKEN: "github-test-token", DATABASE_URL: "x" }
      });

      assert.equal(deps.repoDir, path.resolve(repoDir));
      assert.equal(deps.baseRef, "origin/main");
      assert.equal(deps.timeoutSec, 600);
      assert.equal(deps.maxDiffLines, 30);
      assert.deepEqual(deps.accessArgs, [
        "--access", "workspace",
        "--no-subagents", "--no-memory-auto-save", "--max-model-requests", "12", "--reasoning-effort", "low"
      ]);
      assert.deepEqual(await deps.loadAutofix(), { S3504: ["no-var", "prefer-const"] });
      assert.equal(await deps.readWorktreeFile({ dir: repoDir, file: "test/map.js" }), "");
      assert.deepEqual(deps.tirionEnv, { PATH: "/bin", TIRION_TRUST_WORKSPACE_PERMISSIONS: "1" });
      assert.equal(await deps.testCommandFor("lib/map.js"), "npx mocha test/map.js");
      assert.equal(await deps.testCommandFor("lib/other.js"), "npx mocha");
      assert.equal(await deps.testCommandFor("README.md"), null);
      assert.equal(await deps.fencedUpdate({ taskId: 7, ticket: 70, fields: { step: "fixing" } }), true);
      assert.match(queries[0].text, /UPDATE tasks SET "step" = \$3/);
      assert.deepEqual(queries[0].values, [7, 70, "fixing"]);
    } finally {
      await rm(repoDir, { recursive: true, force: true });
    }
  });
});
