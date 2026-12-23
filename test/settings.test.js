// @ts-check
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { describe, it } from "node:test";
import { decryptSettings, encryptSettings, pickSettings, SECRET_VARIABLES, SETTINGS_VARIABLES, settingsKey } from "../src/shared/settings.js";

describe("shared/settings", () => {
  const key = crypto.randomBytes(32);

  it("round-trips the allowed variables, trimmed, and drops empty ones", () => {
    const enc = encryptSettings({ GITHUB_REPO: " octo/async ", SONAR_TOKEN: "s", JOB_ID: "3", GITHUB_OWNER: "  " }, key);
    const back = decryptSettings({ ciphertext: enc.ciphertext, iv: enc.iv, auth_tag: enc.authTag }, key);
    assert.deepEqual(back, { GITHUB_REPO: "octo/async", SONAR_TOKEN: "s", JOB_ID: "3" });
  });

  it("never lets the web app set any other environment variable", () => {
    assert.deepEqual(pickSettings({ NODE_OPTIONS: "--require x", PATH: "/tmp", DATABASE_URL: "postgres://x", GITHUB_REPO: "a/b" }), { GITHUB_REPO: "a/b" });
    for (const name of ["NODE_OPTIONS", "PATH", "DATABASE_URL", "SETTINGS_KEY", "LD_PRELOAD"]) {
      assert.ok(!SETTINGS_VARIABLES.includes(name), name);
    }
    for (const name of SECRET_VARIABLES) assert.ok(SETTINGS_VARIABLES.includes(name), name);
  });

  it("keeps tokens out of the stored text and rejects a wrong key or a changed payload", () => {
    const enc = encryptSettings({ GITHUB_TOKEN: "github_pat_secret_value" }, key);
    assert.doesNotMatch(enc.ciphertext, /github_pat/);
    const row = { ciphertext: enc.ciphertext, iv: enc.iv, auth_tag: enc.authTag };
    assert.throws(() => decryptSettings(row, crypto.randomBytes(32)));
    const flipped = Buffer.from(enc.ciphertext, "base64");
    flipped[0] ^= 1;
    assert.throws(() => decryptSettings({ ...row, ciphertext: flipped.toString("base64") }, key));
  });

  it("requires a 64 hex character key", () => {
    assert.equal(settingsKey("a".repeat(64)).length, 32);
    assert.throws(() => settingsKey(undefined), /64 hex/);
    assert.throws(() => settingsKey("abc"), /64 hex/);
  });
});
