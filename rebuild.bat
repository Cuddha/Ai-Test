@echo off
setlocal EnableExtensions
title Adaptive Tutor System - Rebuild images
cd /d "%~dp0"

echo ============================================================
echo    Rebuild frontend / backend images from current sources
echo    (only needed when you want the changes baked into the
echo     images, e.g. before packaging or judging)
echo ============================================================
echo.

docker info >nul 2>&1
if errorlevel 1 (
  echo   Docker engine is not running. Please start Docker Desktop first.
  echo.
  pause
  exit /b 1
)

echo [1/2] Building images ...
docker compose --env-file .env -f docker-compose.submission.yml build frontend backend
if errorlevel 1 (
  echo.
  echo   ERROR: build failed ^(see messages above^).
  echo.
  pause
  exit /b 1
)

echo.
echo [2/2] Recreating containers with the new images ...
docker compose --env-file .env -f docker-compose.submission.yml up -d
if errorlevel 1 (
  echo.
  echo   ERROR: failed to restart containers.
  echo.
  pause
  exit /b 1
)

echo.
echo ============================================================
echo    Done: images now contain the current source tree.
echo    NOTE: this recreates containers WITHOUT the dev mounts
echo    (i.e. plain production mode). Run start-dev.bat again
echo    if you want to keep editing with hot reload.
echo ============================================================
echo.
pause
