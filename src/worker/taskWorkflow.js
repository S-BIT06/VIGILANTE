// @ts-check
import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ToolRegistry,
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep,
  workflowEdge,
  workflowLoopEdge
} from "@future-agi/omega-core";
import { abandon, createContext, finish, runNode, stageFor, StopRequested } from "./runTask.js";

/**
 * The per-task pipeline as an Omega workflow (docs/ARCHITECTURE.md sections 3, 4 and 6):
 *
 *   start -> route -> fix -> verify -> open_pr -> done
 *                      ^________|  repair edge: a judged failure of attempt 1 goes back to fix
 *
 * `route` reads the tasks row and sends the run to the node the task is at. fix, verify and open_pr
 * are tool nodes: each calls the Executor, the Verifier or openPr through runNode (runTask.js), so
 * the logic lives once. Every node still writes the tasks row through fencedUpdate with the ticket,
 * and a refused write ends the run.
 *
 * Omega saves a checkpoint after every superstep (src/worker/checkpoints.js: PostgreSQL, run id
 * "task-<id>"). A worker that claims the task after a crash or a takeover resumes that run from its
 * last checkpoint: nodes that finished are not run again. The tasks row stays the source of truth:
 * when the checkpoint and the row disagree, the row wins, the checkpoint is dropped and a
 * "checkpoint_mismatch" event says so.
 *
 * Tool journal: the nodes run under Omega's durable tool journal (src/worker/toolJournal.js). A node
 * that succeeded is replayed from the journal, never run again. A node that was in flight when the
 * worker died ("started" with no outcome) is run again: Omega 1.4.2 refuses a started record only
 * for tools that are not marked idempotent, and these nodes are, because they recover from the
 * tasks row (step, commit, branch) and from the outside systems (a push of a recorded commit, a
 * pull request found by its label). The journal therefore adds replay of finished nodes on top of
 * that idempotency; it cannot add exactly-once for a node killed in the middle of a push or a PR.
 */

/**
 * @typedef {import("./runTask.js").RunTaskDeps} RunTaskDeps
 * @typedef {import("./runTask.js").RunTaskResult} RunTaskResult
 * @typedef {import("./runTask.js").Context} Context
 * @typedef {import("@future-agi/omega-core").AgentWorkflow} AgentWorkflow
 * @typedef {import("@future-agi/omega-core").AgentWorkflowCheckpoint} Checkpoint
 * @typedef {import("@future-agi/omega-core").AgentWorkflowRunOutput} RunOutput
 * @typedef {import("@future-agi/omega-core").AgentWorkflowStreamEvent} StreamEvent
 * @typedef {import("@future-agi/omega-core").AgentWorkflowRunInput} RunInput
 */

export const WORKFLOW_ID = "task-pipeline";
/** The node of each stage that runTask.js knows. */
export const NODE_OF_STAGE = Object.freeze({ fix: "fix", verify: "verify", pr: "open_pr" });
/** Most times the repair edge may be taken in one run. Attempts are limited to 2; this only bounds a bug. */
export const REPAIR_PASSES = 20;
/** Supersteps one run may take, across all resumes: each node and each repair is one. */
export const MAX_SUPERSTEPS = 200;
const ROUTE = "route";
const END = "end";

/**
 * @param {string} next
 * @returns {import("@future-agi/omega-core").AgentWorkflowCondition} The node output says the run goes to `next`.
 */
const goesTo = (next) => ({ path: "output.content.next", equals: next });

/**
 * @returns {AgentWorkflow} The workflow graph. It holds no code: the nodes are tools named below.
 */
export function taskWorkflow() {
  return defineWorkflow({
    id: WORKFLOW_ID,
    name: "Task pipeline",
    description: "fix -> verify -> open_pr, with a repair edge from verify back to fix",
    steps: [
      inputStep("start"),
      toolStep(ROUTE, "task_route"),
      toolStep("fix", "task_fix"),
      toolStep("verify", "task_verify"),
      toolStep("open_pr", "task_open_pr"),
      outputStep("done")
    ],
    edges: [
      workflowEdge("start", ROUTE),
      workflowEdge(ROUTE, "fix", { condition: goesTo("fix") }),
      workflowEdge(ROUTE, "verify", { condition: goesTo("verify") }),
      workflowEdge(ROUTE, "open_pr", { condition: goesTo("open_pr") }),
      workflowEdge("fix", "verify", { condition: goesTo("verify") }),
      workflowEdge("fix", "open_pr", { condition: goesTo("open_pr") }),
      workflowEdge("fix", "done", { id: "fix-end", condition: goesTo(END) }),
      workflowEdge("verify", "open_pr", { condition: goesTo("open_pr") }),
      workflowEdge("verify", "done", { id: "verify-end", condition: goesTo(END) }),
      workflowLoopEdge("verify", "fix", { id: "repair", until: { ...goesTo("fix"), not: true }, maxPasses: REPAIR_PASSES }),
      workflowEdge("open_pr", "done")
    ],
    entryNodeIds: ["start"],
    outputNodeId: "done"
  }).workflow;
}

