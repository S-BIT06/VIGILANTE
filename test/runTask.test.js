// @ts-check
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { backoffSeconds, stageFor } from "../src/worker/runTask.js";
import { runTask } from "../src/worker/taskWorkflow.js";
import { createDeps, createOutside, createStore } from "./support/fakeTaskStore.js";

/**
 * Claims the task with a ticket and runs it. The row after the claim is what runTask gets.
 * @param {Partial<import("./support/fakeTaskStore.js").FakeRow>} row
 * @param {Partial<import("../src/worker/runTask.js").RunTaskDeps>} [overrides]
 * @param {string} [ticket]
 */
function setup(row, overrides = {}, ticket = "70") {
  const store = createStore(row);
  const outside = createOutside();
  const claimed = store.claim(ticket);
  const run = createDeps(store, ticket, outside, overrides);
  return { store, outside, claimed, ...run, run: () => runTask(/** @type {any} */ (claimed), run.deps) };
}

/** @param {Array<[string, any]>} calls @param {string} name */
const callsTo = (calls, name) => calls.filter(([called]) => called === name).map(([, args]) => args);
/** @param {Array<{ kind: string }>} events */
const kinds = (events) => events.map((event) => event.kind);

describe("worker/runTask: the normal path", () => {
  it("fixes, verifies and opens the PR, using no attempt", async () => {
    const t = setup({});
    const result = await t.run();
    assert.equal(result.outcome, "done");
    assert.equal(result.prUrl, "https://example.test/pull/1");
    assert.deepEqual(kinds(t.events), ["push", "gate_pass", "pr"]);
    assert.equal(t.store.row.status, "done");
    assert.equal(t.store.row.step, "pr_open");
    assert.equal(t.store.row.attempts, 0);
    const [execArgs] = callsTo(t.calls, "execute");
    assert.equal(execArgs.attempt, 1);
    assert.equal(execArgs.commit, null);
    assert.equal(execArgs.previousError, undefined);
    assert.equal(t.outside.tirionRuns, 1);
    assert.equal(t.outside.prs.length, 1);
  });

  it("writes the step before each stage, in order", async () => {
    const t = setup({});
    await t.run();
    assert.deepEqual(t.store.writes.map((w) => w.fields.step), ["pushed", "verifying", "pr_open", "pr_open"], "the last write is the PR step's own");
  });

  it("clears the reason and error of an earlier failed attempt once the fix passes", async () => {
    const t = setup({ attempts: 1, error: "old failure", reason: "tests_failed", step: "verifying", commit: "c0", branch: "fix/task-7-t70" });
    await t.run();
    assert.equal(t.store.row.error, null);
    assert.equal(t.store.row.reason, null);
  });

  it("keeps the worktree of the pushed commit for the Verifier", async () => {
    const t = setup({});
    await t.run();
    assert.equal(callsTo(t.calls, "findWorktree").length, 0, "the Executor's worktree is reused");
    assert.equal(callsTo(t.calls, "verify")[0].worktreeDir, "/wt/fix/task-7-t70");
  });
});

