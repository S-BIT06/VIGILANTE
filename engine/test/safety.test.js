// @ts-check
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { loadRules } from "../src/control/rules.js";
import { isSafe } from "../src/control/safety.js";

/** @type {import("../src/control/safety.js").Rules} */
const RULES = {
  allow: ["S3504"],
  deny: ["S3776", "S107", "S138", "S1192", "S1172"],
  needsHuman: { S7773: ["isNaN", "isFinite"] }
};

/**
 * @param {Partial<import("../src/shared/sonar.js").SonarIssue>} [overrides]
 * @returns {import("../src/shared/sonar.js").SonarIssue}
 */
function issue(overrides = {}) {
  return {
    key: "K1",
    rule: "javascript:S3504",
    component: "proj:lib/each.js",
    line: 10,
    message: "Replace this var with let or const.",
    impacts: [{ softwareQuality: "MAINTAINABILITY", severity: "MEDIUM" }],
    ...overrides
  };
}

const OK = { rules: RULES, testsExist: true, excluded: false };

describe("control/safety isSafe", () => {
  it("accepts an allowed, maintainability-only issue in a tested, non-excluded file", () => {
    assert.deepEqual(isSafe(issue(), OK), { safe: true });
  });

  it("accepts LOW severity and a bare rule key", () => {
    const low = issue({ rule: "S3504", impacts: [{ softwareQuality: "MAINTAINABILITY", severity: "LOW" }] });
    assert.deepEqual(isSafe(low, OK), { safe: true });
  });

  it("rejects denied rules, even before their impacts are looked at", () => {
    const denied = issue({ rule: "javascript:S3776", impacts: [{ softwareQuality: "MAINTAINABILITY", severity: "HIGH" }] });
    assert.deepEqual(isSafe(denied, OK), { safe: false, reason: "rule_denied" });
  });

  it("rejects rules that are not on the allowlist", () => {
    assert.deepEqual(isSafe(issue({ rule: "javascript:S7772" }), OK), { safe: false, reason: "rule_not_allowed" });
  });

  it("marks S7773 messages that mention isNaN or isFinite as unsafe_rule", () => {
    for (const word of ["isNaN", "isFinite"]) {
      const risky = issue({ rule: "javascript:S7773", message: `Prefer Number.${word} over ${word}.` });
      assert.deepEqual(isSafe(risky, OK), { safe: false, reason: "unsafe_rule" }, word);
    }
  });

  it("leaves S7773 messages without those words to the allowlist", () => {
    const parse = issue({ rule: "javascript:S7773", message: "Prefer Number.parseInt over parseInt." });
    assert.deepEqual(isSafe(parse, OK), { safe: false, reason: "rule_not_allowed" });
    const allowed = { ...OK, rules: { ...RULES, allow: ["S3504", "S7773"] } };
    assert.deepEqual(isSafe(parse, allowed), { safe: true });
  });

  it("rejects issues that touch another software quality", () => {
    const mixed = issue({
      impacts: [
        { softwareQuality: "MAINTAINABILITY", severity: "LOW" },
        { softwareQuality: "RELIABILITY", severity: "LOW" }
      ]
    });
    assert.deepEqual(isSafe(mixed, OK), { safe: false, reason: "impact_quality" });
    const reliability = issue({ impacts: [{ softwareQuality: "RELIABILITY", severity: "LOW" }] });
    assert.deepEqual(isSafe(reliability, OK), { safe: false, reason: "impact_quality" });
  });

  it("rejects issues with no impacts at all", () => {
    assert.deepEqual(isSafe(issue({ impacts: [] }), OK), { safe: false, reason: "impact_quality" });
    assert.deepEqual(isSafe(issue({ impacts: undefined }), OK), { safe: false, reason: "impact_quality" });
  });

  it("rejects HIGH and BLOCKER severities", () => {
    for (const severity of ["HIGH", "BLOCKER"]) {
      const risky = issue({ impacts: [{ softwareQuality: "MAINTAINABILITY", severity }] });
      assert.deepEqual(isSafe(risky, OK), { safe: false, reason: "impact_severity" }, severity);
    }
  });

  it("rejects files without tests", () => {
    assert.deepEqual(isSafe(issue(), { ...OK, testsExist: false }), { safe: false, reason: "no_tests" });
  });

  it("rejects excluded issues", () => {
    assert.deepEqual(isSafe(issue(), { ...OK, excluded: true }), { safe: false, reason: "excluded" });
  });

  it("reports the first failing check: rule, then impact, then tests, then exclusion", () => {
    const everythingWrong = issue({
      rule: "javascript:S7772",
      impacts: [{ softwareQuality: "RELIABILITY", severity: "HIGH" }]
    });
    const context = { rules: RULES, testsExist: false, excluded: true };
    assert.equal(isSafe(everythingWrong, context).safe, false);
    assert.deepEqual(isSafe(everythingWrong, context), { safe: false, reason: "rule_not_allowed" });
    assert.deepEqual(isSafe(issue({ impacts: [{ softwareQuality: "RELIABILITY", severity: "HIGH" }] }), context), {
      safe: false,
      reason: "impact_quality"
    });
    assert.deepEqual(isSafe(issue(), context), { safe: false, reason: "no_tests" });
  });
});

describe("config/rules.json", () => {
  it("holds the rules of the design doc as bare keys", async () => {
    const rules = await loadRules();
    assert.deepEqual(rules.allow, ["S3504"]);
    assert.deepEqual(rules.deny, ["S3776", "S107", "S138", "S1192", "S1172"]);
    assert.deepEqual(rules.needsHuman, { S7773: ["isNaN", "isFinite"] });
  });
});
