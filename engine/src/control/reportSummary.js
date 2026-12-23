// @ts-check
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { tirionEnvFrom } from "../worker/executor.js";
import { modelArgs } from "../worker/modelRotation.js";
import { runTirion } from "../worker/tirion.js";

/**
 * The Reporter's one small model call (docs/ARCHITECTURE.md section 3). It is optional: with no
 * model in TIRION_MODELS there is no call, and a failed call gives no summary. The facts go in as
 * text and the model may only restate them.
 */

export const SUMMARY_TIMEOUT_SEC = 120;
const SUMMARY_MAX_CHARS = 1500;

const INSTRUCTIONS = [
  "Below is the machine-written morning report of an overnight run that fixes SonarQube issues.",
  "Write a summary of at most five sentences for the developer who reads it first thing in the morning.",
  "Use only the numbers and names in the report. Do not add numbers, do not guess causes, and do not use tools or edit files.",
  "Start your answer with the summary itself, with no preface."
].join("\n");

/**
 * @typedef {Object} SummaryOptions
 * @property {ReadonlyArray<import("../shared/config.js").ModelChoice>} models TIRION_MODELS. The first one is used.
 * @property {NodeJS.ProcessEnv} [env]
 * @property {typeof runTirion} [run] Replaces the real Tirion, for tests.
 */

/**
 * @param {SummaryOptions} options
 * @returns {((facts: string) => Promise<string|null>)|undefined} Undefined when no model is configured.
 */
export function createTirionSummarizer({ models, env = process.env, run = runTirion }) {
  if (models.length === 0) return undefined;
  return async (facts) => {
    const dir = await mkdtemp(path.join(tmpdir(), "vigilante-report-"));
    try {
      const promptPath = path.join(dir, "prompt.txt");
      await writeFile(promptPath, `${INSTRUCTIONS}\n\n${facts}\n`);
      const result = await run({
        promptPath,
        cwd: dir,
        timeoutSec: SUMMARY_TIMEOUT_SEC,
        accessArgs: ["--access", "workspace", ...modelArgs(models[0])],
        env: tirionEnvFrom(env)
      });
      if (result.kind !== "ok") return null;
      const text = result.finalText.trim();
      return text === "" ? null : text.slice(0, SUMMARY_MAX_CHARS);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };
}