describe("worker/runTask: resuming from each step", () => {
  const OWN = "fix/task-7-t70";
  const FOREIGN = "fix/task-7-t60";

  it("step null starts the fix from the default base, with no takeover event", async () => {
    const t = setup({ step: null });
    await t.run();
    assert.equal(callsTo(t.calls, "execute")[0].commit, null);
    assert.ok(!kinds(t.events).includes("takeover"));
  });

  it("step 'fixing' runs the Executor again, from task.commit when one is set", async () => {
    const t = setup({ step: "fixing", commit: "c0", branch: null });
    await t.run();
    assert.equal(callsTo(t.calls, "execute")[0].commit, "c0");
    assert.equal(t.outside.tirionRuns, 1);
    assert.deepEqual(t.events[0], { kind: "takeover", detail: { fromStep: "fixing", previousBranch: null } });
  });

  it("step 'pushed' on our own branch goes straight to the Verifier", async () => {
    const t = setup({ step: "pushed", commit: "c0", branch: OWN });
    const result = await t.run();
    assert.equal(result.outcome, "done");
    assert.equal(t.outside.tirionRuns, 0);
    assert.equal(callsTo(t.calls, "pushToNewBranch").length, 0);
    assert.deepEqual(callsTo(t.calls, "findWorktree"), [{ branch: OWN, commit: "c0" }]);
    assert.equal(callsTo(t.calls, "verify")[0].commit, "c0");
  });

  it("step 'pushed' on another worker's branch pushes the commit to our branch first", async () => {
    const t = setup({ step: "pushed", commit: "c0", branch: FOREIGN });
    await t.run();
    assert.equal(t.outside.tirionRuns, 0);
    assert.deepEqual(callsTo(t.calls, "pushToNewBranch"), [{ commit: "c0", branch: OWN }]);
    assert.equal(callsTo(t.calls, "verify")[0].branch, OWN);
    assert.equal(t.store.writes[0].fields.branch, OWN);
    assert.deepEqual(callsTo(t.calls, "findWorktree"), [{ branch: OWN, commit: "c0" }]);
    const takeover = t.events.find((event) => event.kind === "takeover");
    assert.equal(takeover?.detail.fromStep, "pushed");
    const push = t.events.find((event) => event.kind === "push");
    assert.equal(push?.detail.reason, "takeover");
  });

  it("step 'verifying' resumes the same way and writes no second 'verifying'", async () => {
    const t = setup({ step: "verifying", commit: "c0", branch: FOREIGN });
    await t.run();
    assert.equal(t.outside.tirionRuns, 0);
    assert.equal(callsTo(t.calls, "pushToNewBranch").length, 1);
    assert.ok(!t.store.writes.some((w) => w.fields.step === "verifying"));
  });

  it("step 'pr_open' opens or reuses the PR and runs neither Tirion nor the Verifier", async () => {
    const t = setup({ step: "pr_open", commit: "c0", branch: OWN });
    const result = await t.run();
    assert.equal(result.outcome, "done");
    assert.equal(t.outside.tirionRuns, 0);
    assert.equal(callsTo(t.calls, "verify").length, 0);
    assert.equal(callsTo(t.calls, "openPr").length, 1);
  });

  it("starts the fix when a pushed step has no commit to continue from", () => {
    assert.equal(stageFor({ step: "pushed", commit: null, branch: "b", attempts: 0 }), "fix");
    assert.equal(stageFor({ step: "pr_open", commit: "c", branch: null, attempts: 0 }), "fix");
    assert.equal(stageFor({ step: "verifying", commit: "c", branch: "b", attempts: 0 }), "verify");
    assert.equal(stageFor({ step: "pr_open", commit: "c", branch: "b", attempts: 0 }), "pr");
    assert.equal(stageFor({ step: "fixing", commit: "c", branch: "b", attempts: 0 }), "fix");
  });

  it("does the fix again when the recorded commit never reached any machine", async () => {
    const t = setup({ step: "pushed", commit: "lost", branch: FOREIGN }, { pushToNewBranch: async () => false });
    const result = await t.run();
    assert.equal(result.outcome, "done");
    assert.ok(kinds(t.events).includes("commit_lost"));
    assert.equal(callsTo(t.calls, "execute")[0].commit, null);
    assert.equal(t.outside.tirionRuns, 1);
    assert.equal(t.store.row.attempts, 0);
  });
});

