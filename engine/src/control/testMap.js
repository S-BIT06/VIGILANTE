// @ts-check
import { stat } from "node:fs/promises";
import path from "node:path";

/**
 * Maps a source file of the target repo to the command that tests it.
 * Never `npm test` in the target: it runs eslint --fix and rewrites files.
 */

/**
 * @typedef {Object} TestProfile
 * @property {string} sourceDir Only files below this folder (posix path) are mapped.
 * @property {string} testDir Folder holding one test file per top-level source file.
 * @property {(testFile: string) => string} singleCommand Command for one test file.
 * @property {string} fullCommand Command for the whole suite.
 */

/**
 * @typedef {{ exists: false } | { exists: true, command: string }} TestPlan
 */

/** @type {Readonly<Record<string, TestProfile>>} */
export const TEST_PROFILES = Object.freeze({
  // caolan/async: lib/<x>.js is tested by test/<x>.js; mocha reads test/mocha.opts.
  async: {
    sourceDir: "lib",
    testDir: "test",
    singleCommand: (testFile) => `npx mocha ${testFile}`,
    fullCommand: "npx mocha"
  }
});

export const DEFAULT_PROFILE = "async";

/**
 * @param {string} filePath
 * @returns {Promise<boolean>}
 */
async function isFile(filePath) {
  try {
    return (await stat(filePath)).isFile();
  } catch {
    return false;
  }
}

/**
 * @param {string} file Path relative to the repo root.
 * @returns {string|null} The normalized posix path, or null when it leaves the repo.
 */
function normalizeRepoPath(file) {
  const normalized = path.posix.normalize(file);
  if (path.posix.isAbsolute(normalized) || normalized === ".." || normalized.startsWith("../")) return null;
  return normalized;
}

/**
 * Finds the test command for a file of the target repo.
 * @param {{ repoDir: string, file: string, profile?: string }} args repoDir is the checkout; file is relative to it.
 * @returns {Promise<TestPlan>}
 */
export async function testPlanFor({ repoDir, file, profile = DEFAULT_PROFILE }) {
  const rules = TEST_PROFILES[profile];
  if (!rules) throw new Error(`Unknown test profile: ${profile}`);
  const relative = normalizeRepoPath(file);
  if (relative === null || !relative.startsWith(`${rules.sourceDir}/`)) return { exists: false };

  const inner = relative.slice(rules.sourceDir.length + 1);
  const isTopLevel = !inner.includes("/");
  if (isTopLevel) {
    const testFile = `${rules.testDir}/${inner}`;
    if (await isFile(path.join(repoDir, testFile))) {
      return { exists: true, command: rules.singleCommand(testFile) };
    }
  }
  return { exists: true, command: rules.fullCommand };
}
