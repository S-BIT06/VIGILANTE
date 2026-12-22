// @ts-check
import { execFile, spawn } from "node:child_process";
import { accessSync, constants } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { redact } from "../shared/redact.js";

const execFileAsync = promisify(execFile);

/**
 * Runs `tirion --prompt` headless and turns its JSONL stream into one result
 * (docs/ARCHITECTURE.md section 7). The stream shapes below come from the recorded runs in
 * test/fixtures/tirion-*.jsonl, not from guesses.
 */

/**
 * @typedef {"ok" | "skip" | "quota" | "limit" | "error"} RunKind
 * "limit": Tirion stopped at --max-model-requests. It is an ordinary failed fix, never quota.
 */

/**
 * @typedef {Object} TirionResult
 * @property {number|null} exitCode Null when the process was ended by a signal or never started.
 * @property {boolean} timedOut
 * @property {string} finalText The model's last reply.
 * @property {{ input: number, output: number }} tokens
 * @property {number} costUsd
 * @property {RunKind} kind
 * @property {string} errorText Masked reason for a failed run, empty otherwise.
 * @property {number} badLines Stdout lines that were not JSON.
 * @property {string|null} outcome The run_outcome status from the stream, for example "completed".
 */

/**
 * @typedef {Object} RunOptions
 * @property {string} promptPath
 * @property {string} cwd
 * @property {number} timeoutSec
 * @property {string[]} [accessArgs] Extra arguments, for example ["--access", "workspace"].
 * @property {NodeJS.ProcessEnv} [env]
 * @property {string} [command] Program to run. Defaults to "tirion" from PATH.
 * @property {number} [killGraceMs] Wait between SIGTERM and SIGKILL. Defaults to 30 s.
 */

export const KILL_GRACE_MS = 30_000;
/** Exit code the Tirion CLI documents for a provider that stayed unreachable after retries. */
export const EXIT_CONNECTION_LOST = 75;
const SKIP_PREFIX = "SKIP:";
const STDERR_KEEP_CHARS = 8000;
const ERROR_TEXT_MAX_CHARS = 2000;
/** Text Google and Tirion use for an exhausted quota (see test/fixtures/tirion-quota.*). */
const QUOTA_TEXT = /RESOURCE_EXHAUSTED|exceeded your current quota|quota exceeded|too many requests|rate.?limit|\b429\b/i;
/** Text of a run that stopped at its own --max-model-requests limit. */
const REQUEST_LIMIT_TEXT = /model[ _-]requests?[ _-]limit|request[ _-]limit|max(?:imum)?[ _-]model[ _-]requests?/i;
const PROVIDER_QUOTA_TEXT = /RESOURCE_EXHAUSTED|\b429\b/;

/**
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeRequestLimit(text) {
  return REQUEST_LIMIT_TEXT.test(text) && !PROVIDER_QUOTA_TEXT.test(text);
}

/**
 * The arguments of a lean run, added after the access arguments (docs/tirion-help/cli.txt).
 * @param {{ maxRequests: number, reasoningEffort: string }} settings
 * @returns {string[]}
 */
export function leanArgs({ maxRequests, reasoningEffort }) {
  return ["--no-subagents", "--no-memory-auto-save", "--max-model-requests", String(maxRequests), "--reasoning-effort", reasoningEffort];
}

/**
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeQuota(text) {
  return QUOTA_TEXT.test(text);
}

/**
 * @typedef {Object} StreamSummary
 * @property {string} finalText
 * @property {{ input: number, output: number }} tokens
 * @property {number} costUsd
 * @property {string|null} outcome
 * @property {string} failure Message of the `failed` event, if any.
 * @property {boolean} quotaEvent A service_recovery event reported a quota or HTTP 429 failure.
 * @property {number} badLines
 */

/**
 * @param {any} cost A `cost` object from a completed or session_usage event.
 * @returns {{ input: number, output: number, usd: number }}
 */
function readCost(cost) {
  return {
    input: Number(cost?.input_tokens) || 0,
    output: Number(cost?.output_tokens) || 0,
    usd: (Number(cost?.estimated_usd_micros) || 0) / 1_000_000
  };
}

