@echo off
setlocal EnableExtensions
title Adaptive Tutor System - Dev Launcher (hot reload, no rebuild)
cd /d "%~dp0"

echo ============================================================
echo    Adaptive Tutor System - DEV mode
echo    source is bind-mounted: edit files, just refresh / auto reload
echo ============================================================
echo.

docker info >nul 2>&1
if errorlevel 1 (
  echo   Docker engine is not running. Please start Docker Desktop first,
  echo   or run start.bat once ^(it can launch Docker for you^).
  echo.
  pause
  exit /b 1
)

echo Starting containers with dev override ...
docker compose --env-file .env -f docker-compose.submission.yml -f docker-compose.dev.yml up -d
if errorlevel 1 (
  echo.
  echo   ERROR: failed to start containers ^(see messages above^).
  echo.
  pause
  exit /b 1
)

echo.
echo Waiting for services to boot ...
ping -n 8 127.0.0.1 >nul 2>&1
start "" http://localhost:8326

echo.
echo ============================================================
echo    DEV mode is on
echo ------------------------------------------------------------
echo    Student portal : http://localhost:8325
echo    Teacher portal : http://localhost:8326
echo    API docs       : http://localhost:8000/api/v1/docs
echo ------------------------------------------------------------
echo    Edit   frontend-src\teacher-dist\  -> refresh browser
echo    Edit   frontend-src\html\          -> refresh browser
echo    Edit   backend-src\app\            -> uvicorn auto-reloads in ~2s
echo.
echo    No docker build needed. Only rebuild if you change
echo    Dockerfile / requirements.txt:
echo      docker compose --env-file .env -f docker-compose.submission.yml -f docker-compose.dev.yml build
echo ------------------------------------------------------------
echo    Stop with:  stop.bat
echo ============================================================
echo.
pause
