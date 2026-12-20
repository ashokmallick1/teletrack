@echo off
title TeleTrack Desktop Agent
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Error: Node.js is not installed. Download from https://nodejs.org
  pause
  exit /b 1
)
if not exist "node_modules\electron" (
  echo Installing desktop runtime dependencies...
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo Failed to install dependencies.
    pause
    exit /b 1
  )
)
echo Starting TeleTrack Desktop Agent...
call npx electron dist\main.js
