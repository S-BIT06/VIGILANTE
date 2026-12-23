import Database from 'better-sqlite3';
import { drizzle, BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import * as schema from './schema.js';
import { config } from '../config.js';

export type VigilanteDb = BetterSQLite3Database<typeof schema>;

export interface DbContext {
  sqlite: Database.Database;
  db: VigilanteDb;
}

const INIT_SQL = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE,
  gmail_verified_at TEXT,
  password_hash TEXT,
  display_name TEXT NOT NULL,
  github_user_id TEXT UNIQUE,
  github_username TEXT,
  github_avatar_url TEXT,
  google_user_id TEXT UNIQUE,
  google_avatar_url TEXT,
  default_github_owner TEXT,
  developer_mode_enabled INTEGER NOT NULL DEFAULT 0,
  tour_completed_at TEXT,
  created_at TEXT NOT NULL,
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  csrf_token TEXT NOT NULL,
  remember_me INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  user_agent TEXT,
  ip_hash TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  payload_json TEXT,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS encrypted_credentials (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  provider TEXT,
  model_name TEXT,
  custom_endpoint TEXT,
  ciphertext TEXT NOT NULL,
  iv TEXT NOT NULL,
  auth_tag TEXT NOT NULL,
  last4 TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS repositories (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  github_owner TEXT NOT NULL,
  github_name TEXT NOT NULL,
  full_name TEXT NOT NULL,
  default_branch TEXT NOT NULL DEFAULT 'main',
  selected_branch TEXT NOT NULL DEFAULT 'main',
  sonar_project_key TEXT,
  sonar_org TEXT,
  allowed_rules_json TEXT NOT NULL,
  excluded_paths_json TEXT NOT NULL,
  rejected_patterns_json TEXT NOT NULL DEFAULT '[]',
  is_default_from_github INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS pre_scans (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  checks_json TEXT NOT NULL,
  issues_summary_json TEXT NOT NULL,
  estimated_minutes INTEGER NOT NULL DEFAULT 0,
  estimated_cost_usd REAL NOT NULL DEFAULT 0,
  clarifications_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS night_shifts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  is_dry_run INTEGER NOT NULL DEFAULT 0,
  config_json TEXT NOT NULL,
  budget_spent_usd REAL NOT NULL DEFAULT 0,
  tokens_used INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  completed_at TEXT,
  stop_requested_at TEXT,
  checkpoint_seq INTEGER NOT NULL DEFAULT 0,
  main_job_id TEXT,
  error_summary TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS shift_tasks (
  id TEXT PRIMARY KEY,
  shift_id TEXT NOT NULL REFERENCES night_shifts(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  sonar_issue_key TEXT NOT NULL,
  sonar_rule TEXT NOT NULL,
  sonar_message TEXT NOT NULL,
  file_path TEXT NOT NULL,
  line_number INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  crash_recovery_count INTEGER NOT NULL DEFAULT 0,
  assigned_worker_id TEXT,
  model_used TEXT,
  tokens_used INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,
  diff_text TEXT,
  test_output TEXT,
  quality_gate_status TEXT,
  issue_gone INTEGER NOT NULL DEFAULT 0,
  failure_reason TEXT,
  user_action_hint TEXT,
  pr_id TEXT,
  checkpoint_state_json TEXT NOT NULL DEFAULT '{}',
  trace_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS shift_events (
  id TEXT PRIMARY KEY,
  shift_id TEXT NOT NULL REFERENCES night_shifts(id) ON DELETE CASCADE,
  task_id TEXT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  title TEXT NOT NULL,
  detail TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workers (
  id TEXT PRIMARY KEY,
  slot_name TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL,
  current_shift_id TEXT,
  current_task_id TEXT,
  last_heartbeat_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS pull_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  shift_id TEXT NOT NULL REFERENCES night_shifts(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL,
  github_pr_number INTEGER,
  github_url TEXT,
  branch_name TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  evidence_json TEXT NOT NULL,
  rejection_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS morning_reports (
  id TEXT PRIMARY KEY,
  shift_id TEXT NOT NULL REFERENCES night_shifts(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  summary_json TEXT NOT NULL,
  markdown_content TEXT NOT NULL,
  featured_public INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notification_preferences (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  email_night_finished INTEGER NOT NULL DEFAULT 1,
  email_needs_you INTEGER NOT NULL DEFAULT 1,
  email_budget_reached INTEGER NOT NULL DEFAULT 1,
  schedule_enabled INTEGER NOT NULL DEFAULT 0,
  schedule_cron TEXT NOT NULL DEFAULT '0 1 * * *',
  schedule_window_minutes INTEGER NOT NULL DEFAULT 360,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  shift_id TEXT,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  read_at TEXT,
  created_at TEXT NOT NULL
);
`;

export function createDatabase(dbPath = config.databasePath): DbContext {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const sqlite = new Database(dbPath);
  sqlite.exec(INIT_SQL);

  // Backfill new columns on existing local databases safely
  const userCols = sqlite
    .prepare(`PRAGMA table_info(users)`)
    .all() as Array<{ name: string }>;
  const userColSet = new Set(userCols.map((c) => c.name));
  if (!userColSet.has('google_user_id')) {
    sqlite.exec(`ALTER TABLE users ADD COLUMN google_user_id TEXT`);
  }
  if (!userColSet.has('google_avatar_url')) {
    sqlite.exec(`ALTER TABLE users ADD COLUMN google_avatar_url TEXT`);
  }
  sqlite.exec(
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_user_id ON users(google_user_id)`,
  );

  const shiftCols = sqlite
    .prepare(`PRAGMA table_info(night_shifts)`)
    .all() as Array<{ name: string }>;
  if (!shiftCols.some((c) => c.name === 'main_job_id')) {
    sqlite.exec(`ALTER TABLE night_shifts ADD COLUMN main_job_id TEXT`);
  }

  const now = new Date().toISOString();
  const seedWorker = sqlite.prepare(
    `INSERT OR IGNORE INTO workers (id, slot_name, status, last_heartbeat_at) VALUES (?, ?, 'online', ?)`,
  );
  seedWorker.run('worker-omega-1', 'omega-coordinator', now);
  seedWorker.run('worker-tirion-1', 'tirion-1', now);

  const db = drizzle(sqlite, { schema });
  return { sqlite, db };
}