describe("worker/runTask: attempts", () => {
  /** @param {Array<import("../src/worker/verifier.js").VerifyResult>} results */
  const verifyResults = (results) => {
    const queue = [...results];
    return /** @type {import("../src/worker/runTask.js").RunTaskDeps["verify"]} */ (async () => queue.shift() ?? { result: "pass" });
  };

  it("repairs on the same branch after the first failed verification, with the error as the prompt", async () => {
    const failure = { result: /** @type {const} */ ("fail"), reason: "tests_failed", error: "1 failing\nAssertionError" };
    const t = setup({}, { verify: verifyResults([failure, { result: "pass" }]) });
    const result = await t.run();
    assert.equal(result.outcome, "done");
    const [first, second] = callsTo(t.calls, "execute");
    assert.equal(first.attempt, 1);
    assert.equal(second.attempt, 2);
    assert.equal(second.previousError, "1 failing\nAssertionError");
    assert.equal(second.commit, "c1", "the repair starts from the failed commit");
    assert.equal(t.store.row.attempts, 1);
    assert.deepEqual(t.store.writes.find((w) => w.fields.attempts === 1)?.fields, {
      attempts: 1, step: "fixing", reason: "tests_failed", error: "1 failing\nAssertionError"
    });
    assert.ok(kinds(t.events).includes("attempt_failed"));
  });

  it("parks the task for a human when the second attempt fails too", async () => {
    const failure = { result: /** @type {const} */ ("fail"), reason: "gate_failed", error: "gate" };
    const t = setup({}, { verify: verifyResults([failure, failure]) });
    const result = await t.run();
    assert.deepEqual(result, { outcome: "needs_human", reason: "gate_failed" });
    assert.equal(t.store.row.status, "needs_human");
    assert.equal(t.store.row.attempts, 2);
    assert.equal(t.store.row.reason, "gate_failed");
    assert.equal(t.outside.tirionRuns, 2);
    assert.equal(t.outside.prs.length, 0);
  });

  it("counts a diff guard refusal as a judged failure", async () => {
    let calls = 0;
    const execute = /** @type {import("../src/worker/runTask.js").RunTaskDeps["execute"]} */ (async () => {
      calls += 1;
      return calls === 1
        ? { result: "failed", reason: "diff_guard", error: "other_file" }
        : { result: "failed", reason: "empty_diff", error: "nothing changed" };
    });
    const t = setup({}, { execute });
    const result = await t.run();
    assert.deepEqual(result, { outcome: "needs_human", reason: "empty_diff" });
    assert.equal(t.store.row.attempts, 2);
    assert.equal(calls, 2);
  });

  it("a run stopped by the request limit is an ordinary failed fix: it uses the attempt and is repaired", async () => {
    let calls = 0;
    const execute = /** @type {import("../src/worker/runTask.js").RunTaskDeps["execute"]} */ (async () => {
      calls += 1;
      return calls === 1
        ? { result: "failed", reason: "request_limit", error: "model request limit reached" }
        : { result: "failed", reason: "request_limit", error: "model request limit reached again" };
    });
    const t = setup({}, { execute });
    const result = await t.run();
    assert.deepEqual(result, { outcome: "needs_human", reason: "request_limit" });
    assert.equal(t.store.row.attempts, 2);
    assert.equal(calls, 2);
    assert.ok(!kinds(t.events).includes("pause"), "never treated as quota");
  });

  it("a Tirion error is not a judgement: no attempt is used", async () => {
    const execute = /** @type {import("../src/worker/runTask.js").RunTaskDeps["execute"]} */ (async () => ({
      result: "failed", reason: "tirion_error", error: "tirion crashed"
    }));
    const t = setup({}, { execute });
    const result = await t.run();
    assert.deepEqual(result, { outcome: "needs_human", reason: "tirion_error" });
    assert.equal(t.store.row.attempts, 0);
    assert.equal(t.store.row.error, "tirion crashed");
  });

  it("a takeover after a failed first attempt repairs with the stored error and does not use an attempt", async () => {
    const t = setup({ step: "fixing", attempts: 1, error: "stored failure", commit: "c0", branch: "fix/task-7-t60" });
    await t.run();
    const [args] = callsTo(t.calls, "execute");
    assert.equal(args.attempt, 2);
    assert.equal(args.previousError, "stored failure");
    assert.equal(t.store.row.attempts, 1);
  });

  it("marks a skipped task with the reason", async () => {
    const execute = /** @type {import("../src/worker/runTask.js").RunTaskDeps["execute"]} */ (async () => ({ result: "skipped", reason: "tirion_skip" }));
    const t = setup({}, { execute });
    const result = await t.run();
    assert.deepEqual(result, { outcome: "skipped", reason: "tirion_skip" });
    assert.equal(t.store.row.status, "skipped");
    assert.equal(t.store.row.reason, "tirion_skip");
    assert.equal(t.store.row.attempts, 0);
  });
});

