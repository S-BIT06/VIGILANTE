// @ts-check
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { loadConfig, loadDatabaseUrl } from "../src/shared/config.js";

describe("shared/config", () => {
  it("loads default configuration successfully for control role when options omitted", () => {
    const env = {
      DATABASE_URL: "postgres://user:pass@localhost:5432/db",
      SONAR_TOKEN: "test-sonar-token",
      SONAR_ORGANIZATION: "my-org",
      SONAR_PROJECT_KEY: "my-proj",
      GITHUB_TOKEN: "test-github-token",
      GITHUB_REPO: "owner/my.repo"
    };
    const config = loadConfig(env);
    assert.equal(config.databaseUrl, "postgres://user:pass@localhost:5432/db");
    assert.equal(config.workerId, "control");
    assert.equal(config.github.targetRepo, "owner/my.repo");
    assert.equal(config.runsDir, "runs");
    assert.equal(config.github.owner, "", "no owner configured: the token's own account is used");
    assert.equal(loadConfig({ ...env, GITHUB_OWNER: "sharik-bot" }).github.owner, "sharik-bot");
    assert.ok(Object.isFrozen(config));
    assert.ok(Object.isFrozen(config.sonar));
    assert.ok(Object.isFrozen(config.github));
    assert.ok(Object.isFrozen(config.model));
  });

  it("loads configuration successfully for worker role", () => {
    const env = {
      DATABASE_URL: "postgres://user:pass@localhost:5432/db",
      WORKER_ID: "worker-b",
      SONAR_TOKEN: "test-sonar-token",
      SONAR_ORGANIZATION: "my-org",
      SONAR_PROJECT_KEY: "my-proj",
      GITHUB_TOKEN: "test-github-token",
      GITHUB_REPO: "owner/repo"
    };
    const config = loadConfig(env, { role: "worker" });
    assert.equal(config.workerId, "worker-b");
    assert.ok(Object.isFrozen(config));
  });

  it("rejects unknown role", () => {
    assert.throws(() => {
      loadConfig({}, { role: "invalid" });
    }, /Invalid role/);
  });

  it("lists all missing required fields for control role with exact order", () => {
    const env = {};
    assert.throws(() => {
      loadConfig(env, { role: "control" });
    }, (err) => {
      assert.ok(err instanceof Error);
      assert.equal(
        err.message,
        "Missing required configuration: DATABASE_URL, SONAR_TOKEN, SONAR_ORGANIZATION, SONAR_PROJECT_KEY, GITHUB_TOKEN, GITHUB_REPO"
      );
      return true;
    });
  });

  it("lists all missing required fields for worker role with exact order", () => {
    const env = {};
    assert.throws(() => {
      loadConfig(env, { role: "worker" });
    }, (err) => {
      assert.ok(err instanceof Error);
      assert.equal(
        err.message,
        "Missing required configuration: DATABASE_URL, WORKER_ID, SONAR_TOKEN, SONAR_ORGANIZATION, SONAR_PROJECT_KEY, GITHUB_TOKEN, GITHUB_REPO"
      );
      return true;
    });
  });

  it("validates bad numbers and bad repo format without leaking values", () => {
    const env = {
      DATABASE_URL: "postgres://user:pass@localhost:5432/db",
      SONAR_TOKEN: "test-sonar-token",
      SONAR_ORGANIZATION: "my-org",
      SONAR_PROJECT_KEY: "my-proj",
      GITHUB_TOKEN: "test-github-token",
      GITHUB_REPO: "invalid-repo-format",
      HEARTBEAT_MS: "not-a-number",
      BUDGET_USD: "-5"
    };
    assert.throws(() => {
      loadConfig(env, { role: "control" });
    }, (err) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /Invalid configuration:/);
      assert.match(err.message, /GITHUB_REPO/);
      assert.match(err.message, /HEARTBEAT_MS/);
      assert.match(err.message, /BUDGET_USD/);
      assert.doesNotMatch(err.message, /invalid-repo-format/);
      assert.doesNotMatch(err.message, /not-a-number/);
      assert.doesNotMatch(err.message, /-5/);
      return true;
    });
  });
});

describe("shared/config loadDatabaseUrl", () => {
  it("returns DATABASE_URL without needing any other setting", () => {
    assert.equal(loadDatabaseUrl({ DATABASE_URL: "postgres://u:p@localhost/db" }), "postgres://u:p@localhost/db");
  });

  it("throws when DATABASE_URL is missing or empty", () => {
    assert.throws(() => loadDatabaseUrl({}), /DATABASE_URL/);
    assert.throws(() => loadDatabaseUrl({ DATABASE_URL: "" }), /DATABASE_URL/);
  });
});
