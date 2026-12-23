// @ts-check
import { appendFile, copyFile, mkdir, readdir, readFile, rm, stat, symlink } from "node:fs/promises";
import path from "node:path";
import { assertSafeRef, authFor, runGit } from "./git.js";
import { BASE_BRANCH } from "../shared/github.js";

/**
 * One git worktree per Executor run (docs/ARCHITECTURE.md sections 4 and 6). The branch is the
 * shared workspace between workers; a worker's disk never is.
 */

export const WORKTREES_DIR = ".worktrees";
export const DEFAULT_BASE_REF = `origin/${BASE_BRANCH}`;
const WORKTREE_NAME = /^task-\d+-t\d+$/;
const ID = /^\d+$/;
const SETTINGS_FILE = "tirion-settings.toml";
const NODE_MODULES = "node_modules";

/**
 * @param {string|number} taskId
 * @param {string|number} ticket
 * @returns {string} For example "task-7-t42".
 */
export function worktreeName(taskId, ticket) {
  if (!ID.test(String(taskId)) || !ID.test(String(ticket))) {
    throw new Error(`taskId and ticket must be whole numbers, got ${taskId} and ${ticket}`);
  }
  return `task-${taskId}-t${ticket}`;
}

/**
 * @param {string|number} taskId
 * @param {string|number} ticket
 * @returns {string} For example "fix/task-7-t42".
 */
export function branchName(taskId, ticket) {
  return `fix/${worktreeName(taskId, ticket)}`;
}

/**
 * @param {string} dir
 * @returns {Promise<boolean>}
 */
async function exists(dir) {
  try {
    await stat(dir);
    return true;
  } catch {
    return false;
  }
}

/**
 * Creates the worktree and branch for one task and ticket. It fetches first, so a commit that
 * another worker pushed (the base after a takeover) is available. An older worktree or branch
 * of the same name (a repair attempt, or a restart) is replaced, so the run starts clean.
 * @param {{ repoDir: string, taskId: string|number, ticket: string|number, baseRef?: string, token?: string }} args
 * @returns {Promise<{ dir: string, branch: string }>}
 */
export async function prepareWorktree({ repoDir, taskId, ticket, baseRef = DEFAULT_BASE_REF, token }) {
  const name = worktreeName(taskId, ticket);
  assertSafeRef("baseRef", baseRef);
  const branch = branchName(taskId, ticket);
  const dir = path.join(path.resolve(repoDir), WORKTREES_DIR, name);
  const auth = authFor(token);

  await runGit([...auth.args, "fetch", "origin"], { cwd: repoDir, env: auth.env });
  if (await exists(dir)) {
    await removeWorktree(dir);
  }
  await mkdir(path.dirname(dir), { recursive: true });
  await runGit(["worktree", "add", "--no-track", "-B", branch, dir, baseRef], { cwd: repoDir });
  await linkNodeModules({ repoDir, dir });
  return { dir, branch };
}

/**
 * Finds the worktree of a pushed task branch, checked out at exactly the pushed commit, and
 * makes it when it is missing or at another commit (the worker restarted, or another worker
 * took over). The folder name comes from the branch ("fix/task-7-t42" is "task-7-t42").
 * @param {{ repoDir: string, branch: string, commit: string, token?: string }} args
 * @returns {Promise<string>} The worktree directory.
 */
export async function ensureWorktreeAt({ repoDir, branch, commit, token }) {
  const match = /^fix\/task-(\d+)-t(\d+)$/.exec(branch);
  if (!match) throw new Error(`Not a task branch: ${branch}`);
  const [, taskId, ticket] = match;
  const dir = path.join(path.resolve(repoDir), WORKTREES_DIR, worktreeName(taskId, ticket));
  if (await exists(dir)) {
    const head = await runGit(["rev-parse", "HEAD"], { cwd: dir }).then((out) => out.trim(), () => "");
    if (head === commit) return dir;
  }
  return (await prepareWorktree({ repoDir, taskId, ticket, baseRef: commit, token })).dir;
}

