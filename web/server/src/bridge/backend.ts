/**
 * The bridge to the SHARIK-LAYLA backend (the repository root): its PostgreSQL database, its settings
 * table and its command-line steps (pre-scan, start, stop). The web app never fixes code itself:
 * Omega agents and Tirion on the workers do, and SonarQube decides what may become a pull request.
 *
 * Environment: BACKEND_DATABASE_URL (the backend's PostgreSQL), SETTINGS_KEY (64 hex characters,
 * shared with the control process and the workers), BACKEND_APP_DIR (default /app), WEB_TARGET_DIR
 * (a checkout of the target repository for the pre-scan's planner dry run, default /data/target).
 */
import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import pg from 'pg';

const execFileAsync = promisify(execFile);

export const backendConfig = {
  databaseUrl: process.env.BACKEND_DATABASE_URL || '',
  settingsKeyHex: process.env.SETTINGS_KEY || '',
  appDir: process.env.BACKEND_APP_DIR || '/app',
  targetDir: process.env.WEB_TARGET_DIR || '/data/target',
  runsDir: process.env.BACKEND_RUNS_DIR || path.join(process.env.BACKEND_APP_DIR || '/app', 'runs'),
};

export function backendConfigured(): boolean {
  return Boolean(backendConfig.databaseUrl && /^[0-9a-fA-F]{64}$/.test(backendConfig.settingsKeyHex));
}

let pool: pg.Pool | null = null;
export function backendPool(): pg.Pool {
  if (!backendConfig.databaseUrl) throw new Error('BACKEND_DATABASE_URL is not set');
  pool ??= new pg.Pool({ connectionString: backendConfig.databaseUrl, max: 4 });
  return pool;
}

/** The variables the backend reads; the same list as src/shared/settings.js. */
export interface BackendSettings {
  GITHUB_TOKEN: string;
  GITHUB_REPO: string;
  GITHUB_OWNER: string;
  SONAR_TOKEN: string;
  SONAR_ORGANIZATION: string;
  SONAR_PROJECT_KEY: string;
  TIRION_MODELS: string;
  TIRION_PROVIDER: string;
  TIRION_API_KEY: string;
  JOB_ID?: string;
}

const SETTINGS_VARIABLES = [
  'GITHUB_TOKEN', 'GITHUB_REPO', 'GITHUB_OWNER', 'SONAR_TOKEN', 'SONAR_ORGANIZATION',
  'SONAR_PROJECT_KEY', 'TIRION_MODELS', 'TIRION_PROVIDER', 'TIRION_API_KEY', 'JOB_ID',
] as const;

function pick(values: Partial<BackendSettings>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of SETTINGS_VARIABLES) {
    const v = values[name];
    if (typeof v === 'string' && v.trim() !== '') out[name] = v.trim();
  }
  return out;
}

/** AES-256-GCM, the format src/shared/settings.js decrypts. */
export function encryptBackendSettings(values: Partial<BackendSettings>, keyHex: string) {
  const key = Buffer.from(keyHex, 'hex');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(pick(values)), 'utf8'), cipher.final()]);
  return { ciphertext: ciphertext.toString('base64'), iv: iv.toString('base64'), auth_tag: cipher.getAuthTag().toString('base64') };
}

