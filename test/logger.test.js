// @ts-check
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Writable } from "node:stream";
import { createLogger } from "../src/shared/logger.js";

class MemoryStream extends Writable {
  constructor() {
    super();
    /** @type {string[]} */
    this.chunks = [];
  }
  _write(chunk, encoding, callback) {
    this.chunks.push(chunk.toString());
    callback();
  }
}

describe("shared/logger", () => {
  it("logs JSON lines with timestamp, level, component, worker, and message", () => {
    const stream = new MemoryStream();
    const logger = createLogger({
      component: "planner",
      workerId: "worker-1",
      stream
    });

    logger.info("planning started", { taskId: 42 });

    assert.equal(stream.chunks.length, 1);
    const line = JSON.parse(stream.chunks[0]);
    assert.equal(line.level, "info");
    assert.equal(line.component, "planner");
    assert.equal(line.worker, "worker-1");
    assert.equal(line.msg, "planning started");
    assert.equal(line.taskId, 42);
    assert.ok(typeof line.at === "string");
  });

  it("supports warn level logging", () => {
    const stream = new MemoryStream();
    const logger = createLogger({
      component: "verifier",
      stream
    });

    logger.warn("warning message");
    assert.equal(stream.chunks.length, 1);
    const line = JSON.parse(stream.chunks[0]);
    assert.equal(line.level, "warn");
    assert.equal(line.msg, "warning message");
  });

  it("redacts secrets from log output", () => {
    const stream = new MemoryStream();
    const logger = createLogger({
      component: "executor",
      stream,
      secrets: ["secret_token_xyz"]
    });

    logger.info("using token secret_token_xyz");

    assert.equal(stream.chunks.length, 1);
    assert.match(stream.chunks[0], /\[REDACTED\]/);
    assert.doesNotMatch(stream.chunks[0], /secret_token_xyz/);
  });

  it("logs errors with message, redacted stack capped at 15 lines", () => {
    const stream = new MemoryStream();
    const logger = createLogger({
      component: "verifier",
      stream,
      secrets: ["mysecret"]
    });

    const err = new Error("connection failed using mysecret");
    err.stack = "Error: connection failed\n" + Array.from({ length: 20 }, (_, i) => `    at line ${i + 1}`).join("\n");

    logger.error("task failed", { err });

    assert.equal(stream.chunks.length, 1);
    const line = JSON.parse(stream.chunks[0]);
    assert.equal(line.level, "error");
    assert.equal(line.msg, "task failed");
    assert.doesNotMatch(line.err.message, /mysecret/);
    assert.ok(Array.isArray(line.err.stack));
    assert.equal(line.err.stack.length, 15);
  });

  it("prevents caller from spoofing fixed fields (at, level, component, worker, msg)", () => {
    const stream = new MemoryStream();
    const logger = createLogger({
      component: "control",
      workerId: "worker-control",
      stream
    });

    // Try to spoof component, worker, level, at, and msg via fields
    logger.info("hello", {
      component: "spoofed-component",
      worker: "spoofed-worker",
      level: "spoofed-level",
      at: "spoofed-at",
      msg: "spoofed-msg"
    });

    assert.equal(stream.chunks.length, 1);
    const line = JSON.parse(stream.chunks[0]);
    assert.equal(line.component, "control");
    assert.equal(line.worker, "worker-control");
    assert.equal(line.level, "info");
    assert.equal(line.msg, "hello");
    assert.notEqual(line.at, "spoofed-at");
  });

  it("masks a secret that holds a quote or backslash, which JSON would escape", () => {
    const stream = new MemoryStream();
    const secret = 'pa"ss\\word';
    const logger = createLogger({ component: "executor", stream, secrets: [secret] });
    logger.info(`using ${secret}`, { [`k${secret}`]: secret, nested: { list: [secret] } });
    const text = stream.chunks[0];
    const line = JSON.parse(text);
    assert.doesNotMatch(text, /pa\\"ss/);
    assert.equal(line.msg, "using [REDACTED]");
    assert.equal(line.nested.list[0], "[REDACTED]");
    assert.ok(Object.keys(line).includes("k[REDACTED]"));
  });

  it("keeps the line valid when a secret equals a number", () => {
    const stream = new MemoryStream();
    const logger = createLogger({ component: "executor", stream, secrets: ["12345"] });
    logger.info("count", { taskId: 12345, text: "id 12345" });
    const line = JSON.parse(stream.chunks[0]);
    assert.equal(line.taskId, 12345);
    assert.equal(line.text, "id [REDACTED]");
  });

  it("writes a BigInt as a string without throwing", () => {
    const stream = new MemoryStream();
    const logger = createLogger({ component: "executor", stream });
    logger.info("big", { n: 12345678901234567890n, list: [1n] });
    const line = JSON.parse(stream.chunks[0]);
    assert.equal(line.n, "12345678901234567890");
    assert.deepEqual(line.list, ["1"]);
  });

  it("writes a circular reference as [Circular] but a shared object twice", () => {
    const stream = new MemoryStream();
    const logger = createLogger({ component: "executor", stream });
    /** @type {Record<string, any>} */
    const loop = { name: "loop" };
    loop.self = loop;
    const shared = { a: 1 };
    logger.info("cycle", { loop, first: shared, second: shared, both: [shared, shared] });
    assert.equal(stream.chunks.length, 1);
    const line = JSON.parse(stream.chunks[0]);
    assert.equal(line.loop.self, "[Circular]");
    assert.equal(line.loop.name, "loop");
    assert.deepEqual(line.first, { a: 1 });
    assert.deepEqual(line.second, { a: 1 });
    assert.deepEqual(line.both, [{ a: 1 }, { a: 1 }]);
  });

  it("describes an Error under any field name or nested, redacted and capped", () => {
    const stream = new MemoryStream();
    const logger = createLogger({ component: "executor", stream, secrets: ["mysecret"] });
    const err = new Error("failed with mysecret");
    err.stack = "Error: failed\n" + Array.from({ length: 20 }, (_, i) => `    at mysecret ${i}`).join("\n");
    logger.error("bad", { cause: err, deep: { list: [err] } });
    const text = stream.chunks[0];
    assert.doesNotMatch(text, /mysecret/);
    const line = JSON.parse(text);
    for (const value of [line.cause, line.deep.list[0]]) {
      assert.equal(value.name, "Error");
      assert.equal(value.message, "failed with [REDACTED]");
      assert.equal(value.stack.length, 15);
    }
  });

  it("keeps ISO form for dates and never throws on odd values", () => {
    const stream = new MemoryStream();
    const logger = createLogger({ component: "executor", stream });
    const when = new Date("2026-01-02T03:04:05.000Z");
    const getter = { get boom() { throw new Error("no"); } };
    assert.doesNotThrow(() => logger.info("odd", { when, bad: new Date(NaN), getter, fn() {}, sym: Symbol("s") }));
    const line = JSON.parse(stream.chunks[0]);
    assert.equal(line.when, "2026-01-02T03:04:05.000Z");
    assert.equal(line.bad, null);
    assert.equal(line.getter.boom, "[Unreadable]");
    assert.ok(!("fn" in line));
  });

  it("keeps field order", () => {
    const stream = new MemoryStream();
    const logger = createLogger({ component: "c", workerId: "w", stream, fields: { a: 1 } });
    logger.info("m", { b: 2 });
    assert.deepEqual(Object.keys(JSON.parse(stream.chunks[0])), ["a", "b", "at", "level", "component", "worker", "msg"]);
  });

  it("supports child loggers with fixed fields", () => {
    const stream = new MemoryStream();
    const parent = createLogger({
      component: "executor",
      stream
    });

    const child = parent.child({ taskId: 10, ticket: 5 });
    child.info("running task");

    assert.equal(stream.chunks.length, 1);
    const line = JSON.parse(stream.chunks[0]);
    assert.equal(line.taskId, 10);
    assert.equal(line.ticket, 5);
  });
});
