// @ts-check
import { writeReport } from "../control/reporter.js";

/**
 * @typedef {Object} ReporterAgentOptions
 * @property {import("../shared/db.js").Queryable} db
 * @property {string|number} jobId
 * @property {string} runsDir
 * @property {(facts: string) => Promise<string|null>} [summarize] The optional model call.
 * @property {(prUrl: string) => Promise<string>} [fetchDiff] Reads the diff of a pull request.
 * @property {string[]} [secrets]
 */

/**
 * Runs the Reporter agent once and returns where it wrote the files.
 * @param {import("@future-agi/omega-sdk").HarnessHandle} harness
 * @param {ReporterAgentOptions} options
 * @returns {Promise<{ dir: string, files: string[] }>}
 * @throws {Error} The agent failed or did not stop cleanly.
 */
export async function runReporterAgent(harness, options) {
  const result = await defineReporterAgent(harness, options).start();
  if (result.error || result.record.status !== "stopped") {
    throw result.error ?? new Error(`Reporter agent ended as ${result.record.status}`);
  }
  return result.value;
}

/**
 * Defines the Reporter as a governed Omega agent process on a started harness. Nothing runs until
 * `start()` is called on the returned handle. The report is built from the database; the only AI
 * use is the optional summary, and the agent works without it.
 * @param {import("@future-agi/omega-sdk").HarnessHandle} harness
 * @param {ReporterAgentOptions} options
 */
export function defineReporterAgent(harness, { jobId, ...writeArgs }) {
  return harness.defineAgentProcess({
    name: "reporter",
    duty: "Build the morning report of a stopped job from the shared task list and its events: report.md, timeline.md and events.jsonl.",
    scopes: ["db:jobs:read", "db:tasks:read", "db:events:read", "fs:runs:write"],
    main: async (ctx) => {
      return writeReport({ ...writeArgs, jobId, log: (message, fields) => ctx.log(message, fields ?? {}) });
    }
  });
}
