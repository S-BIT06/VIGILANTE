#!/usr/bin/env bash
# Checks this machine before a night (npm run doctor).
#
# Prints the node version, the tirion version and `tirion doctor` summary, the GitHub account that gh
# is logged in as (never the token), whether PostgreSQL is reachable and migrated, and which settings
# the environment has (names only, never values).
# Exits 1 when a hard check fails: node too old, tirion or gh missing or not logged in, database not
# reachable or not migrated, a required setting missing. Everything else is a warning.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1

FAILURES=0
EXAMPLE_FILE="${DOCTOR_EXAMPLE_FILE:-.env.example}"
MIN_NODE_MAJOR=22
MIN_NODE_MINOR=18
# Names the worker and control processes read (src/shared/config.js). Values are never printed.
REQUIRED_NAMES="DATABASE_URL SONAR_TOKEN SONAR_ORGANIZATION SONAR_PROJECT_KEY GITHUB_TOKEN GITHUB_REPO"
OPTIONAL_NAMES="WORKER_ID JOB_ID TIRION_MODELS GITHUB_OWNER SONAR_HOST_URL BUDGET_USD TARGET_REPO_DIR"

ok() { printf 'ok    %s\n' "$1"; }
warn() { printf 'warn  %s\n' "$1"; }
fail() {
  printf 'FAIL  %s\n' "$1"
  FAILURES=$((FAILURES + 1))
}

# Runs a command with a time limit when `timeout` exists (Linux), without one otherwise.
limited() {
  if command -v timeout >/dev/null 2>&1; then
    timeout 30 "$@"
  else
    "$@"
  fi
}

# Hides anything that looks like a token if a tool prints one by mistake.
mask() {
  sed -E 's/(ghp_|gho_|ghs_|github_pat_|squ_|sqp_|sqa_|AIza)[A-Za-z0-9_-]+/\1[REDACTED]/g'
}

check_node() {
  if ! command -v node >/dev/null 2>&1; then
    fail "node is not installed (need ${MIN_NODE_MAJOR}.${MIN_NODE_MINOR} or newer)"
    return
  fi
  local version major minor rest
  version="$(node --version)"
  rest="${version#v}"
  major="${rest%%.*}"
  rest="${rest#*.}"
  minor="${rest%%.*}"
  if [ "$major" -gt "$MIN_NODE_MAJOR" ] || { [ "$major" -eq "$MIN_NODE_MAJOR" ] && [ "$minor" -ge "$MIN_NODE_MINOR" ]; }; then
    ok "node $version"
  else
    fail "node $version is too old (need ${MIN_NODE_MAJOR}.${MIN_NODE_MINOR} or newer)"
  fi
}

check_tirion() {
  if ! command -v tirion >/dev/null 2>&1; then
    fail "tirion is not installed or not on PATH"
    return
  fi
  ok "tirion $(limited tirion --version 2>&1 | head -n 1 | mask)"
  local summary
  if summary="$(limited tirion doctor 2>&1)"; then
    ok "tirion doctor passed"
  else
    warn "tirion doctor reported problems"
  fi
  printf '%s\n' "$summary" | mask | head -n 15 | sed 's/^/      /'
}

check_gh() {
  if ! command -v gh >/dev/null 2>&1; then
    fail "gh is not installed or not on PATH"
    return
  fi
  local account=""
  if limited gh auth status >/dev/null 2>&1; then
    account="$(limited gh api user --jq .login 2>/dev/null | head -n 1)"
  elif account="$(node --env-file-if-exists=.env -e '
    const t = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || "";
    if (!t) process.exit(1);
    const { execFileSync } = require("node:child_process");
    process.stdout.write(execFileSync("gh", ["api", "user", "--jq", ".login"], { env: { ...process.env, GH_TOKEN: t }, encoding: "utf8" }).trim());
  ' 2>/dev/null)" && [ -n "$account" ]; then
    :
  else
    fail "gh is not logged in (run: gh auth login or set GITHUB_TOKEN in .env)"
    return
  fi
  ok "gh logged in as ${account:-an account (name lookup failed)}"
}

# Prints "set", "placeholder" or "missing" for one name, read from the environment after .env is
# loaded. A value equal to the one in the example file (.env.example) is still the placeholder and
# counts as not set. Only the state is printed, never a value.
name_state() {
  node --env-file-if-exists=.env -e '
    const { readFileSync } = require("node:fs");
    const name = process.argv[1];
    const value = process.env[name];
    let state = "set";
    if (!value) {
      state = "missing";
    } else {
      let example = {};
      try {
        example = require("node:util").parseEnv(readFileSync(process.argv[2], "utf8"));
      } catch {
        // No example file: nothing to compare with.
      }
      if (example[name] && example[name] === value) state = "placeholder";
    }
    process.stdout.write(state);
  ' "$1" "$EXAMPLE_FILE"
}

check_names() {
  local group="$1" names="$2" name state
  for name in $names; do
    state="$(name_state "$name")"
    if [ "$state" = "set" ]; then
      ok "$name is set"
    elif [ "$group" = "required" ]; then
      fail "$name is $state (still the .env.example value, or empty)"
    else
      warn "$name is not set ($state)"
    fi
  done
}

# One line from node: "unreachable", "pending <file>..." or "ok <count>".
database_state() {
  node --env-file-if-exists=.env --input-type=module -e '
    import { readdirSync } from "node:fs";
    import pg from "pg";
    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 });
    try {
      await pool.query("SELECT 1");
    } catch {
      console.log("unreachable");
      process.exit(0);
    }
    const files = readdirSync("db/migrations").filter((name) => name.endsWith(".sql")).sort();
    let applied = [];
    try {
      applied = (await pool.query("SELECT version FROM schema_migrations")).rows.map((row) => row.version);
    } catch {
      // schema_migrations does not exist yet: nothing is applied.
    }
    const pending = files.filter((name) => !applied.includes(name));
    console.log(pending.length > 0 ? "pending " + pending.join(" ") : "ok " + files.length);
    await pool.end();
  ' 2>/dev/null
}

check_database() {
  local state
  state="$(database_state)"
  case "$state" in
    "ok "*) ok "database reachable, ${state#ok } migrations applied" ;;
    "pending "*) fail "database reachable but migrations are pending: ${state#pending } (run: npm run migrate)" ;;
    *) fail "database is not reachable (check DATABASE_URL and that PostgreSQL is running)" ;;
  esac
}

echo "== Vigilante doctor =="
# DOCTOR_NAMES_ONLY=1 checks only the setting names (used by the tests).
if [ "${DOCTOR_NAMES_ONLY:-0}" != "1" ]; then
  check_node
  check_tirion
  check_gh
fi
check_names required "$REQUIRED_NAMES"
check_names optional "$OPTIONAL_NAMES"
if [ "${DOCTOR_NAMES_ONLY:-0}" != "1" ] && node --env-file-if-exists=.env -e 'process.exit(process.env.DATABASE_URL ? 0 : 1)'; then
  check_database
fi

if [ "$FAILURES" -gt 0 ]; then
  echo "== $FAILURES hard failure(s) =="
  exit 1
fi
echo "== all hard checks passed =="
