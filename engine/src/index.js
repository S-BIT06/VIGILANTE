import path from "node:path";
import { defineHarness } from "@future-agi/omega-sdk";
import { defineNightShiftAgent } from "./agents/nightShiftAgent.js";
import { sandboxFor } from "./sandbox/workspaceOnlyProvider.js";

const runsDir = path.resolve(process.env.OMEGA_RUNS_DIR ?? "runs");
const harnessDir = path.resolve(process.env.OMEGA_HARNESS_DIR ?? ".omega/night-shift");

const harness = await defineHarness({
  name: "vigilante-engine",
  rootDir: harnessDir,
  sandbox: sandboxFor(harnessDir)
}).start();
try {
  const result = await defineNightShiftAgent(harness, { runsDir }).start();
  if (result.record.status === "stopped" && !result.error) {
    console.log(`Night shift log written: ${result.value.filePath}`);
  } else {
    console.error(`Night shift agent ended as ${result.record.status}:`, result.error);
    process.exitCode = 1;
  }
} finally {
  await harness.stop();
}
