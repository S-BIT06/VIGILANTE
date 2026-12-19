// @ts-check
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { main, parseTapSummary, ranConcurrentClaimTest } from "../scripts/claims-stress.js";

/**
 * @param {{ pass: number, fail: number, skipped: number }} counts
 * @returns {string}
 */
function tapSummary({ pass, fail, skipped }) {
  return `1..1\n# tests ${pass + fail + skipped}\n# suites 2\n# pass ${pass}\n# fail ${fail}\n# cancelled 0\n# skipped ${skipped}\n# todo 0\n`;
}

describe("scripts/claims-stress", () => {
  it("reads pass, fail and skipped from a TAP summary", () => {
    assert.deepEqual(parseTapSummary(tapSummary({ pass: 3, fail: 2, skipped: 1 })), { pass: 3, fail: 2, skipped: 1 });
  });

  it("reads missing counters as 0", () => {
    assert.deepEqual(parseTapSummary(""), { pass: 0, fail: 0, skipped: 0 });
  });

  it("accepts a run only when exactly one test passed", () => {
    assert.equal(ranConcurrentClaimTest(tapSummary({ pass: 1, fail: 0, skipped: 0 })), true);
  });

  it("rejects runs that skipped the suite, matched nothing or failed", () => {
    assert.equal(ranConcurrentClaimTest(tapSummary({ pass: 0, fail: 0, skipped: 1 })), false);
    assert.equal(ranConcurrentClaimTest(tapSummary({ pass: 0, fail: 0, skipped: 0 })), false);
    assert.equal(ranConcurrentClaimTest(tapSummary({ pass: 1, fail: 1, skipped: 0 })), false);
    assert.equal(ranConcurrentClaimTest(tapSummary({ pass: 2, fail: 0, skipped: 0 })), false);
  });

  it("exits non-zero when DATABASE_URL is unset", () => {
    assert.equal(main({}), 1);
  });
});
