// @ts-check

/**
 * @typedef {Object} Config
 * @property {string} databaseUrl
 * @property {string} workerId
 * @property {string} jobWindowTz
 * @property {number} heartbeatMs
 * @property {number} leaseSeconds
 * @property {number} tirionTimeoutSec
 * @property {number} tirionMaxRequests Most model requests one Tirion turn may make (--max-model-requests).
 * @property {string} tirionReasoningEffort low, medium or high (--reasoning-effort).
 * @property {number} maxAttempts
 * @property {number} maxClaims
 * @property {number} maxIssuesPerTask
 * @property {number} maxDiffLines
 * @property {number} idleSleepMs How long a worker waits when no task can be claimed.
 * @property {number} analysisPollMs How often the Verifier asks SonarQube whether the pushed commit was analysed.
 * @property {number} prIntervalMs Least time between two PRs of one worker.
 * @property {number} outageSeconds A gap between two passes of the control process longer than this many seconds is recorded as an outage.
 * @property {string|null} jobId The job a worker serves. Null for roles that serve none.
 * @property {string} harnessDir Folder of the Omega harness and of the worker's local saved state.
 * @property {Readonly<{ hostUrl: string, token: string, organization: string, targetProjectKey: string }>} sonar
 * @property {Readonly<{ token: string, targetRepo: string, botName: string, botEmail: string, owner: string }>} github Owner is the account that must own the fork; empty means the token's own account.
 * @property {Readonly<{ budgetUsd: number }>} model
 * @property {string} runsDir
 * @property {string} targetRepoDir Checkout of the target repo, used by the Planner to look for tests.
 * @property {string|null} standbyFor Worker this one stands by for (STANDBY_FOR): it claims nothing while that worker's heartbeat is fresh. Null: always active.
 * @property {number} standbyAfterSec How long the primary may be silent before a standby worker starts claiming.
 * @property {ReadonlyArray<ModelChoice>} tirionModels Models Tirion may use, in order of preference. Empty means Tirion's own default.
 */

/**
 * @typedef {Object} ModelChoice
 * @property {string} profile Saved Tirion provider profile (--build-provider-profile).
 * @property {string} model Base model of that profile (--build-base-model).
 */

const VALID_ROLES = ["control", "worker"];

export const TIRION_MAX_REQUESTS_MIN = 1;
export const TIRION_MAX_REQUESTS_MAX = 100;
export const TIRION_REASONING_EFFORTS = Object.freeze(["low", "medium", "high"]);

export const OUTAGE_SECONDS_DEFAULT = 120;
export const OUTAGE_SECONDS_MIN = 60;
export const OUTAGE_SECONDS_MAX = 86_400;

