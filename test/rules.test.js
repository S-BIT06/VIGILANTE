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
    assert.deepEqual(rules, { allow: ["S1"], deny: [], needsHuman: { S2: ["word"] } });
    assert.ok(Object.isFrozen(rules));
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
