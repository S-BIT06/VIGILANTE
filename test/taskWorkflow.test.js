// @ts-check
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { NODE_OF_STAGE, pendingNodes, runTask, taskWorkflow } from "../src/worker/taskWorkflow.js";
import { createDeps, createOutside, createStore } from "./support/fakeTaskStore.js";

/** @param {Array<[string, any]>} calls @param {string} name */
const countCalls = (calls, name) => calls.filter(([called]) => called === name).length;
/** @param {Array<{ kind: string, detail: any }>} events @param {string} kind */
const eventsOf = (events, kind) => events.filter((event) => event.kind === kind);
/** Lets the first worker's promises run until it is stuck in the node that never returns. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

/**
 * A first worker (ticket 70) that dies inside one node, then a second (ticket 71) that claims the task.
 * @param {"execute"|"verify"|"openPr"} dyingNode
 * @param {Partial<import("../src/worker/runTask.js").RunTaskDeps>} [secondOverrides]
 */
async function killThenResume(dyingNode, secondOverrides = {}) {
  const store = createStore();
  const outside = createOutside();
  const hang = () => new Promise(() => {});
  const first = createDeps(store, "70", outside, { [dyingNode]: hang });
  void runTask(/** @type {any} */ (store.claim("70")), first.deps); // killed: this run never finishes
  await settle();
  const second = createDeps(store, "71", outside, secondOverrides);
  const result = await runTask(/** @type {any} */ (store.claim("71")), second.deps);
  return { store, outside, first, second, result };
}

describe("worker/taskWorkflow: the graph", () => {
  it("has the nodes fix, verify and open_pr and a repair edge from verify back to fix", () => {
    const workflow = taskWorkflow();
    const ids = workflow.nodes.map((node) => node.id);
    for (const node of Object.values(NODE_OF_STAGE)) assert.ok(ids.includes(node), `${node} is a node`);
    assert.ok(workflow.edges.some((edge) => edge.id === "repair" && edge.source === "verify" && edge.target === "fix"));
  });
});

describe("worker/taskWorkflow: a new run", () => {
  it("saves a checkpoint after every superstep under the run id task-<id>, and finishes", async () => {
    const store = createStore();
    const outside = createOutside();
    const t = createDeps(store, "70", outside);
    const result = await runTask(/** @type {any} */ (store.claim("70")), t.deps);
    assert.equal(result.outcome, "done");
    assert.equal(store.book.record.id, "task-7");
    assert.ok(store.book.saves >= 5, `one checkpoint per superstep (start, route, fix, verify, open_pr, done), got ${store.book.saves}`);
    assert.equal(eventsOf(t.events, "workflow_resume").length, 0, "nothing to resume");
  });
});

describe("worker/taskWorkflow: resume from each checkpoint", () => {
  it("dying in fix: the next worker resumes at fix and runs the whole pipeline once", async () => {
    const { outside, second, result } = await killThenResume("execute");
    assert.equal(result.outcome, "done");
    const [resume] = eventsOf(second.events, "workflow_resume");
    assert.deepEqual(resume.detail.next, ["fix"]);
    assert.ok(resume.detail.completed.includes("route"));
    assert.equal(countCalls(second.calls, "execute"), 1);
    assert.equal(outside.tirionRuns, 1, "the first worker never finished its Tirion run");
    assert.equal(outside.prs.length, 1);
  });

  it("dying in verify: resumes at verify; fix does not run again", async () => {
    const { outside, second, result } = await killThenResume("verify");
    assert.equal(result.outcome, "done");
    const [resume] = eventsOf(second.events, "workflow_resume");
    assert.deepEqual(resume.detail.next, ["verify"]);
    assert.ok(resume.detail.completed.includes("fix"));
    assert.equal(countCalls(second.calls, "execute"), 0);
    assert.equal(countCalls(second.calls, "verify"), 1);
    assert.equal(outside.tirionRuns, 1);
    assert.equal(outside.prs.length, 1);
  });

  it("dying in open_pr: resumes at open_pr; neither fix nor verify run again", async () => {
    const { outside, second, result } = await killThenResume("openPr");
    assert.equal(result.outcome, "done");
    const [resume] = eventsOf(second.events, "workflow_resume");
    assert.deepEqual(resume.detail.next, ["open_pr"]);
    assert.ok(resume.detail.completed.includes("verify"));
    assert.equal(countCalls(second.calls, "execute"), 0);
    assert.equal(countCalls(second.calls, "verify"), 0);
    assert.equal(countCalls(second.calls, "openPr"), 1);
    assert.equal(outside.tirionRuns, 1);
    assert.equal(outside.prs.length, 1);
  });

  it("a repair after a failed first attempt is resumed at its second fix", async () => {
    const store = createStore();
    const outside = createOutside();
    let verifies = 0;
    const first = createDeps(store, "70", outside, {
      verify: async () => {
        verifies += 1;
        return verifies === 1 ? { result: "fail", reason: "tests_failed", detail: "1 failing" } : new Promise(() => {});
      },
      execute: async (args) => {
        const commit = `c${++outside.tirionRuns}`;
        const branch = "fix/task-7-t70";
        if (outside.tirionRuns === 2) return new Promise(() => {}); // the repair dies in the Executor
        store.write("70", { step: "pushed", commit, branch });
        return { result: "pushed", commit, branch, dir: "/wt", args };
      }
    });
    void runTask(/** @type {any} */ (store.claim("70")), first.deps);
    await settle();
    await settle();
    assert.equal(store.row.attempts, 1, "the judged failure used the first attempt");
    const second = createDeps(store, "71", outside);
    const result = await runTask(/** @type {any} */ (store.claim("71")), second.deps);
    assert.equal(result.outcome, "done");
    const [resume] = eventsOf(second.events, "workflow_resume");
    assert.deepEqual(resume.detail.next, ["fix"]);
    assert.ok(resume.detail.superstep >= 3, "the checkpoint is the one after the repair edge, not the first fix");
    assert.equal(outside.tirionRuns, 3, "the first fix, the dead repair, and the repair the second worker ran");
    assert.equal(outside.prs.length, 1);
  });
});

