// @ts-check
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

/** @param {string} name @returns {Promise<string>} The file's text with LF line ends. */
async function read(name) {
  return (await readFile(`${ROOT}${name}`, "utf8")).replaceAll("\r\n", "\n");
}

/**
 * Splits the compose file into its top-level blocks: "services" children and "volumes" names.
 * A small reader for this one file, which keeps to plain two-space YAML.
 * @param {string} text
 * @returns {{ services: Record<string, string>, volumes: string[] }}
 */
function parseCompose(text) {
  /** @type {Record<string, string>} */
  const services = {};
  /** @type {string[]} */
  const volumes = [];
  let top = "";
  let current = "";
  for (const line of text.split("\n")) {
    if (/^\S/.test(line)) {
      top = line.replace(/:.*$/, "");
      current = "";
      continue;
    }
    if (top === "services") {
      const name = /^ {2}([a-z][\w-]*):\s*$/.exec(line);
      if (name) {
        current = name[1];
        services[current] = "";
        continue;
      }
      if (current) services[current] += `${line}\n`;
    }
    if (top === "volumes") {
      const volume = /^ {2}([\w-]+):/.exec(line);
      if (volume) volumes.push(volume[1]);
    }
  }
  return { services, volumes };
}

/** @param {string} block @param {string} key @returns {string|undefined} The value of a one-line key. */
function value(block, key) {
  return new RegExp(`^ {4}${key}:\\s*(.+)$`, "m").exec(block)?.[1].trim();
}

/** @param {string} block @param {string} pattern @returns {string[]} The `- ` items under a key of the block. */
function listUnder(block, pattern) {
  const lines = block.split("\n");
  const start = lines.findIndex((line) => new RegExp(pattern).test(line));
  if (start < 0) return [];
  const items = [];
  for (const line of lines.slice(start + 1)) {
    const item = /^ {6}- (.+)$/.exec(line);
    if (!item) break;
    items.push(item[1].trim());
  }
  return items;
}

const LONG_RUNNING = ["control", "worker-a", "worker-b"];

