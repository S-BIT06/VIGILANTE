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
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const env = process.env;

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

function replay() {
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
