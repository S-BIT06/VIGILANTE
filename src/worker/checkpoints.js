// @ts-check
import { PostgresWorkflowRunStore } from "@future-agi/omega-core";
import { PostgresToolJournalStore } from "./toolJournal.js";

/**
 * Where the per-task Omega workflow keeps its checkpoints: PostgresWorkflowRunStore on the worker's
 * pg pool, table omega_workflow_runs (created by db/migrations/002_omega_workflow.sql, so the store
 * is built with createTable: false). The run id is "task-<id>" for every claim, so any worker on any
 * machine resumes the same run from its last checkpoint.
 *
 * The tasks row stays the source of truth. A checkpoint write is fenced by it: the store checks, in
 * the same transaction and under a share lock on the tasks row, that the writer still holds the
 * newest ticket. A worker that lost its ticket cannot overwrite the checkpoint of the worker that
 * took over, and the claim of a newer ticket waits for a checkpoint that is being written.
 */

/**
 * @typedef {import("@future-agi/omega-core").WorkflowRunRecord} WorkflowRunRecord
 * @typedef {import("@future-agi/omega-core").WorkflowRunCreate} WorkflowRunCreate
 * @typedef {import("@future-agi/omega-core").RuntimeJournalOptions} JournalOptions
 */

/**
 * @typedef {Object} TaskCheckpoints What runTask needs to save and resume one task's Omega run.
 * @property {string} runId
 * @property {() => Promise<WorkflowRunRecord|undefined>} load The saved run, or undefined when there is none.
 * @property {(run: WorkflowRunCreate) => Promise<boolean>} save False when the ticket is stale: nothing was written.
 * @property {JournalOptions} journal Omega's tool journal for this run.
 */

/** A checkpoint write by a worker whose ticket is no longer the newest. Thrown by the ownership guard. */
export class StaleTicketError extends Error {
  constructor() {
    super("the ticket is stale");
    this.name = "StaleTicketError";
  }
}

/**
 * @param {string|number} taskId
 * @returns {string} For example "task-7".
 */
export function runIdFor(taskId) {
  return `task-${taskId}`;
}

/**
 * @param {string} runId
 * @returns {string} The task id of a run id made by runIdFor.
 */
function taskIdOf(runId) {
  return runId.replace(/^task-/, "");
}

/**
 * @param {unknown} error
 * @returns {boolean}
 */
function isStale(error) {
  return error instanceof StaleTicketError;
}

/**
 * @param {import("pg").Pool} pool
 * @returns {PostgresWorkflowRunStore}
 */
export function createRunStore(pool) {
  return new PostgresWorkflowRunStore({
    client: pool,
    connect: () => pool.connect(),
    createTable: false,
    workflowRunOwnershipGuard: async (client, runId, ticket) => {
      const { rows } = await client.query("SELECT 1 FROM tasks WHERE id = $1 AND ticket = $2 FOR SHARE", [taskIdOf(runId), ticket]);
      if (rows.length === 0) throw new StaleTicketError();
    }
  });
}

/**
 * @param {{ pool: import("pg").Pool, taskId: string|number, ticket: string|number }} args
 * @returns {TaskCheckpoints}
 */
export function createTaskCheckpoints({ pool, taskId, ticket }) {
  const runId = runIdFor(taskId);
  const store = createRunStore(pool);
  return {
    runId,
    load: () => store.get(runId),
    save: async (run) => {
      try {
        const saved = await store.saveIfOwned(runId, ticket, (current) => ({ ...run, ...(current ? { createdAt: current.createdAt } : {}) }));
        return saved !== undefined;
      } catch (error) {
        if (isStale(error)) return false;
        throw error;
      }
    },
    journal: { store: new PostgresToolJournalStore(pool), runId }
  };
}

/**
 * @typedef {Object} RunSummary
 * @property {string} runId
 * @property {string} status Status of the stored Omega run.
 * @property {string} phase Phase of its last checkpoint.
 * @property {number} superstep
 * @property {string[]} completed Nodes the last checkpoint says are finished.
 * @property {string[]} next Nodes it says run next.
 */

/**
 * @param {WorkflowRunRecord} record
 * @returns {RunSummary|null} The last checkpoint of a stored run, in a few words; null when it has none.
 */
export function summarizeRun(record) {
  const checkpoint = record.run.checkpoints.at(-1);
  if (!checkpoint) return null;
  return {
    runId: record.id,
    status: record.status,
    phase: checkpoint.phase,
    superstep: checkpoint.superstep,
    completed: [...checkpoint.completedNodeIds],
    next: [...checkpoint.nextNodeIds]
  };
}

/**
 * The Omega runs a worker would resume if it claimed their tasks: tasks of the job that are still
 * "running" (a lease that has not been taken over yet) and have a saved run.
 * @param {import("pg").Pool} pool
 * @param {string|number} jobId
 * @returns {Promise<RunSummary[]>}
 */
export async function listOpenRuns(pool, jobId) {
  const { rows } = await pool.query(
    `SELECT t.id FROM tasks t JOIN omega_workflow_runs r ON r.id = 'task-' || t.id::text
     WHERE t.job_id = $1 AND t.status = 'running' ORDER BY t.id`,
    [jobId]
  );
  const store = createRunStore(pool);
  /** @type {RunSummary[]} */
  const summaries = [];
  for (const row of rows) {
    const record = await store.get(runIdFor(row.id));
    const summary = record ? summarizeRun(record) : null;
    if (summary) summaries.push(summary);
  }
  return summaries;
}

/**
 * @param {import("pg").Pool} pool
 * @param {string|number} taskId
 * @returns {Promise<RunSummary|null>} The saved run of one task, for scripts/plug-tools.js.
 */
export async function loadRunSummary(pool, taskId) {
  const record = await createRunStore(pool).get(runIdFor(taskId));
  return record ? summarizeRun(record) : null;
}
