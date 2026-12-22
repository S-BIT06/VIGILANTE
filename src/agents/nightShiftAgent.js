import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

export const NIGHT_SHIFT_MESSAGE = "hello night shift";

/**
 * Builds a log file name from a timestamp. Colons are replaced so the name is valid on Windows.
 * @param {Date} date
 * @returns {string}
 */
export function logFileName(date) {
  return `night-shift-${date.toISOString().replaceAll(":", "-")}.log`;
}

/**
 * Writes one timestamped "hello night shift" log file into `runsDir`, creating the folder if needed.
 * Refuses to overwrite an existing file.
 * @param {{ runsDir: string, now?: Date }} options
 * @returns {Promise<{ filePath: string, line: string }>}
 */
export async function writeNightShiftLog({ runsDir, now = new Date() }) {
  await mkdir(runsDir, { recursive: true });
  const filePath = path.join(runsDir, logFileName(now));
  const line = `[${now.toISOString()}] ${NIGHT_SHIFT_MESSAGE}\n`;
  await writeFile(filePath, line, { encoding: "utf8", flag: "wx" });
  return { filePath, line };
}

/**
 * Defines the night shift greeter as a governed Omega agent process on a started harness.
 * Nothing runs until `start()` is called on the returned handle.
 * @param {import("@future-agi/omega-sdk").HarnessHandle} harness
 * @param {{ runsDir: string, clock?: () => Date }} options
 */
export function defineNightShiftAgent(harness, { runsDir, clock = () => new Date() }) {
  return harness.defineAgentProcess({
    name: "night-shift-greeter",
    duty: "Write a timestamped hello night shift log to the runs folder.",
    scopes: ["fs:runs"],
    main: async (ctx) => {
      const result = await writeNightShiftLog({ runsDir, now: clock() });
      ctx.log("wrote night shift log", { filePath: result.filePath });
      return result;
    }
  });
}