/** Most attempts per task the database allows. */
const MAX_ATTEMPTS_LIMIT = 2;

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

  /**
   * An optional setting that is unset, empty or only blanks counts as not set.
   * @param {string} name
   * @returns {string | undefined}
   */
  const optional = (name) => {
    const value = env[name];
    return typeof value === "string" && value.trim() !== "" ? value : undefined;
  };

  /** @type {Record<string, string | undefined>} */
  const raw = {
    databaseUrl: env.DATABASE_URL,
    workerId: role === "worker" ? env.WORKER_ID : (env.WORKER_ID || "control"),
    jobWindowTz: optional("JOB_WINDOW_TZ") || "Asia/Kolkata",
    heartbeatMs: optional("HEARTBEAT_MS") || "10000",
    leaseSeconds: optional("LEASE_SECONDS") || "45",
    tirionTimeoutSec: optional("TIRION_TIMEOUT_SEC") || "600",
    tirionMaxRequests: optional("TIRION_MAX_REQUESTS") || "12",
    tirionReasoningEffort: optional("TIRION_REASONING_EFFORT") || "low",
    maxAttempts: optional("MAX_ATTEMPTS") || "2",
    maxClaims: optional("MAX_CLAIMS") || "3",
    maxIssuesPerTask: optional("MAX_ISSUES_PER_TASK") || "5",
    maxDiffLines: optional("MAX_DIFF_LINES") || "30",
    idleSleepMs: optional("IDLE_SLEEP_MS") || "30000",
    analysisPollMs: optional("ANALYSIS_POLL_MS") || "20000",
    prIntervalMs: optional("PR_INTERVAL_MS") || "60000",
    outageSeconds: optional("OUTAGE_SECONDS") || String(OUTAGE_SECONDS_DEFAULT),
    jobId: optional("JOB_ID") || "",
    harnessDir: optional("OMEGA_HARNESS_DIR") || `.omega/${role === "worker" ? env.WORKER_ID : "control"}`,
    sonarHostUrl: optional("SONAR_HOST_URL") || "https://sonarcloud.io",
    sonarToken: env.SONAR_TOKEN,
    sonarOrganization: env.SONAR_ORGANIZATION,
    sonarTargetProjectKey: env.SONAR_PROJECT_KEY,
    githubToken: env.GITHUB_TOKEN,
    githubTargetRepo: env.GITHUB_REPO,
    githubBotName: optional("GITHUB_BOT_NAME") || "sharik-layla-bot",
    githubBotEmail: optional("GITHUB_BOT_EMAIL") || "bot@sharik-layla.local",
    githubOwner: optional("GITHUB_OWNER") || "",
    budgetUsd: optional("BUDGET_USD") || "10.00",
    runsDir: optional("RUNS_DIR") || "runs",
    targetRepoDir: optional("TARGET_REPO_DIR") || ".worktrees/target",
    standbyFor: optional("STANDBY_FOR"),
    standbyAfterSec: optional("STANDBY_AFTER_SEC") || "60"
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
    if (optional(envName) !== undefined && !isPositiveInt(raw[prop])) {
      invalid.push(envName);
    }
  }

  const maxRequests = Number(raw.tirionMaxRequests);
  if (optional("TIRION_MAX_REQUESTS") !== undefined
    && !(isPositiveInt(raw.tirionMaxRequests) && maxRequests >= TIRION_MAX_REQUESTS_MIN && maxRequests <= TIRION_MAX_REQUESTS_MAX)) {
    invalid.push("TIRION_MAX_REQUESTS");
  }
  const outageSeconds = Number(raw.outageSeconds);
  if (optional("OUTAGE_SECONDS") !== undefined
    && !(isPositiveInt(raw.outageSeconds) && outageSeconds >= OUTAGE_SECONDS_MIN && outageSeconds <= OUTAGE_SECONDS_MAX)) {
    invalid.push("OUTAGE_SECONDS");
  }
  if (!TIRION_REASONING_EFFORTS.includes(/** @type {string} */ (raw.tirionReasoningEffort))) {
    invalid.push("TIRION_REASONING_EFFORT");
  }

  // The lease must outlive the time between two heartbeats, or it expires between beats.
  if (!invalid.includes("HEARTBEAT_MS") && !invalid.includes("LEASE_SECONDS")
    && Number(raw.heartbeatMs) >= Number(raw.leaseSeconds) * 1000) {
    invalid.push("HEARTBEAT_MS");
  }

  // The database allows at most 2 attempts per task.
  if (!invalid.includes("MAX_ATTEMPTS") && Number(raw.maxAttempts) > MAX_ATTEMPTS_LIMIT) {
    invalid.push("MAX_ATTEMPTS");
  }

  if (optional("BUDGET_USD") !== undefined && !isPositiveNum(raw.budgetUsd)) {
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
    tirionMaxRequests: maxRequests,
    tirionReasoningEffort: /** @type {string} */ (raw.tirionReasoningEffort),
    maxAttempts: Number(raw.maxAttempts),
    maxClaims: Number(raw.maxClaims),
    maxIssuesPerTask: Number(raw.maxIssuesPerTask),
    maxDiffLines: Number(raw.maxDiffLines),
    idleSleepMs: Number(raw.idleSleepMs),
    analysisPollMs: Number(raw.analysisPollMs),
    prIntervalMs: Number(raw.prIntervalMs),
    outageSeconds,
    jobId: raw.jobId ? String(raw.jobId) : null,
    standbyFor: raw.standbyFor && raw.standbyFor.trim() !== raw.workerId ? raw.standbyFor.trim() : null,
    standbyAfterSec: Number(raw.standbyAfterSec) > 0 ? Number(raw.standbyAfterSec) : 60,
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
