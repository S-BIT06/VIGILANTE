// @ts-check
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createLocalState, STATE_FILE_NAME } from "../src/worker/localState.js";

/** @returns {Promise<string>} */
const tempDir = () => mkdtemp(path.join(tmpdir(), "local-state-"));

describe("worker/localState", () => {
  it("saves, loads and clears the progress of a task", async () => {
    const dir = path.join(await tempDir(), "harness");
    const state = createLocalState(dir);
    assert.equal(await state.load(), null);
    await state.save({ taskId: "7", ticket: "70", step: "pushed", branch: "fix/task-7-t70", commit: "abc" });
    const loaded = await state.load();
    assert.equal(loaded?.taskId, "7");
    assert.equal(loaded?.step, "pushed");
    assert.match(String(loaded?.savedAt), /^\d{4}-\d\d-\d\dT/);
    await state.clear();
    assert.equal(await state.load(), null);
    await state.clear();
    await rm(path.dirname(dir), { recursive: true, force: true });
  });

  it("replaces the file whole and leaves no temporary file behind", async () => {
    const dir = await tempDir();
    const state = createLocalState(dir);
    await state.save({ taskId: "7", ticket: "70", step: "fixing", branch: null, commit: null });
    await state.save({ taskId: "7", ticket: "70", step: "verifying", branch: "b", commit: "c" });
    assert.deepEqual(await readdir(dir), [STATE_FILE_NAME]);
    assert.equal((await state.load())?.step, "verifying");
    await rm(dir, { recursive: true, force: true });
  });

  it("ignores a file it cannot read, because the database is the source of truth", async () => {
    const dir = await tempDir();
    const state = createLocalState(dir);
    await writeFile(path.join(dir, STATE_FILE_NAME), "{ not json");
    assert.equal(await state.load(), null);
    await writeFile(path.join(dir, STATE_FILE_NAME), JSON.stringify({ step: "pushed" }));
    assert.equal(await state.load(), null);
    await rm(dir, { recursive: true, force: true });
  });
});
