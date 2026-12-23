// @ts-check
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { classifyRun, createStreamReader, leanArgs, looksLikeQuota, runTirion } from "../src/worker/tirion.js";

const FIXTURES = fileURLToPath(new URL("./fixtures/", import.meta.url));
const SAMPLE = path.join(FIXTURES, "tirion-sample.jsonl");
const QUOTA = path.join(FIXTURES, "tirion-quota.jsonl");
const QUOTA_STDERR = path.join(FIXTURES, "tirion-quota.stderr");
const FAKE_TIRION = path.join(FIXTURES, "fake-tirion.js");

/** @type {string} */
let workDir;
/** @type {string} */
let binDir;

before(async () => {
  workDir = await mkdtemp(path.join(tmpdir(), "tirion-test-"));
  binDir = path.join(workDir, "bin");
  await mkdir(binDir);
  await symlink(FAKE_TIRION, path.join(binDir, "tirion"));
});

after(async () => {
  await rm(workDir, { recursive: true, force: true });
});

/**
 * Environment with the fake tirion first on PATH.
 * @param {Record<string, string>} [extra]
 * @returns {NodeJS.ProcessEnv}
 */
function fakeEnv(extra = {}) {
  return { ...process.env, PATH: `${binDir}${path.delimiter}${process.env.PATH}`, ...extra };
}

/**
 * @param {Partial<Parameters<typeof runTirion>[0]> & { env?: NodeJS.ProcessEnv }} [options]
 */
function run(options = {}) {
  return runTirion({ promptPath: path.join(workDir, "prompt.txt"), cwd: workDir, timeoutSec: 20, env: fakeEnv(), ...options });
}

/**
 * @param {string} name
 * @param {string} content
 * @returns {Promise<string>}
 */
async function tempFile(name, content) {
  const file = path.join(workDir, name);
  await writeFile(file, content);
  return file;
}

/**
 * @param {number} pid
 * @returns {boolean}
 */
function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === "ESRCH") return false;
    throw error;
  }
}

/**
 * @param {number} pid
 * @param {number} timeoutMs
 * @returns {Promise<boolean>} True when the process is gone before the timeout.
 */
