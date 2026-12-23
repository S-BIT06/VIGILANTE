// @ts-check
import { execFileSync } from "node:child_process";
import { findLeaks } from "../src/shared/secretScan.js";

let files = [];
try {
  const output = execFileSync("git", ["ls-files", "-co", "--exclude-standard"], { encoding: "utf8" });
  files = output.split("\n").map(f => f.trim()).filter(Boolean);
} catch (err) {
  console.error("Failed to list files with git:", err);
  process.exit(1);
}

const leaks = findLeaks(files);

if (leaks.length > 0) {
  for (const leak of leaks) {
    console.error(`ERROR: Found secret token matching pattern in file: ${leak.file} (${leak.pattern})`);
  }
  console.error("\nSecret linting failed: sensitive token pattern found outside test fixtures.");
  process.exit(1);
} else {
  console.log("Secret linting passed: no exposed tokens found.");
}
