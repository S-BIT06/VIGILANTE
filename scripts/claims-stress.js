// @ts-check
// Runs the concurrent-claim test several times in a row. A run counts only if that test
// actually ran and passed: a skipped suite or a name that matches nothing fails the script.
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { loadDatabaseUrl } from "../src/shared/config.js";
import { createLogger } from "../src/shared/logger.js";

const RUNS = 10;
const TEST_FILE = "test/db.test.js";
const TEST_NAME = "concurrent claims never return the same task";

/**
 * @param {string} tap Output of `node --test --test-reporter=tap`.
 * @returns {{ pass: number, fail: number, skipped: number }} Counters from the summary; missing ones are 0.
 */
export function parseTapSummary(tap) {
  /** @param {string} name */
  const count = (name) => Number(new RegExp(`^# ${name} (\\d+)$`, "m").exec(tap)?.[1] ?? 0);
  return { pass: count("pass"), fail: count("fail"), skipped: count("skipped") };
}

/**
 * @param {string} tap
 * @returns {boolean} True only when exactly one test ran, passed, and nothing failed or was skipped.
 */
export function ranConcurrentClaimTest(tap) {
  const { pass, fail, skipped } = parseTapSummary(tap);
  return pass === 1 && fail === 0 && skipped === 0;
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {number} Process exit code.
 */
export function main(env = process.env) {
  const log = createLogger({ component: "claims-stress" });
  try {
    loadDatabaseUrl(env);
  } catch {
    log.error("claims stress needs a database: DATABASE_URL is not set");
    return 1;
  }
  for (let run = 1; run <= RUNS; run += 1) {
    const result = spawnSync(
      process.execPath,
      ["--test", "--test-reporter=tap", `--test-name-pattern=${TEST_NAME}`, TEST_FILE],
      { encoding: "utf8", env }
    );
    if (result.status !== 0) {
      process.stderr.write(result.stdout ?? "");
      log.error(`claims stress: run ${run} of ${RUNS} failed`);
      return 1;
    }
    if (!ranConcurrentClaimTest(result.stdout)) {
      log.error(`claims stress: run ${run} of ${RUNS} did not run the concurrent-claim test`);
      return 1;
    }
    log.info(`claims stress: run ${run} of ${RUNS} passed`);
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
