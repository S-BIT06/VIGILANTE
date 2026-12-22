// @ts-check
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildExcerpt, removePromptFile, renderFixPrompt, renderFixPromptText, repairSection } from "../src/worker/prompt.js";

const ISSUES = [
  { rule: "S3504", rule_name: "Variables should be declared with let or const", line: 12, message: "Unexpected var, use let or const instead." },
  { rule: "S3504", rule_name: "Variables should be declared with let or const", line: 40, message: "Unexpected var,\nuse let or const instead." }
];
const CODE = "11: const a = 1;\n12: var b = 2;";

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
    const text = await renderFixPromptText({ file: "lib/map.js", issues: ISSUES, code: CODE });
    assert.match(text, /^Fix SonarQube issues in one file\.\n\nFile: lib\/map\.js\nIssues:\n/);
    assert.match(text, /- Rule S3504 - Variables should be declared with let or const, line 12: Unexpected var, use let or const instead\./);
    assert.match(text, /line 40: Unexpected var, use let or const instead\./);
    assert.match(text, /- Change only lib\/map\.js\. Do not edit other files\./);
    assert.match(text, /reply exactly:\n {2}SKIP: <reason>\n$/);
    assert.doesNotMatch(text, /\{file_path\}|\{issues\}|\{code\}|\{test_command\}/);
    assert.doesNotMatch(text, /Your previous fix failed/);
  });

  it("has a Code section with the excerpt, says it is the current content, and no longer asks for a test run", async () => {
    const text = await renderFixPromptText({ file: "lib/map.js", issues: ISSUES, code: CODE });
    assert.match(text, /\nCode \(current content of lib\/map\.js around each issue, every line prefixed with its number\):\n11: const a = 1;\n12: var b = 2;\n\nRules:\n/);
    assert.match(text, /- The Code section is the current content of the file\. Edit the file using it\.\n {2}Read more of the file only if the excerpt is not enough\./);
    assert.doesNotMatch(text, /Run only the tests/);
    assert.doesNotMatch(text, /mocha/);
    assert.match(text, /- Do not explore the rest of the repository\./);
  });

  it("says so when there is no excerpt", async () => {
    const text = await renderFixPromptText({ file: "lib/map.js", issues: ISSUES, code: "  " });
    assert.match(text, /\(no lines to show: read the file\)/);
  });

  it("never runs npm test", async () => {
    const text = await renderFixPromptText({ file: "lib/map.js", issues: ISSUES, code: CODE });
    assert.doesNotMatch(text, /npm test/);
  });

  it("adds the first 15 lines of the previous error, masked", async () => {
    const token = "ghp_" + "b".repeat(36);
    const lines = Array.from({ length: 30 }, (_, i) => `error line ${i + 1}`);
    lines[2] = `token ${token}`;
    const text = await renderFixPromptText({
      file: "lib/map.js",
      issues: ISSUES,
      code: CODE,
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

  it("does not expand a placeholder that appears inside a value, the code included", async () => {
    const text = await renderFixPromptText({ file: "lib/{issues}.js", issues: ISSUES, code: "1: const x = '{file_path} {code}';" });
    assert.match(text, /File: lib\/\{issues\}\.js\n/);
    assert.match(text, /Change only lib\/\{issues\}\.js\./);
    assert.match(text, /1: const x = '\{file_path\} \{code\}';/);
  });

  it("refuses to render without issues", async () => {
    await assert.rejects(renderFixPromptText({ file: "lib/map.js", issues: [], code: CODE }), /at least one issue/);
  });

  it("can use another template file", async () => {
    const templatePath = path.join(tmpRoot, "template.txt");
    await writeFile(templatePath, "F={file_path} C={code}\n{issues}\n");
    const text = await renderFixPromptText({ file: "a.js", issues: ISSUES.slice(0, 1), code: "1: x", templatePath });
    assert.equal(text, "F=a.js C=1: x\n- Rule S3504 - Variables should be declared with let or const, line 12: Unexpected var, use let or const instead.\n");
  });
});

describe("worker/prompt buildExcerpt", () => {
  const lines = Array.from({ length: 50 }, (_, i) => `line ${i + 1}`);
  const content = `${lines.join("\n")}\n`;

  it("takes 3 lines before and after an issue line, each prefixed with its number", () => {
    assert.equal(buildExcerpt(content, [10]), ["7: line 7", "8: line 8", "9: line 9", "10: line 10", "11: line 11", "12: line 12", "13: line 13"].join("\n"));
  });

  it("stops at the start and the end of the file", () => {
    assert.equal(buildExcerpt(content, [2]).split("\n").length, 5);
    assert.equal(buildExcerpt(content, [2]).split("\n")[0], "1: line 1");
    assert.equal(buildExcerpt(content, [50]).split("\n").at(-1), "50: line 50");
    assert.equal(buildExcerpt(content, [50]).split("\n").length, 4);
  });

  it("merges overlapping ranges and leaves a gap between ranges that do not touch", () => {
    const merged = buildExcerpt(content, [10, 14]).split("\n");
    assert.deepEqual(merged.map((l) => Number.parseInt(l, 10)), [7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]);
    const apart = buildExcerpt(content, [5, 30]).split("\n").map((l) => Number.parseInt(l, 10));
    assert.deepEqual(apart, [2, 3, 4, 5, 6, 7, 8, 27, 28, 29, 30, 31, 32, 33]);
  });

  it("ignores duplicate lines, lines out of order and lines outside the file", () => {
    assert.equal(buildExcerpt(content, [30, 10, 10, 0, -4, 51, 2.5]), buildExcerpt(content, [10, 30]));
    assert.equal(buildExcerpt(content, [99]), "");
    assert.equal(buildExcerpt(content, []), "");
  });

  it("reads CRLF files and a file without a final newline", () => {
    assert.equal(buildExcerpt("a\r\nb\r\nc", [2]), "1: a\n2: b\n3: c");
    assert.equal(buildExcerpt("a\nb\n", [2]), "1: a\n2: b");
  });

  it("keeps at most 120 lines and cuts the lines furthest from any issue first", () => {
    const big = `${Array.from({ length: 1000 }, (_, i) => `l${i + 1}`).join("\n")}\n`;
    const issueLines = Array.from({ length: 30 }, (_, i) => 10 + i * 30); // 30 ranges of 7 lines: 210 lines
    const kept = buildExcerpt(big, issueLines).split("\n").map((l) => Number.parseInt(l, 10));
    assert.equal(kept.length, 120);
    assert.deepEqual(kept, [...kept].sort((a, b) => a - b));
    for (const line of issueLines) assert.ok(kept.includes(line), `issue line ${line} stays`);
    // 30 issue lines + 60 at distance 1 + 30 of the 60 at distance 2 (the earliest win the tie); none at distance 3.
    for (const line of issueLines) assert.ok(kept.includes(line - 1) && kept.includes(line + 1), `neighbours of ${line} stay`);
    const farthest = kept.filter((n) => Math.min(...issueLines.map((l) => Math.abs(n - l))) === 3);
    assert.deepEqual(farthest, []);
  });

  it("can use a smaller window and limit", () => {
    assert.equal(buildExcerpt(content, [10], { context: 1 }), "9: line 9\n10: line 10\n11: line 11");
    assert.equal(buildExcerpt(content, [10], { maxLines: 2 }), "9: line 9\n10: line 10", "the line itself first, then the earlier neighbour");
  });
});

describe("worker/prompt renderFixPrompt", () => {
  it("writes a private file and returns its path", async () => {
    const promptPath = await renderFixPrompt({ file: "lib/map.js", issues: ISSUES, code: CODE, tmpRoot });
    assert.ok(path.isAbsolute(promptPath));
    assert.ok(promptPath.startsWith(tmpRoot));
    assert.equal((await stat(promptPath)).mode & 0o777, 0o600);
    assert.equal((await stat(path.dirname(promptPath))).mode & 0o777, 0o700);
    assert.match(await readFile(promptPath, "utf8"), /^Fix SonarQube issues in one file\./);
  });

  it("gives each run its own file", async () => {
    const options = { file: "lib/map.js", issues: ISSUES, code: CODE, tmpRoot };
    assert.notEqual(await renderFixPrompt(options), await renderFixPrompt(options));
  });

  it("removePromptFile deletes the file and its folder, and only a prompt file", async () => {
    const promptPath = await renderFixPrompt({ file: "lib/map.js", issues: ISSUES, code: CODE, tmpRoot });
    await removePromptFile(promptPath);
    await assert.rejects(stat(path.dirname(promptPath)));
    await assert.rejects(removePromptFile(path.join(tmpRoot, "important.txt")), /Not a prompt file/);
  });
});
