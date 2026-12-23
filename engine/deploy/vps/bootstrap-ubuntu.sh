#!/usr/bin/env bash
set -euo pipefail

# Vigilante Engine ÃƒÂ¢Ã¢â€šÂ¬Ã¢â‚¬Â Option A Ubuntu VPS Bootstrap (22.04 / 24.04)
# Runs control + worker + PostgreSQL locally on VPS (127.0.0.1:5432) for 6h+ unattended execution.
# Intended to be run as root (e.g., via `sudo bash bootstrap-ubuntu.sh`).

if [ "${EUID:-$(id -u)}" -ne 0 ]; then
  echo "Run as root: sudo bash $0" >&2
  exit 1
fi

VIGILANTE_USER="vigilante"
INSTALL_DIR="/opt/vigilante"
BUNDLE_TAR="${VIGILANTE_BUNDLE_TAR:-/tmp/vigilante-engine.tar.gz}"
TARGET_REPO="${TARGET_REPO:-}"

echo "[1/7] Checking Free Tier RAM and configuring 2 GB swapfile if needed..."
TOTAL_RAM_MB=$(awk '/MemTotal/ { printf "%d", $2 / 1024 }' /proc/meminfo)
if [ "$TOTAL_RAM_MB" -lt 2048 ] && ! swapon --show | grep -q '/swapfile'; then
  fallocate -l 2G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=2048
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  if ! grep -q '/swapfile' /etc/fstab; then
    echo '/swapfile none swap sw 0 0' >> /etc/fstab
  fi
  echo "Enabled 2 GB swapfile (RAM=${TOTAL_RAM_MB}MB)."
fi

echo "[2/7] Installing base packages, Node.js 22, PostgreSQL, and GitHub CLI..."
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y curl git ca-certificates gnupg postgresql postgresql-contrib tar openssl

NEED_NODE=1
if command -v node >/dev/null 2>&1; then
  NODE_MAJ=$(node -v | sed 's/^v//' | cut -d. -f1)
  NODE_MIN=$(node -v | sed 's/^v//' | cut -d. -f2)
  if [ "$NODE_MAJ" -gt 22 ] || { [ "$NODE_MAJ" -eq 22 ] && [ "$NODE_MIN" -ge 18 ]; }; then
    NEED_NODE=0
  fi
