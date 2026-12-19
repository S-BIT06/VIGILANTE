// @ts-check
import { InMemoryOmegaDurableTaskJournalStore } from "@future-agi/omega-core";

/**
 * Test support, not a test: an in-memory stand-in for one tasks row, with the same fencing rule as
 * the database (a write counts only while the writer holds the row's newest ticket), and fake
 * outside systems that count their calls. runTask tests use it to run a task without PostgreSQL.
 */

/**
 * @typedef {Object} FakeRow
 * @property {string} id
 * @property {string} job_id
 * @property {string} file
 * @property {string|null} ticket
 * @property {string|null} step
 * @property {string|null} commit
 * @property {string|null} branch
 * @property {number} attempts
 * @property {string|null} error
 * @property {string|null} reason
 * @property {string} status
 * @property {number} claims
 */

export const ISSUES = [
  { issue_key: "k1", rule: "S3504", rule_name: "var", message: "Replace this var.", file: "lib/map.js", line: 3, deferred: false }
];

/**
 * @param {Partial<FakeRow>} [overrides]
 * @returns {{ row: FakeRow, claim: (ticket: string) => FakeRow, write: (ticket: string, fields: Record<string, any>) => boolean, writes: Array<{ ticket: string, fields: Record<string, any> }>, book: { record: any, saves: number, journal: InMemoryOmegaDurableTaskJournalStore } }}
 */
export function createStore(overrides = {}) {
  /** @type {FakeRow} */
  const row = {
    id: "7", job_id: "1", file: "lib/map.js", ticket: null, step: null, commit: null, branch: null,
    attempts: 0, error: null, reason: null, status: "queued", claims: 0, ...overrides
  };
  /** @type {Array<{ ticket: string, fields: Record<string, any> }>} */
  const writes = [];
  /** The Omega run of the task and its tool journal: shared by every worker, as the PostgreSQL tables are. */
  const book = { record: undefined, saves: 0, journal: new InMemoryOmegaDurableTaskJournalStore() };
  return {
    row,
    writes,
    book,
    /** A claim takes the newest ticket, as claimTask does. @param {string} ticket */
    claim(ticket) {
      row.ticket = ticket;
      row.status = "running";
      row.claims += 1;
      return { ...row };
    },
    /** @param {string} ticket @param {Record<string, any>} fields */
    write(ticket, fields) {
      if (row.ticket !== ticket) return false;
      Object.assign(row, fields);
      writes.push({ ticket, fields });
      return true;
    }
  };
}

/**
 * In-memory TaskCheckpoints with the same fencing rule as the real ones: a save counts only while
 * the writer holds the row's newest ticket.
 * @param {ReturnType<typeof createStore>} store
 * @param {string} ticket
 * @returns {import("../../src/worker/checkpoints.js").TaskCheckpoints}
 */
export function createFakeCheckpoints(store, ticket) {
  const runId = `task-${store.row.id}`;
  return {
    runId,
    load: async () => store.book.record,
    save: async (run) => {
      if (store.row.ticket !== ticket) return false;
      store.book.saves += 1;
      store.book.record = { ...run, id: runId, status: run.run.status, createdAt: "", updatedAt: "", startedAt: run.run.startedAt, endedAt: run.run.endedAt, workflowId: run.workflow.id, traceId: run.run.traceId, streamEvents: [] };
      return true;
    },
    journal: { store: store.book.journal, runId }
  };
}

/**
 * Outside systems shared by the workers of one test: they count the work done.
 * @returns {{ tirionRuns: number, prs: Array<{ number: number, branch: string, commit: string }>, github: { openPr: (args: { branch: string, commit: string }) => Promise<any> } }}
 */
export function createOutside() {
  const outside = {
    tirionRuns: 0,
    /** @type {Array<{ number: number, branch: string, commit: string }>} */
    prs: [],
    github: {
      /** Opens a PR unless one exists for the task, as openOrReusePr does. @param {{ branch: string, commit: string }} args */
      async openPr({ branch, commit }) {
        const existing = outside.prs[0];
        if (existing) return { result: "reused", pr: { number: existing.number, url: `https://example.test/pull/${existing.number}` }, closed: [] };
        const pr = { number: outside.prs.length + 1, branch, commit };
        outside.prs.push(pr);
        return { result: "opened", pr: { number: pr.number, url: `https://example.test/pull/${pr.number}` }, closed: [] };
      }
    }
  };
  return outside;
}

/**
 * Deps for runTask over a store. Each call is recorded in `calls`. Override any member.
 * @param {ReturnType<typeof createStore>} store
 * @param {string} ticket The ticket this worker holds.
 * @param {ReturnType<typeof createOutside>} outside
 * @param {Partial<import("../../src/worker/runTask.js").RunTaskDeps>} [overrides]
 * @returns {{ deps: import("../../src/worker/runTask.js").RunTaskDeps, calls: Array<[string, any]>, events: Array<{ kind: string, detail: any }>, sleeps: number[] }}
 */
export function createDeps(store, ticket, outside, overrides = {}) {
  /** @type {Array<[string, any]>} */
  const calls = [];
  /** @type {Array<{ kind: string, detail: any }>} */
  const events = [];
  /** @type {number[]} */
  const sleeps = [];
  const branch = `fix/task-${store.row.id}-t${ticket}`;
  /** @type {import("../../src/worker/runTask.js").RunTaskDeps} */
  const deps = {
    maxAttempts: 2,
    fencedUpdate: async (fields) => store.write(ticket, fields),
    recordEvent: async (kind, detail = {}) => {
      events.push({ kind, detail });
    },
    loadIssues: async () => ISSUES,
    execute: async (args) => {
      calls.push(["execute", args]);
      outside.tirionRuns += 1;
      const commit = `c${outside.tirionRuns}`;
      if (!store.write(ticket, { step: "pushed", commit, branch })) return { result: "failed", reason: "fenced", error: "stale" };
      return { result: "pushed", commit, branch, dir: `/wt/${branch}` };
    },
    pushToNewBranch: async (args) => {
      calls.push(["pushToNewBranch", args]);
      return true;
    },
    findWorktree: async (args) => {
      calls.push(["findWorktree", args]);
      return `/wt/${args.branch}`;
    },
    verify: async (args) => {
      calls.push(["verify", args]);
      return { result: "pass" };
    },
    openPr: async (args) => {
      calls.push(["openPr", args]);
      const result = await outside.github.openPr(args);
      const saved = store.write(ticket, { pr_url: result.pr.url, step: "pr_open", status: "done" });
      return saved ? result : { result: "fenced" };
    },
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    shouldStop: () => false,
    isFenced: () => false,
    checkpoints: createFakeCheckpoints(store, ticket),
    ...overrides
  };
  return { deps, calls, events, sleeps };
}