describe("worker/runTask: retryable results", () => {
  it("backs off 30 s, 60 s, ... up to 15 minutes", () => {
    assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 10].map(backoffSeconds), [30, 60, 120, 240, 480, 900, 900, 900]);
  });

  it("pauses on quota, says so, never uses an attempt and retries the same step", async () => {
    let calls = 0;
    const execute = /** @type {import("../src/worker/runTask.js").RunTaskDeps["execute"]} */ (async (args) => {
      calls += 1;
      if (calls <= 7) return { result: "retryable", reason: "quota" };
      return { result: "pushed", commit: "c1", branch: "fix/task-7-t70", dir: "/wt" };
    });
    const t = setup({}, { execute });
    const result = await t.run();
    assert.equal(result.outcome, "done");
    assert.deepEqual(t.sleeps, [30, 60, 120, 240, 480, 900, 900].map((s) => s * 1000));
    const pauses = t.events.filter((event) => event.kind === "pause");
    assert.equal(pauses.length, 7);
    assert.deepEqual(pauses[0].detail, { reason: "quota", delaySec: 30, retry: 1, step: null });
    assert.equal(t.store.row.attempts, 0);
  });

  it("restarts the back-off after progress", async () => {
    /** @type {string[]} */
    const answers = ["retryable", "pushed"];
    const verifyAnswers = [{ result: "retryable", reason: "analysis_timeout" }, { result: "pass" }];
    const t = setup({}, {
      execute: async () => (answers.shift() === "retryable"
        ? { result: "retryable", reason: "network" }
        : { result: "pushed", commit: "c1", branch: "fix/task-7-t70", dir: "/wt" }),
      verify: async () => /** @type {any} */ (verifyAnswers.shift())
    });
    await t.run();
    assert.deepEqual(t.sleeps, [30000, 30000], "the verify pause starts again at 30 s");
    assert.deepEqual(t.events.filter((e) => e.kind === "pause").map((e) => e.detail.reason), ["network", "analysis_timeout"]);
    assert.equal(t.store.row.attempts, 0);
  });

  it("keeps the worktree and does not repeat the Executor when verification is retryable", async () => {
    const answers = [{ result: "retryable", reason: "sonar_unavailable" }, { result: "pass" }];
    /** @type {string[]} */
    const worktrees = [];
    const t = setup({}, {
      verify: async ({ worktreeDir }) => {
        worktrees.push(worktreeDir);
        return /** @type {any} */ (answers.shift());
      }
    });
    await t.run();
    assert.equal(t.outside.tirionRuns, 1);
    assert.deepEqual(worktrees, ["/wt/fix/task-7-t70", "/wt/fix/task-7-t70"]);
  });

  it("treats a network error thrown by a step as a pause", async () => {
    let first = true;
    const t = setup({ step: "pr_open", commit: "c0", branch: "fix/task-7-t70" }, {
      openPr: async (args) => {
        if (first) {
          first = false;
          throw new Error("gh pr create failed: error connecting to api.github.com");
        }
        return { result: "opened", pr: { number: 1, url: "https://example.test/pull/1" }, closed: [] };
      }
    });
    const result = await t.run();
    assert.equal(result.outcome, "done");
    assert.deepEqual(t.events.find((e) => e.kind === "pause")?.detail.reason, "network");
  });

  it("parks the task, with the error, when a step throws something that is not transient", async () => {
    const t = setup({ step: "pr_open", commit: "c0", branch: "fix/task-7-t70" }, {
      openPr: async () => {
        throw new Error("Refusing bot/async: it is not a fork");
      }
    });
    const result = await t.run();
    assert.deepEqual(result, { outcome: "needs_human", reason: "worker_error" });
    assert.match(String(t.store.row.error), /not a fork/);
  });
});

