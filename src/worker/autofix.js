// @ts-check
import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import path from "node:path";

/**
 * Free autofix before Tirion: runs the target repo's own ESLint with `--fix` for the ESLint core
 * rules that make the change a SonarQube rule asks for (config/rules.json, "autofix"). It costs no
 * model tokens. It never uses the network or npx, and it never throws: a problem is a result.
 */

/** ESLint of the target repo, relative to the worktree. */
export const ESLINT_BIN = path.join("node_modules", "eslint", "bin", "eslint.js");
export const AUTOFIX_TIMEOUT_MS = 60_000;
const MAX_BUFFER = 8 * 1024 * 1024;
/** ESLint rule names: `no-var`, `@scope/some-rule`. Nothing that could pass as an option. */
const ESLINT_RULE_NAME = /^[\w@][\w@/.-]*$/;

/**
 * @typedef {Object} ExecResult
 * @property {number|null} exitCode Null when the program never started or was ended by a signal.
 * @property {boolean} timedOut
 * @property {string} stderr
 */

/**
 * @typedef {(command: string, args: string[], options: { cwd: string, env?: NodeJS.ProcessEnv, timeoutMs: number }) => Promise<ExecResult>} Exec
 */

/**
 * @typedef {{ ok: true } | { ok: false, reason: string }} AutofixResult
 */

/**
 * Runs a program and never rejects: every way it can end is an ExecResult.
 * @type {Exec}
 */
export function execProgram(command, args, { cwd, env, timeoutMs }) {
  return new Promise((resolve) => {
    execFile(command, args, { cwd, env, timeout: timeoutMs, maxBuffer: MAX_BUFFER, windowsHide: true }, (error, _stdout, stderr) => {
      if (!error) {
        resolve({ exitCode: 0, timedOut: false, stderr: String(stderr) });
        return;
      }
      const failure = /** @type {NodeJS.ErrnoException & { killed?: boolean }} */ (error);
      resolve({
        exitCode: typeof failure.code === "number" ? failure.code : null,
        timedOut: failure.killed === true,
        stderr: String(stderr || failure.message)
      });
    });
  });
}

/**
 * @param {string} target
 * @returns {Promise<boolean>}
 */
async function pathExists(target) {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

/**
 * The ESLint arguments, in the documented order. The config of the target repo is ignored on
 * purpose: only the named core rules run, so the fix is exactly the change those rules make.
 * @param {string} file
 * @param {string[]} eslintRules
 * @returns {string[]}
 */
export function eslintArgs(file, eslintRules) {
  return [
    ESLINT_BIN,
    "--no-eslintrc",
    "--no-ignore",
    "--parser-options", "ecmaVersion:latest",
    "--parser-options", "sourceType:module",
    ...eslintRules.flatMap((rule) => ["--rule", `${rule}: error`]),
    "--fix",
    file
  ];
}

/**
 * Runs ESLint --fix on one file of the worktree. Exit code 1 means problems that cannot be fixed
 * remain, which is normal here; only a missing ESLint, a crash (exit 2) or a timeout fail.
 * @param {{ dir: string, file: string, eslintRules: string[], exec?: Exec, env?: NodeJS.ProcessEnv, timeoutMs?: number, exists?: (target: string) => Promise<boolean> }} args
 * @returns {Promise<AutofixResult>}
 */
export async function runAutofix({ dir, file, eslintRules, exec = execProgram, env, timeoutMs = AUTOFIX_TIMEOUT_MS, exists = pathExists }) {
  if (file === "" || file.startsWith("-")) return { ok: false, reason: "bad_file" };
  if (eslintRules.length === 0 || !eslintRules.every((rule) => ESLINT_RULE_NAME.test(rule))) return { ok: false, reason: "bad_rules" };
  if (!(await exists(path.join(dir, ESLINT_BIN)))) return { ok: false, reason: "eslint_missing" };
  try {
    const run = await exec(process.execPath, eslintArgs(file, eslintRules), { cwd: dir, env, timeoutMs });
    if (run.timedOut) return { ok: false, reason: "eslint_timeout" };
    if (run.exitCode === 0 || run.exitCode === 1) return { ok: true };
    return { ok: false, reason: `eslint_crashed (exit ${run.exitCode})` };
  } catch {
    return { ok: false, reason: "eslint_crashed (could not run)" };
  }
}
