#!/usr/bin/env bash
#
# Hesio single-server deployment.
#
# Runs locally (Linux, WSL, or Git Bash), builds the server and web bundles,
# uploads them to one host, installs the systemd unit and Nginx site, runs the
# idempotent migration, and waits for /api/health.
#
# Usage:
#   DEPLOY_HOST=203.0.113.10 DEPLOY_KEY=~/.ssh/hesio_aliyun \
#     bash scripts/deploy.sh
#
# Options:
#   --host HOST          target host (also DEPLOY_HOST)
#   --key PATH           SSH private key (also DEPLOY_KEY)
#   --port PORT          SSH port (default 22 / DEPLOY_PORT)
#   --skip-build         reuse existing server/dist and web/dist
#   --no-seed            do not upload the demo seed database
#   --reset-db           replace the remote database with the demo seed
#   --dry-run            build and stage, but do not connect to the host
#   -h, --help           print this help
#
# The script never edits repository files. deploy/ and tools/ are intentionally
# ignored by git; the unit and Nginx configuration are embedded below so this
# script is the single source of truth for a reproducible deployment.

set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

DEPLOY_HOST="${DEPLOY_HOST:-}"
DEPLOY_USER="${DEPLOY_USER:-root}"
DEPLOY_PORT="${DEPLOY_PORT:-22}"
DEPLOY_KEY="${DEPLOY_KEY:-}"

APP_DIR="${APP_DIR:-/opt/hesio/server}"
WEB_DIR="${WEB_DIR:-/var/www/hesio}"
DATA_DIR="${DATA_DIR:-/var/lib/hesio}"
DB_PATH="${DB_PATH:-${DATA_DIR}/hesio.db}"
SERVICE_NAME="${SERVICE_NAME:-hesio-api}"
API_PORT="${API_PORT:-3000}"
TLS_CERT_DIR="${TLS_CERT_DIR:-}"
ACME_ROOT="${ACME_ROOT:-/var/www/aiplat-challenge}"
PUBLIC_URL="${PUBLIC_URL:-}"

SKIP_BUILD=0
SEED=1
RESET_DB=0
DRY_RUN=0

