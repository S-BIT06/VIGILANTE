// @ts-check
import { createPool } from "../../src/shared/db.js";
import { migrate } from "../../src/shared/migrate.js";

/**
 * Test support, not a test: a private PostgreSQL schema, migrated, so a test that lists every
 * running job or every online worker never sees rows of tests running in other processes.
 * Code under test gets `url`, which points the connection's search_path at the schema.
 * @param {string} databaseUrl The shared test database.
 * @param {string} prefix Schema name prefix.
 * @returns {Promise<{ pool: import("pg").Pool, url: string, schema: string, drop: () => Promise<void> }>}
 */
export async function createIsolatedDatabase(databaseUrl, prefix) {
  const schema = `${prefix}_${process.pid}_${Date.now()}`;
  const admin = createPool(databaseUrl);
  await admin.query(`CREATE SCHEMA ${schema}`);
  const url = new URL(databaseUrl);
  url.searchParams.set("options", `-c search_path=${schema}`);
  const pool = createPool(url.toString());
  await migrate(pool);
  return {
    pool,
    url: url.toString(),
    schema,
    drop: async () => {
      await pool.end();
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await admin.end();
    }
  };
}
