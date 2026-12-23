// @ts-check
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { redact, matchLeakPattern } from "../src/shared/redact.js";
import { readFileSync } from "node:fs";

const tokensFixture = readFileSync(new URL("./fixtures/redact-tokens.txt", import.meta.url), "utf8")
  .split("\n")
  .map(t => t.trim())
  .filter(Boolean);

const DISCORD_COM = "https://discord.com/api/" + "webhooks/123456789/abcdefABCDEF";
const DISCORD_APP = "https://discordapp.com/api/" + "webhooks/123456789/abcdefABCDEF";

describe("shared/redact", () => {
  it("leaves normal text unchanged", () => {
    const text = "Hello world! This is normal text with numbers 123 and symbols !@#$.";
    assert.equal(redact(text), text);
    assert.equal(matchLeakPattern(text), null);
  });

  it("leaves English words like 'Bearer tokens' unchanged while masking valid bearer tokens and padded tokens", () => {
    const text1 = "Bearer tokens are used for auth.";
    assert.equal(redact(text1), text1);

    const bearerToken = "Bearer secrettoken123456==";
    const text2 = `Auth with ${bearerToken}`;
    const redacted = redact(text2);
    assert.equal(redacted, "Auth with Bearer [REDACTED]");
  });

  it("masks GitHub tokens (ghp_, github_pat_, gho_)", () => {
    const ghp = tokensFixture[0];
    const text = `Tokens: ${ghp}`;
    const redacted = redact(text);
    assert.equal(redacted, "Tokens: [REDACTED]");
    assert.equal(matchLeakPattern(text), "githubToken");
  });

  it("masks Google API keys (AIza...) synthesizing 35+ chars", () => {
    const googleKey = tokensFixture[2];
    const text = `Key: ${googleKey}`;
    const redacted = redact(text);
    assert.equal(redacted, "Key: [REDACTED]");
    assert.equal(matchLeakPattern(text), "googleKey");
  });

  it("masks Discord webhook URLs on discord.com and discordapp.com", () => {
    const text1 = `Webhook: ${DISCORD_COM}`;
    const text2 = `Webhook: ${DISCORD_APP}`;
    assert.equal(redact(text1), "Webhook: https://discord.com/api/webhooks/[REDACTED]");
    assert.equal(redact(text2), "Webhook: https://discord.com/api/webhooks/[REDACTED]");
  });

  it("masks scheme://user:pass@host credentials with special chars in password like p%40ss!w0rd and postgres:// URLs", () => {
    const text = "Connect to postgres://user:p%40ss!w0rd@example.com/db";
    const redacted = redact(text);
    assert.equal(redacted, "Connect to postgres://[REDACTED]:[REDACTED]@example.com/db");
  });

  it("handles non-string input by converting and redacting", () => {
    // @ts-ignore
    const result = redact(12345);
    assert.equal(result, "12345");
  });

  it("does not merge JSON fields when a URL is followed by a value with an at sign", () => {
    const line = '{"pr":"https://github.com/a/b/pull/1","pkg":"@future-agi/omega-core"}';
    assert.equal(redact(line), line);
    const port = '{"url":"http://h:9000","pkg":"@future-agi/omega-core"}';
    assert.equal(redact(port), port);
    const jsonl = '{"url":"http://h:9000"}\n{"pkg":"@scope/name"}\n';
    assert.equal(redact(jsonl), jsonl);
    for (const l of redact(jsonl).trim().split("\n")) JSON.parse(l);
  });

  it("masks credentials with an empty user part", () => {
    assert.equal(redact("redis://:hunter2@cache:6379/0"), "redis://[REDACTED]:[REDACTED]@cache:6379/0");
    assert.equal(redact("postgres://user:pa$$word@host/db"), "postgres://[REDACTED]:[REDACTED]@host/db");
  });

  it("leaves a URL with a port followed by an at-sign value unchanged, and keeps JSONL parseable", () => {
    const line = '{"url":"http://h:9000","pkg":"@future-agi/omega-core"}';
    assert.equal(redact(line), line);
    const jsonl = line + "\n" + '{"pr":"https://github.com/a/b/pull/1","pkg":"@scope/name"}';
    assert.equal(redact(jsonl), jsonl);
    for (const l of redact(jsonl).split("\n")) JSON.parse(l);
  });

  it("masks bearer tokens in any case", () => {
    const token = "abcdEFGH12345678" + "ijklMNOP";
    assert.equal(redact(`Authorization: BEARER ${token}`), "Authorization: Bearer [REDACTED]");
    assert.equal(redact(`authorization: bearer ${token}`), "authorization: Bearer [REDACTED]");
    assert.equal(redact("BEARER tokens are used for auth."), "BEARER tokens are used for auth.");
  });

  it("masks a Google key that ends in a dash", () => {
    const key = "AIza" + "b".repeat(34) + "-";
    assert.equal(redact(`Key: ${key} end`), "Key: [REDACTED] end");
    assert.equal(matchLeakPattern(`Key: ${key} end`), "googleKey");
  });

  it("masks SonarQube tokens (squ_, sqp_, sqa_)", () => {
    const hex = "0123456789abcdef".repeat(3).slice(0, 40);
    for (const prefix of ["squ" + "_", "sqp" + "_", "sqa" + "_"]) {
      const text = `Sonar: ${prefix}${hex}`;
      assert.equal(redact(text), "Sonar: [REDACTED]");
      assert.equal(matchLeakPattern(text), "sonarToken");
    }
  });

  it("masks fine-grained GitHub tokens (github_pat_) and OAuth tokens (gho_)", () => {
    const pat = "github" + "_pat_" + "A1b2C3d4E5f6G7h8I9j0K1_";
    const gho = "gh" + "o_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8";
    for (const token of [pat, gho]) {
      assert.equal(redact(`Token: ${token}`), "Token: [REDACTED]");
      assert.equal(matchLeakPattern(`Token: ${token}`), "githubToken");
    }
  });

  it("masks known secrets from config exact-match list", () => {
    const secrets = ["supersecret123", "my_api_key", "ab"];
    const text = "Using secret supersecret123, key my_api_key, and short ab.";
    const redacted = redact(text, secrets);
    assert.equal(redacted, "Using secret [REDACTED], key [REDACTED], and short ab.");
  });

  it("masks a credential that follows a very long run of scheme characters", () => {
    const text = `${"a".repeat(50_000)}://user:hunter2@host/db`;
    assert.equal(redact(text), `${"a".repeat(50_000)}://[REDACTED]:[REDACTED]@host/db`);
  });

  it("finishes fast on long adversarial inputs for the URL credential scan", () => {
    const inputs = [
      "1".repeat(50_000) + "://",
      "http://" + "u".repeat(50_000),
      "http://u:" + "p".repeat(50_000),
      "http://" + ":".repeat(50_000),
      "x://u:".repeat(8_000),
      "x://:".repeat(10_000),
      "://".repeat(17_000)
    ];
    for (const input of inputs) {
      const started = Date.now();
      assert.equal(redact(input), input);
      assert.ok(Date.now() - started < 1000, `slow on input starting ${input.slice(0, 12)}`);
    }
  });
});
