@echo off
setlocal
cd /d "%~dp0"

where docker >nul 2>nul
if errorlevel 1 (
  echo [Hesio] Docker was not found. Install Docker Desktop first.
  pause
  exit /b 1
)
docker info >nul 2>nul
if errorlevel 1 (
  echo [Hesio] Docker Engine is not running. Start Docker Desktop and try again.
  pause
  exit /b 1
)
docker compose version >nul 2>nul
if errorlevel 1 (
  echo [Hesio] Docker Compose v2 is required. Update Docker Desktop.
  pause
  exit /b 1
)

docker image inspect mysql:8.0.43 hesio-server:1.0.0 hesio-web:1.0.0 >nul 2>nul
if errorlevel 1 (
  if not exist "images\hesio-images-1.0.0.tar.gz" (
    echo [Hesio] The offline image archive is missing.
    pause
    exit /b 1
  )
  echo [Hesio] Loading offline images. The first run may take a few minutes...
  docker load -i "images\hesio-images-1.0.0.tar.gz"
  if errorlevel 1 goto :failed
)

echo [Hesio] Starting services and waiting for health checks...
docker compose up -d --wait
if errorlevel 1 goto :failed

echo.
echo [Hesio] Ready: http://localhost:18080
echo [Hesio] Stop later with stop.bat. Stopping keeps your data.
if /I not "%~1"=="--no-browser" start "" "http://localhost:18080"
exit /b 0

:failed
echo.
echo [Hesio] Startup failed. Inspect it with: docker compose logs --tail 100
pause
exit /b 1
