@echo off
setlocal enabledelayedexpansion

cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo [OmniKernel] Error: Node.js ^>= 24.0.0 is required and was not found on PATH.
  echo Download from https://nodejs.org/ and try again.
  pause
  exit /b 1
)

for /f "delims=" %%v in ('node -v') do set "NODE_VER=%%v"
node -e "const major = Number(process.versions.node.split('.')[0]); if (!Number.isFinite(major) || major < 24) { process.exit(1); }"
if errorlevel 1 (
  echo [OmniKernel] Error: Found Node %NODE_VER%, but Node ^>= 24.0.0 is required for native node:sqlite.
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo [OmniKernel] Installing root dependencies...
  call npm install
  if errorlevel 1 (
    echo [OmniKernel] Failed to install root dependencies.
    pause
    exit /b 1
  )
)

if not exist "web\node_modules" (
  echo [OmniKernel] Installing web dependencies...
  call npm --prefix web install
  if errorlevel 1 (
    echo [OmniKernel] Failed to install web dependencies.
    pause
    exit /b 1
  )
)

set "NEED_BUILD=0"
if not exist "dist\daemon.mjs" set "NEED_BUILD=1"
if not exist "web\dist\index.html" set "NEED_BUILD=1"

if "%NEED_BUILD%"=="1" (
  echo [OmniKernel] Building daemon and web frontend...
  call npm run build
  if errorlevel 1 (
    echo [OmniKernel] Build failed.
    pause
    exit /b 1
  )
)

echo [OmniKernel] Launching OmniKernel Agent (%NODE_VER%)...
node scripts\launcher.mjs %*
if errorlevel 1 (
  echo [OmniKernel] Launcher exited with an error.
  pause
  exit /b 1
)

endlocal
