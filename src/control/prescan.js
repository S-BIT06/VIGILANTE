// @ts-check
import path from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { defineHarness } from "@future-agi/omega-sdk";
import { definePrescanAgent } from "../agents/prescanAgent.js";
import { sandboxFor } from "../sandbox/workspaceOnlyProvider.js";
import { loadConfig } from "../shared/config.js";
import { WORKER_ONLINE_SEC, createJob, createPool, listWorkers } from "../shared/db.js";
import { BASE_BRANCH, createGithub } from "../shared/github.js";
import { createLogger } from "../shared/logger.js";
import { redact } from "../shared/redact.js";
import { createSonarClient, toBareRuleKey } from "../shared/sonar.js";
import { plan } from "./planner.js";
import { loadRules } from "./rules.js";
import { DEFAULT_WINDOW, nextWindow, parseWindow } from "./window.js";

/**
 * The Pre-scan (docs/ARCHITECTURE.md sections 3 and 4): checks everything a night needs, prints a
 * PASS/WARN/FAIL checklist, takes the developer's answers from flags (so it runs headless), and
 * creates the job in the 'submitted' state. It never starts the job and uses no AI.
 */

export const USAGE = `Usage: npm run submit -- <owner/repo> [options]

Checks the target fork, SonarQube, the Planner and the workers, prints a checklist, and creates
a job in the 'submitted' state when nothing failed. Start it with: npm run start -- <job>

  --exclude-file <path>   Never touch this file (repeatable)
  --exclude-rule <key>    Never fix this rule, for example S3504 (repeatable)
  --budget-usd <amount>   Stop the night at this cost (default: BUDGET_USD, else 10)
  --window HH:MM-HH:MM    The night window in IST (default ${DEFAULT_WINDOW}); stored as UTC
  --repo-dir <path>       Checkout of the target repo (default: TARGET_REPO_DIR)
  --help                  Show this text
`;

export const EXIT_OK = 0;
export const EXIT_FAILED = 1;
export const EXIT_USAGE = 2;

const SONAR_WORKFLOW_PATH = ".github/workflows/sonar.yml";
const REPO_FORMAT = /^[\w.-]+\/[\w.-]+$/;

/**
 * @typedef {"PASS"|"WARN"|"FAIL"} CheckStatus
 */

/**
 * @typedef {Object} CheckItem
 * @property {CheckStatus} status
 * @property {string} label
 * @property {string} [detail]
 */

/**
 * @typedef {Object} SubmitArgs
 * @property {string} repo
 * @property {string[]} excludedFiles
 * @property {string[]} excludedRules Bare rule keys.
 * @property {number|null} budgetUsd Null: use the configured budget.
 * @property {string} window
 * @property {string|undefined} repoDir
 */

/**
 * @param {CheckStatus} status
 * @param {string} label
 * @param {string} [detail]
 * @returns {CheckItem}
 */
function item(status, label, detail) {
  return detail ? { status, label, detail } : { status, label };
}

/**
 * @param {CheckItem[]} items
 * @returns {string} One line per item.
 */
export function formatChecklist(items) {
  return items
    .map(({ status, label, detail }) => `${status.padEnd(4)}  ${label}${detail ? `: ${detail}` : ""}`)
    .join("\n");
}

/**
 * @param {string[]} argv Arguments after the script name.
 * @returns {{ args: SubmitArgs, help: boolean }}
 * @throws {Error} With a message fit for the user when an argument is wrong.
 */
export function parseSubmitArgs(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      "exclude-file": { type: "string", multiple: true },
      "exclude-rule": { type: "string", multiple: true },
      "budget-usd": { type: "string" },
      window: { type: "string" },
      "repo-dir": { type: "string" },
      help: { type: "boolean", default: false }
    },
    allowPositionals: true
  });
  const args = {
    repo: positionals[0] ?? "",
    excludedFiles: [...new Set(values["exclude-file"] ?? [])],
    excludedRules: [...new Set((values["exclude-rule"] ?? []).map(toBareRuleKey))],
    budgetUsd: values["budget-usd"] === undefined ? null : Number(values["budget-usd"]),
    window: values.window ?? DEFAULT_WINDOW,
    repoDir: values["repo-dir"]
  };
  if (values.help) return { args, help: true };
  if (positionals.length !== 1 || !REPO_FORMAT.test(args.repo)) {
    throw new Error("expected exactly one repo argument in the form owner/name");
  }
  if (args.budgetUsd !== null && !(args.budgetUsd > 0)) {
    throw new Error(`--budget-usd must be a positive number, got "${values["budget-usd"]}"`);
  }
  parseWindow(args.window);
  return { args, help: false };
}

