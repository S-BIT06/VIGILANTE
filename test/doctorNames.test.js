// @ts-check
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../scripts/doctor.sh", import.meta.url));
const REQUIRED = ["DATABASE_URL", "SONAR_TOKEN", "SONAR_ORGANIZATION", "SONAR_PROJECT_KEY", "GITHUB_TOKEN", "GITHUB_REPO"];
const PLACEHOLDER_TOKEN = "placeholder-token-value";
const REAL_TOKEN = "a-real-looking-value-1234";

describe("scripts/doctor.sh setting names", () => {
  /** @type {string} */
  let dir;
  /** @type {string} */
  let example;

  before(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "doctor-"));
    example = path.join(dir, "env.example");
    await writeFile(
      example,
      [`GITHUB_TOKEN=${PLACEHOLDER_TOKEN}`, "GITHUB_REPO=owner/name", "SONAR_PROJECT_KEY=changeme", "BUDGET_USD=", ""].join("\n")
    );
  });

  after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  /**
   * @param {Record<string, string>} values
   * @returns {{ status: number|null, stdout: string, stderr: string }}
   */
  function doctor(values) {
    const base = Object.fromEntries(REQUIRED.map((name) => [name, `real-${name.toLowerCase()}`]));
    const env = { PATH: process.env.PATH ?? "", ...base, ...values, DOCTOR_NAMES_ONLY: "1", DOCTOR_EXAMPLE_FILE: example };
    const run = spawnSync("bash", [SCRIPT], { env, encoding: "utf8", timeout: 40_000 });
    return { status: run.status, stdout: run.stdout, stderr: run.stderr };
  }

  it("passes when every required name has a value that is not the example's", () => {
    const run = doctor({});
    assert.equal(run.status, 0, run.stdout);
    assert.match(run.stdout, /ok {4}GITHUB_TOKEN is set/);
  });

  it("fails a required name that still has the placeholder value, and never prints the value", () => {
    const run = doctor({ GITHUB_TOKEN: PLACEHOLDER_TOKEN, SONAR_PROJECT_KEY: "changeme", GITHUB_REPO: "owner/name" });
    assert.equal(run.status, 1);
    for (const name of ["GITHUB_TOKEN", "SONAR_PROJECT_KEY", "GITHUB_REPO"]) {
      assert.match(run.stdout, new RegExp(`FAIL {2}${name} is placeholder`));
      assert.doesNotMatch(run.stdout, new RegExp(`ok {4}${name} is set`));
    }
    assert.ok(!run.stdout.includes(PLACEHOLDER_TOKEN));
    assert.ok(!run.stdout.includes("changeme"));
    assert.match(run.stdout, /3 hard failure/);
  });

  it("fails a required name that is empty", () => {
    const run = doctor({ GITHUB_TOKEN: "" });
    assert.equal(run.status, 1);
    assert.match(run.stdout, /FAIL {2}GITHUB_TOKEN is missing/);
  });

  it("warns, and does not fail, for an optional name with the placeholder value", async () => {
    const optionalExample = path.join(dir, "optional.example");
    await writeFile(optionalExample, "BUDGET_USD=10.00\n");
    const base = Object.fromEntries(REQUIRED.map((name) => [name, `real-${name.toLowerCase()}`]));
    const env = { PATH: process.env.PATH ?? "", ...base, BUDGET_USD: "10.00", DOCTOR_NAMES_ONLY: "1", DOCTOR_EXAMPLE_FILE: optionalExample };
    const run = spawnSync("bash", [SCRIPT], { env, encoding: "utf8", timeout: 40_000 });
    assert.equal(run.status, 0, run.stdout);
    assert.match(run.stdout, /warn {2}BUDGET_USD is not set \(placeholder\)/);
    assert.ok(!run.stdout.includes("10.00"));
  });

  it("accepts a real value for a name that has a real-looking example entry, and an empty example entry", () => {
    const run = doctor({ GITHUB_TOKEN: REAL_TOKEN, BUDGET_USD: "5" });
    assert.equal(run.status, 0, run.stdout);
    assert.match(run.stdout, /ok {4}BUDGET_USD is set/);
  });
});
