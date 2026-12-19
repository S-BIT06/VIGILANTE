// @ts-check
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * The worker's local saved state, kept next to its Omega harness (cookbook recipes 39 and 52: write
 * a temporary file, then rename it, so a kill in the middle of a write leaves the last state whole).
 * It only says what this machine was doing. After a restart it tells the worker that a task it
 * claims again was its own, so the takeover is logged as a restart. The tasks row in PostgreSQL
 * stays the source of truth: nothing decides from this file alone.
 */

export const STATE_FILE_NAME = "worker-state.json";

/**
 * @typedef {Object} LocalProgress
 * @property {string} taskId
 * @property {string} ticket
 * @property {string|null} step Last step written to the tasks row.
 * @property {string|null} branch
 * @property {string|null} commit
 * @property {string} savedAt ISO time.
 */

/**
 * @param {string} dir Folder that holds the state file. Created when missing.
 */
export function createLocalState(dir) {
  const file = path.join(dir, STATE_FILE_NAME);

  /**
   * @param {Omit<LocalProgress, "savedAt">} progress
   * @returns {Promise<void>}
   */
  async function save(progress) {
    await mkdir(dir, { recursive: true });
    const temporary = `${file}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify({ ...progress, savedAt: new Date().toISOString() }));
    await rename(temporary, file);
  }

  /**
   * @returns {Promise<LocalProgress|null>} Null when there is no state, or it cannot be read.
   */
  async function load() {
    try {
      const parsed = JSON.parse(await readFile(file, "utf8"));
      return typeof parsed?.taskId === "string" ? parsed : null;
    } catch {
      return null;
    }
  }

  /** @returns {Promise<void>} */
  async function clear() {
    await rm(file, { force: true });
  }

  return { save, load, clear };
}