/**
 * @typedef {Object} PrescanDeps
 * @property {import("../shared/config.js").Config} config
 * @property {import("../shared/db.js").Queryable} db
 * @property {ReturnType<typeof createSonarClient>} sonar
 * @property {Pick<ReturnType<typeof createGithub>, "assertOurFork" | "getRepoJson">} github
 * @property {import("./safety.js").Rules} rules
 * @property {string} repoDir Checkout of the target repo, for the Planner dry run.
 * @property {() => Date} [now]
 */

/**
 * @param {unknown} error
 * @returns {boolean}
 */
function isNotFound(error) {
  return /404|not found/i.test(error instanceof Error ? error.message : String(error));
}

/**
 * @param {unknown} error
 * @returns {string}
 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * @param {Pick<PrescanDeps, "github">["github"]} github
 * @param {string} repo
 * @returns {Promise<CheckItem>}
 */
async function checkFork(github, repo) {
  try {
    await github.assertOurFork(repo);
    return item("PASS", "Target is a fork owned by us", repo);
  } catch (error) {
    return item("FAIL", "Target is a fork owned by us", messageOf(error));
  }
}

/**
 * @param {Pick<PrescanDeps, "github">["github"]} github
 * @param {string} repo
 * @returns {Promise<CheckItem>}
 */
async function checkPush(github, repo) {
  try {
    const info = await github.getRepoJson(repo);
    return info.permissions?.push === true
      ? item("PASS", "Token can push to the fork")
      : item("FAIL", "Token can push to the fork", "the token has no push permission (needs Contents and Pull requests write)");
  } catch (error) {
    return item("FAIL", "Token can push to the fork", messageOf(error));
  }
}

/**
 * @param {Pick<PrescanDeps, "github">["github"]} github
 * @param {string} repo
 * @returns {Promise<CheckItem>}
 */
async function checkActions(github, repo) {
  try {
    const info = await github.getRepoJson(repo, "/actions/permissions");
    return info.enabled === true
      ? item("PASS", "GitHub Actions is enabled on the fork")
      : item("FAIL", "GitHub Actions is enabled on the fork", "Actions is off: forks start with it disabled (Actions tab, enable workflows)");
  } catch (error) {
    // Reading the Actions settings needs the Administration permission, which the night does not
    // otherwise need. A token without it can still show that workflows run.
    if (!/\b403\b|not accessible/i.test(messageOf(error))) return item("FAIL", "GitHub Actions is enabled on the fork", messageOf(error));
    try {
      const runs = await github.getRepoJson(repo, "/actions/runs?per_page=1");
      if (Number(runs.total_count) > 0) return item("PASS", "GitHub Actions is enabled on the fork", "workflows have run (the token cannot read the Actions settings, which is fine)");
    } catch {
      // Without the Actions permission either: say so, and do not block the night on it.
    }
    return item("WARN", "GitHub Actions is enabled on the fork", "the token cannot read the Actions settings (that needs Administration: read); make sure Actions is enabled on the fork");
  }
}

/**
 * @param {Pick<PrescanDeps, "github">["github"]} github
 * @param {string} repo
 * @returns {Promise<CheckItem>}
 */
async function checkWorkflow(github, repo) {
  const label = `${SONAR_WORKFLOW_PATH} exists on ${BASE_BRANCH}`;
  try {
    await github.getRepoJson(repo, `/contents/${SONAR_WORKFLOW_PATH}?ref=${BASE_BRANCH}`);
    return item("PASS", label);
  } catch (error) {
    if (isNotFound(error)) return item("WARN", label, "missing; copy it from deploy/target-ci/ (see deploy/target-ci/README.md)");
    return item("FAIL", label, messageOf(error));
  }
}

/**
 * @param {PrescanDeps} deps
 * @param {string} repo
 * @returns {Promise<CheckItem[]>}
 */
async function checkGithub({ github, config }, repo) {
  /** @type {CheckItem[]} */
  const items = [];
  if (repo !== config.github.targetRepo) {
    items.push(item("FAIL", "Repo matches GITHUB_REPO", `workers use ${config.github.targetRepo}, not ${repo}`));
  }
  items.push(await checkFork(github, repo), await checkPush(github, repo), await checkActions(github, repo), await checkWorkflow(github, repo));
  return items;
}

/**
 * @param {ReturnType<typeof createSonarClient>} sonar
 * @param {string} projectKey
 * @returns {Promise<CheckItem>}
 */
