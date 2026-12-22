// @ts-check
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { TEST_PROFILES, testPlanFor } from "../src/control/testMap.js";

describe("control/testMap testPlanFor", () => {
  /** @type {string} */
  let repoDir;

  before(async () => {
    repoDir = await mkdtemp(path.join(tmpdir(), "testmap-"));
    await mkdir(path.join(repoDir, "test", "folder.js"), { recursive: true });
    await writeFile(path.join(repoDir, "test", "each.js"), "");
    await writeFile(path.join(repoDir, "test", "wrap.js"), "");
  });

  after(async () => {
    await rm(repoDir, { recursive: true, force: true });
  });

  it("runs the matching test file for lib/<x>.js", async () => {
    assert.deepEqual(await testPlanFor({ repoDir, file: "lib/each.js" }), {
      exists: true,
      command: "npx mocha test/each.js"
    });
  });

  it("runs the full suite for a lib file without its own test", async () => {
    assert.deepEqual(await testPlanFor({ repoDir, file: "lib/map.js" }), { exists: true, command: "npx mocha" });
  });

  it("runs the full suite for nested lib files, even when a test has the same base name", async () => {
    assert.deepEqual(await testPlanFor({ repoDir, file: "lib/internal/wrap.js" }), {
      exists: true,
      command: "npx mocha"
    });
  });

  it("does not take a folder for a test file", async () => {
    assert.deepEqual(await testPlanFor({ repoDir, file: "lib/folder.js" }), { exists: true, command: "npx mocha" });
  });

  it("reports no tests for files outside lib/", async () => {
    for (const file of ["src/each.js", "test/each.js", "tools/build.js", "library/each.js", "each.js"]) {
      assert.deepEqual(await testPlanFor({ repoDir, file }), { exists: false }, file);
    }
  });

  it("reports no tests for paths that leave the repo", async () => {
    for (const file of ["../lib/each.js", "/lib/each.js", "lib/../../etc/passwd", ".."]) {
      assert.deepEqual(await testPlanFor({ repoDir, file }), { exists: false }, file);
    }
  });

  it("normalizes the path before mapping it", async () => {
    assert.deepEqual(await testPlanFor({ repoDir, file: "lib/./each.js" }), {
      exists: true,
      command: "npx mocha test/each.js"
    });
  });

  it("never uses npm test", async () => {
    for (const profile of Object.values(TEST_PROFILES)) {
      assert.doesNotMatch(profile.fullCommand, /npm/);
      assert.doesNotMatch(profile.singleCommand("test/x.js"), /npm/);
    }
  });

  it("fails on an unknown profile", async () => {
    await assert.rejects(testPlanFor({ repoDir, file: "lib/each.js", profile: "nope" }), /Unknown test profile/);
  });
});
