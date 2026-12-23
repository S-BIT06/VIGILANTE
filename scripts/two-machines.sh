#!/usr/bin/env bash
# Runs Vigilante on two Linux machines, so a night survives one machine dying (docs/TWO-MACHINES.md).
#
#   Machine 1:  scripts/two-machines.sh main <private IP of machine 1>
#               PostgreSQL, control, worker-b (standby) and the web app on 127.0.0.1:3001.
#   Machine 2:  scripts/two-machines.sh worker <private IP of machine 1>
#               worker-a, using machine 1's PostgreSQL. Copy machine 1's .env here first.
#
# .env holds no tokens: only the database password and the key that encrypts the settings, the same on
# both machines. Tokens, the repository and the night are set in the dashboard, as on one machine.
# PostgreSQL listens on machine 1's private IP: let only machine 2 reach port 5432 (firewall or
# security group), and never open it to the internet.
set -euo pipefail

ROLE="${1:-}"
MAIN_IP="${2:-}"
cd "$(dirname "$0")/.."

usage() {
  echo "usage: $0 main <private IP of this machine>" >&2
  echo "       $0 worker <private IP of the main machine>" >&2
  exit 2
}
[ -n "$MAIN_IP" ] || usage
command -v docker >/dev/null || { echo "Docker is not installed" >&2; exit 1; }

# The containers run as uid 1000 and write reports and logs to runs/.
mkdir -p runs
[ "$(id -u)" != 0 ] || chown 1000:1000 runs

env_value() { grep -s "^$1=" .env | head -1 | cut -d= -f2- || true; }

case "$ROLE" in
  main)
    PASS="$(env_value POSTGRES_PASSWORD)"
    KEY="$(env_value SETTINGS_KEY)"
    if [ -z "$PASS" ] && [ -n "$(docker volume ls -q --filter name=sharik_layla_pgdata)" ]; then
      echo "This machine already has a Vigilante database, made with another password." >&2
      echo "Put its POSTGRES_PASSWORD in .env (sharik_dev if you never set one), then run this again." >&2
      exit 1
    fi
    # Only what is missing is added; the rest of an existing .env stays.
    umask 077
    touch .env
    [ -z "$(tail -c1 .env)" ] || echo >> .env
    [ -n "$PASS" ] || echo "POSTGRES_PASSWORD=$(openssl rand -hex 24)" >> .env
    [ -n "$KEY" ] || echo "SETTINGS_KEY=$(openssl rand -hex 32)" >> .env
    [ -n "$(env_value SETTINGS_FROM_DB)" ] || echo "SETTINGS_FROM_DB=1" >> .env
    umask 022
    cat > docker-compose.override.yml <<EOF
# Written by scripts/two-machines.sh: PostgreSQL also listens on the private IP, for worker-a.
services:
  postgres:
    ports:
      - "$MAIN_IP:5432:5432"
EOF
    docker compose --profile night up -d --build postgres migrate control worker-b web
    echo
    echo "Main machine is up. Open the dashboard through an SSH tunnel from your PC:"
    echo "  ssh -N -L 3001:127.0.0.1:3001 <user>@<this machine>   then http://localhost:3001"
    echo "On machine 2, with this .env copied next to the code:"
    echo "  scripts/two-machines.sh worker $MAIN_IP"
    ;;

  worker)
    PASS="$(env_value POSTGRES_PASSWORD)"
    KEY="$(env_value SETTINGS_KEY)"
    if [ -z "$PASS" ] || [ -z "$KEY" ]; then
      echo "Copy .env from the main machine first (it holds POSTGRES_PASSWORD and SETTINGS_KEY)." >&2
      exit 1
    fi
    docker build -t sharik-layla:night .
    docker volume create worker_a_target >/dev/null
    docker volume create worker_a_tirion >/dev/null
    docker rm -f worker-a >/dev/null 2>&1 || true
    docker run -d --name worker-a --restart unless-stopped --init --stop-timeout 70 \
      --env-file .env \
      -e WORKER_ID=worker-a \
      -e DATABASE_URL="postgres://sharik:${PASS}@${MAIN_IP}:5432/sharik_layla" \
      -e TARGET_REPO_DIR=/data/target -e RUNS_DIR=/app/runs -e TIRION_HOME=/home/node/tirion-home \
      -v worker_a_target:/data/target -v worker_a_tirion:/home/node/tirion-home -v "$PWD/runs:/app/runs" \
      sharik-layla:night worker
    echo
    echo "worker-a is up. It shows on the dashboard's Workflow page within a minute; worker-b on the"
    echo "main machine goes to standby."
    ;;

  *) usage ;;
esac
docker ps --format 'table {{.Names}}\t{{.Status}}'
