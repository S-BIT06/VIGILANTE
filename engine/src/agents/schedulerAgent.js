// @ts-check

/**
 * @typedef {Object} SchedulerAgentOptions
 * @property {(signal: AbortSignal) => Promise<string>} run Runs the scheduler loop until the signal
 *   aborts (control/scheduler.js runSchedulerLoop, with its dependencies bound). Returns why it ended.
 * @property {AbortSignal} stopSignal Aborted by SIGTERM or SIGINT.
 */

/**
 * Defines the control process as a governed Omega agent process on a started harness, the same way
 * the worker is defined. Nothing runs until `start()` is called on the returned handle. The agent
 * uses no AI model.
 * @param {import("@future-agi/omega-sdk").HarnessHandle} harness
 * @param {SchedulerAgentOptions} options
 */
export function defineSchedulerAgent(harness, { run, stopSignal }) {
  return harness.defineAgentProcess({
    name: "control",
    duty: "Watch every running job: run the Planner at the start and hourly inside the window, stop the job at the window end or when the budget is spent, and write the morning report once for every job that has ended.",
    scopes: ["sonar:read", "db:jobs:write", "db:tasks:write", "db:events:write", "fs:target-repo:read"],
    main: async (ctx) => {
      const stop = new AbortController();
      const abort = () => stop.abort();
      stopSignal.addEventListener("abort", abort, { once: true });
      ctx.signal.addEventListener("abort", abort, { once: true });
      if (stopSignal.aborted || ctx.signal.aborted) abort();
      try {
        return await run(stop.signal);
      } finally {
        stopSignal.removeEventListener("abort", abort);
      }
    }
  });
}
