#!/usr/bin/env node
// @ts-check
// Stand-in for the `gh` program in tests. Put it first on PATH under the name `gh`.
// It never talks to GitHub. It writes every call to a log and answers from environment variables:
//   FAKE_GH_LOG            file that gets one JSON line per call: { argv, token }
//   FAKE_GH_REPO_JSON      answer to `gh repo view` (default: a fork of caolan/async owned by "bot")
//   FAKE_GH_LOGIN          answer to `gh api user` (default "bot")
//   FAKE_GH_PRS            answer to `gh pr list` (default "[]")
//   FAKE_GH_REPO_API       answer to `gh api repos/<r>` (default: push allowed)
//   FAKE_GH_ACTIONS        answer to `gh api repos/<r>/actions/permissions` (default: enabled); "403": refused
//   FAKE_GH_RUNS           answer to `gh api repos/<r>/actions/runs...` (default: refused with 403)
//   FAKE_GH_NO_WORKFLOW    when set, `gh api repos/<r>/contents/...` fails with 404
//   FAKE_GH_PR_URL         answer to `gh pr create`
//   FAKE_GH_FAIL           "<command> <subcommand>" that must fail, for example "pr create"
//   FAKE_GH_FAIL_MESSAGE   stderr text of that failure
//   FAKE_GH_STATE          file that makes `pr create`, `pr list`, `pr ready` and `pr close` stateful: one JSON
//                          line per write, appended atomically, so several processes can share it
import { appendFileSync, existsSync, readFileSync } from "node:fs";

const env = process.env;
const argv = process.argv.slice(2);

if (env.FAKE_GH_LOG) {
  appendFileSync(env.FAKE_GH_LOG, `${JSON.stringify({ argv, token: env.GH_TOKEN ?? null })}\n`);
}

const command = `${argv[0]} ${argv[1]}`;
if (env.FAKE_GH_FAIL === command) {
  process.stderr.write(`${env.FAKE_GH_FAIL_MESSAGE ?? "gh: failed"}\n`);
  process.exit(1);
}

/**
 * @param {string} flag
 * @returns {string}
 */
function flagValue(flag) {
  return argv[argv.indexOf(flag) + 1] ?? "";
}

/** @returns {any[]} Every write so far, oldest first. */
function readState() {
  const file = /** @type {string} */ (env.FAKE_GH_STATE);
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

/** @param {Record<string, any>} entry */
function writeState(entry) {
  appendFileSync(/** @type {string} */ (env.FAKE_GH_STATE), `${JSON.stringify(entry)}\n`);
}

/** @returns {string} The URL of the PR this call created. */
function createPr() {
  const token = `${process.pid}-${Date.now()}`;
  writeState({ op: "create", token, head: flagValue("--head"), label: flagValue("--label"), at: new Date().toISOString() });
  const number = readState().filter((entry) => entry.op === "create").findIndex((entry) => entry.token === token) + 1;
  return `https://github.com/bot/async/pull/${number}`;
}

/** @returns {string} Open PRs with the label, as `gh pr list --json` prints them. */
function listPrs() {
  const entries = readState();
  const creates = entries.filter((entry) => entry.op === "create");
  const prs = creates
    .map((entry, index) => ({ entry, number: index + 1 }))
    .filter(({ entry, number }) => entry.label === flagValue("--label") && !entries.some((e) => e.op === "close" && e.number === number))
    .map(({ entry, number }) => ({
      number,
      url: `https://github.com/bot/async/pull/${number}`,
      isDraft: !entries.some((e) => e.op === "ready" && e.number === number),
      headRefName: entry.head,
      createdAt: entry.at
    }));
  return JSON.stringify(prs);
}

/** @param {string} op */
function markPr(op) {
  writeState({ op, number: Number(argv[2]) });
  return "";
}

const DEFAULT_REPO = { isFork: true, parent: { name: "async", owner: { login: "caolan" } }, owner: { login: "bot" } };

const stateful = Boolean(env.FAKE_GH_STATE);

/** @type {Record<string, () => string>} Each answer is computed only for its own command. */
const answers = {
  "repo view": () => env.FAKE_GH_REPO_JSON ?? JSON.stringify(DEFAULT_REPO),
  "api user": () => `${env.FAKE_GH_LOGIN ?? "bot"}\n`,
  "pr list": () => (stateful ? listPrs() : (env.FAKE_GH_PRS ?? "[]")),
  "pr create": () => `${stateful ? createPr() : (env.FAKE_GH_PR_URL ?? "")}\n`,
  "label create": () => "",
  "pr ready": () => (stateful ? markPr("ready") : ""),
  "pr close": () => (stateful ? markPr("close") : "")
};

/**
 * `gh api repos/<owner>/<name>[/suffix]`, the read-only calls of the Pre-scan.
 * @param {string} apiPath
 * @returns {string}
 */
function repoApi(apiPath) {
  if (apiPath.includes("/actions/permissions")) {
    if (env.FAKE_GH_ACTIONS === "403") {
      process.stderr.write("gh: Resource not accessible by personal access token (HTTP 403)\n");
      process.exit(1);
    }
    return env.FAKE_GH_ACTIONS ?? '{"enabled":true,"allowed_actions":"all"}';
  }
  if (apiPath.includes("/actions/runs")) {
    if (env.FAKE_GH_RUNS) return env.FAKE_GH_RUNS;
    process.stderr.write("gh: Resource not accessible by personal access token (HTTP 403)\n");
    process.exit(1);
  }
  if (apiPath.includes("/contents/")) {
    if (!env.FAKE_GH_NO_WORKFLOW) return '{"type":"file","name":"sonar.yml"}';
    process.stderr.write("gh: Not Found (HTTP 404)\n");
    process.exit(1);
  }
  return env.FAKE_GH_REPO_API ?? '{"permissions":{"push":true}}';
}

if (argv[0] === "api" && argv[1]?.startsWith("repos/")) {
  process.stdout.write(repoApi(argv[1]));
  process.exit(0);
}

if (!(command in answers)) {
  process.stderr.write(`fake gh: unexpected command: ${argv.join(" ")}\n`);
  process.exit(2);
}
process.stdout.write(answers[command]());