describe("worker/taskWorkflow: the tasks row wins", () => {
  it("drops a checkpoint that disagrees with the row and logs checkpoint_mismatch", async () => {
    const store = createStore();
    const outside = createOutside();
    const first = createDeps(store, "70", outside, { verify: () => new Promise(() => {}) });
    void runTask(/** @type {any} */ (store.claim("70")), first.deps);
    await settle();
    assert.deepEqual(pendingNodes(store.book.record.run.checkpoints.at(-1)), ["verify"]);
    store.row.step = "pr_open"; // the row is ahead of the checkpoint

    const second = createDeps(store, "71", outside);
    const result = await runTask(/** @type {any} */ (store.claim("71")), second.deps);
    assert.equal(result.outcome, "done");
    const [mismatch] = eventsOf(second.events, "checkpoint_mismatch");
    assert.equal(mismatch.detail.runId, "task-7");
    assert.deepEqual(mismatch.detail.checkpoint.next, ["verify"]);
    assert.equal(mismatch.detail.row.node, "open_pr");
    assert.equal(eventsOf(second.events, "workflow_resume").length, 0);
    assert.equal(countCalls(second.calls, "verify"), 0, "the row said the Verifier was done");
    assert.equal(outside.prs.length, 1);
  });
});

describe("worker/taskWorkflow: fencing", () => {
  it("a fenced write in a node stops the run: no later node, no PR, no checkpoint after it", async () => {
    const store = createStore();
    const outside = createOutside();
    const t = createDeps(store, "70", outside, {
      verify: async () => {
        store.claim("71"); // another worker took the task during the Verifier
        return { result: "pass" };
      }
    });
    const result = await runTask(/** @type {any} */ (store.claim("70")), t.deps);
    assert.equal(result.outcome, "fenced");
    assert.equal(countCalls(t.calls, "openPr"), 0);
    assert.equal(outside.prs.length, 0);
    assert.equal(store.row.status, "running", "the new owner's row is untouched");
    const saved = store.book.saves;
    await settle();
    assert.equal(store.book.saves, saved, "no checkpoint is written after the fence");
    assert.equal(eventsOf(t.events, "fenced").length >= 1, true);
  });

  it("two workers on one task never both run a node: the old owner is fenced when it wakes", async () => {
    const store = createStore();
    const outside = createOutside();
    /** @type {(value: any) => void} */
    let release = () => {};
    const a = createDeps(store, "70", outside, { verify: () => new Promise((resolve) => (release = resolve)) });
    const runA = runTask(/** @type {any} */ (store.claim("70")), a.deps);
    await settle();
    const b = createDeps(store, "71", outside);
    const resultB = await runTask(/** @type {any} */ (store.claim("71")), b.deps);
    assert.equal(resultB.outcome, "done");

    release({ result: "pass" });
    const resultA = await runA;
    assert.equal(resultA.outcome, "fenced");
    assert.equal(countCalls(a.calls, "openPr"), 0, "A never reached open_pr");
    assert.equal(countCalls(a.calls, "execute"), 1);
    assert.equal(countCalls(b.calls, "execute"), 0, "B resumed after fix");
    assert.equal(outside.tirionRuns, 1);
    assert.equal(outside.prs.length, 1);
    assert.equal(store.row.status, "done");
  });
});