async function checkAnalysis(sonar, projectKey) {
  const label = `SonarQube has an analysis of ${BASE_BRANCH}`;
  const analyses = await sonar.projectAnalyses({ projectKey, branch: BASE_BRANCH });
  return analyses.length > 0
    ? item("PASS", label, `${analyses.length} analyses`)
    : item("FAIL", label, `none yet; run the Sonar workflow on ${BASE_BRANCH} first`);
}

/**
 * SonarQube has no read-only API for this setting, so it is always a reminder.
 * @returns {CheckItem}
 */
function automaticAnalysisReminder() {
  return item(
    "WARN",
    "Automatic Analysis",
    "cannot be read through the API — confirm it is OFF in SonarQube Cloud (Administration > Analysis Method), or CI analyses will be rejected"
  );
}

/**
 * @param {ReturnType<typeof createSonarClient>} sonar
 * @param {string} projectKey
 * @returns {Promise<CheckItem[]>}
 */
async function checkSonar(sonar, projectKey) {
  const label = "SonarQube token is valid";
  try {
    if (!(await sonar.validateToken())) return [item("FAIL", label, "SonarQube rejected the token")];
    if (!(await sonar.projectExists(projectKey))) {
      return [item("PASS", label), item("FAIL", "SonarQube project exists", `${projectKey} not found for this token`)];
    }
    return [
      item("PASS", label),
      item("PASS", "SonarQube project exists", projectKey),
      await checkAnalysis(sonar, projectKey),
      automaticAnalysisReminder()
    ];
  } catch (error) {
    return [item("FAIL", "SonarQube is reachable", messageOf(error))];
  }
}

/**
 * Runs the Planner without writing anything.
 * @param {PrescanDeps} deps
 * @param {Record<string, unknown>} answers
 * @returns {Promise<CheckItem>}
 */
async function checkPlanner({ db, sonar, rules, repoDir, config }, answers) {
  const label = "Planner dry run";
  try {
    const { counts } = await plan({
      db,
      sonar,
      rules,
      repoDir,
      projectKey: config.sonar.targetProjectKey,
      maxIssuesPerTask: config.maxIssuesPerTask,
      job: { id: "", status: "submitted", answers },
      dryRun: true
    });
    const detail = `would create ${counts.tasks} tasks from ${counts.safe} safe issues (${counts.found} found), ${counts.deferred} deferred`;
    return counts.tasks > 0 ? item("PASS", label, detail) : item("WARN", label, `${detail}; the night would have nothing to do`);
  } catch (error) {
    return item("FAIL", label, messageOf(error));
  }
}

/**
 * @param {import("../shared/db.js").WorkerRow} worker
 * @returns {CheckItem}
 */
function workerItem(worker) {
  const label = `Worker ${worker.id} is online`;
  const seen = `seen ${Math.round(worker.age_sec)} s ago`;
  if (!worker.tirion_ok) return item("FAIL", label, `${seen}, but Tirion is not ready on ${worker.host}`);
  if (!worker.vortex_ok) return item("WARN", label, `${seen}, Tirion ok, but Vortex is not set up (run: tirion vortex setup)`);
  return item("PASS", label, `${seen}, Tirion and Vortex ok`);
}

/**
 * @param {import("../shared/db.js").Queryable} db
 * @returns {Promise<CheckItem[]>}
 */
async function checkWorkers(db) {
  try {
    const online = (await listWorkers(db)).filter((worker) => worker.age_sec < WORKER_ONLINE_SEC);
    if (online.length === 0) return [item("FAIL", "Workers online", `none seen in the last ${WORKER_ONLINE_SEC} s; start one with npm run worker`)];
    const items = online.map(workerItem);
    if (online.length === 1) items.push(item("WARN", "Two workers share the work", "only one is online, so a machine failure has no takeover"));
    return items;
  } catch (error) {
    return [item("FAIL", "Workers online", messageOf(error))];
  }
}

/**
 * @param {SubmitArgs} args
 * @param {number} budgetUsd
 * @param {{ start: Date, end: Date }} window
 * @returns {CheckItem}
 */
function answersItem(args, budgetUsd, window) {
  const detail = [
    `${args.excludedFiles.length} excluded files`,
    `${args.excludedRules.length} excluded rules`,
    `budget $${budgetUsd}`,
    `window ${args.window} IST (${window.start.toISOString()} to ${window.end.toISOString()})`
  ].join(", ");
  return item("PASS", "Answers recorded", detail);
}

