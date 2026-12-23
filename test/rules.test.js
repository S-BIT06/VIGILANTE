// @ts-check
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadRules } from "../src/control/rules.js";

describe("control/rules loadRules", () => {
  /** @type {string} */
  let dir;

  before(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "rules-"));
  });

  after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  /**
   * @param {string} name
   * @param {unknown} content
   * @returns {Promise<string>}
   */
  async function write(name, content) {
    const file = path.join(dir, name);
    await writeFile(file, JSON.stringify(content));
    return file;
  }

  it("reads a valid file and freezes the result", async () => {
    const file = await write("ok.json", { allow: ["S1"], deny: [], needsHuman: { S2: ["word"] } });
    const rules = await loadRules(file);
    assert.deepEqual(rules, { allow: ["S1"], deny: [], needsHuman: { S2: ["word"] }, autofix: {} });
    assert.ok(Object.isFrozen(rules));
  });

  it("reads the autofix map: SonarQube rule -> ESLint core rules", async () => {
    const file = await write("autofix.json", { allow: ["S1"], deny: [], needsHuman: {}, autofix: { S1: ["no-var", "prefer-const"] } });
    assert.deepEqual((await loadRules(file)).autofix, { S1: ["no-var", "prefer-const"] });
  });

  it("the shipped config/rules.json maps S3504 to no-var and prefer-const", async () => {
    assert.deepEqual((await loadRules()).autofix, { S3504: ["no-var", "prefer-const"] });
  });

  it("rejects a malformed autofix section", async () => {
    const cases = [
      [],
      null,
      "no-var",
      { S1: "no-var" },
      { S1: [] },
      { S1: [""] },
      { S1: ["no-var", 3] },
      { "javascript:S1": ["no-var"] },
      { S1: null }
    ];
    for (const [index, autofix] of cases.entries()) {
      const file = await write(`bad-autofix-${index}.json`, { allow: [], deny: [], needsHuman: {}, autofix });
      await assert.rejects(loadRules(file), /Invalid rules file/, `case ${index}`);
    }
  });

  it("rejects prefixed rule keys", async () => {
    const file = await write("prefixed.json", { allow: ["javascript:S1"], deny: [], needsHuman: {} });
    await assert.rejects(loadRules(file), /bare rule keys/);
  });

  it("rejects missing or malformed sections", async () => {
    const cases = [
      { deny: [], needsHuman: {} },
      { allow: [], deny: "S1", needsHuman: {} },
      { allow: [], deny: [], needsHuman: [] },
      { allow: [], deny: [], needsHuman: null },
      { allow: [], deny: [], needsHuman: { "javascript:S2": ["word"] } },
      { allow: [], deny: [], needsHuman: { S2: "word" } },
      { allow: [""], deny: [], needsHuman: {} }
    ];
    for (const [index, content] of cases.entries()) {
      const file = await write(`bad-${index}.json`, content);
      await assert.rejects(loadRules(file), /Invalid rules file/, `case ${index}`);
    }
  });
});
