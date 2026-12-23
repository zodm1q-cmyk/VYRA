@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 22 or newer is required.
  exit /b 1
)

for /f "tokens=1 delims=." %%V in ('node -p "process.versions.node"') do set NODE_MAJOR=%%V
if %NODE_MAJOR% LSS 22 (
  echo Capacitor 8 requires Node.js 22 or newer. Current version:
  node --version
  exit /b 1
)

if not exist node_modules\.bin\esbuild.cmd (
  call npm ci
  if errorlevel 1 exit /b 1
)
if not exist node_modules\@capacitor\cli\bin\capacitor (
  call npm ci
  if errorlevel 1 exit /b 1
)

call npm run verify:source
if errorlevel 1 exit /b 1
call npm run test:source
if errorlevel 1 exit /b 1
call npm run build:android
if errorlevel 1 exit /b 1
endlocal
