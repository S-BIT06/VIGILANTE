// @ts-check
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { loadConfig, parseTirionModels } from "../src/shared/config.js";
import { createModelRotation, modelArgs, modelLabel, RESET_INTERVAL_MS } from "../src/worker/modelRotation.js";

const MODELS = [
  { profile: "claude_code", model: "claude-sonnet-5-5" },
  { profile: "gemini", model: "gemini-flash-lite-latest" },
  { profile: "gemini", model: "gemini-flash-latest" }
];

describe("shared/config parseTirionModels", () => {
  it("reads a comma-separated list of <profile>:<model>", () => {
    assert.deepEqual(parseTirionModels("claude_code:claude-sonnet-5-5, gemini:gemini-flash-lite-latest"), [
      { profile: "claude_code", model: "claude-sonnet-5-5" },
      { profile: "gemini", model: "gemini-flash-lite-latest" }
    ]);
  });

  it("keeps a colon inside the model name", () => {
    assert.deepEqual(parseTirionModels("local:llama3:8b"), [{ profile: "local", model: "llama3:8b" }]);
  });

  it("gives an empty list for nothing, and null for a malformed entry", () => {
    assert.deepEqual(parseTirionModels(undefined), []);
    assert.deepEqual(parseTirionModels("  "), []);
    for (const bad of ["gemini", ":model", "profile:", "a:b,,c:d", "a:b,c"]) {
      assert.equal(parseTirionModels(bad), null, bad);
    }
  });

  it("loadConfig exposes the list and rejects a malformed one by name", () => {
    const env = {
      DATABASE_URL: "postgres://u:p@127.0.0.1:1/x",
      SONAR_TOKEN: "t",
      SONAR_ORGANIZATION: "o",
      SONAR_PROJECT_KEY: "k",
      GITHUB_TOKEN: "g",
      GITHUB_REPO: "owner/repo"
    };
    assert.deepEqual(loadConfig(env).tirionModels, []);
    assert.deepEqual(loadConfig({ ...env, TIRION_MODELS: "gemini:flash" }).tirionModels, [{ profile: "gemini", model: "flash" }]);
    assert.throws(() => loadConfig({ ...env, TIRION_MODELS: "gemini" }), /Invalid configuration: TIRION_MODELS/);
  });
});

describe("worker/modelRotation", () => {
  it("starts at the first model and stays there until told to move", () => {
    const rotation = createModelRotation({ models: MODELS });
    assert.equal(rotation.size, 3);
    assert.deepEqual(rotation.current(), MODELS[0]);
    assert.deepEqual(rotation.current(), MODELS[0]);
  });

  it("advance moves on, remembers the choice, and wraps around", () => {
    const rotation = createModelRotation({ models: MODELS });
    assert.deepEqual(rotation.advance(), MODELS[1]);
    assert.deepEqual(rotation.current(), MODELS[1]);
    rotation.advance();
    assert.deepEqual(rotation.advance(), MODELS[0]);
  });

  it("goes back to the first model once an hour, and not more often", () => {
    let now = 1_000_000;
    const rotation = createModelRotation({ models: MODELS, clock: () => now });
    rotation.advance();
    now += RESET_INTERVAL_MS - 1;
    assert.deepEqual(rotation.current(), MODELS[1]);
    now += 1;
    assert.deepEqual(rotation.current(), MODELS[0]);
    rotation.advance();
    now += 60_000;
    assert.deepEqual(rotation.current(), MODELS[1], "a second reset inside the hour does not happen");
    now += RESET_INTERVAL_MS;
    assert.deepEqual(rotation.current(), MODELS[0]);
  });

  it("with no models current and advance give null", () => {
    const rotation = createModelRotation({ models: [] });
    assert.equal(rotation.size, 0);
    assert.equal(rotation.current(), null);
    assert.equal(rotation.advance(), null);
  });

  it("builds the Tirion arguments and the label from a choice", () => {
    assert.deepEqual(modelArgs(MODELS[1]), ["--build-provider-profile", "gemini", "--build-base-model", "gemini-flash-lite-latest"]);
    assert.deepEqual(modelArgs(null), []);
    assert.equal(modelLabel(MODELS[0]), "claude_code:claude-sonnet-5-5");
  });
});
