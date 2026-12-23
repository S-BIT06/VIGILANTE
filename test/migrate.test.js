// @ts-check
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadDatabaseUrl } from "../src/shared/config.js";
import { createPool } from "../src/shared/db.js";
import { DEFAULT_MIGRATIONS_DIR, main, migrate } from "../src/shared/migrate.js";

/** @returns {string|undefined} */
function findDatabaseUrl() {
  try {
    return loadDatabaseUrl();
  } catch {
    return undefined;
  }
}

const databaseUrl = findDatabaseUrl();
const skip = databaseUrl ? false : "DATABASE_URL is not set: migrate tests need a real PostgreSQL (CI always sets it)";

describe("shared/migrate", { skip }, () => {
  /** @type {import("pg").Pool} */
  let admin;
  /** @type {string[]} */
  const schemas = [];
  /** @type {string[]} */
  const dirs = [];
  /** @type {import("pg").Pool[]} */
  const pools = [];

  before(() => {
    admin = createPool(/** @type {string} */ (databaseUrl));
  });

  after(async () => {
    await Promise.all(pools.map((pool) => pool.end()));
    for (const schema of schemas) {
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    }
    await admin.end();
    await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
  });

  /**
   * A pool whose search_path is a private schema, so each test migrates a clean database.
   * @returns {Promise<{ pool: import("pg").Pool, schema: string }>}
   */
  async function createIsolatedPool() {
    const schema = `migrate_test_${process.pid}_${schemas.length}`;
    schemas.push(schema);
    await admin.query(`CREATE SCHEMA ${schema}`);
    const pool = createPool(/** @type {string} */ (databaseUrl), { options: `-c search_path=${schema}` });
    pools.push(pool);
    return { pool, schema };
  }

  /**
   * @param {Record<string, string>} files
   * @returns {Promise<string>}
   */
  async function createMigrationsDir(files) {
    const dir = await mkdtemp(path.join(tmpdir(), "migrations-"));
    dirs.push(dir);
    for (const [name, sql] of Object.entries(files)) {
      await writeFile(path.join(dir, name), sql);
    }
    return dir;
  }

  /**
   * @param {string} schema
   * @returns {Promise<string[]>}
   */
  async function listTables(schema) {
    const { rows } = await admin.query(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = $1 ORDER BY table_name",
      [schema]
    );
    return rows.map((row) => row.table_name);
  }

  it("applies the real migrations once and creates the task list schema", async () => {
    const { pool, schema } = await createIsolatedPool();
    assert.deepEqual(await migrate(pool), ["001_init.sql", "002_omega_workflow.sql", "003_control.sql", "004_reports.sql", "005_control_beat.sql", "006_app_settings.sql"]);
    assert.deepEqual(await listTables(schema), ["app_settings", "control_beat", "events", "jobs", "omega_tool_journal", "omega_workflow_runs", "plan_runs", "report_runs", "schema_migrations", "task_issues", "tasks", "workers"]);
    const { rows } = await pool.query("SELECT version FROM schema_migrations ORDER BY version");
    assert.deepEqual(rows, [{ version: "001_init.sql" }, { version: "002_omega_workflow.sql" }, { version: "003_control.sql" }, { version: "004_reports.sql" }, { version: "005_control_beat.sql" }, { version: "006_app_settings.sql" }]);
    assert.deepEqual(await migrate(pool), []);
  });

  it("adds the claims and deferred columns to the section 5 schema", async () => {
    const { pool, schema } = await createIsolatedPool();
    await migrate(pool);
    const { rows } = await admin.query(
      `SELECT table_name, column_name, column_default, is_nullable FROM information_schema.columns
       WHERE table_schema = $1 AND column_name IN ('claims', 'deferred')`,
      [schema]
    );
    const byTable = Object.fromEntries(rows.map((row) => [row.table_name, row]));
    assert.equal(byTable.tasks.column_name, "claims");
    assert.equal(byTable.tasks.column_default, "0");
    assert.equal(byTable.tasks.is_nullable, "NO");
    assert.equal(byTable.task_issues.column_name, "deferred");
    assert.equal(byTable.task_issues.column_default, "false");
    assert.equal(byTable.task_issues.is_nullable, "NO");
  });

  it("runs files in name order and ignores files that are not .sql", async () => {
    const { pool } = await createIsolatedPool();
    const dir = await createMigrationsDir({
      "002_second.sql": "INSERT INTO order_log VALUES ('second');",
      "001_first.sql": "CREATE TABLE order_log (name text); INSERT INTO order_log VALUES ('first');",
      "notes.txt": "not a migration"
    });
    assert.deepEqual(await migrate(pool, { dir }), ["001_first.sql", "002_second.sql"]);
    const { rows } = await pool.query("SELECT name FROM order_log");
    assert.deepEqual(rows.map((row) => row.name), ["first", "second"]);
  });

  it("applies only files added since the last run", async () => {
    const { pool } = await createIsolatedPool();
    const dir = await createMigrationsDir({ "001_a.sql": "CREATE TABLE a (id int);" });
    assert.deepEqual(await migrate(pool, { dir }), ["001_a.sql"]);
    await writeFile(path.join(dir, "002_b.sql"), "CREATE TABLE b (id int);");
    assert.deepEqual(await migrate(pool, { dir }), ["002_b.sql"]);
  });

  it("rolls back a failing file, records nothing for it and stops the run", async () => {
    const { pool, schema } = await createIsolatedPool();
    const dir = await createMigrationsDir({
      "001_ok.sql": "CREATE TABLE ok_table (id int);",
      "002_bad.sql": "CREATE TABLE half_done (id int); SELECT * FROM missing_table;",
      "003_never.sql": "CREATE TABLE never_run (id int);"
    });
    await assert.rejects(migrate(pool, { dir }), /missing_table/);
    assert.deepEqual(await listTables(schema), ["ok_table", "schema_migrations"]);
    const { rows } = await pool.query("SELECT version FROM schema_migrations");
    assert.deepEqual(rows, [{ version: "001_ok.sql" }]);
  });

  it("applies each file once when two runs start together", async () => {
    const { pool } = await createIsolatedPool();
    const results = await Promise.all([migrate(pool), migrate(pool)]);
    assert.equal(results.flat().length, 6, "each of the six shipped files is applied by exactly one of the runs");
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM schema_migrations");
    assert.equal(rows[0].n, 6);
  });

  it("ships the db/migrations folder with an initial file", () => {
    assert.ok(DEFAULT_MIGRATIONS_DIR.endsWith(path.join("db", "migrations")));
  });

  it("main runs the migrations for the configured database", async () => {
    const applied = await main({ DATABASE_URL: databaseUrl });
    assert.ok(Array.isArray(applied));
    assert.deepEqual(await main({ DATABASE_URL: databaseUrl }), []);
  });

  it("main refuses to run without DATABASE_URL", async () => {
    await assert.rejects(main({}), /DATABASE_URL/);
  });
});
