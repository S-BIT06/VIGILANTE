// @ts-check
import { getJob } from "../shared/db.js";
import { plan } from "../control/planner.js";

/**
 * @typedef {Object} PlannerAgentOptions
 * @property {import("../shared/db.js").Queryable} db
 * @property {Pick<ReturnType<typeof import("../shared/sonar.js").createSonarClient>, "searchIssues" | "getRule">} sonar
 * @property {import("../control/safety.js").Rules} rules
 * @property {string} repoDir Checkout of the target repo.
 * @property {string} projectKey SonarQube project key.
 * @property {string|number} jobId
 * @property {number} [maxIssuesPerTask]
 * @property {string} [workerId]
 */

/**
 * Defines the Planner as a governed Omega agent process on a started harness.
 * Nothing runs until `start()` is called on the returned handle. The agent uses no AI model.
 * @param {import("@future-agi/omega-sdk").HarnessHandle} harness
 * @param {PlannerAgentOptions} options
 */
export function definePlannerAgent(harness, { jobId, ...planArgs }) {
  return harness.defineAgentProcess({
    name: "planner",
    duty: "Read open SonarQube issues, keep the safe ones, and write one queued task per file to the shared task list.",
    scopes: ["sonar:read", "db:tasks:write", "fs:target-repo:read"],
    main: async (ctx) => {
      const job = await getJob(planArgs.db, jobId);
      if (!job) throw new Error(`Job ${jobId} not found`);
      const result = await plan({ ...planArgs, job });
      ctx.log("planned job", { jobId, ...result.counts });
      return result;
    }
  });
}
