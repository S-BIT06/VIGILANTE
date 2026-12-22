import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { SandboxError } from "@future-agi/omega-sdk";

/**
 * A minimal Omega sandbox provider that only creates and removes workspace folders.
 *
 * Omega's built-in local provider (1.4.2) fsyncs a directory when it records workspace ownership,
 * which Windows refuses with EPERM, so agent processes cannot start there. This provider lets agents
 * that do not run governed commands (no `ctx.exec`, `ctx.verify` or `ctx.artifacts.store`) run on
 * Windows. Those calls are refused rather than run without isolation.
 */
export class WorkspaceOnlyProvider {
  kind = "workspace-only";

  /** @param {{ baseDir: string }} options */
  constructor({ baseDir }) {
    this.baseDir = path.resolve(baseDir);
  }

  async createWorkspace(spec = {}) {
    await mkdir(this.baseDir, { recursive: true });
    const rootDir = await realpath(await mkdtemp(path.join(this.baseDir, spec.prefix ?? "omega-sbx-")));
    return {
      id: `sbx_${randomUUID()}`,
      rootDir,
      providerId: this.kind,
      createdAt: new Date().toISOString(),
      ...(spec.label === undefined ? {} : { label: spec.label })
    };
  }

  async exec() {
    throw new SandboxError("spawn_failed", "The workspace-only provider does not run commands.");
  }

  async collectArtifacts() {
    throw new SandboxError("invalid_workspace", "The workspace-only provider does not collect artifacts.");
  }

  async destroyWorkspace(workspace) {
    const rootDir = path.resolve(workspace.rootDir);
    if (path.dirname(rootDir) !== (await realpath(this.baseDir))) {
      throw new SandboxError("unsafe_destroy", `Refusing to remove a folder outside ${this.baseDir}: ${rootDir}`);
    }
    await rm(rootDir, { recursive: true, force: true });
  }
}

/**
 * Chooses the sandbox for a harness: Omega's own local provider everywhere except Windows.
 * @param {string} harnessDir
 * @param {NodeJS.Platform} [platform]
 */
export function sandboxFor(harnessDir, platform = process.platform) {
  return platform === "win32"
    ? new WorkspaceOnlyProvider({ baseDir: path.join(harnessDir, "workspaces") })
    : "local";
}
