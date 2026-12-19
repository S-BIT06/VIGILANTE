// @ts-check
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { removePromptFile, renderFixPrompt, renderFixPromptText, repairSection } from "../src/worker/prompt.js";

const ISSUES = [
  { rule: "S3504", rule_name: "Variables should be declared with let or const", line: 12, message: "Unexpected var, use let or const instead." },
  { rule: "S3504", rule_name: "Variables should be declared with let or const", line: 40, message: "Unexpected var,\nuse let or const instead." }
];

/** @type {string} */
let tmpRoot;

before(async () => {
  tmpRoot = await mkdtemp(path.join(tmpdir(), "prompt-test-"));
});

after(async () => {
  await rm(tmpRoot, { recursive: true, force: true });
});

describe("worker/prompt renderFixPromptText", () => {
  it("fills in the template from the design doc", async () => {
    const text = await renderFixPromptText({ file: "lib/map.js", issues: ISSUES, testCommand: "npx mocha test/map.js" });
    assert.match(text, /^Fix SonarQube issues in one file\.\n\nFile: lib\/map\.js\nIssues:\n/);
    assert.match(text, /- Rule S3504 - Variables should be declared with let or const, line 12: Unexpected var, use let or const instead\./);
    assert.match(text, /line 40: Unexpected var, use let or const instead\./);
    assert.match(text, /- Change only lib\/map\.js\. Do not edit other files\./);
    assert.match(text, /- Run only the tests related to this file: npx mocha test\/map\.js\n/);
    assert.match(text, /reply exactly:\n {2}SKIP: <reason>\n$/);
    assert.doesNotMatch(text, /\{file_path\}|\{issues\}|\{test_command\}/);
    assert.doesNotMatch(text, /Your previous fix failed/);
  });

  it("never runs npm test", async () => {
    const text = await renderFixPromptText({ file: "lib/map.js", issues: ISSUES, testCommand: "npx mocha test/map.js" });
    assert.doesNotMatch(text, /npm test/);
  });

  it("adds the first 15 lines of the previous error, masked", async () => {
    const token = "ghp_" + "b".repeat(36);
    const lines = Array.from({ length: 30 }, (_, i) => `error line ${i + 1}`);
    lines[2] = `token ${token}`;
    const text = await renderFixPromptText({
      file: "lib/map.js",
      issues: ISSUES,
      testCommand: "npx mocha test/map.js",
      previousError: lines.join("\n")
    });
    assert.match(text, /Your previous fix failed:\nerror line 1\nerror line 2\ntoken \[REDACTED\]\n/);
    assert.match(text, /error line 15\nFix it with the smallest change\.\n$/);
    assert.doesNotMatch(text, /error line 16/);
    assert.ok(!text.includes(token));
  });

  it("masks extra secrets it is given", () => {
    assert.match(repairSection("password is hunter2-secret", ["hunter2-secret"]), /password is \[REDACTED\]/);
  });

  it("does not expand a placeholder that appears inside a value", async () => {
    const text = await renderFixPromptText({ file: "lib/{issues}.js", issues: ISSUES, testCommand: "npx mocha" });
    assert.match(text, /File: lib\/\{issues\}\.js\n/);
    assert.match(text, /Change only lib\/\{issues\}\.js\./);
  });

  it("refuses to render without issues", async () => {
    await assert.rejects(renderFixPromptText({ file: "lib/map.js", issues: [], testCommand: "npx mocha" }), /at least one issue/);
  });

  it("can use another template file", async () => {
    const templatePath = path.join(tmpRoot, "template.txt");
    await writeFile(templatePath, "F={file_path} T={test_command}\n{issues}\n");
    const text = await renderFixPromptText({ file: "a.js", issues: ISSUES.slice(0, 1), testCommand: "t", templatePath });
    assert.equal(text, "F=a.js T=t\n- Rule S3504 - Variables should be declared with let or const, line 12: Unexpected var, use let or const instead.\n");
  });
});

describe("worker/prompt renderFixPrompt", () => {
  it("writes a private file and returns its path", async () => {
    const promptPath = await renderFixPrompt({ file: "lib/map.js", issues: ISSUES, testCommand: "npx mocha test/map.js", tmpRoot });
    assert.ok(path.isAbsolute(promptPath));
    assert.ok(promptPath.startsWith(tmpRoot));
    assert.equal((await stat(promptPath)).mode & 0o777, 0o600);
    assert.equal((await stat(path.dirname(promptPath))).mode & 0o777, 0o700);
    assert.match(await readFile(promptPath, "utf8"), /^Fix SonarQube issues in one file\./);
  });

  it("gives each run its own file", async () => {
    const options = { file: "lib/map.js", issues: ISSUES, testCommand: "npx mocha", tmpRoot };
    assert.notEqual(await renderFixPrompt(options), await renderFixPrompt(options));
  });

  it("removePromptFile deletes the file and its folder, and only a prompt file", async () => {
    const promptPath = await renderFixPrompt({ file: "lib/map.js", issues: ISSUES, testCommand: "npx mocha", tmpRoot });
    await removePromptFile(promptPath);
    await assert.rejects(stat(path.dirname(promptPath)));
    await assert.rejects(removePromptFile(path.join(tmpRoot, "important.txt")), /Not a prompt file/);
  });
});
