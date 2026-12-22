// @ts-check
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { startHeartbeat } from "../src/worker/heartbeat.js";
import { sleepUnlessAborted, waitFor } from "../src/shared/time.js";

const INTERVAL = 5;

/**
 * @param {Array<boolean|Error>} answers What each beat returns or throws; the last one repeats.
 */
function fakeBeat(answers) {
  /** @type {Array<{ taskId: string|number, ticket: string|number }>} */
  const beats = [];
  return {
    beats,
    beat: async (/** @type {{ taskId: string|number, ticket: string|number }} */ args) => {
      beats.push(args);
      const answer = answers[Math.min(beats.length - 1, answers.length - 1)];
      if (answer instanceof Error) throw answer;
      return answer;
    }
  };
}

describe("worker/heartbeat", () => {
  it("extends the lease of the task every interval, with its ticket", async () => {
    const { beats, beat } = fakeBeat([true]);
    const heartbeat = startHeartbeat({ taskId: "7", ticket: "70", intervalMs: INTERVAL, beat, onFenced: () => assert.fail("not fenced") });
    await waitFor(async () => beats.length >= 3, { what: "three beats" });
    heartbeat.stop();
    assert.deepEqual(beats[0], { taskId: "7", ticket: "70" });
    assert.equal(heartbeat.isFenced(), false);
  });

  it("calls onFenced once and stops beating when the ticket is stale", async () => {
    const { beats, beat } = fakeBeat([true, false]);
    let fenced = 0;
    const heartbeat = startHeartbeat({ taskId: "7", ticket: "70", intervalMs: INTERVAL, beat, onFenced: () => (fenced += 1) });
    await waitFor(async () => heartbeat.isFenced(), { what: "fencing" });
    const seen = beats.length;
    await sleepUnlessAborted(INTERVAL * 6);
    assert.equal(fenced, 1);
    assert.equal(beats.length, seen, "no beat after fencing");
  });

  it("stop is idempotent and ends the beats", async () => {
    const { beats, beat } = fakeBeat([true]);
    const heartbeat = startHeartbeat({ taskId: "7", ticket: "70", intervalMs: INTERVAL, beat, onFenced: () => {} });
    heartbeat.stop();
    heartbeat.stop();
    await sleepUnlessAborted(INTERVAL * 4);
    assert.equal(beats.length, 0);
  });

  it("does not report fencing for a beat that answers after stop", async () => {
    /** @type {(alive: boolean) => void} */
    let answer = () => {};
    let fenced = false;
    let started = false;
    const heartbeat = startHeartbeat({
      taskId: "7",
      ticket: "70",
      intervalMs: INTERVAL,
      beat: () => {
        started = true;
        return new Promise((resolve) => (answer = resolve));
      },
      onFenced: () => (fenced = true)
    });
    await waitFor(async () => started, { what: "a beat in flight" });
    heartbeat.stop();
    answer(false);
    await sleepUnlessAborted(INTERVAL * 2);
    assert.equal(fenced, false);
  });

  it("does not start a second beat while one is still in flight", async () => {
    let calls = 0;
    /** @type {(alive: boolean) => void} */
    let finish = () => {};
    const heartbeat = startHeartbeat({
      taskId: "7",
      ticket: "70",
      intervalMs: INTERVAL,
      beat: () => {
        calls += 1;
        return new Promise((resolve) => (finish = resolve));
      },
      onFenced: () => {}
    });
    await sleepUnlessAborted(INTERVAL * 6);
    assert.equal(calls, 1);
    finish(true);
    heartbeat.stop();
  });

  it("reports a failed beat and keeps trying", async () => {
    const { beats, beat } = fakeBeat([new Error("database down"), true]);
    /** @type {unknown[]} */
    const errors = [];
    const heartbeat = startHeartbeat({ taskId: "7", ticket: "70", intervalMs: INTERVAL, beat, onFenced: () => assert.fail("not fenced"), onError: (e) => errors.push(e) });
    await waitFor(async () => beats.length >= 3, { what: "beats after the failure" });
    heartbeat.stop();
    assert.equal(errors.length, 1);
    assert.equal(heartbeat.isFenced(), false);
  });

  it("does not keep the process alive", () => {
    const { beat } = fakeBeat([true]);
    const beats = /** @type {unknown[]} */ ([]);
    const heartbeat = startHeartbeat({ taskId: "7", ticket: "70", intervalMs: 60_000, beat: async (args) => (beats.push(args), true), onFenced: () => assert.fail("not fenced") });
    heartbeat.stop();
    heartbeat.stop();
    assert.equal(beats.length, 0);
    assert.equal(heartbeat.isFenced(), false);
  });
});

describe("shared/time: waiting helpers", () => {
  it("sleepUnlessAborted ends early when the signal aborts, and at once when it already has", async () => {
    const controller = new AbortController();
    const started = Date.now();
    const waiting = sleepUnlessAborted(10_000, controller.signal);
    controller.abort();
    await waiting;
    await sleepUnlessAborted(10_000, controller.signal);
    assert.ok(Date.now() - started < 1000);
  });

  it("waitFor rejects when the condition never holds", async () => {
    await assert.rejects(waitFor(async () => false, { timeoutMs: 30, intervalMs: 5, what: "nothing" }), /timed out after 30 ms waiting for nothing/);
  });
});
