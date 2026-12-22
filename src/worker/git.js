// @ts-check
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { redact } from "../shared/redact.js";

/**
 * Git for the worker: one runner, the bot-identity commit and the token-authenticated push.
 * The token is only ever handed to git through the GH_TOKEN environment variable and a
 * credential helper. It is never part of an argument list or a remote URL.
 */

const execFileAsync = promisify(execFile);
const MAX_BUFFER = 16 * 1024 * 1024;
const SAFE_REF = /^[\w][\w./-]*$/;

/**
 * Answers git's credential request from GH_TOKEN. Git calls it as `<helper> get`.
 * Built without a template literal on purpose: $GH_TOKEN is for the shell, not for JavaScript.
 */
export const CREDENTIAL_HELPER =
  '!f() { test "$1" = get || exit 0; echo username=x-access-token; echo "password=$GH_TOKEN"; }; f';

/**
 * @typedef {Object} GitAuth
 * @property {string[]} args Arguments to put before the git subcommand.
 * @property {Record<string, string>} env Environment for the git process.
 */

/**
 * Git settings that make git authenticate with a token. An empty helper first resets any
 * helper configured on the machine, so only ours answers.
 * @param {string} [token]
 * @returns {GitAuth} Empty when there is no token (a public remote or a local one).
 */
export function authFor(token) {
  if (!token) return { args: [], env: {} };
  return {
    args: ["-c", "credential.helper=", "-c", `credential.helper=${CREDENTIAL_HELPER}`],
    env: { GH_TOKEN: token }
  };
}

/**
 * Runs git and returns stdout. Failures throw an Error whose message has git's own text, masked.
 * @param {string[]} args
 * @param {{ cwd?: string, env?: Record<string, string> }} [options]
 * @returns {Promise<string>}
 */
export async function runGit(args, { cwd, env = {} } = {}) {
  try {
    const { stdout } = await execFileAsync("git", args, {
      cwd,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...env },
      maxBuffer: MAX_BUFFER
    });
    return stdout;
  } catch (error) {
    const failure = /** @type {{ stderr?: string, message?: string }} */ (error);
    const detail = (failure.stderr || failure.message || "unknown error").trim();
    const secrets = env.GH_TOKEN ? [env.GH_TOKEN] : [];
    throw new Error(`git ${args.find((arg) => !arg.startsWith("-") && !arg.includes("=")) ?? ""} failed: ${redact(detail, secrets)}`);
  }
}

/**
 * @param {string} name
 * @param {string} value
 */
export function assertSafeRef(name, value) {
  if (!SAFE_REF.test(value)) {
    throw new Error(`Unsafe ${name}: ${value}`);
  }
}

/**
 * Commit message format from the design doc.
 * An ESLint autofix says so in the subject, so a reviewer can tell it from a Tirion fix.
 * @param {{ rules: string[], file: string, taskId: string|number, ticket: string|number, autofix?: boolean }} args
 * @returns {string}
 */
export function commitMessage({ rules, file, taskId, ticket, autofix = false }) {
  const unique = [...new Set(rules)].sort((a, b) => a.localeCompare(b));
  const how = autofix ? " (ESLint autofix)" : "";
  return `fix(sonar): ${unique.join(", ")} in ${file}${how} [task ${taskId}, ticket ${ticket}]`;
}

/**
 * Stages the one file and commits it as the bot. Repo hooks are skipped on purpose: the
 * Executor must not run code from the target repo on the worker.
 * @param {{ dir: string, file: string, rules: string[], taskId: string|number, ticket: string|number, identity: { name: string, email: string }, autofix?: boolean }} args
 * @returns {Promise<string>} The new commit SHA.
 */
export async function commitFile({ dir, file, rules, taskId, ticket, identity, autofix = false }) {
  await runGit(["add", "--", file], { cwd: dir });
  await runGit(
    [
      "-c", `user.name=${identity.name}`,
      "-c", `user.email=${identity.email}`,
      "-c", "commit.gpgsign=false",
      "commit", "--no-verify", "-m", commitMessage({ rules, file, taskId, ticket, autofix })
    ],
    { cwd: dir }
  );
  return (await runGit(["rev-parse", "HEAD"], { cwd: dir })).trim();
}

/**
 * Pushes the branch to its own name on the remote. Never forces.
 * @param {{ dir: string, branch: string, token?: string, remote?: string }} args
 * @returns {Promise<void>}
 */
export async function pushBranch({ dir, branch, token, remote = "origin" }) {
  assertSafeRef("branch", branch);
  assertSafeRef("remote", remote);
  const auth = authFor(token);
  await runGit([...auth.args, "push", remote, `refs/heads/${branch}:refs/heads/${branch}`], {
    cwd: dir,
    env: auth.env
  });
}

/**
 * @param {string} repoDir
 * @param {string} commit
 * @returns {Promise<boolean>} True when the commit is in the repository's object store.
 */
export async function hasCommit(repoDir, commit) {
  assertSafeRef("commit", commit);
  try {
    await runGit(["cat-file", "-e", `${commit}^{commit}`], { cwd: repoDir });
    return true;
  } catch {
    return false;
  }
}

/**
 * Pushes a commit that another worker pushed to its own branch onto a new branch of ours (the
 * takeover case). It fetches first, because the commit may exist only on the old branch. Never forces.
 * @param {{ repoDir: string, commit: string, branch: string, token?: string, remote?: string }} args
 * @returns {Promise<boolean>} False when the commit exists neither here nor on the remote: the other
 *   worker died after recording it and before its push arrived, so there is nothing to push.
 */
export async function pushCommitToBranch({ repoDir, commit, branch, token, remote = "origin" }) {
  assertSafeRef("branch", branch);
  assertSafeRef("remote", remote);
  const auth = authFor(token);
  await runGit([...auth.args, "fetch", remote], { cwd: repoDir, env: auth.env });
  if (!(await hasCommit(repoDir, commit))) return false;
  await runGit([...auth.args, "push", remote, `${commit}:refs/heads/${branch}`], { cwd: repoDir, env: auth.env });
  return true;
}
