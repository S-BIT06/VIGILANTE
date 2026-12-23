// @ts-check
import path from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { defineHarness } from "@future-agi/omega-sdk";
import { runReporterAgent } from "../agents/reporterAgent.js";
import { sandboxFor } from "../sandbox/workspaceOnlyProvider.js";
import { loadConfig } from "../shared/config.js";
import { createPool } from "../shared/db.js";
import { createGithub } from "../shared/github.js";
import { redact } from "../shared/redact.js";
import { createTirionSummarizer } from "./reportSummary.js";

export const USAGE = `Usage: npm run report -- <job> [--no-model]

Writes runs/<job start date IST>-job<id>/report.md, timeline.md and events.jsonl from the
database. Running it again rewrites the same files.

  <job>        Job id (a positive integer); --job <id> works too
  --no-model   Skip the optional model summary even when TIRION_MODELS is set
  --help       Show this text
`;

export const EXIT_OK = 0;
export const EXIT_FAILED = 1;
export const EXIT_USAGE = 2;

/**
 * @param {string[]} argv
 * @returns {{ jobId?: string, noModel: boolean, help: boolean }}
 */
function parseCliArgs(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      job: { type: "string" },
      "no-model": { type: "boolean", default: false },
      help: { type: "boolean", default: false }
    },
    allowPositionals: true
  });
  return { jobId: values.job ?? positionals[0], noModel: values["no-model"] ?? false, help: values.help ?? false };
}

/**
 * @typedef {Object} CliOptions
 * @property {NodeJS.ProcessEnv} [env]
 * @property {Pick<NodeJS.WritableStream, "write">} [stdout]
 * @property {Pick<NodeJS.WritableStream, "write">} [stderr]
 * @property {string} [harnessDir] Where Omega keeps its local state.
 * @property {(facts: string) => Promise<string|null>} [summarize] Replaces the Tirion summary, for tests.
 */

/**
 * @param {unknown} error
 * @returns {string}
 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Writes the report of one job as an Omega agent process.
 * @param {import("../shared/config.js").Config} config
 * @param {{ jobId: string, noModel: boolean, env: NodeJS.ProcessEnv, harnessDir: string, summarize?: CliOptions["summarize"] }} args
 * @returns {Promise<{ dir: string, files: string[] }>}
 */
async function runReport(config, { jobId, noModel, env, harnessDir, summarize }) {
  const pool = createPool(config.databaseUrl);
  const github = createGithub({ token: config.github.token, env });
  try {
    const rootDir = path.resolve(harnessDir);
    const harness = await defineHarness({ name: "sharik-layla-reporter", rootDir, sandbox: sandboxFor(rootDir) }).start();
    try {
      return await runReporterAgent(harness, {
        db: pool,
        jobId,
        runsDir: path.resolve(config.runsDir),
        summarize: noModel ? undefined : (summarize ?? createTirionSummarizer({ models: config.tirionModels, env })),
        fetchDiff: (prUrl) => github.getPrDiff(config.github.targetRepo, prUrl),
        secrets: [config.sonar.token, config.github.token, config.databaseUrl]
      });
    } finally {
      await harness.stop();
    }
  } finally {
    await pool.end();
  }
}

/**
 * @param {string[]} argv Arguments after the script name.
 * @param {CliOptions} [options]
 * @returns {Promise<number>} The process exit code.
 */
export async function main(argv, options = {}) {
  const { env = process.env, stdout = process.stdout, stderr = process.stderr, harnessDir = ".omega/reporter" } = options;

  /** @type {import("../shared/config.js").Config} */
  let config;
  try {
    config = loadConfig(env, { role: "control" });
  } catch (error) {
    stderr.write(`report: ${messageOf(error)}\n`);
    return EXIT_FAILED;
  }

  /** @type {ReturnType<typeof parseCliArgs>} */
  let args;
  try {
    args = parseCliArgs(argv);
  } catch (error) {
    stderr.write(`report: ${messageOf(error)}\n\n${USAGE}`);
    return EXIT_USAGE;
  }
  if (args.help) {
    stdout.write(USAGE);
    return EXIT_OK;
  }
  if (!args.jobId || !/^[1-9]\d*$/.test(args.jobId)) {
    stderr.write(`report: the job must be a positive integer\n\n${USAGE}`);
    return EXIT_USAGE;
  }

  try {
    const { dir, files } = await runReport(config, { jobId: args.jobId, noModel: args.noModel, env, harnessDir, summarize: options.summarize });
    stdout.write(`report job ${args.jobId}: wrote ${files.length} files to ${dir}\n`);
    return EXIT_OK;
  } catch (error) {
    stderr.write(`report: ${redact(messageOf(error), [config.sonar.token, config.github.token, config.databaseUrl])}\n`);
    return EXIT_FAILED;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
