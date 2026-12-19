#!/usr/bin/env node
// @ts-check
// Stand-in for the `gh` program in tests. Put it first on PATH under the name `gh`.
// It never talks to GitHub. It writes every call to a log and answers from environment variables:
//   FAKE_GH_LOG            file that gets one JSON line per call: { argv, token }
//   FAKE_GH_REPO_JSON      answer to `gh repo view` (default: a fork of caolan/async owned by "bot")
//   FAKE_GH_LOGIN          answer to `gh api user` (default "bot")
//   FAKE_GH_PRS            answer to `gh pr list` (default "[]")
//   FAKE_GH_PR_URL         answer to `gh pr create`
//   FAKE_GH_FAIL           "<command> <subcommand>" that must fail, for example "pr create"
//   FAKE_GH_FAIL_MESSAGE   stderr text of that failure
import { appendFileSync } from "node:fs";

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

const DEFAULT_REPO = { isFork: true, parent: { name: "async", owner: { login: "caolan" } }, owner: { login: "bot" } };

/** @type {Record<string, string>} */
const answers = {
  "repo view": env.FAKE_GH_REPO_JSON ?? JSON.stringify(DEFAULT_REPO),
  "api user": `${env.FAKE_GH_LOGIN ?? "bot"}\n`,
  "pr list": env.FAKE_GH_PRS ?? "[]",
  "pr create": `${env.FAKE_GH_PR_URL ?? ""}\n`,
  "label create": "",
  "pr ready": "",
  "pr close": ""
};

if (!(command in answers)) {
  process.stderr.write(`fake gh: unexpected command: ${argv.join(" ")}\n`);
  process.exit(2);
}
process.stdout.write(answers[command]);