/** Decrypts a stored row (the inverse of encryptBackendSettings). */
export function decryptBackendSettings(row: { ciphertext: string; iv: string; auth_tag: string }, keyHex: string): Record<string, string> {
  const decipher = crypto.createDecipheriv('aes-256-gcm', Buffer.from(keyHex, 'hex'), Buffer.from(row.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(row.auth_tag, 'base64'));
  const text = Buffer.concat([decipher.update(Buffer.from(row.ciphertext, 'base64')), decipher.final()]).toString('utf8');
  return pick(JSON.parse(text) as Partial<BackendSettings>);
}

const sameSettings = (a: Record<string, string>, b: Record<string, string>) =>
  JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

/**
 * Saves the settings. The version changes only when they changed, since a new version restarts the
 * control process and the workers (a pre-scan during a night must not interrupt it). Without a
 * JOB_ID the stored one is kept.
 */
export async function saveBackendSettings(values: Partial<BackendSettings>): Promise<number> {
  const current = (await backendPool().query('SELECT version, ciphertext, iv, auth_tag FROM app_settings WHERE id = 1')).rows[0];
  if (current) {
    try {
      const stored = decryptBackendSettings(current, backendConfig.settingsKeyHex);
      // A save without a job (Setup, the pre-scan) keeps the job the workers serve.
      if (values.JOB_ID === undefined && stored.JOB_ID) values = { ...values, JOB_ID: stored.JOB_ID };
      if (sameSettings(stored, pick(values))) return Number(current.version);
    } catch {
      // Written under another key: replace it.
    }
  }
  const enc = encryptBackendSettings(values, backendConfig.settingsKeyHex);
  const { rows } = await backendPool().query(
    `INSERT INTO app_settings (id, version, ciphertext, iv, auth_tag) VALUES (1, 1, $1, $2, $3)
     ON CONFLICT (id) DO UPDATE SET version = app_settings.version + 1, ciphertext = $1, iv = $2,
       auth_tag = $3, updated_at = now()
     RETURNING version`,
    [enc.ciphertext, enc.iv, enc.auth_tag],
  );
  return Number(rows[0].version);
}

/** Tirion names the Gemini provider "google". */
export function tirionProvider(provider: string): string {
  if (provider === 'gemini') return 'google';
  return provider;
}

export function tirionModels(provider: string, modelName: string): string {
  const p = tirionProvider(provider);
  // Gemini: a cheap model first and a stronger one as the fallback the backend switches to on quota.
  if (p === 'google') {
    const fallback = modelName === 'gemini-3.5-flash' ? 'gemini-3.5-flash-lite' : 'gemini-3.5-flash';
    return `google:${modelName},google:${fallback}`;
  }
  return `${p}:${modelName}`;
}

/** Git with the token from GH_TOKEN through a credential helper: never in a URL or an argument. */
async function git(args: string[], token: string, cwd?: string) {
  return execFileAsync(
    'git',
    [
      '-c', 'credential.helper=',
      '-c', 'credential.helper=!f() { test "$1" = get || exit 0; echo username=x-access-token; echo "password=$GH_TOKEN"; }; f',
      ...args,
    ],
    { cwd, env: { ...process.env, GH_TOKEN: token, GIT_TERMINAL_PROMPT: '0' }, timeout: 300_000, maxBuffer: 8 * 1024 * 1024 },
  );
}

/** A fresh checkout of the target's main branch in WEB_TARGET_DIR, for the planner dry run. */
export async function ensureTargetCheckout(repo: string, token: string): Promise<void> {
  const dir = backendConfig.targetDir;
  const url = `https://github.com/${repo}`;
  if (fs.existsSync(path.join(dir, '.git'))) {
    const { stdout } = await execFileAsync('git', ['-C', dir, 'remote', 'get-url', 'origin']).catch(() => ({ stdout: '' }));
    if (stdout.trim().replace(/\.git$/, '') === url) {
      await git(['fetch', '--quiet', 'origin', 'main'], token, dir);
      await git(['reset', '--quiet', '--hard', 'origin/main'], token, dir);
      return;
    }
    for (const entry of fs.readdirSync(dir)) fs.rmSync(path.join(dir, entry), { recursive: true, force: true });
  }
  fs.mkdirSync(dir, { recursive: true });
  await git(['clone', '--quiet', url, dir], token);
}

export interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs one of the backend's command-line steps with the settings as environment variables. */
export function runBackendCli(script: string, args: string[], settings: Partial<BackendSettings>): Promise<CliResult> {
  const env: Record<string, string> = {
    PATH: process.env.PATH || '',
    HOME: process.env.HOME || '/tmp',
    NODE_ENV: 'production',
    DATABASE_URL: backendConfig.databaseUrl,
    TARGET_REPO_DIR: backendConfig.targetDir,
    RUNS_DIR: backendConfig.runsDir,
    ...pick(settings),
  };
  delete env.TIRION_API_KEY;
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(backendConfig.appDir, script), ...args], {
      cwd: backendConfig.appDir,
      env,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    const timer = setTimeout(() => child.kill('SIGTERM'), 300_000);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

export interface PrescanLine {
  status: 'PASS' | 'WARN' | 'FAIL';
  label: string;
  detail: string;
}

/** Reads the checklist and the job id from `npm run submit` output (src/control/prescan.js). */
export function parsePrescanOutput(stdout: string): { lines: PrescanLine[]; jobId: number | null } {
  const lines: PrescanLine[] = [];
  let jobId: number | null = null;
  for (const raw of stdout.split(/\r?\n/)) {
    const m = /^(PASS|WARN|FAIL)\s+(.+?)(?::\s+(.*))?$/.exec(raw);
    if (m) {
      lines.push({ status: m[1] as PrescanLine['status'], label: m[2], detail: m[3] ?? '' });
      continue;
    }
    if (raw.startsWith('{')) {
      try {
        const j = JSON.parse(raw) as { component?: string; jobId?: number | string | null };
        if (j.component === 'prescan' && j.jobId != null) jobId = Number(j.jobId);
      } catch {
        // Not a log line.
      }
    }
    const created = /job (\d+)/i.exec(raw);
    if (created && jobId === null && /created|submitted/i.test(raw)) jobId = Number(created[1]);
  }
  return { lines, jobId };
}

/** HH:MM in India Standard Time, which the backend's --window takes. */
export function istClock(date: Date): string {
  const ist = new Date(date.getTime() + 330 * 60_000);
  return `${String(ist.getUTCHours()).padStart(2, '0')}:${String(ist.getUTCMinutes()).padStart(2, '0')}`;
}

export function windowArg(now: Date, minutes: number): string {
  return `${istClock(now)}-${istClock(new Date(now.getTime() + minutes * 60_000))}`;
}

/** The allow list in config/rules.json, as full rule keys ("javascript:S3504"). */
export function backendAllowedRules(): string[] {
  try {
    const rules = JSON.parse(fs.readFileSync(path.join(backendConfig.appDir, 'config/rules.json'), 'utf8')) as { allow?: string[] };
    return (rules.allow ?? []).map((r) => (r.includes(':') ? r : `javascript:${r}`));
  } catch {
    return ['javascript:S3504'];
  }
}

export interface JobSnapshot {
  job: {
    id: number;
    repo: string;
    status: string;
    stop_reason: string | null;
    window_start: Date;
    window_end: Date;
    budget_usd: string;
    created_at: Date;
  } | null;
  tasks: Array<{
    id: number;
    file: string;
    status: string;
    step: string | null;
    owner: string | null;
    claims: number;
    branch: string | null;
    pr_url: string | null;
    attempts: number;
    tokens: number;
    cost_usd: string;
    reason: string | null;
    error: string | null;
    updated_at: Date;
    issue_key: string | null;
    rule: string | null;
    message: string | null;
    line: number | null;
    verified: boolean;
  }>;
  events: Array<{ id: number; task_id: number | null; worker: string | null; kind: string; detail: Record<string, unknown>; at: Date }>;
  workers: Array<{ id: string; host: string; last_seen: Date; tirion_ok: boolean; age_sec: number }>;
}

export async function readJobSnapshot(jobId: number, afterEventId = 0): Promise<JobSnapshot> {
  const db = backendPool();
  const job = (await db.query('SELECT * FROM jobs WHERE id = $1', [jobId])).rows[0] ?? null;
  const tasks = (
    await db.query(
      `SELECT t.*, i.issue_key, i.rule, i.message, i.line,
              COALESCE(bool_and(ti.verified_fixed), false) AS verified
         FROM tasks t
         LEFT JOIN LATERAL (SELECT issue_key, rule, message, line FROM task_issues
                             WHERE task_id = t.id ORDER BY line LIMIT 1) i ON true
         LEFT JOIN task_issues ti ON ti.task_id = t.id
        WHERE t.job_id = $1
        GROUP BY t.id, i.issue_key, i.rule, i.message, i.line
        ORDER BY t.id`,
      [jobId],
    )
  ).rows;
  const events = (
    await db.query(
      'SELECT id, task_id, worker, kind, detail, at FROM events WHERE job_id = $1 AND id > $2 ORDER BY id LIMIT 500',
      [jobId, afterEventId],
    )
  ).rows;
  const workers = (
    await db.query(
      'SELECT id, host, last_seen, tirion_ok, EXTRACT(EPOCH FROM now() - last_seen)::float AS age_sec FROM workers ORDER BY id',
    )
  ).rows;
  return { job, tasks, events, workers };
}

/** The morning report the backend's Reporter wrote (runs/<date>-job<id>/report.md), if any. */
export function readBackendReport(jobId: number): string | null {
  try {
    const dir = fs.readdirSync(backendConfig.runsDir).find((d) => d.endsWith(`-job${jobId}`));
    if (!dir) return null;
    return fs.readFileSync(path.join(backendConfig.runsDir, dir, 'report.md'), 'utf8');
  } catch {
    return null;
  }
}

/**
 * Waits until at least one worker with Tirion ready has reported in (workers table), up to
 * timeoutMs. Workers that were waiting for settings report themselves within one poll (15 s) of a
 * save, so the pre-scan right after a save does not see "no workers".
 */
export async function waitForWorkers(timeoutMs = 45_000, sinceMs = Date.now()): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { rows } = await backendPool().query(
      `SELECT count(*)::int AS n FROM workers
        WHERE tirion_ok AND last_seen > to_timestamp($1 / 1000.0) - interval '5 seconds'`,
      [sinceMs],
    );
    const n = Number(rows[0]?.n ?? 0);
    if (n >= 2 || Date.now() >= deadline) return n;
    await new Promise((r) => setTimeout(r, 3_000));
  }
}
