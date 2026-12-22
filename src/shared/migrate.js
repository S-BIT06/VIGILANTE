// @ts-check
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadDatabaseUrl } from "./config.js";
import { createPool } from "./db.js";
import { createLogger } from "./logger.js";

export const DEFAULT_MIGRATIONS_DIR = fileURLToPath(new URL("../../db/migrations", import.meta.url));

// Arbitrary constant: concurrent migrate runs take this advisory lock, so only one applies files at a time.
const MIGRATION_LOCK_KEY = 7_411_021;

/**
 * @param {string} dir
 * @returns {Promise<string[]>} Migration file names in the order they must run.
 */
async function listMigrationFiles(dir) {
  const names = await readdir(dir);
  return names.filter((name) => name.endsWith(".sql")).sort();
}

/**
 * Applies one file in its own transaction unless it was applied before.
 * @param {import("pg").Pool} pool
 * @param {string} dir
 * @param {string} version File name, used as the version.
 * @returns {Promise<boolean>} True when the file was applied now.
 */
async function applyMigration(pool, dir, version) {
  const sql = await readFile(path.join(dir, version), "utf8");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1)", [MIGRATION_LOCK_KEY]);
    await client.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
         version text PRIMARY KEY,
         applied_at timestamptz NOT NULL DEFAULT now()
       )`
    );
    const done = await client.query("SELECT 1 FROM schema_migrations WHERE version = $1", [version]);
    if (done.rowCount === 1) {
      await client.query("COMMIT");
      return false;
    }
    await client.query(sql);
    await client.query("INSERT INTO schema_migrations (version) VALUES ($1)", [version]);
    await client.query("COMMIT");
    return true;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Applies every db/migrations/*.sql file in name order, each in a transaction, once only.
 * A failing file rolls back and stops the run; files before it stay applied.
 * @param {import("pg").Pool} pool
 * @param {{ dir?: string }} [options]
 * @returns {Promise<string[]>} Versions applied by this call.
 */
export async function migrate(pool, { dir = DEFAULT_MIGRATIONS_DIR } = {}) {
  const applied = [];
  for (const version of await listMigrationFiles(dir)) {
    if (await applyMigration(pool, dir, version)) {
      applied.push(version);
    }
  }
  return applied;
}

/**
 * Entry point of `npm run migrate`.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Promise<string[]>}
 */
export async function main(env = process.env) {
  const log = createLogger({ component: "migrate" });
  const pool = createPool(loadDatabaseUrl(env));
  try {
    const applied = await migrate(pool);
    log.info("migrations applied", { applied, count: applied.length });
    return applied;
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    createLogger({ component: "migrate" }).error("migrate failed", { err: error });
    process.exitCode = 1;
  });
}
