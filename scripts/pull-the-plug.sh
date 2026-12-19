#!/usr/bin/env bash
# Pull-the-plug test (docs/ARCHITECTURE.md sections 1 and 6).
#
# Starts a worker, waits until a task reaches step 'pushed', kill -9's the worker's whole process
# group, starts the worker again, and prints the events of the task. Expected: the second worker
# takes the task over from 'pushed', with no second Tirion run and no duplicate PR.
#
#   scripts/pull-the-plug.sh --fake    Dry run on this machine: a real worker process against the local
#                                      PostgreSQL (DATABASE_URL), a fake tirion and gh, a fake SonarQube
#                                      server and a local bare git repository as origin.
#   scripts/pull-the-plug.sh           Live run. Needs the worker settings (see .env.example) plus
#                                      JOB_ID (a running job) and TASK_ID (the task to watch).
#
# The kill is a real SIGKILL of a real process group.
set -euo pipefail
cd "$(dirname "$0")/.."

usage() {
  sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'
}

FAKE=0
for arg in "$@"; do
  case "$arg" in
    --fake) FAKE=1 ;;
    -h | --help) usage; exit 0 ;;
    *) usage >&2; exit 2 ;;
  esac
done

NODE=(node --env-file-if-exists=.env)
WORKER_PID=""
SONAR_PID=""
WORK_DIR=""
LOG_DIR="runs"
ENV_EXPORTS=""

# Job control: every background job leads its own process group, so `kill -9 -PID` reaches the
# worker and everything it started (Tirion, git, the tests).
set -m

stop_group() {
  if [ -n "${1:-}" ]; then
    kill -9 -- "-$1" 2>/dev/null || true
    { wait "$1"; } 2>/dev/null || true
  fi
}

cleanup() {
  stop_group "$WORKER_PID"
  stop_group "$SONAR_PID"
  if [ "$FAKE" = 1 ] && [ -n "$WORK_DIR" ]; then
    "${NODE[@]}" test/support/fakeWorld.js cleanup --dir "$WORK_DIR" || true
    rm -rf "$WORK_DIR"
  fi
}
trap cleanup EXIT

# start_worker <log file>: starts src/worker/main.js in its own process group.
start_worker() {
  ( eval "$ENV_EXPORTS"; exec "${NODE[@]}" src/worker/main.js ) >>"$1" 2>&1 &
  WORKER_PID=$!
  echo "   worker started, pid/pgid $WORKER_PID, log $1"
}

if [ "$FAKE" = 1 ]; then
  WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/pull-the-plug.XXXXXX")"
  LOG_DIR="$WORK_DIR"
  echo "== dry run with fakes, in $WORK_DIR"
  "${NODE[@]}" src/shared/migrate.js >/dev/null
  eval "$("${NODE[@]}" test/support/fakeWorld.js setup --dir "$WORK_DIR")"
  "${NODE[@]}" test/support/fakeSonarServer.js --origin "$ORIGIN_DIR" --ready-file "$WORK_DIR/analysis-ready" --port-file "$WORK_DIR/sonar.port" &
  SONAR_PID=$!
  for _ in $(seq 1 100); do
    [ -s "$WORK_DIR/sonar.port" ] && break
    sleep 0.1
  done
  ENV_EXPORTS="$("${NODE[@]}" test/support/fakeWorld.js env --dir "$WORK_DIR" --worker worker-a --port "$(cat "$WORK_DIR/sonar.port")")"
else
  : "${JOB_ID:?set JOB_ID to the running job}"
  : "${TASK_ID:?set TASK_ID to the task to watch}"
  mkdir -p "$LOG_DIR"
  LOG_DIR="$LOG_DIR/pull-the-plug-$(date -u +%Y%m%dT%H%M%SZ)"
  mkdir -p "$LOG_DIR"
fi

LOG="$LOG_DIR/worker.log"
echo "== job $JOB_ID, task $TASK_ID"

echo "1. start the worker and wait until the task is at step 'pushed'"
start_worker "$LOG"
"${NODE[@]}" scripts/plug-tools.js wait-step --task "$TASK_ID" --step pushed --timeout 120
"${NODE[@]}" scripts/plug-tools.js summary --task "$TASK_ID"

echo "2. kill -9 the worker's process group ($WORKER_PID)"
kill -9 -- "-$WORKER_PID"
wait "$WORKER_PID" 2>/dev/null || true
"${NODE[@]}" scripts/plug-tools.js summary --task "$TASK_ID"
echo "   the Omega checkpoint the dead worker left in PostgreSQL:"
"${NODE[@]}" scripts/plug-tools.js checkpoint --task "$TASK_ID"

echo "3. start the worker again"
if [ "$FAKE" = 1 ]; then
  # The fake SonarQube has the analysis of the pushed commit from now on.
  "${NODE[@]}" test/support/fakeWorld.js ready --dir "$WORK_DIR"
fi
start_worker "$LOG"
"${NODE[@]}" scripts/plug-tools.js wait-status --task "$TASK_ID" --status done --timeout 180

echo "4. events of task $TASK_ID, and the Omega checkpoint the restarted worker resumed from"
"${NODE[@]}" scripts/plug-tools.js events --task "$TASK_ID"
echo "   the Omega run the restarted worker found at start-up (worker_start, omegaRuns):"
grep -h -E '"omegaRuns":\[\{.*"msg":"worker_start"' "$LOG" | sed -E 's/.*("omegaRuns":\[[^]]*\]).*/   \1/' | cut -c1-300 || true
grep -h -E 'workflow_resume|checkpoint_mismatch' "$LOG" | cut -c1-300 || true
"${NODE[@]}" scripts/plug-tools.js checkpoint --task "$TASK_ID"
"${NODE[@]}" scripts/plug-tools.js summary --task "$TASK_ID"

echo "5. SIGTERM the worker: it stops claiming and exits 0"
kill -TERM "$WORKER_PID"
if { wait "$WORKER_PID"; } 2>/dev/null; then
  echo "   worker exited 0"
else
  echo "FAIL: the worker did not exit 0 after SIGTERM" >&2
  exit 1
fi
WORKER_PID=""
grep -h -E '"msg":"(worker_start|worker_stop)"' "$LOG" | cut -c1-230 || true

if [ "$FAKE" = 1 ]; then
  COUNTS="$("${NODE[@]}" test/support/fakeWorld.js counts --dir "$WORK_DIR")"
  echo "$COUNTS"
  if [ "$COUNTS" != "$(printf 'tirion fix runs: 1\npull requests created: 1')" ]; then
    echo "FAIL: expected exactly one Tirion fix run and one pull request" >&2
    exit 1
  fi
  echo "PASS: resumed after kill -9 with one Tirion run and one PR"
fi
