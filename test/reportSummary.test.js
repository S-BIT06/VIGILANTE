// @ts-check
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { createTirionSummarizer, SUMMARY_TIMEOUT_SEC } from "../src/control/reportSummary.js";

const MODELS = [
  { profile: "claude_code", model: "claude-sonnet-5-5" },
  { profile: "gemini", model: "gemini-flash-lite-latest" }
];

/** @type {import("../src/worker/tirion.js").TirionResult} */
const OK_RUN = {
  exitCode: 0,
  timedOut: false,
  finalText: "  Quiet night.  ",
  tokens: { input: 1, output: 1 },
  costUsd: 0,
  kind: "ok",
  errorText: "",
  badLines: 0,
  outcome: "completed"
};

/**
 * @param {Partial<import("../src/worker/tirion.js").TirionResult>} result
 */
function fakeRun(result) {
  /** @type {any[]} */
  const calls = [];
  /** @type {string[]} */
  const prompts = [];
  /** @type {import("../src/worker/tirion.js").runTirion} */
  const run = async (options) => {
    calls.push(options);
    prompts.push(await readFile(options.promptPath, "utf8"));
    return { ...OK_RUN, ...result };
  };
  return { run, calls, prompts };
}

describe("control/reportSummary", () => {
  it("makes no summarizer when no model is configured", () => {
    assert.equal(createTirionSummarizer({ models: [] }), undefined);
  });

  it("asks the first model once, with the facts in the prompt and no secrets in the environment", async () => {
    const { run, calls, prompts } = fakeRun({});
    const summarize = createTirionSummarizer({ models: MODELS, run, env: { PATH: "/bin", GITHUB_TOKEN: "x", DATABASE_URL: "y" } });
    assert.ok(summarize);
    assert.equal(await summarize("Duplicate work after restarts: 0"), "Quiet night.");

    assert.equal(calls.length, 1);
    assert.equal(calls[0].timeoutSec, SUMMARY_TIMEOUT_SEC);
    assert.deepEqual(calls[0].accessArgs, ["--access", "workspace", "--build-provider-profile", "claude_code", "--build-base-model", "claude-sonnet-5-5"]);
    assert.equal(calls[0].env.GITHUB_TOKEN, undefined);
    assert.equal(calls[0].env.DATABASE_URL, undefined);
    assert.match(prompts[0], /Use only the numbers and names in the report/);
    assert.match(prompts[0], /Duplicate work after restarts: 0/);
  });

  it("removes its temporary folder, also when the run fails", async () => {
    const { run, calls } = fakeRun({ kind: "error" });
    const summarize = /** @type {NonNullable<ReturnType<typeof createTirionSummarizer>>} */ (createTirionSummarizer({ models: MODELS, run }));
    assert.equal(await summarize("facts"), null);
    await assert.rejects(access(calls[0].cwd));
  });

  it("gives no summary for a quota result, an empty answer or a skipped run", async () => {
    for (const result of [{ kind: /** @type {const} */ ("quota") }, { finalText: "   " }, { kind: /** @type {const} */ ("skip") }]) {
      const summarize = /** @type {NonNullable<ReturnType<typeof createTirionSummarizer>>} */ (createTirionSummarizer({ models: MODELS, run: fakeRun(result).run }));
      assert.equal(await summarize("facts"), null, JSON.stringify(result));
    }
  });

  it("cuts a very long answer", async () => {
    const summarize = /** @type {NonNullable<ReturnType<typeof createTirionSummarizer>>} */ (
      createTirionSummarizer({ models: MODELS, run: fakeRun({ finalText: "x".repeat(5000) }).run })
    );
    assert.equal((await summarize("facts"))?.length, 1500);
  });
});
