// @ts-check
import path from "node:path";
import { runGit } from "./git.js";

/**
 * Diff guard (docs/ARCHITECTURE.md section 7): after Tirion has run, exactly the task's file may
 * have changed, by a modest number of lines, and it must have changed at all.
 *
 * "Changed lines" counts every added and every removed line, so replacing one line counts as 2.
 */

export const GUARD_REASONS = Object.freeze({
  empty: "empty_diff",
  newFile: "new_file",
  deletedFile: "deleted_file",
  renamedFile: "renamed_file",
  otherFile: "other_file",
  tooManyLines: "too_many_lines",
  binary: "binary_change"
});

/**
 * @typedef {{ ok: true } | { ok: false, reason: string }} GuardResult
 */

/**
 * @typedef {Object} StatusEntry
 * @property {string} code Two-letter status from `git status --porcelain`.
 * @property {string} path
 */

/**
 * Parses `git status --porcelain=v1 -z`. A rename or copy is followed by its old path, which is skipped.
 * @param {string} output
 * @returns {StatusEntry[]}
 */
export function parseStatus(output) {
  const tokens = output.split("\0");
  /** @type {StatusEntry[]} */
  const entries = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.length < 4) continue;
    const code = token.slice(0, 2);
    entries.push({ code, path: token.slice(3) });
    if (/[RC]/.test(code)) i++;
  }
  return entries;
}

/**
 * @param {StatusEntry[]} entries
 * @returns {string|null} The reason to reject, or null when the entries are one modified file.
 */
function rejectKind(entries) {
  if (entries.some((e) => e.code === "??" || e.code.includes("A"))) return GUARD_REASONS.newFile;
  if (entries.some((e) => e.code.includes("D"))) return GUARD_REASONS.deletedFile;
  if (entries.some((e) => /[RC]/.test(e.code))) return GUARD_REASONS.renamedFile;
  return null;
}

/**
 * @param {string} output `git diff --numstat` for one file.
 * @returns {number|null} Added plus removed lines, or null for a binary file.
 */
function countChangedLines(output) {
  const first = output.split("\n")[0] ?? "";
  const [added, removed] = first.split("\t");
  if (added === "-" || removed === "-") return null;
  return (Number.parseInt(added, 10) || 0) + (Number.parseInt(removed, 10) || 0);
}

/**
 * Counts the changed lines of the task's file the way the guard does, for the autofix event.
 * @param {{ dir: string, file: string }} args
 * @returns {Promise<number>} Added plus removed lines; 0 for a binary file.
 */
export async function changedLineCount({ dir, file }) {
  const numstat = await runGit(["diff", "--numstat", "--no-renames", "HEAD", "--", path.posix.normalize(file)], { cwd: dir });
  return countChangedLines(numstat) ?? 0;
}

/**
 * Checks the worktree against the guard rules.
 * @param {{ dir: string, file: string, maxLines: number }} args
 * @returns {Promise<GuardResult>}
 */
export async function checkDiff({ dir, file, maxLines }) {
  const status = await runGit(["status", "--porcelain=v1", "-z", "--untracked-files=all"], { cwd: dir });
  const entries = parseStatus(status);
  if (entries.length === 0) return { ok: false, reason: GUARD_REASONS.empty };

  const kind = rejectKind(entries);
  if (kind) return { ok: false, reason: kind };

  const expected = path.posix.normalize(file);
  if (entries.length > 1 || entries[0].path !== expected) {
    return { ok: false, reason: GUARD_REASONS.otherFile };
  }

  const numstat = await runGit(["diff", "--numstat", "--no-renames", "HEAD", "--", expected], { cwd: dir });
  const changed = countChangedLines(numstat);
  if (changed === null) return { ok: false, reason: GUARD_REASONS.binary };
  if (changed === 0) return { ok: false, reason: GUARD_REASONS.empty };
  if (changed > maxLines) return { ok: false, reason: GUARD_REASONS.tooManyLines };
  return { ok: true };
}