fi
if [ "$NEED_NODE" -eq 1 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi

if ! command -v gh >/dev/null 2>&1; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg | tee /etc/apt/keyrings/githubcli-archive-keyring.gpg >/dev/null
  chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list
  apt-get update -y && apt-get install -y gh
fi

echo "[3/7] Creating system user '$VIGILANTE_USER' and directory '$INSTALL_DIR'..."
if ! id "$VIGILANTE_USER" >/dev/null 2>&1; then
  useradd --system --create-home --shell /bin/bash "$VIGILANTE_USER"
fi
mkdir -p "$INSTALL_DIR" "$INSTALL_DIR/runs" "$INSTALL_DIR/.worktrees"
chown -R "$VIGILANTE_USER:$VIGILANTE_USER" "$INSTALL_DIR"

echo "[4/7] Deploying Vigilante engine code..."
if [ -f "$BUNDLE_TAR" ]; then
  tar -xzf "$BUNDLE_TAR" -C "$INSTALL_DIR"
  sed -i 's/\r$//' "$INSTALL_DIR/scripts/"*.sh 2>/dev/null || true
  chown -R "$VIGILANTE_USER:$VIGILANTE_USER" "$INSTALL_DIR"
elif [ ! -f "$INSTALL_DIR/package.json" ]; then
  sudo -u "$VIGILANTE_USER" git clone -b main https://github.com/S-BIT06/VIGILANTE.git "$INSTALL_DIR"
fi

cd "$INSTALL_DIR"
sudo -u "$VIGILANTE_USER" npm ci --omit=dev --no-audit --no-fund

echo "[5/7] Ensuring PostgreSQL role and database 'vigilante'..."
systemctl enable --now postgresql
DB_EXISTS=$(sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='vigilante'")
ROLE_EXISTS=$(sudo -u postgres psql -tAc "SELECT 1 FROM pg_roles WHERE rolname='vigilante'")

if [ "$ROLE_EXISTS" != "1" ]; then
  GEN_PG_PASS=$(openssl rand -hex 18)
  sudo -u postgres psql -c "CREATE USER vigilante WITH PASSWORD '${GEN_PG_PASS}';"
else
  GEN_PG_PASS=""
fi
if [ "$DB_EXISTS" != "1" ]; then
  sudo -u postgres psql -c "CREATE DATABASE vigilante OWNER vigilante;"
fi

echo "[6/7] Initializing .env if absent and applying database migrations..."
if [ ! -f "$INSTALL_DIR/.env" ]; then
  cp "$INSTALL_DIR/.env.example" "$INSTALL_DIR/.env"
  PASS_TO_WRITE="${GEN_PG_PASS:-CHANGE_PG_PASSWORD}"
  sed -i "s|^DATABASE_URL=.*|DATABASE_URL=postgres://vigilante:${PASS_TO_WRITE}@127.0.0.1:5432/vigilante|" "$INSTALL_DIR/.env"
  sed -i "s|^TARGET_REPO_DIR=.*|TARGET_REPO_DIR=${INSTALL_DIR}/.worktrees/target|" "$INSTALL_DIR/.env"
  if [ -n "$TARGET_REPO" ]; then
    sed -i "s|^GITHUB_REPO=.*|GITHUB_REPO=${TARGET_REPO}|" "$INSTALL_DIR/.env"
  fi
  chown "$VIGILANTE_USER:$VIGILANTE_USER" "$INSTALL_DIR/.env"
  chmod 600 "$INSTALL_DIR/.env"
  echo "Created $INSTALL_DIR/.env (mode 600). Fill SONAR_* and GITHUB_* tokens before starting workers."
fi

if ! grep -q "CHANGE_PG_PASSWORD" "$INSTALL_DIR/.env"; then
  sudo -u "$VIGILANTE_USER" -H bash -lc "cd $INSTALL_DIR && npm run migrate" || true
fi

echo "[7/7] Installing systemd units (control + worker)..."
cp "$INSTALL_DIR/deploy/systemd/vigilante-control.service" /etc/systemd/system/
cp "$INSTALL_DIR/deploy/systemd/vigilante-worker.service" /etc/systemd/system/
cp "$INSTALL_DIR/deploy/systemd/vigilante-chaos.service" /etc/systemd/system/
cp "$INSTALL_DIR/deploy/systemd/vigilante-chaos.timer" /etc/systemd/system/
systemctl daemon-reload

for CAND in "/home/$VIGILANTE_USER/.local/bin/tirion" "/home/$VIGILANTE_USER/.tirion/bin/tirion"; do
  if [ -x "$CAND" ] && [ ! -e /usr/local/bin/tirion ]; then
    ln -s "$CAND" /usr/local/bin/tirion
  fi
done

echo ""
echo "== Bootstrap complete =="
echo "Next steps on this VPS:"
echo "  1. Install Tirion CLI as $VIGILANTE_USER (if not installed) & configure Vortex + GitHub CLI:"
echo "       sudo -u $VIGILANTE_USER -H bash -c 'curl -fsSL https://raw.githubusercontent.com/tirioncode/tirion/main/install.sh | sh'"
echo "       sudo -u $VIGILANTE_USER -H tirion vortex setup"
echo "       sudo -u $VIGILANTE_USER -H gh auth login"
echo "  2. Edit $INSTALL_DIR/.env with SONAR_TOKEN, SONAR_ORGANIZATION, SONAR_PROJECT_KEY, GITHUB_TOKEN, GITHUB_REPO"
echo "  3. Clone your target repo: sudo -u $VIGILANTE_USER git clone https://github.com/<owner>/<repo>.git $INSTALL_DIR/.worktrees/target"
echo "  4. Check setup:  cd $INSTALL_DIR && sudo -u $VIGILANTE_USER npm run doctor"
echo "  5. Submit/start job, set JOB_ID=<id> in .env, then run:"
echo "       sudo systemctl enable --now vigilante-control vigilante-worker"
