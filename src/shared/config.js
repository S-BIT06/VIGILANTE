// @ts-check

/**
 * @typedef {Object} Config
 * @property {string} databaseUrl
 * @property {string} workerId
 * @property {string} jobWindowTz
 * @property {number} heartbeatMs
 * @property {number} leaseSeconds
 * @property {number} tirionTimeoutSec
 * @property {number} maxAttempts
 * @property {number} maxClaims
 * @property {number} maxIssuesPerTask
 * @property {number} maxDiffLines
 * @property {number} idleSleepMs How long a worker waits when no task can be claimed.
 * @property {number} analysisPollMs How often the Verifier asks SonarQube whether the pushed commit was analysed.
 * @property {number} prIntervalMs Least time between two PRs of one worker.
 * @property {string|null} jobId The job a worker serves. Null for roles that serve none.
 * @property {string} harnessDir Folder of the Omega harness and of the worker's local saved state.
 * @property {Readonly<{ hostUrl: string, token: string, organization: string, targetProjectKey: string }>} sonar
 * @property {Readonly<{ token: string, targetRepo: string, botName: string, botEmail: string, owner: string }>} github Owner is the account that must own the fork; empty means the token's own account.
 * @property {Readonly<{ budgetUsd: number }>} model
 * @property {string} runsDir
 * @property {string} targetRepoDir Checkout of the target repo, used by the Planner to look for tests.
 * @property {ReadonlyArray<ModelChoice>} tirionModels Models Tirion may use, in order of preference. Empty means Tirion's own default.
 */

/**
 * @typedef {Object} ModelChoice
 * @property {string} profile Saved Tirion provider profile (--build-provider-profile).
 * @property {string} model Base model of that profile (--build-base-model).
 */

const VALID_ROLES = ["control", "worker"];

const REQUIRED = {
  control: [
    "DATABASE_URL",
    "SONAR_TOKEN",
    "SONAR_ORGANIZATION",
    "SONAR_PROJECT_KEY",
    "GITHUB_TOKEN",
    "GITHUB_REPO"
  ],
  worker: [
    "DATABASE_URL",
    "WORKER_ID",
    "SONAR_TOKEN",
    "SONAR_ORGANIZATION",
    "SONAR_PROJECT_KEY",
    "GITHUB_TOKEN",
    "GITHUB_REPO"
  ]
};

const POSITIVE_INTS = [
  ["heartbeatMs", "HEARTBEAT_MS"],
  ["leaseSeconds", "LEASE_SECONDS"],
  ["tirionTimeoutSec", "TIRION_TIMEOUT_SEC"],
  ["maxAttempts", "MAX_ATTEMPTS"],
  ["maxClaims", "MAX_CLAIMS"],
  ["maxIssuesPerTask", "MAX_ISSUES_PER_TASK"],
  ["maxDiffLines", "MAX_DIFF_LINES"],
  ["idleSleepMs", "IDLE_SLEEP_MS"],
  ["analysisPollMs", "ANALYSIS_POLL_MS"],
  ["prIntervalMs", "PR_INTERVAL_MS"],
  ["jobId", "JOB_ID"]
];

/**
 * Validates whether a value is a positive integer.
 * @param {any} val
 * @returns {boolean}
 */
function isPositiveInt(val) {
  if (typeof val !== "string" && typeof val !== "number") return false;
  const n = Number(val);
  return Number.isInteger(n) && n > 0;
}

/**
 * Validates whether a value is a positive number.
 * @param {any} val
 * @returns {boolean}
 */
function isPositiveNum(val) {
  if (typeof val !== "string" && typeof val !== "number") return false;
  const n = Number(val);
  return !Number.isNaN(n) && n > 0;
}

/**
 * Validates repository format "owner/name" (allowing dots).
 * @param {any} val
 * @returns {boolean}
 */
function isValidRepo(val) {
  if (typeof val !== "string") return false;
  return /^[a-zA-Z0-9_\-]+\/[a-zA-Z0-9_\-\.]+$/.test(val);
}

/**
 * Parses TIRION_MODELS: a comma-separated list of `<provider_profile>:<model>`.
 * @param {string|undefined} text
 * @returns {ModelChoice[]|null} Null when an entry is malformed.
 */
export function parseTirionModels(text) {
  if (!text || text.trim() === "") return [];
  /** @type {ModelChoice[]} */
  const models = [];
  for (const entry of text.split(",")) {
    const trimmed = entry.trim();
    const split = trimmed.indexOf(":");
    if (split <= 0 || split === trimmed.length - 1) return null;
    models.push({ profile: trimmed.slice(0, split).trim(), model: trimmed.slice(split + 1).trim() });
  }
  return models;
}

/**
 * Reads only the database URL, for tools (migrate) that need no Sonar or GitHub settings.
 * @param {NodeJS.ProcessEnv} [env=process.env]
 * @returns {string}
 */
export function loadDatabaseUrl(env = process.env) {
  if (!env.DATABASE_URL) {
    throw new Error("Missing required configuration: DATABASE_URL");
  }
  return env.DATABASE_URL;
}

/**
 * @param {NodeJS.ProcessEnv} [env=process.env]
 * @param {{ role?: string }} [options={}]
 * @returns {Readonly<Config>}
 */