describe("worker/runTask: fencing", () => {
  it("abandons without another write when the Executor reports a stale ticket", async () => {
    const t = setup({}, { execute: async () => ({ result: "failed", reason: "fenced", error: "stale" }) });
    const result = await t.run();
    assert.equal(result.outcome, "fenced");
    assert.deepEqual(kinds(t.events), ["fenced"]);
    assert.equal(t.store.writes.length, 0);
  });

  it("abandons when another worker claimed the task during a step: no write, no verify, no PR", async () => {
    /** @type {{ claim: (ticket: string) => any }} */
    let store;
    const t = setup({}, {
      execute: async () => {
        store.claim("71");
        return { result: "pushed", commit: "c1", branch: "fix/task-7-t70", dir: "/wt" };
      }
    });
    store = t.store;
    const result = await t.run();
    assert.equal(result.outcome, "fenced");
    assert.equal(t.store.writes.length, 0);
    assert.equal(callsTo(t.calls, "verify").length, 0);
    assert.equal(t.outside.prs.length, 0);
    assert.deepEqual(kinds(t.events), ["push", "fenced"]);
  });

  it("abandons when a ticket turns stale while verifying, and uses no attempt", async () => {
    /** @type {{ claim: (ticket: string) => any }} */
    let store;
    const t = setup({}, {
      verify: async () => {
        store.claim("71");
        return { result: "fail", reason: "tests_failed", error: "late failure" };
      }
    });
    store = t.store;
    const result = await t.run();
    assert.equal(result.outcome, "fenced");
    assert.equal(t.store.row.attempts, 0);
    assert.equal(t.store.row.status, "running");
    assert.equal(t.outside.tirionRuns, 1);
  });

  it("abandons when the Verifier itself reports the ticket as stale", async () => {
    const t = setup({}, { verify: async () => ({ result: "fail", reason: "fenced", error: "stale" }) });
    const result = await t.run();
    assert.equal(result.outcome, "fenced");
    assert.equal(t.store.writes.some((w) => "attempts" in w.fields), false);
  });

  it("abandons when the PR step finds the ticket stale", async () => {
    const t = setup({ step: "pr_open", commit: "c0", branch: "fix/task-7-t70" }, { openPr: async () => ({ result: "fenced" }) });
    const result = await t.run();
    assert.equal(result.outcome, "fenced");
  });

  it("abandons before the next step when the heartbeat found a stale ticket", async () => {
    let fenced = false;
    const t = setup({}, {
      isFenced: () => fenced,
      execute: async () => {
        fenced = true;
        return { result: "pushed", commit: "c1", branch: "fix/task-7-t70", dir: "/wt" };
      }
    });
    const result = await t.run();
    assert.equal(result.outcome, "fenced");
    assert.equal(callsTo(t.calls, "verify").length, 0);
    assert.equal(t.events.at(-1)?.detail.where, "heartbeat");
  });

  it("does not take over a branch push when the branch write is refused", async () => {
    /** @type {{ claim: (ticket: string) => any }} */
    let store;
    const t = setup({ step: "pushed", commit: "c0", branch: "fix/task-7-t60" }, {
      pushToNewBranch: async () => {
        store.claim("71");
        return true;
      }
    });
    store = t.store;
    const result = await t.run();
    assert.equal(result.outcome, "fenced");
    assert.equal(callsTo(t.calls, "verify").length, 0);
  });
});

describe("worker/runTask: stopping", () => {
  it("finishes the current step and returns, leaving the task for the lease to hand on", async () => {
    const t = setup({}, { shouldStop: async () => true });
    const result = await t.run();
    assert.deepEqual(result, { outcome: "stopped" });
    assert.equal(t.outside.tirionRuns, 1);
    assert.equal(callsTo(t.calls, "verify").length, 0);
    assert.equal(t.store.row.step, "pushed");
    assert.equal(t.store.row.status, "running");
  });
});

describe("worker/runTask: no repeated work after a kill and a restart", () => {
  it("one Tirion run and one PR in total when the first worker dies while verifying", async () => {
    const store = createStore();
    const outside = createOutside();

    const first = store.claim("70");
    const dead = createDeps(store, "70", outside, { verify: () => new Promise(() => {}) });
    void runTask(/** @type {any} */ (first), dead.deps); // killed: this run never finishes
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(store.row.step, "verifying");
    assert.equal(outside.tirionRuns, 1);

    const second = store.claim("71"); // the lease ran out; the restarted worker claims with a newer ticket
    const alive = createDeps(store, "71", outside);
    const result = await runTask(/** @type {any} */ (second), alive.deps);

    assert.equal(result.outcome, "done");
    assert.equal(outside.tirionRuns, 1, "Tirion is not run again");
    assert.equal(outside.prs.length, 1, "exactly one PR");
    assert.equal(callsTo(alive.calls, "execute").length, 0);
    assert.deepEqual(callsTo(alive.calls, "pushToNewBranch"), [{ commit: "c1", branch: "fix/task-7-t71" }]);
    assert.equal(store.row.attempts, 0);
    assert.equal(store.row.claims, 2);
  });

  it("a worker killed after the PR step started finds the PR instead of opening a second", async () => {
    const store = createStore();
    const outside = createOutside();
    const first = store.claim("70");
    const dead = createDeps(store, "70", outside, {
      openPr: async (args) => {
        await outside.github.openPr(args); // the PR is created, then the process dies before the row is written
        return new Promise(() => {});
      }
    });
    void runTask(/** @type {any} */ (first), dead.deps);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(store.row.step, "pr_open");
    assert.equal(outside.prs.length, 1);

    const alive = createDeps(store, "71", outside);
    const result = await runTask(/** @type {any} */ (store.claim("71")), alive.deps);
    assert.equal(result.outcome, "done");
    assert.equal(outside.prs.length, 1);
    assert.equal(outside.tirionRuns, 1);
    assert.equal(callsTo(alive.calls, "verify").length, 0, "resumes at the PR step, not at the Verifier");
  });
});
