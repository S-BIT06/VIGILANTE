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

  it("masks known secrets from config exact-match list", () => {
    const secrets = ["supersecret123", "my_api_key", "ab"];
    const text = "Using secret supersecret123, key my_api_key, and short ab.";
    const redacted = redact(text, secrets);
    assert.equal(redacted, "Using secret [REDACTED], key [REDACTED], and short ab.");
  });
});
