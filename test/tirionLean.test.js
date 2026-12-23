// @ts-check
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { classifyRun, leanArgs, looksLikeRequestLimit } from "../src/worker/tirion.js";

describe("worker/tirion leanArgs", () => {
  it("gives the four flags, with the numbers as text", () => {
    assert.deepEqual(leanArgs({ maxRequests: 12, reasoningEffort: "low" }), [
      "--no-subagents", "--no-memory-auto-save", "--max-model-requests", "12", "--reasoning-effort", "low"
    ]);
  });
});

describe("worker/tirion request limit", () => {
  it("recognises a stop at the request limit, and not a provider quota failure", () => {
    assert.equal(looksLikeRequestLimit("model request limit reached (12)"), true);
    assert.equal(looksLikeRequestLimit("stopped: max model requests exceeded"), true);
    assert.equal(looksLikeRequestLimit("request_limit"), true);
    assert.equal(looksLikeRequestLimit("error: permission denied"), false);
    assert.equal(looksLikeRequestLimit("HTTP 429 model request limit reached"), false);
    assert.equal(looksLikeRequestLimit("RESOURCE_EXHAUSTED: request limit exceeded"), false);
  });

  it("classifies a run stopped by the limit as limit, from the failure, stderr or outcome, never as quota", () => {
    const summary = { finalText: "", tokens: { input: 5, output: 1 }, costUsd: 0.01, outcome: /** @type {string|null} */ ("failed"), failure: "", quotaEvent: false, badLines: 0 };
    const kind = (/** @type {Partial<typeof summary>} */ change, stderr = "", exitCode = 1) =>
      classifyRun({ exitCode, timedOut: false, summary: { ...summary, ...change }, stderr });
    assert.equal(kind({ failure: "model request limit reached (12)" }), "limit");
    assert.equal(kind({}, "error: model request limit reached"), "limit");
    assert.equal(kind({ outcome: "request_limit" }), "limit");
    assert.equal(kind({ failure: "model request limit reached; rate limit hint" }), "limit");
    assert.equal(kind({ failure: "model request limit reached", quotaEvent: true }), "quota");
    assert.equal(kind({ failure: "HTTP 429 too many requests" }), "quota");
    assert.equal(kind({ failure: "boom" }), "error");
    assert.equal(kind({ outcome: null }), "error");
  });

  it("a completed run is still ok, and a timeout is still an error, whatever the text says", () => {
    const summary = { finalText: "DONE", tokens: { input: 0, output: 0 }, costUsd: 0, outcome: "completed", failure: "request limit reached", quotaEvent: false, badLines: 0 };
    assert.equal(classifyRun({ exitCode: 0, timedOut: false, summary, stderr: "" }), "ok");
    assert.equal(classifyRun({ exitCode: 0, timedOut: true, summary, stderr: "" }), "error");
  });
});
