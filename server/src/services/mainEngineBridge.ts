import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { Pool } from 'pg';
import { config } from '../config.js';

export interface MainEngineStatus {
  engineDir: string | null;
  engineSource: 'env' | 'D:\\projects\\VIGILANTE-main' | 'embedded_engine' | 'missing';
  scriptsPresent: boolean;
  databaseConfigured: boolean;
  postgresConnected: boolean;
  migrationsApplied: string[];
  mode: 'main_postgres_live' | 'sqlite_omega_fallback';
  activeMainJob: {
    id: string;
    repo: string;
    status: string;
    windowStart: string;
    windowEnd: string;
    budgetUsd: number;
    stopReason: string | null;
    createdAt: string;
  } | null;
  workers: Array<{
    id: string;
    host: string | null;
    lastSeen: string;
    tirionOk: boolean;
    vortexOk: boolean;
  }>;
  recentTasks: Array<{
    id: string;
    file: string;
    status: string;
    step: string | null;
    attempts: number;
    prUrl: string | null;
    costUsd: number | null;
  }>;
  recentEvents: Array<{
    id: string;
    kind: string;
    worker: string | null;
    at: string;
  }>;
  runLogs: string[];
  note: string;
}

const REQUIRED_SCRIPTS = [
  'src/control/prescan.js',
  'src/control/jobCli.js',
  'src/control/scheduler.js',
  'src/control/planner.js',
  'src/control/reporter.js',
  'src/worker/main.js',
  'src/shared/migrate.js',
];

function isValidEngineDir(dir: string): boolean {
  if (!dir || !fs.existsSync(dir)) return false;
  return fs.existsSync(path.join(dir, 'package.json')) && fs.existsSync(path.join(dir, 'src/control/jobCli.js'));
}

/** Resolves the origin/main ("Vigilante") engine directory from env, D:\projects\VIGILANTE-main, or ./engine. */
export function resolveMainEngineDir(): {
  dir: string | null;
  source: MainEngineStatus['engineSource'];
} {
  if (config.mainEngineDir && isValidEngineDir(config.mainEngineDir)) {
    return { dir: path.resolve(config.mainEngineDir), source: 'env' };
  }

  const externalMain = 'D:\\projects\\VIGILANTE-main';
  if (isValidEngineDir(externalMain)) {
    return { dir: externalMain, source: 'D:\\projects\\VIGILANTE-main' };
  }

  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(process.cwd(), 'engine'),
    path.resolve(process.cwd(), '../engine'),
    path.resolve(here, '../../../engine'),
  ];
  for (const candidate of candidates) {
    if (isValidEngineDir(candidate)) {
      return { dir: candidate, source: 'embedded_engine' };
    }
  }

  return { dir: null, source: 'missing' };
}

function listRunLogs(engineDir: string | null): string[] {
  if (!engineDir) return [];
  const runsDir = path.join(engineDir, 'runs');
  if (!fs.existsSync(runsDir)) return [];
  return fs
    .readdirSync(runsDir)
    .filter((f) => f.endsWith('.log') || f.endsWith('.md') || f.endsWith('.json'))
    .sort()
    .reverse()
    .slice(0, 8);
}

/** Opens a short-lived PostgreSQL connection pool with conservative timeouts so offline Docker never blocks UI requests. */
export function createMainPool(connectionString = config.mainDatabaseUrl): Pool | null {
  if (!connectionString) return null;
  return new Pool({
    connectionString,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 2000,
    max: 3,
  });
}