async function waitUntilGone(pid, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isAlive(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return !isAlive(pid);
}

/**
 * @param {unknown[]} events
 * @returns {string}
 */
function jsonl(events) {
  return events.map((event) => JSON.stringify(event)).join("\n") + "\n";
}

describe("worker/tirion runTirion with the recorded fixtures", () => {
  it("reads a completed run: final text, tokens, cost, and the arguments it was started with", async () => {
    const argsFile = path.join(workDir, "args.json");
    const result = await run({
      accessArgs: ["--access", "workspace"],
      env: fakeEnv({ FAKE_TIRION_JSONL: SAMPLE, FAKE_TIRION_ARGS_FILE: argsFile })
    });
    assert.equal(result.kind, "ok");
    assert.equal(result.exitCode, 0);
    assert.equal(result.timedOut, false);
    assert.equal(result.finalText, "DONE");
    assert.deepEqual(result.tokens, { input: 56976, output: 765 });
    assert.equal(result.costUsd, 0.026904);
    assert.equal(result.outcome, "completed");
    assert.equal(result.errorText, "");

    const recorded = JSON.parse(await readFile(argsFile, "utf8"));
    assert.deepEqual(recorded.argv, [
      "--prompt", `@${path.join(workDir, "prompt.txt")}`,
      "--format", "jsonl",
      "--prompt-permission-mode", "fail-on-ask",
      "--access", "workspace"
    ]);
    assert.equal(recorded.cwd, await realpath(workDir));
  });

  it("calls the real quota failure kind quota, from both the stream and stderr", async () => {
    const result = await run({
      env: fakeEnv({ FAKE_TIRION_JSONL: QUOTA, FAKE_TIRION_STDERR: QUOTA_STDERR, FAKE_TIRION_EXIT: "1" })
    });
    assert.equal(result.kind, "quota");
    assert.equal(result.exitCode, 1);
    assert.match(result.errorText, /RESOURCE_EXHAUSTED/);
    assert.deepEqual(result.tokens, { input: 0, output: 0 });
    assert.equal(result.costUsd, 0);
  });

  it("finds the quota failure in the JSONL alone, and in stderr alone", async () => {
    const streamOnly = await run({ env: fakeEnv({ FAKE_TIRION_JSONL: QUOTA, FAKE_TIRION_EXIT: "1" }) });
    assert.equal(streamOnly.kind, "quota");

    const stderrFile = await tempFile("stderr-only.txt", "error: provider request failed: 429 Too Many Requests\n");
    const stderrOnly = await run({ env: fakeEnv({ FAKE_TIRION_STDERR: stderrFile, FAKE_TIRION_EXIT: "1" }) });
    assert.equal(stderrOnly.kind, "quota");
  });

  it("does not call a run ok because the exit code is 0", async () => {
    const quotaButExitZero = await run({ env: fakeEnv({ FAKE_TIRION_JSONL: QUOTA, FAKE_TIRION_EXIT: "0" }) });
    assert.equal(quotaButExitZero.kind, "quota");

    const silent = await run({ env: fakeEnv({ FAKE_TIRION_EXIT: "0" }) });
    assert.equal(silent.kind, "error");
    assert.equal(silent.exitCode, 0);
    assert.match(silent.errorText, /without a completed run/);
  });

  it("does not call a completed stream ok when the exit code is not 0", async () => {
    const result = await run({ env: fakeEnv({ FAKE_TIRION_JSONL: SAMPLE, FAKE_TIRION_EXIT: "1" }) });
    assert.equal(result.kind, "error");
  });

  it("passes a connection-lost exit code on for the Executor to treat as a network problem", async () => {
    const result = await run({ env: fakeEnv({ FAKE_TIRION_EXIT: "75" }) });
    assert.equal(result.kind, "error");
    assert.equal(result.exitCode, 75);
  });

  it("calls a reply that starts with SKIP: kind skip", async () => {
    const stream = jsonl([
      { type: "started" },
      { type: "text_delta", data: "SKIP: line 4 does not have this issue" },
      { type: "completed", data: { text: "SKIP: line 4 does not have this issue", cost: { input_tokens: 10, output_tokens: 2, estimated_usd_micros: 500 } } },
      { type: "run_outcome", data: { outcome: { status: "completed" } } }
    ]);
    const result = await run({ env: fakeEnv({ FAKE_TIRION_JSONL: await tempFile("skip.jsonl", stream) }) });
    assert.equal(result.kind, "skip");
    assert.match(result.finalText, /^SKIP: /);
  });

  it("ignores lines that are not JSON and counts them", async () => {
    const sample = await readFile(SAMPLE, "utf8");
    const noisy = `not json at all\n${sample}{"type":"half\n`;
    const result = await run({ env: fakeEnv({ FAKE_TIRION_JSONL: await tempFile("noisy.jsonl", noisy) }) });
    assert.equal(result.kind, "ok");
    assert.equal(result.badLines, 2);
  });

  it("reports a program that cannot start as an error instead of throwing", async () => {
    const result = await run({ command: "tirion-that-is-not-installed" });
    assert.equal(result.kind, "error");
    assert.equal(result.exitCode, null);
    assert.match(result.errorText, /could not start tirion-that-is-not-installed/);
  });

  it("masks secrets in the error text", async () => {
    const stderrFile = await tempFile("secret-stderr.txt", "error: failed to reach https://user:hunter2pass@example.test/repo\n");
    const result = await run({ env: fakeEnv({ FAKE_TIRION_STDERR: stderrFile, FAKE_TIRION_EXIT: "1" }) });
    assert.equal(result.kind, "error");
    assert.doesNotMatch(result.errorText, /hunter2pass/);
  });
});

describe("worker/tirion runTirion timeout and group kill", () => {
  it("kills the whole process group on timeout, including a child the program started", async () => {
    const pidFile = path.join(workDir, "child.pid");
    const started = Date.now();
    const result = await run({
      timeoutSec: 0.5,
      killGraceMs: 500,
      env: fakeEnv({ FAKE_TIRION_SLEEP_MS: "30000", FAKE_TIRION_CHILD_PID_FILE: pidFile })
    });
    const childPid = Number(await readFile(pidFile, "utf8"));
    try {
      assert.equal(result.timedOut, true);
      assert.equal(result.kind, "error");
      assert.ok(Date.now() - started < 10_000, "returned long before the 30 s the program wanted");
      assert.ok(Number.isInteger(childPid) && childPid > 0, "the child's pid was recorded");
      assert.equal(await waitUntilGone(childPid, 5000), true, "the grandchild is gone (kill(pid, 0) throws ESRCH)");
    } finally {
      if (isAlive(childPid)) process.kill(childPid, "SIGKILL");
    }
  });

  it("escalates to SIGKILL when the program ignores SIGTERM", async () => {
    const pidFile = path.join(workDir, "child-stubborn.pid");
    const started = Date.now();
    const result = await run({
      timeoutSec: 0.5,
      killGraceMs: 300,
      env: fakeEnv({ FAKE_TIRION_SLEEP_MS: "30000", FAKE_TIRION_IGNORE_SIGTERM: "1", FAKE_TIRION_CHILD_PID_FILE: pidFile })
    });
    const childPid = Number(await readFile(pidFile, "utf8"));
    try {
      assert.equal(result.timedOut, true);
      assert.ok(Date.now() - started < 10_000);
      assert.equal(await waitUntilGone(childPid, 5000), true);
    } finally {
      if (isAlive(childPid)) process.kill(childPid, "SIGKILL");
    }
  });
});

describe("worker/tirion lean run and request limit, against the fake program", () => {
  it("passes the lean arguments to the program after the access arguments", async () => {
    const argsFile = path.join(workDir, "lean-args.json");
    await run({
      accessArgs: ["--access", "workspace", ...leanArgs({ maxRequests: 5, reasoningEffort: "high" })],
      env: fakeEnv({ FAKE_TIRION_JSONL: SAMPLE, FAKE_TIRION_ARGS_FILE: argsFile })
    });
    const recorded = JSON.parse(await readFile(argsFile, "utf8"));
    assert.deepEqual(recorded.argv.slice(-8), ["--access", "workspace", "--no-subagents", "--no-memory-auto-save", "--max-model-requests", "5", "--reasoning-effort", "high"]);
  });

  it("returns the limit kind and its text from a run of the program", async () => {
    const stderrFile = await tempFile("limit-stderr.txt", "error: model request limit reached (12)\n");
    const result = await run({ env: fakeEnv({ FAKE_TIRION_STDERR: stderrFile, FAKE_TIRION_EXIT: "1" }) });
    assert.equal(result.kind, "limit");
    assert.match(result.errorText, /model request limit reached/);
  });
});

describe("worker/tirion stream reader and classifier", () => {
  it("joins lines split across chunks", () => {
    const reader = createStreamReader();
    reader.feed('{"type":"text_delta","data":"HE');
    reader.feed('LLO"}\n{"type":"run_outcome","data":{"outcome":{"status":"completed"}}}');
    const summary = reader.finish();
    assert.equal(summary.finalText, "HELLO");
    assert.equal(summary.outcome, "completed");
    assert.equal(summary.badLines, 0);
  });

  it("keeps only the text after the last model request when no completed text is given", () => {
    const reader = createStreamReader();
    reader.feed(jsonl([
      { type: "started" },
      { type: "text_delta", data: "Let me look." },
      { type: "started" },
      { type: "text_delta", data: "All done." }
    ]));
    assert.equal(reader.finish().finalText, "All done.");
  });

  it("prefers the session total over the sum of turns", () => {
    const reader = createStreamReader();
    reader.feed(jsonl([
      { type: "completed", data: { cost: { input_tokens: 10, output_tokens: 1, estimated_usd_micros: 100 } } },
      { type: "completed", data: { cost: { input_tokens: 20, output_tokens: 2, estimated_usd_micros: 200 } } }
    ]));
    assert.deepEqual(reader.finish().tokens, { input: 30, output: 3 });

    const withSession = createStreamReader();
    withSession.feed(jsonl([
      { type: "completed", data: { cost: { input_tokens: 10, output_tokens: 1 } } },
      { type: "session_usage", data: { cost: { input_tokens: 99, output_tokens: 9, estimated_usd_micros: 1_000_000 } } }
    ]));
    const summary = withSession.finish();
    assert.deepEqual(summary.tokens, { input: 99, output: 9 });
    assert.equal(summary.costUsd, 1);
  });

  it("does not treat a quota failure that Tirion recovered from as a quota run", () => {
    const reader = createStreamReader();
    reader.feed(jsonl([{ type: "service_recovery", data: { recovery: { state: "recovered", cause: { category: "quota", http_status: 429 } } } }]));
    assert.equal(reader.finish().quotaEvent, false);

    const failed = createStreamReader();
    failed.feed(jsonl([{ type: "service_recovery", data: { recovery: { state: "failed", cause: { http_status: 429 } } } }]));
    assert.equal(failed.finish().quotaEvent, true);
  });

  it("recognises the quota texts of the recorded failure and ignores ordinary errors", async () => {
    assert.equal(looksLikeQuota(await readFile(QUOTA_STDERR, "utf8")), true);
    assert.equal(looksLikeQuota("error: HTTP 429"), true);
    assert.equal(looksLikeQuota("rate limit reached"), true);
    assert.equal(looksLikeQuota("error: permission request denied in fail-on-ask mode"), false);
    assert.equal(looksLikeQuota("tests failed in 4290 ms"), false);
  });

  it("classifies by outcome first, then by quota text", () => {
    const summary = { finalText: "ok", tokens: { input: 0, output: 0 }, costUsd: 0, outcome: "completed", failure: "", quotaEvent: false, badLines: 0 };
    assert.equal(classifyRun({ exitCode: 0, timedOut: false, summary, stderr: "" }), "ok");
    assert.equal(classifyRun({ exitCode: 0, timedOut: true, summary, stderr: "" }), "error");
    assert.equal(classifyRun({ exitCode: 1, timedOut: false, summary: { ...summary, outcome: "failed", failure: "RESOURCE_EXHAUSTED" }, stderr: "" }), "quota");
    assert.equal(classifyRun({ exitCode: 1, timedOut: false, summary: { ...summary, outcome: "failed" }, stderr: "boom" }), "error");
  });
});
