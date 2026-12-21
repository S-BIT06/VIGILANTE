// @ts-check
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

/**
 * Splits a script into its words and returns the words after the test glob.
 * @param {string} script
 * @returns {string[]}
 */
function wordsAfterGlob(script) {
  const words = script.split(/\s+/).filter(Boolean);
  const at = words.findIndex((w) => w.includes("test/**/*.test.js"));
  assert.notEqual(at, -1, `no test glob in: ${script}`);
  return words.slice(at + 1);
}

describe("package.json scripts", () => {
  for (const name of ["test", "coverage"]) {
    it(`${name}: no option comes after the test glob`, () => {
      const after = wordsAfterGlob(pkg.scripts[name]);
      assert.deepEqual(after.filter((w) => w.startsWith("-")), []);
    });
  }

  it("coverage turns coverage on and writes coverage/lcov.info", () => {
    const script = pkg.scripts.coverage;
    assert.match(script, /(^|\s)--experimental-test-coverage(\s|$)/);
    assert.match(script, /--test-reporter=lcov\s+--test-reporter-destination=coverage\/lcov\.info(\s|$)/);
  });
});
