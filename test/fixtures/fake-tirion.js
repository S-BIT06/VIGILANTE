#!/usr/bin/env node
// @ts-check
// Stand-in for the `tirion` program in tests. Put it first on PATH under the name `tirion`.
// It replays a recorded run and is steered by environment variables:
//   FAKE_TIRION_JSONL            file to print on stdout
//   FAKE_TIRION_STDERR           file to print on stderr
//   FAKE_TIRION_EXIT             exit code (default 0)
//   FAKE_TIRION_SLEEP_MS         wait this long before printing (for the timeout test)
//   FAKE_TIRION_IGNORE_SIGTERM   set to 1 to ignore SIGTERM (for the SIGKILL test)
//   FAKE_TIRION_CHILD_PID_FILE   start a child process and write its pid here
//   FAKE_TIRION_ARGS_FILE        write the arguments, working folder and environment here
//   FAKE_TIRION_RUN_LOG          append one JSON line per fix run (not per `tirion vortex status`)
//   FAKE_TIRION_EDIT             set to 1 to make a real change: the first `var ` becomes `let ` in the
//                                file named by the `File:` line of the prompt (the fix prompt format)
//   FAKE_TIRION_VORTEX_EXIT      exit code of `tirion vortex status` (default 0)
//   FAKE_TIRION_QUOTA_MODELS     comma-separated --build-base-model values that get a quota failure: the
//                                files FAKE_TIRION_QUOTA_JSONL and FAKE_TIRION_QUOTA_STDERR, exit 1, no edit
import { spawn } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const env = process.env;

if (process.argv[2] === "vortex") {
  process.stdout.write("vortex: fake status\n");
  process.exit(Number(env.FAKE_TIRION_VORTEX_EXIT ?? 0));
}

const modelFlag = process.argv.indexOf("--build-base-model");
const model = modelFlag === -1 ? null : process.argv[modelFlag + 1];
const isQuotaModel = model !== null && (env.FAKE_TIRION_QUOTA_MODELS ?? "").split(",").includes(model);

if (env.FAKE_TIRION_RUN_LOG) {
  appendFileSync(env.FAKE_TIRION_RUN_LOG, `${JSON.stringify({ pid: process.pid, cwd: process.cwd(), model, argv: process.argv.slice(2) })}\n`);
}

function editFile() {
  const promptArg = process.argv[process.argv.indexOf("--prompt") + 1] ?? "";
  const prompt = readFileSync(promptArg.replace(/^@/, ""), "utf8");
  const file = /^File: (.+)$/m.exec(prompt)?.[1];
  if (!file) return;
  const target = path.join(process.cwd(), file);
  writeFileSync(target, readFileSync(target, "utf8").replace("var ", "let "));
}

if (env.FAKE_TIRION_EDIT === "1" && !isQuotaModel) editFile();

if (env.FAKE_TIRION_ARGS_FILE) {
  writeFileSync(env.FAKE_TIRION_ARGS_FILE, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), env }));
}
if (env.FAKE_TIRION_IGNORE_SIGTERM === "1") {
  process.on("SIGTERM", () => {});
}
if (env.FAKE_TIRION_CHILD_PID_FILE) {
  // Lives 30 s on its own, in the same process group as this program, and does not hold our pipes.
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });
  child.unref();
  writeFileSync(env.FAKE_TIRION_CHILD_PID_FILE, String(child.pid));
}

function replayQuota() {
  if (env.FAKE_TIRION_QUOTA_JSONL) process.stdout.write(readFileSync(env.FAKE_TIRION_QUOTA_JSONL));
  if (env.FAKE_TIRION_QUOTA_STDERR) process.stderr.write(readFileSync(env.FAKE_TIRION_QUOTA_STDERR));
  process.exitCode = 1;
}

function replay() {
  if (isQuotaModel) {
    replayQuota();
    return;
  }
  if (env.FAKE_TIRION_JSONL) process.stdout.write(readFileSync(env.FAKE_TIRION_JSONL));
  if (env.FAKE_TIRION_STDERR) process.stderr.write(readFileSync(env.FAKE_TIRION_STDERR));
  process.exitCode = Number(env.FAKE_TIRION_EXIT ?? 0);
}

const sleepMs = Number(env.FAKE_TIRION_SLEEP_MS ?? 0);
if (sleepMs > 0) {
  setTimeout(replay, sleepMs);
} else {
  replay();
}
