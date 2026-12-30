@echo off
setlocal
cd /d "%~dp0"
docker compose down
if errorlevel 1 (
  echo [Hesio] Could not stop the services. Is Docker Desktop running?
  pause
  exit /b 1
)
echo [Hesio] Stopped. The mysql_data and hesio_files volumes were kept.
exit /b 0
