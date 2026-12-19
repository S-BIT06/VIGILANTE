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
