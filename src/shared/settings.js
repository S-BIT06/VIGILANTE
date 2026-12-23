// @ts-check
import crypto from "node:crypto";

/**
 * Settings saved from the web app (db/migrations/006_app_settings.sql). The web app writes them; the
 * control process and the workers read them at start (scripts/supervise.js). The payload is one JSON
 * object of environment variables, encrypted with AES-256-GCM under SETTINGS_KEY (64 hex characters).
 */

/** The only variables the web app may set. Anything else in a payload is ignored. */
export const SETTINGS_VARIABLES = Object.freeze([
  "GITHUB_TOKEN",
  "GITHUB_REPO",
  "GITHUB_OWNER",
  "SONAR_TOKEN",
  "SONAR_ORGANIZATION",
  "SONAR_PROJECT_KEY",
  "TIRION_MODELS",
  "TIRION_PROVIDER",
  "TIRION_API_KEY",
  "JOB_ID"
]);

/** Variables that hold a secret: never logged. */
export const SECRET_VARIABLES = Object.freeze(["GITHUB_TOKEN", "SONAR_TOKEN", "TIRION_API_KEY"]);

/**
 * @param {string|undefined} hex
 * @returns {Buffer}
 */
export function settingsKey(hex) {
  if (!hex || !/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error("SETTINGS_KEY must be 64 hex characters (32 bytes)");
  }
  return Buffer.from(hex, "hex");
}

/**
 * @param {Record<string, string>} values
 * @returns {Record<string, string>} Only the allowed variables, as trimmed strings, empty ones dropped.
 */
export function pickSettings(values) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const name of SETTINGS_VARIABLES) {
    const value = values[name];
    if (typeof value === "string" && value.trim() !== "") out[name] = value.trim();
  }
  return out;
}

/**
 * @param {Record<string, string>} values
 * @param {Buffer} key
 * @returns {{ ciphertext: string, iv: string, authTag: string }}
 */
export function encryptSettings(values, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(pickSettings(values)), "utf8"), cipher.final()]);
  return { ciphertext: ciphertext.toString("base64"), iv: iv.toString("base64"), authTag: cipher.getAuthTag().toString("base64") };
}

/**
 * @param {{ ciphertext: string, iv: string, auth_tag: string }} row
 * @param {Buffer} key
 * @returns {Record<string, string>}
 */
export function decryptSettings(row, key) {
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(row.iv, "base64"));
  decipher.setAuthTag(Buffer.from(row.auth_tag, "base64"));
  const text = Buffer.concat([decipher.update(Buffer.from(row.ciphertext, "base64")), decipher.final()]).toString("utf8");
  return pickSettings(JSON.parse(text));
}

/**
 * @param {import("./db.js").Queryable} pool
 * @returns {Promise<{ version: number, ciphertext: string, iv: string, auth_tag: string } | null>}
 */
export async function readSettingsRow(pool) {
  const { rows } = await pool.query("SELECT version, ciphertext, iv, auth_tag FROM app_settings WHERE id = 1");
  if (rows.length === 0) return null;
  return { ...rows[0], version: Number(rows[0].version) };
}

/**
 * Replaces the settings and bumps the version, so every service restarts with them.
 * @param {import("./db.js").Queryable} pool
 * @param {Record<string, string>} values
 * @param {Buffer} key
 * @returns {Promise<number>} The new version.
 */
export async function writeSettings(pool, values, key) {
  const enc = encryptSettings(values, key);
  const { rows } = await pool.query(
    `INSERT INTO app_settings (id, version, ciphertext, iv, auth_tag) VALUES (1, 1, $1, $2, $3)
     ON CONFLICT (id) DO UPDATE SET version = app_settings.version + 1, ciphertext = $1, iv = $2,
       auth_tag = $3, updated_at = now()
     RETURNING version`,
    [enc.ciphertext, enc.iv, enc.authTag]
  );
  return Number(rows[0].version);
}
