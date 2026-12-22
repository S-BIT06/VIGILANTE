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

describe("shared/config optional and cross-checked settings", () => {
  const base = {
    DATABASE_URL: "postgres://user:pass@localhost:5432/db",
    SONAR_TOKEN: "test-sonar-token",
    SONAR_ORGANIZATION: "my-org",
    SONAR_PROJECT_KEY: "my-proj",
    GITHUB_TOKEN: "test-github-token",
    GITHUB_REPO: "owner/repo"
  };

  /**
   * @param {Record<string, string>} extra
   * @returns {string}
   */
  function failure(extra) {
    try {
      loadConfig({ ...base, ...extra });
    } catch (err) {
      return /** @type {Error} */ (err).message;
    }
    return "";
  }

  it("treats a blank JOB_ID as not set", () => {
    for (const blank of ["", "  "]) {
      assert.equal(loadConfig({ ...base, JOB_ID: blank }).jobId, null);
    }
    assert.equal(loadConfig({ ...base, JOB_ID: "7" }).jobId, "7");
    assert.equal(failure({ JOB_ID: "abc" }), "Invalid configuration: JOB_ID");
  });

  it("treats every other blank optional setting as not set", () => {
    const blanks = {
      JOB_WINDOW_TZ: "", HEARTBEAT_MS: " ", LEASE_SECONDS: "  ", TIRION_TIMEOUT_SEC: "", MAX_ATTEMPTS: " ", TIRION_MAX_REQUESTS: " ", TIRION_REASONING_EFFORT: "",
      MAX_CLAIMS: "", MAX_ISSUES_PER_TASK: " ", MAX_DIFF_LINES: "", IDLE_SLEEP_MS: "  ", ANALYSIS_POLL_MS: "",
      PR_INTERVAL_MS: " ", OUTAGE_SECONDS: " ", OMEGA_HARNESS_DIR: " ", SONAR_HOST_URL: "", GITHUB_BOT_NAME: " ", GITHUB_BOT_EMAIL: "",
      GITHUB_OWNER: " ", BUDGET_USD: " ", RUNS_DIR: "", TARGET_REPO_DIR: " ", TIRION_MODELS: " "
    };
    const blank = loadConfig({ ...base, ...blanks });
    const unset = loadConfig(base);
    assert.deepEqual(blank, unset);
  });

  it("rejects HEARTBEAT_MS that is not smaller than LEASE_SECONDS * 1000, without the value", () => {
    assert.equal(failure({ HEARTBEAT_MS: "45000" }), "Invalid configuration: HEARTBEAT_MS");
    assert.equal(failure({ HEARTBEAT_MS: "50000" }), "Invalid configuration: HEARTBEAT_MS");
    assert.equal(failure({ HEARTBEAT_MS: "4000", LEASE_SECONDS: "4" }), "Invalid configuration: HEARTBEAT_MS");
    assert.equal(loadConfig({ ...base, HEARTBEAT_MS: "44999" }).heartbeatMs, 44999);
    assert.equal(loadConfig({ ...base, HEARTBEAT_MS: "4999", LEASE_SECONDS: "5" }).heartbeatMs, 4999);
  });

  it("defaults the lean Tirion settings to 12 requests and low reasoning", () => {
    const config = loadConfig(base);
    assert.equal(config.tirionMaxRequests, 12);
    assert.equal(config.tirionReasoningEffort, "low");
  });

  it("accepts TIRION_MAX_REQUESTS from 1 to 100 and rejects everything else, without the value", () => {
    assert.equal(loadConfig({ ...base, TIRION_MAX_REQUESTS: "1" }).tirionMaxRequests, 1);
    assert.equal(loadConfig({ ...base, TIRION_MAX_REQUESTS: "100" }).tirionMaxRequests, 100);
    for (const bad of ["0", "101", "-1", "1.5", "abc", "1e3", "1000"]) {
      assert.equal(failure({ TIRION_MAX_REQUESTS: bad }), "Invalid configuration: TIRION_MAX_REQUESTS", bad);
    }
  });

  it("accepts TIRION_REASONING_EFFORT low, medium or high and rejects everything else, without the value", () => {
    for (const effort of ["low", "medium", "high"]) {
      assert.equal(loadConfig({ ...base, TIRION_REASONING_EFFORT: effort }).tirionReasoningEffort, effort);
    }
    for (const bad of ["max", "off", "LOW", "ultra", "x"]) {
      assert.equal(failure({ TIRION_REASONING_EFFORT: bad }), "Invalid configuration: TIRION_REASONING_EFFORT", bad);
    }
  });

  it("defaults OUTAGE_SECONDS to 120 and accepts 60 to 86400 only, without the value", () => {
    assert.equal(loadConfig(base).outageSeconds, 120);
    assert.equal(loadConfig({ ...base, OUTAGE_SECONDS: "60" }).outageSeconds, 60);
    assert.equal(loadConfig({ ...base, OUTAGE_SECONDS: "86400" }).outageSeconds, 86_400);
    assert.equal(loadConfig({ ...base, OUTAGE_SECONDS: "300" }, { role: "control" }).outageSeconds, 300);
    for (const bad of ["59", "86401", "0", "-120", "1.5", "abc", "1e5"]) {
      assert.equal(failure({ OUTAGE_SECONDS: bad }), "Invalid configuration: OUTAGE_SECONDS", bad);
    }
  });

  it("rejects MAX_ATTEMPTS above 2, without the value", () => {
    assert.equal(failure({ MAX_ATTEMPTS: "3" }), "Invalid configuration: MAX_ATTEMPTS");
    assert.equal(failure({ MAX_ATTEMPTS: "99" }), "Invalid configuration: MAX_ATTEMPTS");
    assert.equal(loadConfig({ ...base, MAX_ATTEMPTS: "1" }).maxAttempts, 1);
    assert.equal(loadConfig({ ...base, MAX_ATTEMPTS: "2" }).maxAttempts, 2);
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