usage() {
  sed -n '2,25p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

log() {
  printf '\n==> %s\n' "$*"
}

die() {
  printf 'ERROR: %s\n' "$*" >&2
  exit 1
}

while (($#)); do
  case "$1" in
    --host)
      [[ $# -ge 2 ]] || die "--host requires a value"
      DEPLOY_HOST="$2"
      shift 2
      ;;
    --key)
      [[ $# -ge 2 ]] || die "--key requires a value"
      DEPLOY_KEY="$2"
      shift 2
      ;;
    --port)
      [[ $# -ge 2 ]] || die "--port requires a value"
      DEPLOY_PORT="$2"
      shift 2
      ;;
    --skip-build)
      SKIP_BUILD=1
      shift
      ;;
    --no-seed)
      SEED=0
      shift
      ;;
    --reset-db)
      RESET_DB=1
      shift
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      die "unknown option: $1 (use --help)"
      ;;
  esac
done

[[ -n "$DEPLOY_HOST" ]] || die "DEPLOY_HOST is required (or --host)"
[[ "$DEPLOY_HOST" =~ ^[A-Za-z0-9._:-]+$ ]] || die "invalid DEPLOY_HOST"
[[ "$DEPLOY_PORT" =~ ^[0-9]+$ ]] || die "invalid DEPLOY_PORT"
[[ "$RESET_DB" = 1 && "$SEED" = 0 ]] && die "--reset-db requires seed; remove --no-seed"
[[ "$DB_PATH" == "$DATA_DIR"/* ]] ||
  die "DB_PATH must be inside DATA_DIR because systemd only writable there"

TLS_CERT_DIR="${TLS_CERT_DIR:-/etc/letsencrypt/live/${DEPLOY_HOST}}"

if [[ -n "$DEPLOY_KEY" ]]; then
  # ssh/scp are native Windows binaries under Git Bash; give them a native path.
  if [[ "$DEPLOY_KEY" == "~/"* ]]; then
    DEPLOY_KEY="${HOME}/${DEPLOY_KEY#\~/}"
  fi
  [[ -f "$DEPLOY_KEY" ]] || die "SSH key not found: $DEPLOY_KEY"
  if command -v cygpath >/dev/null 2>&1; then
    DEPLOY_KEY="$(cygpath -w "$DEPLOY_KEY")"
  fi
fi

for tool in pnpm node tar ssh scp; do
  command -v "$tool" >/dev/null 2>&1 || die "missing local tool: $tool"
done

SSH_OPTS=(
  -o BatchMode=yes
  -o ConnectTimeout=15
  -o ServerAliveInterval=15
  -o ServerAliveCountMax=4
  -o StrictHostKeyChecking=accept-new
  -p "$DEPLOY_PORT"
)
SCP_OPTS=(
  -o BatchMode=yes
  -o ConnectTimeout=15
  -o StrictHostKeyChecking=accept-new
  -P "$DEPLOY_PORT"
)
if [[ -n "$DEPLOY_KEY" ]]; then
  SSH_OPTS+=(-i "$DEPLOY_KEY")
  SCP_OPTS+=(-i "$DEPLOY_KEY")
fi
REMOTE_TARGET="${DEPLOY_USER}@${DEPLOY_HOST}"

# Git Bash rewrites POSIX-looking arguments passed to native ssh. Remote paths
# must reach the server verbatim, so disable conversion for ssh invocations only.
IS_MSYS=0
case "$(uname -s 2>/dev/null || true)" in
  MINGW* | MSYS*) IS_MSYS=1 ;;
esac

remote_ssh() {
  if [[ "$IS_MSYS" = 1 ]]; then
    MSYS_NO_PATHCONV=1 ssh "${SSH_OPTS[@]}" "$REMOTE_TARGET" "$@"
  else
    ssh "${SSH_OPTS[@]}" "$REMOTE_TARGET" "$@"
  fi
}

STAGE="$(mktemp -d "${TMPDIR:-/tmp}/hesio-deploy.XXXXXX")"
cleanup_local() {
  rm -rf "$STAGE"
}
trap cleanup_local EXIT

if [[ "$SKIP_BUILD" = 1 ]]; then
  log "Using existing builds (--skip-build)"
  [[ -f "$ROOT/server/dist/index.js" ]] || die "server/dist/index.js is missing"
  [[ -f "$ROOT/web/dist/index.html" ]] || die "web/dist/index.html is missing"
else
  log "Installing server dependencies"
  (cd "$ROOT/server" && pnpm install --frozen-lockfile)

  log "Building server"
  (cd "$ROOT/server" && pnpm run build)

  log "Installing web dependencies"
  (cd "$ROOT/web" && pnpm install --frozen-lockfile)

  log "Building web for same-origin /api"
  (cd "$ROOT/web" && VITE_API_MODE=live VITE_API_BASE=/api pnpm run build)
fi

[[ -f "$ROOT/server/dist/index.js" ]] || die "server build missing index.js"
[[ -f "$ROOT/server/dist/db/migrate.js" ]] || die "server build missing db/migrate.js"
[[ -f "$ROOT/web/dist/index.html" ]] || die "web build missing index.html"

SERVER_FILES=(dist package.json pnpm-lock.yaml)
if [[ -f "$ROOT/server/pnpm-workspace.yaml" ]]; then
  SERVER_FILES+=(pnpm-workspace.yaml)
fi

log "Creating deployment archives"
tar -czf "$STAGE/server.tgz" -C "$ROOT/server" "${SERVER_FILES[@]}"
tar -czf "$STAGE/web.tgz" -C "$ROOT/web/dist" .

if [[ "$SEED" = 1 ]]; then
  log "Creating demo database from the repository seed"
  (cd "$ROOT/server" &&
    NODE_ENV=development DATABASE_PATH="$STAGE/hesio.db" pnpm run seed)
  [[ -s "$STAGE/hesio.db" ]] || die "seed did not create hesio.db"

  # The seed closes the database; checkpoint defensively so a single .db file
  # is enough to ship (no -wal/-shm sidecars).
  (cd "$ROOT/server" && node -e '
    const Database = require("better-sqlite3");
    const db = new Database(process.argv[1]);
    db.pragma("wal_checkpoint(TRUNCATE)");
    db.close();
  ' "$STAGE/hesio.db")
fi

REMOTE_STAGE="/tmp/hesio-deploy-$(date +%Y%m%d-%H%M%S)-$$"

if [[ "$DRY_RUN" = 1 ]]; then
  log "Dry run complete; artifacts are in $STAGE"
  printf 'remote : %s\n' "$REMOTE_TARGET"
  printf 'app    : %s\n' "$APP_DIR"
  printf 'web    : %s\n' "$WEB_DIR"
  printf 'db     : %s\n' "$DB_PATH"
  printf 'cert   : %s\n' "$TLS_CERT_DIR"
  printf 'seed   : %s\n' "$SEED"
  exit 0
fi

log "Connecting to $REMOTE_TARGET"
remote_ssh "mkdir -p '$REMOTE_STAGE'"

UPLOAD_FILES=("$STAGE/server.tgz" "$STAGE/web.tgz")
if [[ "$SEED" = 1 ]]; then
  UPLOAD_FILES+=("$STAGE/hesio.db")
fi

log "Uploading artifacts"
scp "${SCP_OPTS[@]}" "${UPLOAD_FILES[@]}" "${REMOTE_TARGET}:${REMOTE_STAGE}/"

log "Deploying on $DEPLOY_HOST"
remote_ssh bash -s -- \
  "$REMOTE_STAGE" \
  "$APP_DIR" \
  "$WEB_DIR" \
  "$DATA_DIR" \
  "$DB_PATH" \
  "$SEED" \
  "$RESET_DB" \
  "$SERVICE_NAME" \
  "$DEPLOY_HOST" \
  "$TLS_CERT_DIR" \
  "$ACME_ROOT" \
  "$PUBLIC_URL" <<'REMOTE_SCRIPT'
set -Eeuo pipefail

STAGE="$1"
APP_DIR="$2"
WEB_DIR="$3"
DATA_DIR="$4"
DB_PATH="$5"
SEED="$6"
RESET_DB="$7"
SERVICE="$8"
DEPLOY_HOST="$9"
TLS_CERT_DIR="${10}"
ACME_ROOT="${11}"
PUBLIC_URL="${12}"
API_PORT=3000
UNIT_PATH="/etc/systemd/system/${SERVICE}.service"
SITE_PATH="/etc/nginx/sites-available/hesio"
BACKUP_DIR=""
NODE_BIN=""

log() { printf '\n==> %s\n' "$*"; }
fail() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

on_exit() {
  local code=$?
  set +e
  rm -rf "$STAGE"
  if [[ $code -ne 0 ]]; then
    printf '\nDeployment failed (exit %s).\n' "$code" >&2
    if [[ -n "${BACKUP_DIR:-}" && -d "${BACKUP_DIR:-}" ]]; then
      printf 'Backups: %s\n' "$BACKUP_DIR" >&2
    fi
    if command -v systemctl >/dev/null 2>&1; then
      systemctl status "$SERVICE" --no-pager -l 2>/dev/null | tail -n 25 >&2 || true
      journalctl -u "$SERVICE" -n 50 --no-pager 2>/dev/null >&2 || true
    fi
    printf 'Rollback: see docs/design/deploy.md#rollback\n' >&2
  fi
  exit "$code"
}
trap on_exit EXIT

[[ "$(id -u)" -eq 0 ]] || fail "run as root (or set DEPLOY_USER=root)"

for bin in node pnpm nginx curl runuser install systemctl; do
  command -v "$bin" >/dev/null 2>&1 || fail "missing server tool: $bin"
done
NODE_BIN="$(command -v node)"
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' ||
  fail "Node.js >= 22 is required on the server"

[[ -f "${TLS_CERT_DIR}/fullchain.pem" ]] ||
  fail "TLS certificate not found in ${TLS_CERT_DIR}; issue it before deploying"
[[ -f "${TLS_CERT_DIR}/privkey.pem" ]] ||
  fail "TLS private key not found in ${TLS_CERT_DIR}"
case "$DB_PATH" in
  "$DATA_DIR"/*) ;;
  *) fail "DB_PATH must be inside DATA_DIR because systemd only makes DATA_DIR writable" ;;
esac

log "Creating users and directories"
if ! id hesio >/dev/null 2>&1; then
  useradd --system --home-dir /opt/hesio --no-create-home --shell /usr/sbin/nologin hesio
fi
install -d -o root -g root -m 0755 /opt/hesio
install -d -o root -g root -m 0755 "$APP_DIR"
install -d -o root -g root -m 0755 "$WEB_DIR"
install -d -o hesio -g hesio -m 0750 "$DATA_DIR"
install -d -o root -g root -m 0755 "$ACME_ROOT"

STAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP_DIR="/opt/hesio/backups/${STAMP}"
install -d -o root -g root -m 0700 "$BACKUP_DIR"

log "Backing up current release"
if [[ -n "$(ls -A "$WEB_DIR" 2>/dev/null || true)" ]]; then
  tar -czf "$BACKUP_DIR/web.tgz" -C "$WEB_DIR" .
fi
if [[ -d "$APP_DIR/dist" ]]; then
  tar -czf "$BACKUP_DIR/server-dist.tgz" -C "$APP_DIR" dist
fi
for file in package.json pnpm-lock.yaml pnpm-workspace.yaml; do
  if [[ -f "$APP_DIR/$file" ]]; then
    cp -a "$APP_DIR/$file" "$BACKUP_DIR/$file"
  fi
done
if [[ -f "$UNIT_PATH" ]]; then
  cp -a "$UNIT_PATH" "$BACKUP_DIR/${SERVICE}.service"
fi
if [[ -f "$SITE_PATH" ]]; then
  cp -a "$SITE_PATH" "$BACKUP_DIR/nginx-hesio.conf"
fi
if [[ -f "$DB_PATH" ]]; then
  cp -a "$DB_PATH" "$BACKUP_DIR/hesio.db"
fi
printf 'backup: %s\n' "$BACKUP_DIR"

log "Stopping ${SERVICE}"
systemctl stop "$SERVICE" 2>/dev/null || true

log "Installing server build"
rm -rf "$APP_DIR/dist"
tar -xzf "$STAGE/server.tgz" -C "$APP_DIR"
chmod -R u=rwX,go=rX "$APP_DIR/dist"

log "Installing production dependencies"
(cd "$APP_DIR" && pnpm install --prod --frozen-lockfile --reporter=append-only)

if [[ "$SEED" = 1 ]]; then
  if [[ "$RESET_DB" = 1 || ! -f "$DB_PATH" ]]; then
    log "Installing seeded demo database"
    install -o hesio -g hesio -m 0640 "$STAGE/hesio.db" "$DB_PATH"
  else
    log "Database exists; keeping it (use --reset-db to replace)"
  fi
fi

log "Running database migrations"
runuser -u hesio -- env NODE_ENV=production DB_PATH="$DB_PATH" \
  "$NODE_BIN" "$APP_DIR/dist/db/migrate.js"

log "Writing systemd unit"
SESSION_SECRET_VALUE=""
if [[ -f "$UNIT_PATH" ]]; then
  SESSION_SECRET_VALUE="$(sed -n 's/^Environment=SESSION_SECRET=//p' "$UNIT_PATH" | tr -d '\r' | head -n 1)"
fi
case "$SESSION_SECRET_VALUE" in
  "" | replace-with-*)
    SESSION_SECRET_VALUE="$(node -e 'console.log(require("crypto").randomBytes(32).toString("hex"))')"
    ;;
esac

cat >"$UNIT_PATH" <<UNIT
[Unit]
Description=Hesio API (Fastify)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=hesio
Group=hesio
WorkingDirectory=${APP_DIR}
Environment=NODE_ENV=production
Environment=HOST=127.0.0.1
Environment=PORT=${API_PORT}
Environment=DB_PATH=${DB_PATH}
Environment=SESSION_SECRET=${SESSION_SECRET_VALUE}
Environment=COOKIE_SECURE=true
Environment=TRUST_PROXY=true
Environment=SESSION_TTL_DAYS=7
ExecStartPre=${NODE_BIN} ${APP_DIR}/dist/db/migrate.js
ExecStart=${NODE_BIN} ${APP_DIR}/dist/index.js
Restart=on-failure
RestartSec=3
TimeoutStartSec=60
TimeoutStopSec=20
KillSignal=SIGTERM
UMask=0027
NoNewPrivileges=true
PrivateTmp=true
PrivateDevices=true
ProtectSystem=strict
ProtectHome=true
ProtectKernelTunables=true
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
LockPersonality=true
ReadWritePaths=${DATA_DIR}
StateDirectory=hesio
StateDirectoryMode=0750

[Install]
WantedBy=multi-user.target
UNIT
chmod 0600 "$UNIT_PATH"

log "Enabling and starting API"
systemctl daemon-reload
systemctl enable "$SERVICE" >/dev/null
systemctl restart "$SERVICE"

HEALTH_FILE="$STAGE/health.json"
for _ in $(seq 1 30); do
  if curl -fsS --max-time 2 "http://127.0.0.1:${API_PORT}/api/health" >"$HEALTH_FILE" 2>/dev/null; then
    break
  fi
  sleep 1
done
if [[ ! -s "$HEALTH_FILE" ]]; then
  journalctl -u "$SERVICE" -n 60 --no-pager || true
  fail "API health check failed after 30 attempts"
fi
HEALTH_JSON="$(cat "$HEALTH_FILE")"
printf 'health: %s\n' "$HEALTH_JSON"

log "Installing web build"
find "$WEB_DIR" -mindepth 1 -maxdepth 1 -exec rm -rf {} +
tar -xzf "$STAGE/web.tgz" -C "$WEB_DIR"
chown -R root:root "$WEB_DIR"
find "$WEB_DIR" -type d -exec chmod 0755 {} +
find "$WEB_DIR" -type f -exec chmod 0644 {} +

log "Writing Nginx site"
cat >"$SITE_PATH" <<NGINX
upstream hesio_api {
    server 127.0.0.1:${API_PORT};
    keepalive 16;
}

server {
    listen 80;
    server_name ${DEPLOY_HOST} _;

    location ^~ /.well-known/acme-challenge/ {
        root ${ACME_ROOT};
        default_type "text/plain";
        try_files \$uri =404;
    }

    location / {
        return 301 https://\$host\$request_uri;
    }
}

server {
    listen 443 ssl;
    server_name ${DEPLOY_HOST} _;

    ssl_certificate ${TLS_CERT_DIR}/fullchain.pem;
    ssl_certificate_key ${TLS_CERT_DIR}/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_session_cache shared:HesioTLS:10m;
    ssl_session_timeout 1d;

    root ${WEB_DIR};
    index index.html;

    access_log /var/log/nginx/hesio-access.log;
    error_log /var/log/nginx/hesio-error.log;

    client_max_body_size 2m;
    add_header X-Content-Type-Options nosniff always;
    add_header X-Frame-Options SAMEORIGIN always;
    add_header Referrer-Policy strict-origin-when-cross-origin always;

    location /api/ {
        proxy_pass http://hesio_api;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header Connection "";
        proxy_connect_timeout 10s;
        proxy_send_timeout 60s;
        proxy_read_timeout 60s;
    }

    location /assets/ {
        try_files \$uri =404;
        expires 7d;
        add_header Cache-Control "public, immutable";
    }

    location = /index.html {
        add_header Cache-Control "no-store";
    }

    location / {
        try_files \$uri \$uri/ /index.html;
    }
}
NGINX
ln -sfn "$SITE_PATH" /etc/nginx/sites-enabled/hesio

# The old aiplat site was the historical /api proxy. Remove its enabled symlink
# only when the corresponding service is disabled; never touch a live service.
if [[ -e /etc/nginx/sites-enabled/aiplat || -L /etc/nginx/sites-enabled/aiplat ]]; then
  if systemctl is-active --quiet aiplat.service 2>/dev/null; then
    log "WARNING: aiplat.service is active; leaving its Nginx site untouched"
  else
    rm -f /etc/nginx/sites-enabled/aiplat
    log "Removed disabled legacy aiplat Nginx site"
  fi
fi

if ! nginx -t; then
  if [[ -f "$BACKUP_DIR/nginx-hesio.conf" ]]; then
    cp -a "$BACKUP_DIR/nginx-hesio.conf" "$SITE_PATH"
  else
    rm -f /etc/nginx/sites-enabled/hesio
  fi
  fail "nginx -t failed; previous Nginx config restored"
fi
systemctl reload nginx

if curl -fsS --max-time 5 --resolve "${DEPLOY_HOST}:443:127.0.0.1" \
  "https://${DEPLOY_HOST}/api/health" >/dev/null 2>&1; then
  log "HTTPS /api/health check passed"
else
  log "WARNING: HTTPS health check did not pass (DNS/certificate/hairpin); API is healthy on 127.0.0.1:${API_PORT}"
fi

if [[ -n "$PUBLIC_URL" ]]; then
  curl -fsS --max-time 10 "${PUBLIC_URL%/}/api/health" >/dev/null ||
    fail "public health check failed: ${PUBLIC_URL}/api/health"
  log "Public health check passed: ${PUBLIC_URL}"
fi

log "Cleaning old backups (keeping 5)"
find /opt/hesio/backups -mindepth 1 -maxdepth 1 -type d 2>/dev/null |
  sort -r | tail -n +6 | xargs -r rm -rf

trap - EXIT
rm -rf "$STAGE"

log "Deployment complete"
printf 'release   : %s\n' "$STAMP"
printf 'service   : %s\n' "$(systemctl is-active "$SERVICE")"
printf 'health    : %s\n' "$HEALTH_JSON"
printf 'backup    : %s\n' "$BACKUP_DIR"
REMOTE_SCRIPT

log "Deployment finished"
printf 'API health: https://%s/api/health\n' "$DEPLOY_HOST"