/**
 * What the run shares with its tool nodes and its checkpoint saver.
 * @typedef {Object} Flow
 * @property {boolean} fenced A ticket check refused: stop everything.
 * @property {boolean} stopped The worker was asked to stop.
 * @property {boolean} dropCheckpoints Save no more checkpoints: the last one is where a later claim resumes.
 * @property {AbortController} drain Aborted to end the run after the current superstep.
 */

/**
 * @param {Flow} flow
 * @param {import("./runTask.js").NodeResult} done
 * @returns {import("@future-agi/omega-core").JsonObject} The node output: where the run goes next, or the result that ends it.
 */
function handOn(flow, done) {
  if (done.result) {
    if (done.result.outcome === "fenced") flow.fenced = true; // runNode already recorded the event
    return { next: END, result: JSON.parse(JSON.stringify(done.result)) };
  }
  if (done.stopped) {
    flow.stopped = true;
    flow.drain.abort();
  }
  return { next: NODE_OF_STAGE[/** @type {"fix"|"verify"|"pr"} */ (done.next)] };
}

/**
 * @param {Context} ctx
 * @param {Flow} flow
 * @returns {ToolRegistry} The tools behind the nodes, bound to this claim.
 */
function createNodeTools(ctx, flow) {
  const registry = new ToolRegistry();
  /**
   * `idempotent` is true on purpose: see the comment at the top of this file.
   * @param {string} name
   * @param {string} description
   * @param {() => Promise<import("@future-agi/omega-core").JsonObject>} run
   */
  const add = (name, description, run) =>
    registry.register(tool({ name, description, inputSchema: {}, annotations: { idempotent: true }, execute: run }));
  /** @param {"fix"|"verify"|"pr"} stage */
  const stageNode = (stage) => async () => {
    try {
      return handOn(flow, await runNode(ctx, stage));
    } catch (error) {
      if (error instanceof StopRequested) {
        flow.stopped = true;
        flow.dropCheckpoints = true; // the checkpoint before this node is where the next claim resumes
      }
      throw error;
    }
  };
  add("task_route", "Send the run to the stage the tasks row is at.", async () => ({ next: NODE_OF_STAGE[stageFor(ctx.state)] }));
  add("task_fix", "Executor: fix the file with Tirion, run the diff guard, commit and push.", stageNode("fix"));
  add("task_verify", "Verifier: tests, SonarQube analysis, quality gate and issue check.", stageNode("verify"));
  add("task_open_pr", "Open the pull request, or find the one that exists.", stageNode("pr"));
  return registry;
}

/**
 * @param {Checkpoint} checkpoint
 * @returns {string[]} The nodes a resume from this checkpoint runs first.
 */
export function pendingNodes(checkpoint) {
  if (checkpoint.nextNodeIds.length > 0) return [...checkpoint.nextNodeIds];
  return checkpoint.scheduledNodeIds.filter((id) => !checkpoint.completedNodeIds.includes(id));
}

/**
 * Whether the checkpoint can be resumed for a task that is at `node` according to its row.
 * @param {Checkpoint} checkpoint
 * @param {string} node
 * @param {AgentWorkflow} workflow
 * @returns {boolean}
 */
function agreesWithRow(checkpoint, node, workflow) {
  const pending = pendingNodes(checkpoint);
  const known = pending.every((id) => workflow.nodes.some((candidate) => candidate.id === id));
  return known && pending.length === 1 && (pending[0] === ROUTE || pending[0] === node);
}

/**
 * @param {Checkpoint} checkpoint
 * @returns {Record<string, any>} A checkpoint in a few words, for events and logs.
 */
function describe(checkpoint) {
  return {
    phase: checkpoint.phase,
    superstep: checkpoint.superstep,
    completed: [...checkpoint.completedNodeIds],
    next: pendingNodes(checkpoint)
  };
}

/**
 * Picks the saved checkpoint to resume from, if the tasks row agrees with it.
 * @param {Context} ctx
 * @param {AgentWorkflow} workflow
 * @returns {Promise<{ checkpoint: Checkpoint, input: RunInput, startedAt: string }|null>} Null starts a new run.
 */
async function resumePoint(ctx, workflow) {
  const { deps, state } = ctx;
  const saved = await deps.checkpoints.load();
  const checkpoint = saved?.run.checkpoints.at(-1);
  if (!saved || !checkpoint) return null;
  const node = NODE_OF_STAGE[stageFor(state)];
  if (!agreesWithRow(checkpoint, node, workflow)) {
    await deps.recordEvent("checkpoint_mismatch", {
      runId: deps.checkpoints.runId,
      checkpoint: describe(checkpoint),
      row: { step: state.step, node },
      action: "the tasks row wins: the checkpoint is dropped and the run starts again from the row"
    });
    return null;
  }
  await deps.recordEvent("workflow_resume", { runId: deps.checkpoints.runId, ...describe(checkpoint), row: { step: state.step, node } });
  return { checkpoint, input: saved.input, startedAt: saved.run.startedAt };
}

