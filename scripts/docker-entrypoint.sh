#!/usr/bin/env bash
# Entry point of the container (Dockerfile): docker-entrypoint.sh worker|control|migrate|web
#
# With SETTINGS_FROM_DB=1 a worker or the control process takes its tokens and target from the
# settings saved in the web app: scripts/supervise.js loads them and runs this script again.
# The web role starts the web app (web/server), which serves the UI and its API.
#
# A worker or the control process first makes sure the target repository is checked out in
# $TARGET_REPO_DIR (a named volume, so the checkout survives a restart): it clones
# https://github.com/$GITHUB_REPO when the folder is not a git checkout yet, then installs the
# repository's dependencies. Then it replaces itself with `npm run <role>`, so the container's
# signals (SIGTERM from `docker stop`) reach the process that handles them.
set -euo pipefail

usage() {
  echo "usage: docker-entrypoint.sh worker|control|migrate|web" >&2
}

ROLE="${1:-}"
case "$ROLE" in
  worker | control | migrate | web) ;;
  *) usage; exit 2 ;;
esac

# Git asks the token from GH_TOKEN through a credential helper, as src/worker/git.js does:
# the token is never part of a URL or an argument.
git_with_token() {
  GIT_TERMINAL_PROMPT=0 GH_TOKEN="${GITHUB_TOKEN:-}" git \
    -c credential.helper= \
    -c 'credential.helper=!f() { test "$1" = get || exit 0; echo username=x-access-token; echo "password=$GH_TOKEN"; }; f' \
    "$@"
}

prepare_target_checkout() {
  : "${GITHUB_REPO:?set GITHUB_REPO (owner/name)}"
  : "${TARGET_REPO_DIR:?set TARGET_REPO_DIR}"
  local fresh=0
  if [ ! -d "$TARGET_REPO_DIR/.git" ]; then
    echo "docker-entrypoint: cloning https://github.com/$GITHUB_REPO into $TARGET_REPO_DIR"
    mkdir -p "$TARGET_REPO_DIR"
    git_with_token clone "https://github.com/$GITHUB_REPO" "$TARGET_REPO_DIR"
    fresh=1
  fi
  # Also when an earlier start was cut off between the clone and the install.
  if [ "$fresh" = 1 ] || [ ! -d "$TARGET_REPO_DIR/node_modules" ]; then
    echo "docker-entrypoint: npm ci in $TARGET_REPO_DIR"
    (cd "$TARGET_REPO_DIR" && npm ci --no-audit --no-fund)
  fi
}

# A self-hosted install needs no .env: a key that is not given is generated once, on the first start,
# in the shared secrets volume (SECRETS_DIR), and every service reads the same one. ln is atomic, so
# when several services start together exactly one key wins.
secret_from_volume() {
  local name="$1" dir="${SECRETS_DIR:-/data/secrets}"
  [ -d "$dir" ] || return 0
  if [ ! -s "$dir/$name" ]; then
    local tmp
    tmp="$(mktemp "$dir/.$name.XXXXXX")"
    node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex"))' > "$tmp"
    chmod 600 "$tmp"
    ln "$tmp" "$dir/$name" 2>/dev/null || true
    rm -f "$tmp"
  fi
  cat "$dir/$name"
}

if [ "$ROLE" != "migrate" ]; then
  if [ -z "${SETTINGS_KEY:-}" ]; then SETTINGS_KEY="$(secret_from_volume settings_key)"; export SETTINGS_KEY; fi
fi

if [ "$ROLE" = "web" ]; then
  if [ -z "${SESSION_SECRET:-}" ]; then SESSION_SECRET="$(secret_from_volume web_session_secret)"; export SESSION_SECRET; fi
  if [ -z "${ENCRYPTION_MASTER_KEY:-}" ]; then ENCRYPTION_MASTER_KEY="$(secret_from_volume web_encryption_key)"; export ENCRYPTION_MASTER_KEY; fi
  cd /app/web/server
  exec node dist/index.js
fi

if [ "${SETTINGS_FROM_DB:-0}" = "1" ] && [ "${SUPERVISED:-0}" != "1" ] && [ "$ROLE" != "migrate" ]; then
  exec node /app/scripts/supervise.js "$ROLE"
fi

if [ "$ROLE" != "migrate" ]; then
  prepare_target_checkout
fi

exec npm run "$ROLE"
