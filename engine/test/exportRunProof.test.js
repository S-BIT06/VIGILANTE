// @ts-check
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildProofReport, formatProofMarkdown } from "../scripts/export-run-proof.js";

describe("scripts/export-run-proof", () => {
  it("computes >= 6.00 hours continuous duration and counts heartbeats + PRs accurately", () => {
    const start = "2026-12-23T01:00:00.000Z";
    const end = "2026-12-23T07:05:00.000Z"; // 6h 5m later

    const summary = buildProofReport({
      job: {
        id: 1,
        repo: "S-BIT06/sharik_lyla_test_case",
        status: "stopped",
        stop_reason: "window_end",
        window_start: start,
        window_end: end,
        budget_usd: 10,
        created_at: start
      },
      tasks: [
        {
          id: 10,
          file: "src/app.js",
          status: "done",
          pr_url: "https://github.com/S-BIT06/sharik_lyla_test_case/pull/12",
          cost_usd: 0.045,
          updated_at: "2026-12-23T03:30:00.000Z"
        },
        {
          id: 11,
          file: "src/bad.js",
          status: "needs_human",
          pr_url: null,
          cost_usd: 0.02,
          updated_at: "2026-12-23T05:00:00.000Z"
        }
      ],
      events: [
        { id: 1, kind: "job_started", worker: "control", at: start },
        { id: 2, kind: "job_stopped", worker: "control", at: end }
      ],
      workers: [{ id: "worker-a", last_seen: end }],
      logLines: [
        JSON.stringify({ at: "2026-12-23T02:00:00.000Z", msg: "idle heartbeat" }),
        JSON.stringify({ at: "2026-12-23T06:55:00.000Z", msg: "control_heartbeat" })
      ]
    });

    assert.equal(summary.reachedSixHours, true);
    assert.equal(summary.elapsedHours, 6.08);
    assert.equal(summary.logHeartbeatCount, 2);
    assert.equal(summary.taskCounts.done, 1);
    assert.equal(summary.taskCounts.needsHuman, 1);
    assert.equal(summary.prsOpened.length, 1);
    assert.equal(summary.totalCostUsd, 0.065);

    const md = formatProofMarkdown(summary);
    assert.match(md, /Continuous Duration:\*\* 6\.08 hours \(>= 6h PASSED\)/);
    assert.match(md, /https:\/\/github\.com\/S-BIT06\/sharik_lyla_test_case\/pull\/12/);
  });

  it("marks runs under 6 hours accurately", () => {
    const summary = buildProofReport({
      job: {
        id: 2,
        repo: "owner/repo",
        status: "running",
        window_start: "2026-12-23T01:00:00.000Z",
        window_end: "2026-12-23T07:00:00.000Z",
        budget_usd: 5
      },
      events: [{ kind: "plan", worker: "control", at: "2026-12-23T02:00:00.000Z" }]
    });

    assert.equal(summary.elapsedHours, 1);
    assert.equal(summary.reachedSixHours, false);
  });
});