/**
 * @param {any} recovery The `recovery` object of a service_recovery event.
 * @returns {boolean}
 */
function isQuotaRecovery(recovery) {
  if (recovery?.state === "recovered") return false;
  return [recovery?.cause, recovery?.last_failure].some((c) => c?.category === "quota" || c?.http_status === 429);
}

/**
 * Reads the JSONL stream a chunk at a time. Lines that are not JSON are counted and ignored.
 * @returns {{ feed: (chunk: string) => void, finish: () => StreamSummary }}
 */
export function createStreamReader() {
  let pending = "";
  let deltaText = "";
  /** @type {string|null} */
  let completedText = null;
  let turnInput = 0;
  let turnOutput = 0;
  let turnUsd = 0;
  /** @type {{ input: number, output: number, usd: number }|null} */
  let session = null;
  /** @type {string|null} */
  let outcome = null;
  let failure = "";
  let quotaEvent = false;
  let badLines = 0;

  /** @param {any} event */
  function handle(event) {
    const data = event?.data;
    switch (event?.type) {
      case "started":
        deltaText = "";
        break;
      case "text_delta":
        if (typeof data === "string") deltaText += data;
        break;
      case "completed": {
        if (typeof data?.text === "string") completedText = data.text;
        const cost = readCost(data?.cost);
        turnInput += cost.input;
        turnOutput += cost.output;
        turnUsd += cost.usd;
        break;
      }
      case "session_usage":
        session = readCost(data?.cost);
        break;
      case "failed":
        failure = String(data?.message ?? "");
        break;
      case "service_recovery":
        quotaEvent ||= isQuotaRecovery(data?.recovery);
        break;
      case "run_outcome":
        outcome = data?.outcome?.status ?? null;
        break;
      default:
        break;
    }
  }

  /** @param {string} line */
  function handleLine(line) {
    if (line.trim() === "") return;
    try {
      handle(JSON.parse(line));
    } catch {
      badLines++;
    }
  }

  return {
    feed(chunk) {
      pending += chunk;
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      lines.forEach(handleLine);
    },
    finish() {
      handleLine(pending);
      pending = "";
      const usage = session ?? { input: turnInput, output: turnOutput, usd: turnUsd };
      return {
        finalText: completedText ?? deltaText,
        tokens: { input: usage.input, output: usage.output },
        costUsd: usage.usd,
        outcome,
        failure,
        quotaEvent,
        badLines
      };
    }
  };
}

/**
 * Decides what a finished process means. Exit code 0 alone is never success: the stream must
 * also end with a completed run_outcome.
 * @param {{ exitCode: number|null, timedOut: boolean, summary: StreamSummary, stderr: string }} run
 * @returns {RunKind}
 */
export function classifyRun({ exitCode, timedOut, summary, stderr }) {
  if (timedOut) return "error";
  if (exitCode === 0 && summary.outcome === "completed") {
    return summary.finalText.trimStart().startsWith(SKIP_PREFIX) ? "skip" : "ok";
  }
  if (!summary.quotaEvent && [summary.failure, stderr, summary.outcome ?? ""].some(looksLikeRequestLimit)) return "limit";
  if (summary.quotaEvent || looksLikeQuota(summary.failure) || looksLikeQuota(stderr)) return "quota";
  return "error";
}

/**
 * Sends a signal to a whole process group. The group may already be gone, which is fine.
 * @param {number|undefined} pid Process id of the group leader.
 * @param {NodeJS.Signals} signal
 */
function signalGroup(pid, signal) {
  if (!pid) return;
  try {
    process.kill(-pid, signal);
  } catch {
    // ESRCH: nothing left in the group.
  }
}

/**
 * @param {StreamSummary} summary
 * @param {string} stderr
 * @param {RunKind} kind
 * @returns {string}
 */
function describeFailure(summary, stderr, kind) {
  if (kind === "ok" || kind === "skip") return "";
  const text = summary.failure || stderr.trim() || "tirion ended without a completed run";
  return redact(text).slice(0, ERROR_TEXT_MAX_CHARS);
}

/**
 * Resolves a program name to an absolute path once, so the spawn does not search PATH again.
 * A name with a slash is made absolute; a name not found stays as given and fails to start.
 * @param {string} command
 * @param {NodeJS.ProcessEnv} env
 * @returns {string}
 */
