// @ts-check
import { readFileSync } from "node:fs";
import { matchLeakPattern } from "./redact.js";

/**
 * Checks if a file path is an allowed redact fixture file (test/fixtures/redact-*.txt).
 * @param {string} filePath
 * @returns {boolean}
 */
export function isAllowedFixture(filePath) {
  return /^test\/fixtures\/redact-[^/]+\.txt$/.test(filePath);
}

/**
 * Scans a list of file paths for secret leaks.
 * Skips only test/fixtures/redact-*.txt.
 * @param {string[]} files
 * @param {(path: string, encoding: BufferEncoding) => string} [reader=readFileSync]
 * @returns {Array<{ file: string, pattern: string }>}
 */
export function findLeaks(files, reader = (p, enc) => readFileSync(p, enc)) {
  /** @type {Array<{ file: string, pattern: string }>} */
  const leaks = [];

  for (const file of files) {
    if (isAllowedFixture(file)) {
      continue;
    }
    try {
      const content = reader(file, "utf8");
      const matchedPattern = matchLeakPattern(content);
      if (matchedPattern) {
        leaks.push({ file, pattern: matchedPattern });
      }
    } catch (err) {
      if (err instanceof Error && /** @type {any} */ (err).code === "ENOENT") {
        continue;
      }
      throw err;
    }
  }

  return leaks;
}
