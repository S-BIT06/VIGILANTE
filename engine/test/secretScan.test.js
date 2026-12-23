// @ts-check
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isAllowedFixture, findLeaks } from "../src/shared/secretScan.js";

const FAKE_GHP = "ghp_" + "A".repeat(36);

describe("shared/secretScan", () => {
  it("identifies allowed redact fixture files correctly", () => {
    assert.equal(isAllowedFixture("test/fixtures/redact-tokens.txt"), true);
    assert.equal(isAllowedFixture("test/fixtures/redact-other.txt"), true);
    assert.equal(isAllowedFixture("test/fixtures/other.txt"), false);
    assert.equal(isAllowedFixture("src/shared/redact.js"), false);
  });

  it("reports leaks in normal files and ignores allowed fixtures", () => {
    const files = [
      "test/fixtures/redact-tokens.txt",
      "test/fixtures/other.txt",
      "normal-file.js"
    ];

    const mockReader = (path) => {
      if (path === "test/fixtures/redact-tokens.txt") {
        return FAKE_GHP;
      }
      if (path === "test/fixtures/other.txt") {
        return FAKE_GHP;
      }
      if (path === "normal-file.js") {
        return FAKE_GHP;
      }
      throw new Error("ENOENT");
    };

    const leaks = findLeaks(files, mockReader);
    assert.equal(leaks.length, 2);
    assert.equal(leaks[0].file, "test/fixtures/other.txt");
    assert.equal(leaks[0].pattern, "githubToken");
    assert.equal(leaks[1].file, "normal-file.js");
    assert.equal(leaks[1].pattern, "githubToken");
  });

  it("skips missing/deleted files gracefully on ENOENT", () => {
    const files = ["deleted.js"];
    const mockReader = () => {
      const err = new Error("File not found");
      /** @type {any} */ (err).code = "ENOENT";
      throw err;
    };

    const leaks = findLeaks(files, mockReader);
    assert.equal(leaks.length, 0);
  });

  it("rethrows unexpected read errors", () => {
    const files = ["broken.js"];
    const mockReader = () => {
      throw new Error("Permission denied");
    };

    assert.throws(() => {
      findLeaks(files, mockReader);
    }, /Permission denied/);
  });
});
