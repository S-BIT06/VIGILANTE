// @ts-check
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { collectFixes, describeDiff, duration, fixesSection, fixTimes } from "../src/control/fixDetails.js";
import { createGithub, RepoRefusedError } from "../src/shared/github.js";

const DIFF = "diff --git a/lib/a.js b/lib/a.js\n--- a/lib/a.js\n+++ b/lib/a.js\n@@ -1,2 +1,2 @@\n-var a = 1;\n-    var b\n+const a = 1;\n+    let b\n";
/** @param {string} kind @param {string} time @param {Record<string, any>} [detail] @returns {any} */
const event = (kind, time, detail = {}) => ({ task_id: "7", kind, detail, at: new Date(`2026-12-23T16:${time}Z`) });
const EVENTS = [
  event("claim", "00:00"),
  event("tirion_run", "00:30", { kind: "ok", model: "google:m" }),
  event("push", "00:32"),
  event("claim", "02:00"),
  event("takeover", "02:00"),
  event("push", "02:04"),
  event("gate_pass", "04:00"),
  event("pr", "04:16")
];
const TASK = /** @type {any} */ ({ id: "7", file: "lib/a.js", status: "done", pr_url: "https://github.com/me/async/pull/34", commit: "d5989843b67e" });
const ISSUE = { task_id: "7", rule: "S3504", rule_name: "Use let | const", message: "Replace var.", file: "lib/a.js", line: 1, deferred: false, verified_fixed: true };

describe("control/fixDetails", () => {
  it("measures each step, and the steps add up to the total", () => {
    const times = fixTimes(EVENTS);
    assert.deepEqual([times.fixing, times.checking, times.opening, times.total], [32, 208, 16, 256]);
    assert.equal(fixTimes([]).total, null);
    assert.deepEqual([42, 256, 3900, null].map(duration), ["42 s", "4 min 16 s", "1 h 5 min", "not recorded"]);
  });

  it("says in words what a diff changed", () => {
    assert.equal(describeDiff(DIFF), "2 lines removed, 2 lines added; `var` became `const` 1 time and `let` 1 time");
  });

  it("writes the issue, the change, the check and the time of a fix", () => {
    const [fix] = collectFixes([TASK, { ...TASK, id: "8", status: "skipped" }], EVENTS, [ISSUE]);
    const text = fixesSection([{ ...fix, diff: DIFF }], () => "21:30").join("\n");
    for (const expected of [
      "| 1 | lib/a.js | 1 | S3504 | 4 min 16 s | [#34](https://github.com/me/async/pull/34) |",
      "- Line 1, rule S3504 (Use let \\| const): Replace var.",
      "- Why it matters:",
      "- Fixed by: Tirion (google:m)",
      "```diff\n@@ -1,2 +1,2 @@\n-var a = 1;",
      "no longer reports 1 of 1 issues",
      "commit `d598984`",
      "| **Total** | **4 min 16 s** |",
      "picked up 2 times, including 1 takeover from an earlier worker"
    ]) assert.ok(text.includes(expected), `missing: ${expected}\n${text}`);
  });

  it("cuts a long diff, and a fence inside the code cannot end the block", () => {
    const [fix] = collectFixes([TASK], EVENTS, [ISSUE]);
    const text = fixesSection([{ ...fix, diff: `@@ -1 +1 @@\n+\`\`\`\n${"+x\n".repeat(200)}` }], () => "").join("\n");
    assert.ok(text.includes("````diff\n"));
    assert.match(text, /The first 80 of 202 lines/);
  });

  it("reads diffs only from pull requests of the job's repo", async () => {
    /** @type {string[][]} */
    const calls = [];
    const github = createGithub({ token: "t", run: async (args) => (calls.push(args), DIFF) });
    assert.equal(await github.getPrDiff("me/async", TASK.pr_url), DIFF);
    assert.deepEqual(calls, [["pr", "diff", "34", "--repo", "me/async"]]);
    await assert.rejects(github.getPrDiff("other/async", TASK.pr_url), RepoRefusedError);
  });
});
