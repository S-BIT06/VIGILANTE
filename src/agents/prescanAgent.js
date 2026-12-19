// @ts-check

/**
 * @typedef {Object} PrescanAgentOptions
 * @property {() => Promise<{ items: Array<{ status: string }>, job: { id: string }|null }>} run
 *   The checks and the job creation (control/prescan.js runPrescan, with its dependencies bound).
 * @property {import("../shared/logger.js").LoggerInstance} logger
 */

/**
 * @param {Array<{ status: string }>} items
 * @param {string} status
 * @returns {number}
 */
function count(items, status) {
  return items.filter((entry) => entry.status === status).length;
}

/**
 * Defines the Pre-scan as a governed Omega agent process on a started harness. Nothing runs until
 * `start()` is called on the returned handle. The agent uses no AI model.
 * @param {import("@future-agi/omega-sdk").HarnessHandle} harness
 * @param {PrescanAgentOptions} options
 */
export function definePrescanAgent(harness, { run, logger }) {
  return harness.defineAgentProcess({
    name: "prescan",
    duty: "Check access, SonarQube, the Planner and the workers before a night, print a checklist, and record the developer's answers in a submitted job.",
    scopes: ["github:read", "sonar:read", "db:jobs:write", "db:workers:read", "fs:target-repo:read"],
    main: async () => {
      const result = await run();
      logger.info("prescan", {
        pass: count(result.items, "PASS"),
        warn: count(result.items, "WARN"),
        fail: count(result.items, "FAIL"),
        jobId: result.job?.id ?? null
      });
      return result;
    }
  });
}
