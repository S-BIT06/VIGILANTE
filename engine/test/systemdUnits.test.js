// @ts-check
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const DIR = fileURLToPath(new URL("../deploy/systemd/", import.meta.url));

/**
 * Reads a unit file into { section: { key: [values] } }, ignoring comments.
 * @param {string} name
 * @returns {Promise<Record<string, Record<string, string[]>>>}
 */
async function readUnit(name) {
  const text = await readFile(`${DIR}${name}`, "utf8");
  /** @type {Record<string, Record<string, string[]>>} */
  const sections = {};
  let current = "";
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const header = /^\[(\w+)\]$/.exec(line);
    if (header) {
      current = header[1];
      sections[current] = {};
      continue;
    }
    const [key, ...rest] = line.split("=");
    (sections[current][key] ??= []).push(rest.join("="));
  }
  return sections;
}

describe("deploy/systemd units", () => {
  for (const [unit, command, log] of [
    ["vigilante-control.service", "/usr/bin/npm run control", "systemd-vigilante-control.log"],
    ["vigilante-worker.service", "/usr/bin/npm run worker", "systemd-vigilante-worker.log"]
  ]) {
    it(`${unit} restarts always, kills the whole cgroup, logs to runs/ and runs as a normal user`, async () => {
      const { Service } = await readUnit(unit);
      assert.deepEqual(Service.ExecStart, [command]);
      assert.deepEqual(Service.Restart, ["always"]);
      assert.deepEqual(Service.RestartSec, ["5"]);
      assert.deepEqual(Service.KillMode, ["control-group"]);
      assert.deepEqual(Service.TimeoutStopSec, ["70"]);
      assert.deepEqual(Service.EnvironmentFile, ["/opt/vigilante/.env"]);
      assert.deepEqual(Service.StandardOutput, [`append:/opt/vigilante/runs/${log}`]);
      assert.deepEqual(Service.User, ["vigilante"]);
      assert.notEqual(Service.User[0], "root");
    });
  }

  it("the worker is not restarted after a clean exit, and neither unit gives up after a crash loop", async () => {
    const worker = await readUnit("vigilante-worker.service");
    assert.deepEqual(worker.Service.RestartPreventExitStatus, ["0"]);
    for (const unit of ["vigilante-control.service", "vigilante-worker.service"]) {
      assert.deepEqual((await readUnit(unit)).Unit.StartLimitIntervalSec, ["0"]);
    }
  });

  it("the chaos service runs the script once, and the timer fires inside the night window and is not enabled by default", async () => {
    const service = await readUnit("vigilante-chaos.service");
    assert.deepEqual(service.Service.Type, ["oneshot"]);
    assert.deepEqual(service.Service.ExecStart, ["/usr/bin/node /opt/vigilante/scripts/chaos-kill.js"]);
    assert.equal(service.Install, undefined, "the chaos service itself is never enabled");

    const timer = await readUnit("vigilante-chaos.timer");
    assert.deepEqual(timer.Timer.OnCalendar, ["*-*-* 23:00:00 Asia/Kolkata"]);
    assert.deepEqual(timer.Timer.RandomizedDelaySec, ["7h"]);
    assert.deepEqual(timer.Timer.Unit, ["vigilante-chaos.service"]);

    const readme = await readFile(`${DIR}README.md`, "utf8");
    assert.match(readme, /\*\*not\*\* enabled by the steps above/);
    assert.match(readme, /systemctl enable --now vigilante-chaos\.timer/);
  });
});