/**
 * @typedef {Object} PrescanResult
 * @property {CheckItem[]} items
 * @property {import("../shared/db.js").JobRow|null} job Null when a check failed.
 */

/**
 * Runs every check, and creates the job when none failed.
 * @param {PrescanDeps} deps
 * @param {SubmitArgs} args
 * @returns {Promise<PrescanResult>}
 */
export async function runPrescan(deps, args) {
  const now = deps.now?.() ?? new Date();
  const budgetUsd = args.budgetUsd ?? deps.config.model.budgetUsd;
  const window = nextWindow(parseWindow(args.window), now);
  // The Planner reads exactly these two keys (planner.js exclusionsFrom).
  const answers = { excludedFiles: args.excludedFiles, excludedRules: args.excludedRules, windowIst: args.window };

  const items = [
    ...(await checkGithub(deps, args.repo)),
    ...(await checkSonar(deps.sonar, deps.config.sonar.targetProjectKey)),
    await checkPlanner(deps, answers),
    ...(await checkWorkers(deps.db)),
    answersItem(args, budgetUsd, window)
  ];
  if (items.some(({ status }) => status === "FAIL")) return { items, job: null };

  const job = await createJob(deps.db, {
    repo: args.repo,
    windowStart: window.start,
    windowEnd: window.end,
    budgetUsd,
    answers
  });
  return { items, job };
}

/**
 * @typedef {Object} CliOptions
 * @property {NodeJS.ProcessEnv} [env]
 * @property {Pick<NodeJS.WritableStream, "write">} [stdout]
 * @property {Pick<NodeJS.WritableStream, "write">} [stderr]
 * @property {typeof fetch} [fetch] Replaces the real network, for tests.
 * @property {NodeJS.ProcessEnv} [ghEnv] Environment of the gh program, for tests.
 * @property {string} [harnessDir] Where Omega keeps its local state.
 * @property {() => Date} [now]
 */

/**
 * @param {import("../shared/config.js").Config} config
 * @param {SubmitArgs} args
 * @param {CliOptions} options
 * @param {import("../shared/logger.js").LoggerInstance} logger
 * @returns {Promise<PrescanResult>}
 */
async function runAsAgent(config, args, { fetch, ghEnv, harnessDir = ".omega/prescan", now }, logger) {
  const rules = await loadRules();
  const sonar = createSonarClient({ ...config.sonar, fetch });
  const github = createGithub({ token: config.github.token, owner: config.github.owner, env: ghEnv });
  const pool = createPool(config.databaseUrl);
  try {
    const rootDir = path.resolve(harnessDir);
    const harness = await defineHarness({ name: "sharik-layla-prescan", rootDir, sandbox: sandboxFor(rootDir) }).start();
    try {
      const deps = { config, db: pool, sonar, github, rules, repoDir: path.resolve(args.repoDir ?? config.targetRepoDir), now };
      const result = await definePrescanAgent(harness, { run: () => runPrescan(deps, args), logger }).start();
      if (result.error || result.record.status !== "stopped") {
        throw result.error ?? new Error(`Pre-scan agent ended as ${result.record.status}`);
      }
      return result.value;
    } finally {
      await harness.stop();
    }
  } finally {
    await pool.end();
  }
}

/**
 * `npm run submit -- <owner/repo>`.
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
    stderr.write(`submit: ${messageOf(error)}\n`);
    return EXIT_FAILED;
  }

  /** @type {ReturnType<typeof parseSubmitArgs>} */
  let parsed;
  try {
    parsed = parseSubmitArgs(argv);
  } catch (error) {
    stderr.write(`submit: ${messageOf(error)}\n\n${USAGE}`);
    return EXIT_USAGE;
  }
  if (parsed.help) {
    stdout.write(USAGE);
    return EXIT_OK;
  }

  const secrets = [config.sonar.token, config.github.token, config.databaseUrl];
  const logger = createLogger({ component: "prescan", workerId: config.workerId, stream: /** @type {any} */ (stderr), secrets });
  try {
    const { items, job } = await runAsAgent(config, parsed.args, options, logger);
    stdout.write(`${redact(formatChecklist(items), secrets)}\n`);
    if (!job) {
      stdout.write("No job created: fix the FAIL lines and run submit again.\n");
      return EXIT_FAILED;
    }
    stdout.write(`Job ${job.id} submitted for ${job.repo}. Start it with: npm run start -- ${job.id}\n`);
    return EXIT_OK;
  } catch (error) {
    stderr.write(`submit: ${redact(messageOf(error), secrets)}\n`);
    return EXIT_FAILED;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
