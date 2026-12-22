// @ts-check
import path from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { defineHarness } from "@future-agi/omega-sdk";
import { definePlannerAgent } from "../agents/plannerAgent.js";
import { sandboxFor } from "../sandbox/workspaceOnlyProvider.js";
import { loadConfig } from "../shared/config.js";
import { createPool, getJob } from "../shared/db.js";
import { redact } from "../shared/redact.js";
import { createSonarClient } from "../shared/sonar.js";
import { loadRules } from "./rules.js";

export const USAGE = `Usage: npm run plan -- --job <id> [--repo-dir <path>]

Reads open SonarQube issues, keeps the safe ones and writes one task per file for the job.
Running it again adds nothing new.

  --job <id>         Job to plan (required)
  --repo-dir <path>  Checkout of the target repo (default: TARGET_REPO_DIR)
  --help             Show this text
`;

export const EXIT_OK = 0;
export const EXIT_FAILED = 1;
export const EXIT_USAGE = 2;

/**
 * @param {import("./planner.js").PlanCounts} counts
 * @returns {string}
 */
export function formatCounts(counts) {
  const unsafe = Object.entries(counts.unsafeByReason)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([reason, count]) => `${reason}=${count}`)
    .join(", ");
  const appended = counts.appended > 0 ? `, appended ${counts.appended}` : "";
  return [
    `found ${counts.found}, safe ${counts.safe}, tasks ${counts.tasks}, deferred ${counts.deferred}, already planned ${counts.alreadyPlanned}${appended}`,
    `unsafe by reason: ${unsafe || "none"}`
  ].join("\n");
}

/**
 * @param {string[]} argv
 * @returns {{ jobId?: string, repoDir?: string, help: boolean }}
 */
function parseCliArgs(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      job: { type: "string" },
      "repo-dir": { type: "string" },
      help: { type: "boolean", default: false }
    },
    allowPositionals: false
  });
  return { jobId: values.job, repoDir: values["repo-dir"], help: values.help ?? false };
}

/**
 * @typedef {Object} CliOptions
 * @property {NodeJS.ProcessEnv} [env]
 * @property {Pick<NodeJS.WritableStream, "write">} [stdout]
 * @property {Pick<NodeJS.WritableStream, "write">} [stderr]
 * @property {typeof fetch} [fetch] Replaces the real network, for tests.
 * @property {string} [harnessDir] Where Omega keeps its local state.
 */

/**
 * Runs the planner once for one job and prints the counts.
 * @param {string[]} argv Arguments after the script name.
 * @param {CliOptions} [options]
 * @returns {Promise<number>} The process exit code.
 */
export async function main(argv, options = {}) {
  const { env = process.env, stdout = process.stdout, stderr = process.stderr } = options;

  // Config first: a missing variable fails the same way whatever the arguments are.
  /** @type {import("../shared/config.js").Config} */
  let config;
  try {
    config = loadConfig(env, { role: "control" });
  } catch (error) {
    stderr.write(`plan: ${error instanceof Error ? error.message : String(error)}\n`);
    return EXIT_FAILED;
  }

  /** @type {ReturnType<typeof parseCliArgs>} */
  let args;
  try {
    args = parseCliArgs(argv);
  } catch (error) {
    stderr.write(`plan: ${error instanceof Error ? error.message : String(error)}\n\n${USAGE}`);
    return EXIT_USAGE;
  }
  if (args.help) {
    stdout.write(USAGE);
    return EXIT_OK;
  }
  if (!args.jobId || !/^[1-9]\d*$/.test(args.jobId)) {
    stderr.write(`plan: --job must be a positive integer\n\n${USAGE}`);
    return EXIT_USAGE;
  }

  const secrets = [config.sonar.token, config.github.token, config.databaseUrl];
  try {
    const counts = await runPlanner(config, { ...options, jobId: args.jobId, repoDir: args.repoDir });
    stdout.write(`plan job ${args.jobId}: ${formatCounts(counts)}\n`);
    return EXIT_OK;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    stderr.write(`plan: ${redact(message, secrets)}\n`);
    return EXIT_FAILED;
  }
}

/**
 * Builds the dependencies and runs the planner as an Omega agent process, once.
 * @param {import("../shared/config.js").Config} config
 * @param {CliOptions & { jobId: string, repoDir?: string }} options
 * @returns {Promise<import("./planner.js").PlanCounts>}
 */
async function runPlanner(config, { jobId, repoDir, fetch, harnessDir = ".omega/planner" }) {
  const rules = await loadRules();
  const sonar = createSonarClient({ ...config.sonar, fetch });
  const pool = createPool(config.databaseUrl);
  try {
    if (!(await getJob(pool, jobId))) throw new Error(`Job ${jobId} not found`);
    const rootDir = path.resolve(harnessDir);
    const harness = await defineHarness({ name: "sharik-layla-planner", rootDir, sandbox: sandboxFor(rootDir) }).start();
    try {
      const result = await definePlannerAgent(harness, {
        db: pool,
        sonar,
        rules,
        jobId,
        repoDir: path.resolve(repoDir ?? config.targetRepoDir),
        projectKey: config.sonar.targetProjectKey,
        maxIssuesPerTask: config.maxIssuesPerTask,
        workerId: config.workerId
      }).start();
      if (result.error || result.record.status !== "stopped") {
        throw result.error ?? new Error(`Planner agent ended as ${result.record.status}`);
      }
      return result.value.counts;
    } finally {
      await harness.stop();
    }
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