/** Checks connectivity and state of the origin/main PostgreSQL + Omega + Tirion engine. */
export async function getMainEngineStatus(): Promise<MainEngineStatus> {
  const resolved = resolveMainEngineDir();
  const scriptsPresent =
    Boolean(resolved.dir) &&
    REQUIRED_SCRIPTS.every((rel) => fs.existsSync(path.join(resolved.dir!, rel)));
  const runLogs = listRunLogs(resolved.dir);

  const baseStatus: MainEngineStatus = {
    engineDir: resolved.dir,
    engineSource: resolved.source,
    scriptsPresent,
    databaseConfigured: Boolean(config.mainDatabaseUrl),
    postgresConnected: false,
    migrationsApplied: [],
    mode: 'sqlite_omega_fallback',
    activeMainJob: null,
    workers: [],
    recentTasks: [],
    recentEvents: [],
    runLogs,
    note: '',
  };

  if (!config.mainDatabaseUrl) {
    baseStatus.note =
      'Set MAIN_DATABASE_URL (or start Docker Postgres via engine/docker-compose.yml) to switch from local SQLite Omega mode to live main PostgreSQL workers.';
    return baseStatus;
  }

  const pool = createMainPool();
  if (!pool) return baseStatus;

  try {
    await pool.query('SELECT 1');
    baseStatus.postgresConnected = true;

    const migTable = await pool.query<{ exists: boolean }>(
      `SELECT to_regclass('public.schema_migrations') IS NOT NULL AS exists`,
    );
    if (migTable.rows[0]?.exists) {
      const migs = await pool.query<{ version: string }>(
        `SELECT version FROM schema_migrations ORDER BY version ASC`,
      );
      baseStatus.migrationsApplied = migs.rows.map((r) => r.version);
    }

    const jobsTable = await pool.query<{ exists: boolean }>(
      `SELECT to_regclass('public.jobs') IS NOT NULL AS exists`,
    );
    if (!jobsTable.rows[0]?.exists) {
      baseStatus.note =
        'PostgreSQL connected, but main schema migrations have not been applied yet. Click Run Migrations to initialize jobs/tasks/workers tables.';
      return baseStatus;
    }

    baseStatus.mode = 'main_postgres_live';
    baseStatus.note = 'Connected to main PostgreSQL control plane (Omega + Tirion backend live).';

    const jobRes = await pool.query<{
      id: string;
      repo: string;
      status: string;
      window_start: string;
      window_end: string;
      budget_usd: string | number;
      stop_reason: string | null;
      created_at: string;
    }>(
      `SELECT id::text, repo, status, window_start::text, window_end::text, budget_usd, stop_reason, created_at::text
       FROM jobs
       ORDER BY id DESC
       LIMIT 1`,
    );

    const latestJob = jobRes.rows[0];
    if (latestJob) {
      baseStatus.activeMainJob = {
        id: latestJob.id,
        repo: latestJob.repo,
        status: latestJob.status,
        windowStart: latestJob.window_start,
        windowEnd: latestJob.window_end,
        budgetUsd: Number(latestJob.budget_usd),
        stopReason: latestJob.stop_reason,
        createdAt: latestJob.created_at,
      };
    }

    const workersRes = await pool.query<{
      id: string;
      host: string | null;
      last_seen: string;
      tirion_ok: boolean;
      vortex_ok: boolean;
    }>(`SELECT id, host, last_seen::text, tirion_ok, vortex_ok FROM workers ORDER BY last_seen DESC LIMIT 10`);
    baseStatus.workers = workersRes.rows.map((w) => ({
      id: w.id,
      host: w.host,
      lastSeen: w.last_seen,
      tirionOk: Boolean(w.tirion_ok),
      vortexOk: Boolean(w.vortex_ok),
    }));

    const tasksRes = await pool.query<{
      id: string;
      file: string;
      status: string;
      step: string | null;
      attempts: number;
      pr_url: string | null;
      cost_usd: string | number | null;
    }>(
      `SELECT id::text, file, status, step, attempts, pr_url, cost_usd
       FROM tasks
       ORDER BY updated_at DESC
       LIMIT 12`,
    );
    baseStatus.recentTasks = tasksRes.rows.map((t) => ({
      id: t.id,
      file: t.file,
      status: t.status,
      step: t.step,
      attempts: Number(t.attempts),
      prUrl: t.pr_url,
      costUsd: t.cost_usd !== null ? Number(t.cost_usd) : null,
    }));

    const eventsRes = await pool.query<{
      id: string;
      kind: string;
      worker: string | null;
      at: string;
    }>(`SELECT id::text, kind, worker, at::text FROM events ORDER BY id DESC LIMIT 12`);
    baseStatus.recentEvents = eventsRes.rows;

    return baseStatus;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to reach PostgreSQL';
    baseStatus.note = `PostgreSQL offline (${message}). Running seamlessly on local SQLite Omega engine until Postgres starts.`;
    return baseStatus;
  } finally {
    await pool.end().catch(() => undefined);
  }
}

/** Runs origin/main db/migrations/*.sql against MAIN_DATABASE_URL using main's migrate module. */
export async function runMainMigrations(): Promise<{ applied: string[]; count: number }> {
  const { dir } = resolveMainEngineDir();
  if (!dir) {
    throw new Error('Main engine directory not found.');
  }
  const pool = createMainPool();
  if (!pool) {
    throw new Error('MAIN_DATABASE_URL is not set.');
  }

  try {
    const migrateModUrl = pathToFileURL(path.join(dir, 'src/shared/migrate.js')).href;
    const mod = (await import(migrateModUrl)) as {
      migrate: (p: Pool, opts?: { dir?: string }) => Promise<string[]>;
    };
    const migrationsDir = path.join(dir, 'db/migrations');
    const applied = await mod.migrate(pool, { dir: migrationsDir });
    return { applied, count: applied.length };
  } finally {
    await pool.end().catch(() => undefined);
  }
}

