import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { defineHarness } from "@future-agi/omega-sdk";
import {
  NIGHT_SHIFT_MESSAGE,
  defineNightShiftAgent,
  logFileName,
  writeNightShiftLog
} from "../src/agents/nightShiftAgent.js";
import { WorkspaceOnlyProvider, sandboxFor } from "../src/sandbox/workspaceOnlyProvider.js";

const FIXED_DATE = new Date("2026-12-17T23:45:06.789Z");

describe("night shift agent", () => {
  let workDir;

  before(async () => {
    workDir = await mkdtemp(path.join(tmpdir(), "night-shift-"));
  });

  after(async () => {
    await rm(workDir, { recursive: true, force: true });
  });

  it("builds a Windows-safe, timestamped file name", () => {
    assert.equal(logFileName(FIXED_DATE), "night-shift-2026-12-17T23-45-06.789Z.log");
  });

  it("writes a timestamped greeting and never overwrites a log", async () => {
    const runsDir = path.join(workDir, "direct-runs");
    const { filePath } = await writeNightShiftLog({ runsDir, now: FIXED_DATE });

    const content = await readFile(filePath, "utf8");
    assert.equal(content, `[2026-12-17T23:45:06.789Z] ${NIGHT_SHIFT_MESSAGE}\n`);
    await assert.rejects(writeNightShiftLog({ runsDir, now: FIXED_DATE }), { code: "EEXIST" });
  });

  it("runs as a governed Omega agent process", async () => {
    const runsDir = path.join(workDir, "runs");
    const harnessDir = path.join(workDir, ".omega");
    const harness = await defineHarness({
      name: "night-shift-test",
      rootDir: harnessDir,
      sandbox: sandboxFor(harnessDir)
    }).start();
    try {
      const result = await defineNightShiftAgent(harness, {
        runsDir,
        clock: () => FIXED_DATE
      }).start();

      assert.equal(result.record.status, "stopped");
      assert.equal(result.error, undefined);
      assert.equal(path.dirname(result.value.filePath), runsDir);
      assert.match(await readFile(result.value.filePath, "utf8"), /hello night shift/);
    } finally {
      await harness.stop();
    }
  });

  it("uses Omega's local sandbox off Windows and a workspace-only one on Windows", () => {
    assert.equal(sandboxFor(workDir, "linux"), "local");
    assert.ok(sandboxFor(workDir, "win32") instanceof WorkspaceOnlyProvider);
  });

  it("refuses to remove folders outside its base", async () => {
    const provider = new WorkspaceOnlyProvider({ baseDir: path.join(workDir, "ws") });
    const workspace = await provider.createWorkspace({ label: "t" });
    await assert.rejects(provider.destroyWorkspace({ ...workspace, rootDir: workDir }), { code: "unsafe_destroy" });
    await assert.rejects(provider.exec(), { code: "spawn_failed" });
    await provider.destroyWorkspace(workspace);
  });
});
