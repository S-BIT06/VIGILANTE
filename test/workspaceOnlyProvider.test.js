import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { WorkspaceOnlyProvider, sandboxFor } from "../src/sandbox/workspaceOnlyProvider.js";

describe("workspace-only sandbox", () => {
  let workDir;

  before(async () => {
    workDir = await mkdtemp(path.join(tmpdir(), "sandbox-"));
  });

  after(async () => {
    await rm(workDir, { recursive: true, force: true });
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
