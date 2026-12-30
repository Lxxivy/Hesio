#!/usr/bin/env sh
set -eu
cd "$(dirname "$0")"

if ! command -v docker >/dev/null 2>&1; then
  echo "[Hesio] Docker was not found. Install Docker Engine or Docker Desktop first." >&2
  exit 1
fi
if ! docker info >/dev/null 2>&1; then
  echo "[Hesio] Docker Engine is not running. Start Docker and try again." >&2
  exit 1
fi
if ! docker compose version >/dev/null 2>&1; then
  echo "[Hesio] Docker Compose v2 is required." >&2
  exit 1
fi

if ! docker image inspect mysql:8.0.43 hesio-server:1.0.0 hesio-web:1.0.0 >/dev/null 2>&1; then
  if [ ! -f "images/hesio-images-1.0.0.tar.gz" ]; then
    echo "[Hesio] The offline image archive is missing." >&2
    exit 1
  fi
  echo "[Hesio] Loading offline images. The first run may take a few minutes..."
  docker load -i "images/hesio-images-1.0.0.tar.gz"
fi

echo "[Hesio] Starting services and waiting for health checks..."
docker compose up -d --wait
echo "[Hesio] Ready: http://localhost:18080"
echo "[Hesio] Stop later with ./stop.sh. Stopping keeps your data."
if [ "${1:-}" != "--no-browser" ]; then
  case "$(uname -s)" in
    Darwin) open "http://localhost:18080" >/dev/null 2>&1 || true ;;
    Linux)
      if command -v xdg-open >/dev/null 2>&1; then
        xdg-open "http://localhost:18080" >/dev/null 2>&1 || true
      fi
      ;;
  esac
fi
