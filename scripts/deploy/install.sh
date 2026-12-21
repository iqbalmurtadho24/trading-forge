#!/usr/bin/env bash
# ==============================================================================
# TradingForge v4 — One-Line Linux VPS Installer (SSH / MCP Hostinger Ready)
# Pemakaian 1 baris (Ubuntu / Debian):
#   curl -fsSL https://raw.githubusercontent.com/iqbalmurtadho24/trading-forge/main/scripts/deploy/install.sh | sudo bash
#
# Dengan Domain & SSL HTTPS Otomatis (Let's Encrypt):
#   curl -fsSL https://raw.githubusercontent.com/iqbalmurtadho24/trading-forge/main/scripts/deploy/install.sh | sudo DOMAIN=trading.domainanda.com EMAIL=admin@domainanda.com bash
# ==============================================================================
set -euo pipefail

REPO="${REPO:-iqbalmurtadho24/trading-forge}"
BRANCH="${BRANCH:-main}"
APP_DIR="${APP_DIR:-/opt/trading-forge}"
PORT="${PORT:-8000}"
DOMAIN="${DOMAIN:-}"
EMAIL="${EMAIL:-admin@${DOMAIN:-localhost}}"
DEPLOY_MODE="${DEPLOY_MODE:-auto}" # auto | docker | systemd

echo "================================================================"
echo "  TradingForge v4 — Linux VPS Standalone Installer (MT4 & MT5)"
echo "================================================================"
echo "  Repo    : https://github.com/${REPO} (${BRANCH})"
echo "  App Dir : ${APP_DIR}"
echo "  Port    : ${PORT}"
[ -n "$DOMAIN" ] && echo "  Domain  : https://${DOMAIN}"
echo "================================================================"

# 1. Pastikan paket dasar tersedia
if command -v apt-get >/dev/null 2>&1; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -y -qq
  apt-get install -y -qq curl git ca-certificates gnupg >/dev/null
fi

# 2. Clone atau update repository dari GitHub
echo "[1/5] Sinkronisasi source code ke ${APP_DIR}..."
if [ -d "${APP_DIR}/.git" ]; then
  git -C "$APP_DIR" fetch origin "$BRANCH"
  git -C "$APP_DIR" pull --ff-only origin "$BRANCH"
elif [ ! -f "${APP_DIR}/apps/api/package.json" ]; then
  mkdir -p "$(dirname "$APP_DIR")"
  git clone --depth 1 --branch "$BRANCH" "https://github.com/${REPO}.git" "$APP_DIR"
fi

cd "$APP_DIR"
mkdir -p "$APP_DIR/data"
[ -f "$APP_DIR/.env" ] || [ ! -f "$APP_DIR/.env.example" ] || cp "$APP_DIR/.env.example" "$APP_DIR/.env"

# 3. Deploy via Docker Compose atau Native Node.js 24 + Systemd
USE_DOCKER=0
if [ "$DEPLOY_MODE" = "docker" ]; then
  USE_DOCKER=1
elif [ "$DEPLOY_MODE" = "auto" ] && command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
  USE_DOCKER=1
fi

if [ "$USE_DOCKER" -eq 1 ]; then
  echo "[2/5] Menjalankan Docker Compose (restart: unless-stopped)..."
  PORT="$PORT" docker compose up -d --build
else
  echo "[2/5] Menyiapkan Node.js 24 LTS + Systemd Service (24/7 headless)..."
  NEED_NODE=0
  if ! command -v node >/dev/null 2>&1; then
    NEED_NODE=1
  else
    NODE_MAJOR="$(node -v | sed 's/^v//' | cut -d. -f1)"
    [ "$NODE_MAJOR" -lt 22 ] && NEED_NODE=1
  fi
  if [ "$NEED_NODE" -eq 1 ]; then
    curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
    apt-get install -y -qq nodejs
  fi

  echo "[3/5] Install dependensi & build TypeScript..."
  cd "$APP_DIR/apps/api"
  npm install --no-audit --no-fund
  npm run build

  NODE_BIN="$(command -v node)"
  cat >/etc/systemd/system/trading-forge.service <<EOF
[Unit]
Description=TradingForge v4 Multi-Account MT4/MT5 Standalone
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${APP_DIR}
Environment=NODE_ENV=production
Environment=PORT=${PORT}
Environment=HOST=0.0.0.0
Environment=DB_PATH=${APP_DIR}/data/trading-forge.sqlite
ExecStart=${NODE_BIN} ${APP_DIR}/apps/api/dist/server.js
Restart=always
RestartSec=3
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
EOF

  systemctl daemon-reload
  systemctl enable --now trading-forge.service
  systemctl restart trading-forge.service
fi

# 4. Firewall (UFW) jika aktif
if command -v ufw >/dev/null 2>&1 && ufw status | grep -q "Status: active"; then
  ufw allow "${PORT}/tcp" >/dev/null || true
  if [ -n "$DOMAIN" ]; then
    ufw allow 80/tcp >/dev/null || true
    ufw allow 443/tcp >/dev/null || true
  fi
fi

# 5. Opsional Nginx Reverse Proxy + SSL HTTPS (Let's Encrypt) jika DOMAIN diisi
if [ -n "$DOMAIN" ]; then
  echo "[4/5] Mengonfigurasi Nginx Reverse Proxy + SSL HTTPS untuk ${DOMAIN}..."
  apt-get install -y -qq nginx certbot python3-certbot-nginx >/dev/null
  cat >/etc/nginx/sites-available/trading-forge <<EOF
server {
    listen 80;
    server_name ${DOMAIN};
    client_max_body_size 30M;

    location / {
        proxy_pass http://127.0.0.1:${PORT};
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
    }
}
EOF
  ln -sf /etc/nginx/sites-available/trading-forge /etc/nginx/sites-enabled/trading-forge
  nginx -t && systemctl reload nginx
  certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos -m "$EMAIL" --redirect || \
    echo "[!] SSL Certbot ditunda (pastikan DNS A record ${DOMAIN} sudah mengarah ke IP VPS ini)."
fi

# 6. Verifikasi Healthcheck
echo "[5/5] Memverifikasi healthcheck http://127.0.0.1:${PORT}/api/v1/health ..."
sleep 3
curl -fsS "http://127.0.0.1:${PORT}/api/v1/health" && echo ""

PUB_IP="$(curl -fsS --max-time 3 https://api.ipify.org 2>/dev/null || hostname -I | awk '{print $1}')"
echo ""
echo "================================================================"
echo "  SELESAI! TRADINGFORGE v4 AKTIF 24/7 DI VPS"
echo "================================================================"
if [ -n "$DOMAIN" ]; then
  echo "  URL Dashboard : https://${DOMAIN}"
  echo "  EA Endpoint   : https://${DOMAIN}/api.php"
else
  echo "  URL Dashboard : http://${PUB_IP}:${PORT}"
  echo "  EA Endpoint   : http://${PUB_IP}:${PORT}/api.php"
fi
echo "  Login Default : admintf / admin123"
echo "  Database      : ${APP_DIR}/data/trading-forge.sqlite (SQLite WAL)"
echo "================================================================"