describe("docker-compose.yml", async () => {
  const text = await read("docker-compose.yml");
  const { services, volumes } = parseCompose(text);

  it("keeps the postgres service as it was and out of the night profile", () => {
    assert.ok(services.postgres);
    assert.equal(value(services.postgres, "image"), "postgres:17-alpine");
    assert.equal(value(services.postgres, "restart"), "unless-stopped");
    assert.equal(value(services.postgres, "container_name"), "sharik-layla-postgres");
    assert.doesNotMatch(services.postgres, /profiles:/);
    assert.match(services.postgres, /healthcheck:\n\s+test: \["CMD-SHELL", "pg_isready/);
  });

  it("puts migrate, control, worker-a, worker-b and the web app under the night profile, and nothing else", () => {
    assert.deepEqual(Object.keys(services).sort(), ["control", "migrate", "postgres", "web", "worker-a", "worker-b"]);
    for (const name of ["migrate", "web", ...LONG_RUNNING]) {
      assert.equal(value(services[name], "profiles"), '["night"]', name);
    }
  });

  it("restarts the long-running services by themselves and the migration on failure", () => {
    assert.equal(value(services.migrate, "restart"), "on-failure");
    for (const name of LONG_RUNNING) {
      assert.equal(value(services[name], "restart"), "unless-stopped", name);
    }
  });

  it("gives every night service init, an optional env file, and a stop grace period for the worker's 60 s", () => {
    for (const name of ["migrate", ...LONG_RUNNING]) {
      assert.equal(value(services[name], "init"), "true", name);
      // A self-hosted install starts without .env: settings come from the dashboard.
      assert.match(services[name], /env_file:\n\s+- path: \.env\n\s+required: false/, name);
    }
    for (const name of LONG_RUNNING) {
      assert.equal(value(services[name], "stop_grace_period"), "70s", name);
    }
  });

  it("waits for a healthy postgres, and for the migration to complete before control and the workers", () => {
    for (const name of ["migrate", ...LONG_RUNNING]) {
      assert.match(services[name], /depends_on:\n\s+postgres:\n\s+condition: service_healthy/, name);
    }
    for (const name of LONG_RUNNING) {
      assert.match(services[name], /migrate:\n\s+condition: service_completed_successfully/, name);
    }
  });

  it("points DATABASE_URL at the postgres service, not at localhost", () => {
    for (const name of ["migrate", ...LONG_RUNNING]) {
      const url = /DATABASE_URL: (\S+)/.exec(services[name])?.[1] ?? "";
      assert.match(url, /@postgres:5432\//, name);
      assert.doesNotMatch(url, /127\.0\.0\.1|localhost/, name);
    }
  });

  it("gives each worker its own WORKER_ID, target volume and tirion home volume", () => {
    const ids = LONG_RUNNING.map((name) => /WORKER_ID: (\S+)/.exec(services[name])?.[1]);
    assert.deepEqual(ids, ["control", "worker-a", "worker-b"]);
    const targets = LONG_RUNNING.map((name) => listUnder(services[name], "^ {4}volumes:").find((item) => item.endsWith(":/data/target")));
    const homes = LONG_RUNNING.map((name) => listUnder(services[name], "^ {4}volumes:").find((item) => item.endsWith(":/home/node/tirion-home")));
    for (const list of [targets, homes]) {
      assert.ok(list.every(Boolean), "every service mounts the volume");
      assert.equal(new Set(list).size, list.length, "no two services share a volume");
    }
    for (const item of [...targets, ...homes]) {
      assert.ok(volumes.includes(/** @type {string} */ (item).split(":")[0]), `${item} is declared`);
    }
    assert.ok(volumes.includes("sharik_layla_pgdata"));
    for (const name of LONG_RUNNING) {
      assert.match(services[name], /TARGET_REPO_DIR: \/data\/target/, name);
      assert.match(services[name], /TIRION_HOME: \/home\/node\/tirion-home/, name);
    }
  });

  it("mounts ./runs for the logs in every long-running service", () => {
    for (const name of LONG_RUNNING) {
      assert.ok(listUnder(services[name], "^ {4}volumes:").includes("./runs:/app/runs"), name);
    }
  });

  it("runs the role as the command of the image", () => {
    assert.equal(value(services.migrate, "command"), '["migrate"]');
    assert.equal(value(services.control, "command"), '["control"]');
    assert.equal(value(services["worker-a"], "command"), '["worker"]');
    assert.equal(value(services["worker-b"], "command"), '["worker"]');
  });

  it("holds no secret value: tokens and keys come from .env", () => {
    assert.doesNotMatch(text, /(GITHUB_TOKEN|SONAR_TOKEN)\s*[:=]/);
    assert.doesNotMatch(text, /gh[pousr]_[A-Za-z0-9]{20,}|github_pat_|squ_[a-z0-9]{20,}/);
    // The only password is the database's own, read from the environment with the same default as the postgres service.
    const passwords = [...text.matchAll(/\$\{POSTGRES_PASSWORD:-([^}]*)\}/g)].map((match) => match[1]);
    assert.equal(passwords.length, 6, "the postgres service, the four night services and the web app");
    assert.ok(passwords.every((password) => password === passwords[0]), "one default everywhere");
  });
});

describe("Dockerfile", async () => {
  const text = await read("Dockerfile");

  it("starts from node 22 on bookworm-slim and installs the tools the worker needs", () => {
    assert.match(text, /^FROM node:22-bookworm-slim$/m);
    assert.match(text, /apt-get install -y --no-install-recommends git ca-certificates curl bash procps/);
  });

  it("installs the GitHub CLI from its official apt repository", () => {
    assert.match(text, /https:\/\/cli\.github\.com\/packages\/githubcli-archive-keyring\.gpg/);
    assert.match(text, /deb \[arch=.*signed-by=.*\] https:\/\/cli\.github\.com\/packages stable main/);
    assert.match(text, /apt-get install -y --no-install-recommends gh\b/);
  });

  it("installs the tirion CLI as the node user and puts it on PATH", () => {
    const user = text.indexOf("USER node");
    const install = text.indexOf("curl -fsSL https://raw.githubusercontent.com/tirioncode/tirion/main/install.sh | sh -s -- --no-app");
    assert.ok(user > 0 && install > user, "the install runs after USER node");
    assert.match(text, /^ENV PATH="[^"]*\/home\/node\/\.local\/bin[^"]*\$\{PATH\}"$/m);
  });

  it("installs production dependencies with npm ci, then copies src, config, prompts, db and scripts", () => {
    const ci = text.indexOf("npm ci --omit=dev");
    assert.ok(ci > 0);
    for (const folder of ["src", "config", "prompts", "db", "scripts"]) {
      const copy = text.indexOf(`COPY --chown=node:node ${folder} ./${folder}`);
      assert.ok(copy > ci, `${folder} is copied after npm ci`);
    }
  });

  it("runs as node through the entry point script, and never as root at the end", () => {
    assert.match(text, /^ENTRYPOINT \["bash", "\/app\/scripts\/docker-entrypoint\.sh"\]$/m);
    const users = [...text.matchAll(/^USER (\S+)$/gm)].map((match) => match[1]);
    assert.equal(users.at(-1), "node");
  });

  it("holds no secret value", () => {
    assert.doesNotMatch(text, /gh[pousr]_[A-Za-z0-9]{20,}|github_pat_|TOKEN\s*=|PASSWORD\s*=/);
  });
});

describe(".dockerignore", async () => {
  const lines = (await read(".dockerignore")).split("\n").map((line) => line.trim());

  it("keeps node_modules, .env, runs, coverage, .git, .worktrees and .tirion-build out of the image", () => {
    for (const entry of ["node_modules", ".env", "runs", "coverage", ".git", ".worktrees", ".tirion-build"]) {
      assert.ok(lines.includes(entry), entry);
    }
  });
});

describe("scripts/docker-entrypoint.sh", async () => {
  const text = await read("scripts/docker-entrypoint.sh");

  it("clones the target repository when the folder is not a checkout, installs in it, and execs the role", () => {
    assert.match(text, /worker \| control \| migrate \| web\) ;;/);
    assert.match(text, /\[ ! -d "\$TARGET_REPO_DIR\/\.git" \]/);
    assert.match(text, /clone "https:\/\/github\.com\/\$GITHUB_REPO" "\$TARGET_REPO_DIR"/);
    assert.match(text, /npm ci --no-audit --no-fund/);
    assert.match(text, /^exec npm run "\$ROLE"$/m);
  });

  it("gives git the token through a credential helper, never in a URL or an argument", () => {
    assert.match(text, /credential\.helper=!f\(\)/);
    assert.doesNotMatch(text, /https:\/\/[^\s"]*\$\{?GITHUB_TOKEN/);
    assert.doesNotMatch(text, /x-access-token:\$/);
  });
});

describe("scripts/docker-pull-the-plug.sh", async () => {
  const text = await read("scripts/docker-pull-the-plug.sh");

  it("waits for a pushed task of worker-a, kills its container, waits for worker-b's takeover and restarts worker-a", () => {
    const order = [
      "wait-owned --owner worker-a --step pushed",
      'docker kill "$CONTAINER"',
      "wait-event --task \"$TASK_ID\" --kind takeover --worker worker-b",
      '"${TOOLS[@]}" events --task "$TASK_ID"',
      "restore_worker_a\necho"
    ].map((part) => text.indexOf(part));
    assert.ok(order.every((index) => index > 0), JSON.stringify(order));
    assert.deepEqual([...order].sort((a, b) => a - b), order, "the steps run in this order");
    assert.match(text, /trap restore_worker_a EXIT/);
  });
});
