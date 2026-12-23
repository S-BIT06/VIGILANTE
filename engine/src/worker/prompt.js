// @ts-check
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { redact } from "../shared/redact.js";

/**
 * Fix prompt for the Executor (docs/ARCHITECTURE.md section 7). The text lives in
 * prompts/fix-issue.txt; this module fills it in and writes it where Tirion can read it.
 */

/**
 * @typedef {Object} PromptIssue
 * @property {string} rule SonarQube rule key, for example S3504.
 * @property {string} rule_name
 * @property {number} line
 * @property {string} message
 */

/**
 * @typedef {Object} RenderOptions
 * @property {string} file Path of the file to fix, relative to the repo root.
 * @property {PromptIssue[]} issues
 * @property {string} testCommand
 * @property {string} [previousError] Output of the failed first attempt (repair attempt only).
 * @property {string[]} [secrets] Extra values to mask in previousError.
 * @property {string} [templatePath] Replaces prompts/fix-issue.txt, for tests.
 * @property {string} [tmpRoot] Folder for the prompt file. Defaults to the OS temp folder.
 */

export const DEFAULT_TEMPLATE_PATH = fileURLToPath(new URL("../../prompts/fix-issue.txt", import.meta.url));
export const PREVIOUS_ERROR_MAX_LINES = 15;
const PROMPT_FILE_NAME = "prompt.txt";

/**
 * Keeps a SonarQube message on one line so it cannot add lines of its own to the prompt.
 * @param {string} text
 * @returns {string}
 */
function oneLine(text) {
  return text.replaceAll(/\s+/g, " ").trim();
}

/**
 * @param {PromptIssue} issue
 * @returns {string}
 */
function formatIssue(issue) {
  return `- Rule ${issue.rule} - ${oneLine(issue.rule_name)}, line ${issue.line}: ${oneLine(issue.message)}`;
}

/**
 * The repair addition from the design doc: the first lines of the error, masked.
 * @param {string} previousError
 * @param {string[]} secrets
 * @returns {string}
 */
export function repairSection(previousError, secrets = []) {
  const firstLines = previousError.split(/\r?\n/).slice(0, PREVIOUS_ERROR_MAX_LINES).join("\n");
  return `Your previous fix failed:\n${redact(firstLines, secrets)}\nFix it with the smallest change.\n`;
}

/**
 * Builds the prompt text. Placeholders are replaced in one pass, so a value that contains
 * a placeholder (a file called {issues}, say) is never expanded again.
 * @param {RenderOptions} options
 * @returns {Promise<string>}
 */
export async function renderFixPromptText({ file, issues, testCommand, previousError, secrets = [], templatePath = DEFAULT_TEMPLATE_PATH }) {
  if (issues.length === 0) {
    throw new Error("renderFixPrompt needs at least one issue");
  }
  const template = await readFile(templatePath, "utf8");
  /** @type {Record<string, string>} */
  const values = {
    file_path: file,
    issues: issues.map(formatIssue).join("\n"),
    test_command: testCommand
  };
  const text = template.replaceAll(/\{(file_path|issues|test_command)\}/g, (_match, key) => values[key]);
  if (!previousError) return text;
  return `${text}\n${repairSection(previousError, secrets)}`;
}

/**
 * Renders the fix prompt into a new private folder and returns the file path.
 * The folder is mode 700 and the file mode 600, because the previous error can hold repo output.
 * Remove it with removePromptFile when the run is over.
 * @param {RenderOptions} options
 * @returns {Promise<string>} Absolute path of the prompt file.
 */
export async function renderFixPrompt(options) {
  const text = await renderFixPromptText(options);
  const root = options.tmpRoot ?? os.tmpdir();
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(path.join(root, "vigilante-prompt-"));
  const promptPath = path.join(dir, PROMPT_FILE_NAME);
  await writeFile(promptPath, text, { encoding: "utf8", mode: 0o600 });
  return promptPath;
}

/**
 * Deletes a prompt written by renderFixPrompt together with its folder.
 * @param {string} promptPath
 * @returns {Promise<void>}
 */
export async function removePromptFile(promptPath) {
  if (path.basename(promptPath) !== PROMPT_FILE_NAME) {
    throw new Error(`Not a prompt file written by renderFixPrompt: ${promptPath}`);
  }
  await rm(path.dirname(promptPath), { recursive: true, force: true });
}
