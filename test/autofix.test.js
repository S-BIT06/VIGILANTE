// @ts-check
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ESLINT_BIN, eslintArgs, execProgram, runAutofix } from "../src/worker/autofix.js";

/**
 * @param {Partial<import("../src/worker/autofix.js").ExecResult>} [result]
 * @returns {{ exec: import("../src/worker/autofix.js").Exec, calls: any[] }}
 */
function fakeExec(result = {}) {
  /** @type {any[]} */
  const calls = [];
  return {
    calls,
    exec: async (command, args, options) => {
      calls.push({ command, args, options });
      return { exitCode: 0, timedOut: false, stderr: "", ...result };
    }
  };
}

const exists = async () => true;

describe("worker/autofix eslintArgs", () => {
  it("uses the documented arguments in the documented order, one --rule per ESLint rule", () => {
    assert.deepEqual(eslintArgs("lib/map.js", ["no-var", "prefer-const"]), [
      ESLINT_BIN,
      "--no-eslintrc",
      "--no-ignore",
      "--parser-options", "ecmaVersion:latest",
      "--parser-options", "sourceType:module",
      "--rule", "no-var: error",
      "--rule", "prefer-const: error",
      "--fix",
      "lib/map.js"
    ]);
    assert.equal(ESLINT_BIN, path.join("node_modules", "eslint", "bin", "eslint.js"));
  });
});

describe("worker/autofix runAutofix", () => {
  it("runs the worktree's own ESLint with node, in the worktree, with the given environment", async () => {
    const { exec, calls } = fakeExec();
    const result = await runAutofix({ dir: "/wt", file: "lib/map.js", eslintRules: ["no-var"], exec, exists, env: { PATH: "/bin" }, timeoutMs: 5000 });
    assert.deepEqual(result, { ok: true });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].command, process.execPath);
    assert.deepEqual(calls[0].args, eslintArgs("lib/map.js", ["no-var"]));
    assert.deepEqual(calls[0].options, { cwd: "/wt", env: { PATH: "/bin" }, timeoutMs: 5000 });
  });

  it("treats exit code 1 (problems it cannot fix remain) as success", async () => {
    const { exec } = fakeExec({ exitCode: 1, stderr: "1 problem" });
    assert.deepEqual(await runAutofix({ dir: "/wt", file: "a.js", eslintRules: ["no-var"], exec, exists }), { ok: true });
  });

  it("returns a reason for a crash (exit 2), another exit code, a signal and a timeout", async () => {
    const crash = fakeExec({ exitCode: 2 });
    assert.deepEqual(await runAutofix({ dir: "/wt", file: "a.js", eslintRules: ["no-var"], exec: crash.exec, exists }), { ok: false, reason: "eslint_crashed (exit 2)" });
    const signal = fakeExec({ exitCode: null });
    assert.deepEqual(await runAutofix({ dir: "/wt", file: "a.js", eslintRules: ["no-var"], exec: signal.exec, exists }), { ok: false, reason: "eslint_crashed (exit null)" });
    const slow = fakeExec({ exitCode: null, timedOut: true });
    assert.deepEqual(await runAutofix({ dir: "/wt", file: "a.js", eslintRules: ["no-var"], exec: slow.exec, exists }), { ok: false, reason: "eslint_timeout" });
  });

  it("never throws when the program cannot run", async () => {
    const exec = async () => {
      throw new Error("spawn failed");
    };
    assert.deepEqual(await runAutofix({ dir: "/wt", file: "a.js", eslintRules: ["no-var"], exec, exists }), { ok: false, reason: "eslint_crashed (could not run)" });
  });

  it("reports a missing ESLint without running anything", async () => {
    const { exec, calls } = fakeExec();
    const result = await runAutofix({ dir: "/wt", file: "a.js", eslintRules: ["no-var"], exec, exists: async () => false });
    assert.deepEqual(result, { ok: false, reason: "eslint_missing" });
    assert.equal(calls.length, 0);
  });

  it("refuses a file or rule name that could pass as an option, without running anything", async () => {
    const { exec, calls } = fakeExec();
    assert.deepEqual(await runAutofix({ dir: "/wt", file: "--fix-dry-run", eslintRules: ["no-var"], exec, exists }), { ok: false, reason: "bad_file" });
    assert.deepEqual(await runAutofix({ dir: "/wt", file: "", eslintRules: ["no-var"], exec, exists }), { ok: false, reason: "bad_file" });
    assert.deepEqual(await runAutofix({ dir: "/wt", file: "a.js", eslintRules: [], exec, exists }), { ok: false, reason: "bad_rules" });
    assert.deepEqual(await runAutofix({ dir: "/wt", file: "a.js", eslintRules: ["--rule"], exec, exists }), { ok: false, reason: "bad_rules" });
    assert.deepEqual(await runAutofix({ dir: "/wt", file: "a.js", eslintRules: ["no-var: off"], exec, exists }), { ok: false, reason: "bad_rules" });
    assert.equal(calls.length, 0);
  });
});

