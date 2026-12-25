@echo off
rem Sets up the helper in this folder (scripts\package.mjs puts this file at the root of the helper zip).
setlocal
cd /d "%~dp0"
call :node
if not errorlevel 1 goto have_node
echo Installing Node.js, which the helper runs on. Windows may ask you to allow it.
winget install --id OpenJS.NodeJS.LTS -e --source winget --accept-source-agreements --accept-package-agreements
set "PATH=%ProgramFiles%\nodejs;%PATH%"
call :node
if errorlevel 1 (
  echo Node.js 22 or newer is needed. Install it from https://nodejs.org and run this setup again.
  goto fail
)
:have_node
echo Downloading what the helper needs. This can take a few minutes and about 1 GB of disk space.
call npm.cmd ci --omit=dev --no-fund --no-audit
if errorlevel 1 goto fail
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-native-host.ps1
if errorlevel 1 goto fail
echo.
echo Done. Go back to Chrome: the Tabside page moves on by itself.
if not defined CI pause
exit /b 0
:fail
echo.
echo The setup did not finish. The lines above say why.
if not defined CI pause
exit /b 1
:node
node -e "process.exit(+process.versions.node.split('.')[0] >= 22 ? 0 : 1)" 2>nul
exit /b
