#!/usr/bin/env sh
set -eu
cd "$(dirname "$0")"
docker compose down
echo "[Hesio] Stopped. The mysql_data and hesio_files volumes were kept."
