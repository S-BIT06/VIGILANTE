#!/usr/bin/env bash
# Pull-the-plug demo for the Docker deployment (docs/ARCHITECTURE.md sections 1 and 6).
#
# With the night running (`docker compose --profile night up -d --build`, a job started), this waits
# until a task owned by worker-a reaches step 'pushed', runs `docker kill` on the worker-a container
# (a real SIGKILL of every process in it), waits until worker-b takes the task over, prints the
# events of the task, and starts worker-a again.
#
#   scripts/docker-pull-the-plug.sh [--timeout <seconds>]   seconds to wait for each step (default 900)
#
# Needs docker, node and DATABASE_URL (from .env) pointing at the compose PostgreSQL on this machine.
set -euo pipefail
cd "$(dirname "$0")/.."

TIMEOUT=900
while [ $# -gt 0 ]; do
  case "$1" in
    --timeout) TIMEOUT="${2:?--timeout needs a number of seconds}"; shift 2 ;;
    -h | --help) sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "usage: $0 [--timeout <seconds>]" >&2; exit 2 ;;
  esac
done

NODE=(node --env-file-if-exists=.env)
COMPOSE=(docker compose --profile night)
TOOLS=("${NODE[@]}" scripts/plug-tools.js)
CONTAINER=""

# Worker-a must come back whatever happens in between.
restore_worker_a() {
  if [ -n "$CONTAINER" ]; then
    docker update --restart=unless-stopped "$CONTAINER" >/dev/null 2>&1 || true
    "${COMPOSE[@]}" up -d worker-a || true
    CONTAINER=""
  fi
}
trap restore_worker_a EXIT

echo "1. wait until a task owned by worker-a reaches step 'pushed'"
TASK_ID="$("${TOOLS[@]}" wait-owned --owner worker-a --step pushed --timeout "$TIMEOUT")"
echo "   task $TASK_ID"
"${TOOLS[@]}" summary --task "$TASK_ID"

CONTAINER="$("${COMPOSE[@]}" ps -q worker-a)"
if [ -z "$CONTAINER" ]; then
  echo "FAIL: the worker-a container is not running" >&2
  exit 1
fi

echo "2. docker kill the worker-a container ($CONTAINER): SIGKILL for every process in it"
# No automatic restart until worker-b has taken over, so the takeover is the demo, not a lucky race.
docker update --restart=no "$CONTAINER" >/dev/null
docker kill "$CONTAINER" >/dev/null
"${TOOLS[@]}" summary --task "$TASK_ID"

echo "3. wait for worker-b to take the task over (its lease runs out first)"
"${TOOLS[@]}" wait-event --task "$TASK_ID" --kind takeover --worker worker-b --timeout "$TIMEOUT"

echo "4. events of task $TASK_ID"
"${TOOLS[@]}" events --task "$TASK_ID"
"${TOOLS[@]}" summary --task "$TASK_ID"

echo "5. start worker-a again"
restore_worker_a
echo "   worker-a is back; the night carries on"
