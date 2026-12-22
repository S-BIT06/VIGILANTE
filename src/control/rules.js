// @ts-check
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

export const DEFAULT_RULES_PATH = fileURLToPath(new URL("../../config/rules.json", import.meta.url));

/**
 * @param {unknown} value
 * @returns {value is string[]}
 */
function isStringList(value) {
  return Array.isArray(value) && value.every((item) => typeof item === "string" && item !== "");
}

/**
 * @param {unknown} value
 * @returns {value is string[]}
 */
function isBareKeyList(value) {
  return isStringList(value) && value.every((key) => !key.includes(":"));
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
function isNeedsHumanMap(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  return Object.entries(value).every(([rule, words]) => !rule.includes(":") && isStringList(words));
}

/**
 * @param {unknown} value
 * @returns {boolean} A map from a bare SonarQube rule key to a non-empty list of ESLint rule names.
 */
function isAutofixMap(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  return Object.entries(value).every(([rule, eslintRules]) => !rule.includes(":") && isStringList(eslintRules) && eslintRules.length > 0);
}

/**
 * Reads config/rules.json. Rules are bare keys ("S3504"); the Sonar client adds the "javascript:" prefix.
 * @param {string} [filePath]
 * @returns {Promise<import("./safety.js").Rules>}
 */
export async function loadRules(filePath = DEFAULT_RULES_PATH) {
  const parsed = JSON.parse(await readFile(filePath, "utf8"));
  const autofix = parsed.autofix === undefined ? {} : parsed.autofix;
  if (!isBareKeyList(parsed.allow) || !isBareKeyList(parsed.deny) || !isNeedsHumanMap(parsed.needsHuman) || !isAutofixMap(autofix)) {
    throw new Error(`Invalid rules file ${filePath}: expected allow, deny, needsHuman and autofix with bare rule keys`);
  }
  return Object.freeze({ allow: parsed.allow, deny: parsed.deny, needsHuman: parsed.needsHuman, autofix });
}