describe("worker/autofix execProgram and the default wiring", () => {
  /** @type {string} */
  let root;

  before(async () => {
    root = await mkdtemp(path.join(tmpdir(), "autofix-"));
  });

  after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("reports exit codes, a missing program and a timeout as results", async () => {
    const options = { cwd: root, timeoutMs: 10_000 };
    assert.deepEqual(await execProgram(process.execPath, ["-e", "process.exit(0)"], options), { exitCode: 0, timedOut: false, stderr: "" });
    const one = await execProgram(process.execPath, ["-e", "console.error('bad'); process.exit(1)"], options);
    assert.equal(one.exitCode, 1);
    assert.match(one.stderr, /bad/);
    const missing = await execProgram("autofix-program-that-does-not-exist", [], options);
    assert.equal(missing.exitCode, null);
    assert.equal(missing.timedOut, false);
    const slow = await execProgram(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { cwd: root, timeoutMs: 300 });
    assert.equal(slow.timedOut, true);
  });

  /**
   * A stand-in for the target repo's ESLint that records how it was started.
   * @param {string} name
   * @param {number} exitCode
   * @returns {Promise<string>} The worktree folder.
   */
  async function fakeEslintRepo(name, exitCode) {
    const dir = path.join(root, name);
    await mkdir(path.join(dir, "node_modules", "eslint", "bin"), { recursive: true });
    await writeFile(
      path.join(dir, "node_modules", "eslint", "bin", "eslint.js"),
      `require("node:fs").writeFileSync("args.json", JSON.stringify(process.argv.slice(2)));\nprocess.exit(${exitCode});\n`
    );
    return dir;
  }

  it("starts the ESLint of the worktree with the documented arguments", async () => {
    const dir = await fakeEslintRepo("ok", 1);
    const result = await runAutofix({ dir, file: "lib/map.js", eslintRules: ["no-var", "prefer-const"] });
    assert.deepEqual(result, { ok: true });
    assert.deepEqual(JSON.parse(await readFile(path.join(dir, "args.json"), "utf8")), eslintArgs("lib/map.js", ["no-var", "prefer-const"]).slice(1));
  });

  it("returns a reason when that ESLint crashes or is not installed", async () => {
    const crashing = await fakeEslintRepo("crash", 2);
    assert.deepEqual(await runAutofix({ dir: crashing, file: "a.js", eslintRules: ["no-var"] }), { ok: false, reason: "eslint_crashed (exit 2)" });
    assert.deepEqual(await runAutofix({ dir: path.join(root, "empty"), file: "a.js", eslintRules: ["no-var"] }), { ok: false, reason: "eslint_missing" });
  });

  it("times out a hanging ESLint", async () => {
    const dir = path.join(root, "hang");
    await mkdir(path.join(dir, "node_modules", "eslint", "bin"), { recursive: true });
    await writeFile(path.join(dir, "node_modules", "eslint", "bin", "eslint.js"), "setTimeout(() => {}, 30000);\n");
    assert.deepEqual(await runAutofix({ dir, file: "a.js", eslintRules: ["no-var"], timeoutMs: 300 }), { ok: false, reason: "eslint_timeout" });
  });
});
