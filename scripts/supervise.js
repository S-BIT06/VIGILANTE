// @ts-check
/**
 * Runs the control process or a worker with the settings saved from the web app (web/), so nobody
 * edits a .env file or opens a terminal: node scripts/supervise.js control|worker
 *
 * 1. Waits until settings exist in PostgreSQL (app_settings); a worker also waits for JOB_ID. A
 *    waiting worker already stores the model key and reports itself (workers table), so the web
 *    app's pre-scan sees it online before the first night starts.
 * 2. Decrypts them with SETTINGS_KEY and stores the model key in Tirion's protected credential store.
 * 3. Starts scripts/docker-entrypoint.sh <role> with them as environment variables.
 * 4. Every SETTINGS_POLL_MS (15 s) reads the version. When the web app saved new settings it stops
 *    the service the same way `docker stop` does (SIGTERM, the worker finishes its step) and exits;
 *    Docker's restart policy starts it again with the new settings.
 *
 * Needs DATABASE_URL and SETTINGS_KEY. Tokens never reach the log, an argument or a URL.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPool, upsertWorker } from "../src/shared/db.js";
import { checkTirionStatus } from "../src/worker/tirion.js";
import { decryptSettings, readSettingsRow, settingsKey } from "../src/shared/settings.js";

const ROLE = process.argv[2];
const POLL_MS = Number(process.env.SETTINGS_POLL_MS) || 15_000;
const ENTRYPOINT = path.join(path.dirname(fileURLToPath(import.meta.url)), "docker-entrypoint.sh");

/** @param {string} msg @param {Record<string, unknown>} [extra] */
function log(msg, extra = {}) {
  process.stdout.write(`${JSON.stringify({ at: new Date().toISOString(), component: "supervise", role: ROLE, msg, ...extra })}\n`);
}

const sleep = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The checkout in TARGET_REPO_DIR belongs to another repository when the target changed: empty it,
 * so the entry point clones the new one.
 * @param {string|undefined} dir
 * @param {string} repo owner/name
 */
function dropForeignCheckout(dir, repo) {
  if (!dir || !existsSync(path.join(dir, ".git"))) return;
  const res = spawnSync("git", ["-C", dir, "remote", "get-url", "origin"], { encoding: "utf8" });
  const url = (res.stdout || "").trim().replace(/\.git$/, "");
  if (url === `https://github.com/${repo}`) return;
  log("target repository changed; removing the old checkout", { from: url, to: repo });
  for (const entry of readdirSync(dir)) rmSync(path.join(dir, entry), { recursive: true, force: true });
}

/**
 * Stores the model key with `tirion auth set <provider>`, reading it from stdin.
 * @param {Record<string, string>} settings
 */
function storeTirionKey(settings) {
  const provider = settings.TIRION_PROVIDER;
  const key = settings.TIRION_API_KEY;
  if (!provider || !key) return;
  if (!/^[a-z0-9-]+$/.test(provider)) throw new Error(`Unexpected TIRION_PROVIDER "${provider}"`);
  const res = spawnSync("tirion", ["auth", "set", provider], { input: key, encoding: "utf8", env: process.env });
  if (res.status !== 0) {
    log("tirion auth set failed; the worker will report Tirion as not ready", { provider, status: res.status });
  } else {
    log("model key stored in Tirion", { provider });
  }
}

async function main() {
  if (ROLE !== "control" && ROLE !== "worker") {
    process.stderr.write("usage: node scripts/supervise.js control|worker\n");
    process.exit(2);
  }
  const key = settingsKey(process.env.SETTINGS_KEY);
  const pool = createPool(process.env.DATABASE_URL, { max: 1 });

  /** @type {{ version: number, ciphertext: string, iv: string, auth_tag: string } | null} */
  let row = null;
  /** @type {Record<string, string>} */
  let settings = {};
  let keyStoredFor = -1;
  /** @type {{ tirionOk: boolean, vortexOk: boolean } | null} */
  let status = null;
  for (let announced = false; ; ) {
    try {
      row = await readSettingsRow(pool);
    } catch (err) {
      // The table appears once the migrations ran; PostgreSQL may still be starting.
      row = null;
      if (!announced) log("waiting for the database", { error: err instanceof Error ? err.message : String(err) });
    }
    if (row) {
      settings = decryptSettings(row, key);
      const ready = ROLE === "control" ? Boolean(settings.GITHUB_REPO) : Boolean(settings.GITHUB_REPO && settings.JOB_ID);
      if (ready) break;
      if (ROLE === "worker" && process.env.WORKER_ID) {
        if (keyStoredFor !== row.version) {
          storeTirionKey(settings);
          keyStoredFor = row.version;
          status = await checkTirionStatus();
        }
        await upsertWorker(pool, { id: process.env.WORKER_ID, tirionOk: Boolean(status?.tirionOk), vortexOk: Boolean(status?.vortexOk) }).catch(() => {});
      }
    }
    if (!announced) log(ROLE === "worker" ? "waiting for a night to start in the web app" : "waiting for settings from the web app");
    announced = true;
    await sleep(POLL_MS);
  }
  log("settings loaded", { version: row.version, repo: settings.GITHUB_REPO, job: settings.JOB_ID ?? null });

  if (keyStoredFor !== row.version) storeTirionKey(settings);
  dropForeignCheckout(process.env.TARGET_REPO_DIR, settings.GITHUB_REPO);

  const { SETTINGS_KEY: _key, ...base } = process.env;
  const { TIRION_API_KEY: _model, TIRION_PROVIDER: _provider, ...childSettings } = settings;
  const child = spawn("bash", [ENTRYPOINT, ROLE], { stdio: "inherit", env: { ...base, ...childSettings, SUPERVISED: "1" } });

  let stopping = false;
  for (const signal of /** @type {const} */ (["SIGTERM", "SIGINT"])) {
    process.on(signal, () => {
      stopping = true;
      child.kill(signal);
    });
  }
  child.on("exit", (code, signal) => {
    log("service exited", { code, signal, restartingForNewSettings: stopping });
    pool.end().finally(() => process.exit(stopping ? 0 : code ?? 1));
  });

  const startedVersion = row.version;
  for (;;) {
    await sleep(POLL_MS);
    if (stopping) return;
    try {
      const now = await readSettingsRow(pool);
      if (now && now.version !== startedVersion) {
        log("new settings saved in the web app; stopping the service to restart with them", { from: startedVersion, to: now.version });
        stopping = true;
        child.kill("SIGTERM");
        return;
      }
    } catch {
      // A database blip: keep running with the settings we have.
    }
  }
}

main().catch((err) => {
  log("supervise failed", { error: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