export function loadConfig(env = process.env, options = {}) {
  const role = options.role || "control";
  if (!VALID_ROLES.includes(role)) {
    throw new Error(`Invalid role: ${role}`);
  }

  /** @type {Record<string, string | undefined>} */
  const raw = {
    databaseUrl: env.DATABASE_URL,
    workerId: role === "worker" ? env.WORKER_ID : (env.WORKER_ID || "control"),
    jobWindowTz: env.JOB_WINDOW_TZ || "Asia/Kolkata",
    heartbeatMs: env.HEARTBEAT_MS || "10000",
    leaseSeconds: env.LEASE_SECONDS || "45",
    tirionTimeoutSec: env.TIRION_TIMEOUT_SEC || "600",
    maxAttempts: env.MAX_ATTEMPTS || "2",
    maxClaims: env.MAX_CLAIMS || "3",
    maxIssuesPerTask: env.MAX_ISSUES_PER_TASK || "5",
    maxDiffLines: env.MAX_DIFF_LINES || "30",
    idleSleepMs: env.IDLE_SLEEP_MS || "30000",
    analysisPollMs: env.ANALYSIS_POLL_MS || "20000",
    prIntervalMs: env.PR_INTERVAL_MS || "60000",
    jobId: env.JOB_ID || "",
    harnessDir: env.OMEGA_HARNESS_DIR || `.omega/${role === "worker" ? env.WORKER_ID : "control"}`,
    sonarHostUrl: env.SONAR_HOST_URL || "https://sonarcloud.io",
    sonarToken: env.SONAR_TOKEN,
    sonarOrganization: env.SONAR_ORGANIZATION,
    sonarTargetProjectKey: env.SONAR_PROJECT_KEY,
    githubToken: env.GITHUB_TOKEN,
    githubTargetRepo: env.GITHUB_REPO,
    githubBotName: env.GITHUB_BOT_NAME || "sharik-layla-bot",
    githubBotEmail: env.GITHUB_BOT_EMAIL || "bot@sharik-layla.local",
    githubOwner: env.GITHUB_OWNER || "",
    budgetUsd: env.BUDGET_USD || "10.00",
    runsDir: env.RUNS_DIR || "runs",
    targetRepoDir: env.TARGET_REPO_DIR || ".worktrees/target"
  };

  /** @type {string[]} */
  const missing = [];
  /** @type {string[]} */
  const invalid = [];

  const requiredList = REQUIRED[/** @type {'control'|'worker'} */ (role)];
  for (const envName of requiredList) {
    if (!env[envName]) {
      missing.push(envName);
    }
  }

  for (const [prop, envName] of POSITIVE_INTS) {
    const val = env[envName];
    if (val !== undefined && !isPositiveInt(raw[prop])) {
      invalid.push(envName);
    }
  }

  if (env.BUDGET_USD !== undefined && !isPositiveNum(raw.budgetUsd)) {
    invalid.push("BUDGET_USD");
  }

  if (env.GITHUB_REPO !== undefined && !isValidRepo(raw.githubTargetRepo)) {
    invalid.push("GITHUB_REPO");
  }

  const tirionModels = parseTirionModels(env.TIRION_MODELS);
  if (tirionModels === null) {
    invalid.push("TIRION_MODELS");
  }

  if (missing.length > 0 || invalid.length > 0) {
    const parts = [];
    if (missing.length > 0) {
      parts.push(`Missing required configuration: ${missing.join(", ")}`);
    }
    if (invalid.length > 0) {
      parts.push(`Invalid configuration: ${invalid.join(", ")}`);
    }
    throw new Error(parts.join(". "));
  }

  const config = Object.freeze({
    databaseUrl: /** @type {string} */ (raw.databaseUrl),
    workerId: /** @type {string} */ (raw.workerId),
    jobWindowTz: /** @type {string} */ (raw.jobWindowTz),
    heartbeatMs: Number(raw.heartbeatMs),
    leaseSeconds: Number(raw.leaseSeconds),
    tirionTimeoutSec: Number(raw.tirionTimeoutSec),
    maxAttempts: Number(raw.maxAttempts),
    maxClaims: Number(raw.maxClaims),
    maxIssuesPerTask: Number(raw.maxIssuesPerTask),
    maxDiffLines: Number(raw.maxDiffLines),
    idleSleepMs: Number(raw.idleSleepMs),
    analysisPollMs: Number(raw.analysisPollMs),
    prIntervalMs: Number(raw.prIntervalMs),
    jobId: raw.jobId ? String(raw.jobId) : null,
    harnessDir: /** @type {string} */ (raw.harnessDir),
    sonar: Object.freeze({
      hostUrl: /** @type {string} */ (raw.sonarHostUrl),
      token: /** @type {string} */ (raw.sonarToken),
      organization: /** @type {string} */ (raw.sonarOrganization),
      targetProjectKey: /** @type {string} */ (raw.sonarTargetProjectKey)
    }),
    github: Object.freeze({
      token: /** @type {string} */ (raw.githubToken),
      targetRepo: /** @type {string} */ (raw.githubTargetRepo),
      botName: /** @type {string} */ (raw.githubBotName),
      botEmail: /** @type {string} */ (raw.githubBotEmail),
      owner: /** @type {string} */ (raw.githubOwner)
    }),
    model: Object.freeze({
      budgetUsd: Number(raw.budgetUsd)
    }),
    runsDir: /** @type {string} */ (raw.runsDir),
    targetRepoDir: /** @type {string} */ (raw.targetRepoDir),
    tirionModels: Object.freeze(tirionModels ?? [])
  });

  return config;
}