export function resolveCommand(command, env) {
  if (command.includes("/")) return path.resolve(command);
  for (const dir of (env.PATH ?? "").split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue;
    const candidate = path.join(dir, command);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Not here; try the next directory.
    }
  }
  return command;
}

/**
 * Starts Tirion in its own process group, waits for it, and kills the whole group if it runs
 * longer than timeoutSec (SIGTERM first, SIGKILL after killGraceMs). Never rejects: a program
 * that cannot start is reported as kind "error".
 * @param {RunOptions} options
 * @returns {Promise<TirionResult>}
 */
export function runTirion({ promptPath, cwd, timeoutSec, accessArgs = [], env = process.env, command = "tirion", killGraceMs = KILL_GRACE_MS }) {
  const args = ["--prompt", `@${promptPath}`, "--format", "jsonl", "--prompt-permission-mode", "fail-on-ask", ...accessArgs];
  return new Promise((resolve) => {
    const reader = createStreamReader();
    let stderr = "";
    let timedOut = false;
    let settled = false;
    /** @type {NodeJS.Timeout|undefined} */
    let killTimer;

    const child = spawn(resolveCommand(command, env), args, { cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      signalGroup(child.pid, "SIGTERM");
      killTimer = setTimeout(() => signalGroup(child.pid, "SIGKILL"), killGraceMs);
    }, timeoutSec * 1000);

    /** @param {number|null} exitCode @param {string} [spawnError] */
    function settle(exitCode, spawnError) {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      clearTimeout(killTimer);
      if (timedOut) signalGroup(child.pid, "SIGKILL");
      const summary = reader.finish();
      if (spawnError) stderr = spawnError;
      const kind = classifyRun({ exitCode, timedOut, summary, stderr });
      resolve({
        exitCode,
        timedOut,
        finalText: summary.finalText,
        tokens: summary.tokens,
        costUsd: summary.costUsd,
        kind,
        errorText: describeFailure(summary, stderr, kind),
        badLines: summary.badLines,
        outcome: summary.outcome
      });
    }

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => reader.feed(chunk));
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      stderr = (stderr + chunk).slice(-STDERR_KEEP_CHARS);
    });
    child.on("error", (error) => settle(null, `could not start ${command}: ${error.message}`));
    child.on("close", (code) => settle(code));
  });
}

/**
 * @typedef {Object} TirionStatus
 * @property {boolean} tirionOk The tirion program started.
 * @property {boolean} vortexOk `tirion vortex status` exited 0: Vortex is set up for headless runs.
 * @property {string} detail One masked line saying why something is not ok. Empty when both are.
 */

/**
 * Asks `tirion vortex status` whether Tirion and Vortex work on this machine. Never rejects: a
 * missing program, a timeout or a failed check is a result with a reason, because a worker must
 * start (and say what is wrong) even when Tirion is unavailable.
 * @param {{ command?: string, env?: NodeJS.ProcessEnv, timeoutMs?: number }} [options]
 * @returns {Promise<TirionStatus>}
 */
export async function checkTirionStatus({ command = "tirion", env = process.env, timeoutMs = 20_000 } = {}) {
  try {
    await execFileAsync(command, ["vortex", "status"], { env, timeout: timeoutMs });
    return { tirionOk: true, vortexOk: true, detail: "" };
  } catch (error) {
    const failure = /** @type {{ code?: number|string, killed?: boolean, stderr?: string, stdout?: string, message?: string }} */ (error);
    if (failure.killed) return { tirionOk: false, vortexOk: false, detail: `tirion vortex status timed out after ${timeoutMs} ms` };
    if (typeof failure.code !== "number") {
      return { tirionOk: false, vortexOk: false, detail: redact(`could not run ${command}: ${failure.message ?? failure.code}`).slice(0, ERROR_TEXT_MAX_CHARS) };
    }
    const text = (failure.stderr || failure.stdout || `exit code ${failure.code}`).trim().split("\n")[0];
    return { tirionOk: true, vortexOk: false, detail: redact(`vortex is not ready: ${text}`).slice(0, ERROR_TEXT_MAX_CHARS) };
  }
}