/** Submits and starts a corresponding job row in origin/main PostgreSQL when connected. */
export async function syncShiftStartToMainEngine(input: {
  repoFullName: string;
  branch: string;
  windowMinutes: number;
  budgetLimitUsd: number;
  allowedRules: string[];
  excludedFiles: string[];
  isDryRun: boolean;
}): Promise<string | null> {
  if (!config.mainDatabaseUrl) return null;
  const pool = createMainPool();
  if (!pool) return null;

  try {
    await pool.query('SELECT 1');
    const tableCheck = await pool.query<{ exists: boolean }>(
      `SELECT to_regclass('public.jobs') IS NOT NULL AS exists`,
    );
    if (!tableCheck.rows[0]?.exists) return null;

    const now = new Date();
    const endsAt = new Date(now.getTime() + input.windowMinutes * 60 * 1000);
    const inserted = await pool.query<{ id: string }>(
      `INSERT INTO jobs (repo, window_start, window_end, budget_usd, answers, status)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6)
       RETURNING id::text`,
      [
        input.repoFullName,
        now.toISOString(),
        endsAt.toISOString(),
        input.budgetLimitUsd,
        JSON.stringify({
          branch: input.branch,
          allowedRules: input.allowedRules,
          excludedFiles: input.excludedFiles,
          dryRun: input.isDryRun,
          source: 'vigilante-ui',
        }),
        input.isDryRun ? 'submitted' : 'running',
      ],
    );

    const jobId = inserted.rows[0]?.id ?? null;
    if (jobId && process.env.MAIN_SPAWN_WORKERS === 'true') {
      const { dir } = resolveMainEngineDir();
      if (dir) {
        const child = spawn(
          process.execPath,
          ['--env-file-if-exists=.env', 'src/control/scheduler.js'],
          {
            cwd: dir,
            detached: true,
            stdio: 'ignore',
            env: {
              ...process.env,
              DATABASE_URL: config.mainDatabaseUrl,
              GITHUB_REPO: input.repoFullName,
              BUDGET_USD: String(input.budgetLimitUsd),
            },
          },
        );
        child.unref();
      }
    }

    return jobId;
  } catch {
    return null;
  } finally {
    await pool.end().catch(() => undefined);
  }
}

/** Marks a linked origin/main PostgreSQL job as stopped safely at the next checkpoint. */
export async function syncShiftStopToMainEngine(mainJobId: string | null | undefined): Promise<void> {
  if (!mainJobId || !config.mainDatabaseUrl) return;
  const pool = createMainPool();
  if (!pool) return;

  try {
    await pool.query(
      `UPDATE jobs SET status = 'stopped', stop_reason = 'user_safe_stop' WHERE id = $1 AND status IN ('pending', 'submitted', 'running')`,
      [Number(mainJobId)],
    );
  } catch {
    // Graceful no-op when PostgreSQL is unavailable
  } finally {
    await pool.end().catch(() => undefined);
  }
}

export interface MainEngineProofResult {
  summary: {
    jobId: string;
    repo: string;
    status: string;
    stopReason: string | null;
    budgetUsd: number;
    totalCostUsd: number;
    earliestTimestamp: string | null;
    latestTimestamp: string | null;
    elapsedMs: number;
    elapsedHours: number;
    reachedSixHours: boolean;
    eventCount: number;
    logHeartbeatCount: number;
    workerCount: number;
    taskCounts: Record<string, number>;
    prsOpened: Array<{ id: string; file: string; prUrl: string }>;
  };
  markdown: string;
}

/** Generates a submission-ready continuous runtime proof from the connected main PostgreSQL database. */
export async function getMainEngineProof(jobId?: string): Promise<MainEngineProofResult> {
  const { dir } = resolveMainEngineDir();
  if (!dir) {
    throw new Error('Main engine directory not found.');
  }
  const pool = createMainPool();
  if (!pool) {
    throw new Error('MAIN_DATABASE_URL is not configured.');
  }

  try {
    const jobRes = jobId
      ? await pool.query(`SELECT * FROM jobs WHERE id = $1 LIMIT 1`, [Number(jobId)])
      : await pool.query(`SELECT * FROM jobs ORDER BY id DESC LIMIT 1`);
    const job = jobRes.rows[0];
    if (!job) {
      throw new Error(jobId ? `Job #${jobId} not found in PostgreSQL.` : 'No jobs found in PostgreSQL yet.');
    }

    const [tasksRes, eventsRes, workersRes] = await Promise.all([
      pool.query(
        `SELECT id, file, status, step, attempts, pr_url, cost_usd, updated_at FROM tasks WHERE job_id = $1 ORDER BY id ASC`,
        [job.id],
      ),
      pool.query(`SELECT id, kind, worker, at FROM events WHERE job_id = $1 ORDER BY id ASC`, [job.id]),
      pool.query(`SELECT id, host, last_seen, tirion_ok, vortex_ok FROM workers`),
    ]);

    const proofModUrl = pathToFileURL(path.join(dir, 'scripts/export-run-proof.js')).href;
    const mod = (await import(proofModUrl)) as {
      buildProofReport: (input: Record<string, unknown>) => MainEngineProofResult['summary'];
      formatProofMarkdown: (summary: MainEngineProofResult['summary']) => string;
    };

    const summary = mod.buildProofReport({
      job,
      tasks: tasksRes.rows,
      events: eventsRes.rows,
      workers: workersRes.rows,
    });
    const markdown = mod.formatProofMarkdown(summary);
    return { summary, markdown };
  } finally {
    await pool.end().catch(() => undefined);
  }
}