/**
 * Splits a worktree path into the repo that owns it, and refuses any other folder.
 * @param {string} dir
 * @returns {string} The repo directory.
 */
function ownerRepo(dir) {
  const parent = path.dirname(path.resolve(dir));
  if (path.basename(parent) !== WORKTREES_DIR || !WORKTREE_NAME.test(path.basename(dir))) {
    throw new Error(`Not a task worktree: ${dir}`);
  }
  return path.dirname(parent);
}

/**
 * Removes a worktree. If git refuses (a half-created one, for example), the folder is deleted
 * by hand and git is told to forget it.
 * @param {string} dir
 * @returns {Promise<void>}
 */
export async function removeWorktree(dir) {
  const repoDir = ownerRepo(dir);
  try {
    await runGit(["worktree", "remove", "--force", dir], { cwd: repoDir });
  } catch {
    await rm(dir, { recursive: true, force: true });
  }
  await runGit(["worktree", "prune"], { cwd: repoDir });
}

/**
 * Removes every task worktree that is not owned by a live claim, then runs `git worktree prune`.
 * Called when a worker starts. Folders that do not look like task worktrees are left alone.
 * @param {string} repoDir
 * @param {Iterable<string>} [liveNames] Names from worktreeName() of the claims still held.
 * @returns {Promise<string[]>} The names that were removed.
 */
export async function pruneStaleWorktrees(repoDir, liveNames = []) {
  const live = new Set(liveNames);
  const root = path.join(path.resolve(repoDir), WORKTREES_DIR);
  /** @type {string[]} */
  const removed = [];
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() || !WORKTREE_NAME.test(entry.name) || live.has(entry.name)) continue;
    await removeWorktree(path.join(root, entry.name));
    removed.push(entry.name);
  }
  await runGit(["worktree", "prune"], { cwd: repoDir });
  return removed;
}

/**
 * Puts the Tirion permission file into the worktree so the deny rules apply there, and tells
 * git to ignore it so the diff guard does not see it as a new file. Tirion also needs
 * TIRION_TRUST_WORKSPACE_PERMISSIONS=1 to use it (see tirionEnvFrom).
 * @param {{ dir: string, settingsPath: string }} args
 * @returns {Promise<void>}
 */
export async function installTirionSettings({ dir, settingsPath }) {
  await copyFile(settingsPath, path.join(dir, SETTINGS_FILE));
  await excludeFromGit(dir, [`/${SETTINGS_FILE}`]);
}

/**
 * Adds patterns to the worktree's info/exclude (shared by the repo's worktrees), so git status
 * and the diff guard never see them. Patterns already there are not added twice.
 * @param {string} dir
 * @param {string[]} patterns
 * @returns {Promise<void>}
 */
async function excludeFromGit(dir, patterns) {
  const excludePath = path.resolve(dir, (await runGit(["rev-parse", "--git-path", "info/exclude"], { cwd: dir })).trim());
  const current = await readFile(excludePath, "utf8").catch(() => "");
  const lines = current.split("\n");
  const missing = patterns.filter((pattern) => !lines.includes(pattern));
  if (missing.length === 0) return;
  await mkdir(path.dirname(excludePath), { recursive: true });
  const separator = current === "" || current.endsWith("\n") ? "" : "\n";
  await appendFile(excludePath, `${separator}${missing.join("\n")}\n`);
}

/**
 * Gives the worktree the repo's installed packages, because a fresh worktree has no
 * node_modules and `npx mocha` would try to download mocha. A symlink, not a copy: it is cheap,
 * and removeWorktree removes the link without touching the folder it points to. Does nothing
 * when the repo has no node_modules.
 * @param {{ repoDir: string, dir: string }} args
 * @returns {Promise<boolean>} True when the link was made.
 */
export async function linkNodeModules({ repoDir, dir }) {
  const target = path.join(path.resolve(repoDir), NODE_MODULES);
  if (!(await exists(target))) return false;
  await excludeFromGit(dir, [`/${NODE_MODULES}`]);
  try {
    await symlink(target, path.join(dir, NODE_MODULES), "dir");
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== "EEXIST") throw error;
  }
  return true;
}