/**
 * @param {StreamEvent} event A "workflow.checkpointed" event.
 * @param {{ runId: string, workflow: AgentWorkflow, input: RunInput, startedAt: string, taskId: string, ticket: string|null }} run
 * @returns {import("@future-agi/omega-core").WorkflowRunCreate} The checkpoint as the stored run "task-<id>".
 */
function storedRun(event, { runId, workflow, input, startedAt, taskId, ticket }) {
  const checkpoint = /** @type {Checkpoint} */ (event.checkpoint);
  const status = checkpoint.phase === "finished" ? "succeeded" : checkpoint.phase === "failed" ? "failed" : "waiting";
  return {
    workflow,
    input,
    run: {
      id: runId,
      workflowId: workflow.id,
      traceId: event.traceId,
      status,
      startedAt,
      endedAt: event.timestamp,
      supersteps: checkpoint.superstep + 1,
      output: { phase: checkpoint.phase, next: pendingNodes(checkpoint) },
      steps: /** @type {any} */ (checkpoint.state.steps ?? []),
      checkpoints: [checkpoint]
    },
    metadata: { taskId, ticket, omegaRunId: event.workflowRunId }
  };
}

/**
 * @param {RunOutput} run
 * @returns {RunTaskResult|undefined} The result of the node that ended the task, if one did.
 */
function endResultOf(run) {
  for (const step of [...run.steps].reverse()) {
    const result = /** @type {any} */ (step.output)?.content?.result;
    if (result) return result;
  }
  return undefined;
}

/**
 * Runs a claimed task as the Omega workflow until it ends, from the last checkpoint when there is
 * one that the tasks row agrees with.
 * @param {Pick<import("../shared/db.js").TaskRow, "id"|"ticket"|"file"|"step"|"commit"|"branch"|"attempts"|"error">} task The row returned by claimTask.
 * @param {RunTaskDeps} deps
 * @returns {Promise<RunTaskResult>}
 */
export async function runTask(task, deps) {
  const ctx = createContext(task, deps);
  if (task.step !== null) await deps.recordEvent("takeover", { fromStep: task.step, previousBranch: task.branch });

  const workflow = taskWorkflow();
  const resume = await resumePoint(ctx, workflow);
  /** @type {Flow} */
  const flow = { fenced: false, stopped: false, dropCheckpoints: false, drain: new AbortController() };
  const input = resume?.input ?? { input: { taskId: task.id, file: task.file } };
  const startedAt = resume?.startedAt ?? new Date().toISOString();
  const { checkpoints } = deps;

  const runner = new AgentWorkflowRunner({
    runtime: new OmegaRuntime({ tools: createNodeTools(ctx, flow) }),
    journal: checkpoints.journal,
    maxSupersteps: MAX_SUPERSTEPS,
    onEvent: async (event) => {
      if (event.kind !== "workflow.checkpointed" || flow.fenced || flow.dropCheckpoints) return;
      const saved = await checkpoints.save(storedRun(event, { runId: checkpoints.runId, workflow, input, startedAt, taskId: task.id, ticket: task.ticket }));
      if (saved) return;
      flow.fenced = true;
      await abandon(ctx, "checkpoint");
      throw new Error("the ticket is stale: the checkpoint was not saved");
    }
  });

  /** @type {RunOutput} */
  let run;
  try {
    const runInput = { ...input, drain: flow.drain.signal };
    run = resume
      ? await runner.resume(workflow, runInput, { checkpoint: resume.checkpoint, runId: checkpoints.runId })
      : await runner.run(workflow, runInput);
  } catch (error) {
    if (flow.fenced) return { outcome: "fenced" };
    throw error;
  }
  return outcomeOf(ctx, flow, run);
}

/**
 * @param {Context} ctx
 * @param {Flow} flow
 * @param {RunOutput} run
 * @returns {Promise<RunTaskResult>}
 */
async function outcomeOf(ctx, flow, run) {
  if (flow.fenced) return { outcome: "fenced" };
  const result = endResultOf(run);
  if (result) return result;
  if (flow.stopped) return { outcome: "stopped" };
  if (run.status === "failed") throw new Error(`workflow ${run.id} failed: ${JSON.stringify(run.output).slice(0, 500)}`);
  // The run ended with no node ending the task (for example the repair edge ran out of passes).
  return finish(ctx, { status: "needs_human", reason: "worker_error", error: `workflow ended with status ${run.status} and no result` });
}
