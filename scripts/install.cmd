@echo off
rem Sets up the helper in this folder (scripts\package.mjs puts this file at the root of the helper zip).
rem Needs no administrator, winget or PowerShell: many company and school PCs block one of them.
setlocal
cd /d "%~dp0"
set "GEMINI="
if defined CI goto node
where agy >nul 2>nul && goto node
if exist "%LOCALAPPDATA%\agy\bin\agy.exe" goto node
if exist "%LOCALAPPDATA%\ai-side-panel\agy-acp\agy_acp_server.exe" goto node
echo To use Gemini, Tabside needs Google's own program, the Antigravity CLI. Claude and ChatGPT work without it.
set /p "GEMINI=Download it from Google and install it too? Type y or n, then Enter: "
:node
rem The helper gets its own copy of Node.js, so that another Node.js on this PC, or none, makes no difference.
set "NODE=node-v24.24.0-win-x64"
set "SHA=97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc"
if /i not "%PROCESSOR_ARCHITECTURE%"=="ARM64" if /i not "%PROCESSOR_ARCHITEW6432%"=="ARM64" goto have_name
set "NODE=node-v24.24.0-win-arm64"
set "SHA=e182bd1026a6811c5ef22d8380dcc0bbb78006f752ee911f830f9b418e0da22f"
:have_name
if exist "%NODE%\ready" goto have_node
echo Downloading Node.js, which the helper runs on.
"%SystemRoot%\System32\curl.exe" -fL --retry 3 --ssl-revoke-best-effort -o node.zip "https://nodejs.org/dist/v24.24.0/%NODE%.zip"
if errorlevel 1 goto fail
"%SystemRoot%\System32\certutil.exe" -hashfile node.zip SHA256 | find /i "%SHA%" >nul
if errorlevel 1 (
  echo The Node.js download is damaged or was changed on the way.
  goto fail
)
"%SystemRoot%\System32\tar.exe" -xf node.zip
if errorlevel 1 goto fail
del node.zip
type nul > "%NODE%\ready"
:have_node
>node-folder.txt echo %NODE%
set "PATH=%CD%\%NODE%;%PATH%"
rem Company networks that open encrypted traffic sign it with a certificate that only Windows' own list has.
set "NODE_USE_SYSTEM_CA=1"
echo Downloading what the helper needs. This can take a few minutes and about 1 GB of disk space.
call npm.cmd ci --omit=dev --no-fund --no-audit
if errorlevel 1 goto fail
node scripts\register-host.mjs
if errorlevel 1 goto fail
if /i not "%GEMINI:~0,1%"=="y" goto done
echo Installing Google's Antigravity CLI.
"%SystemRoot%\System32\curl.exe" -fL --retry 3 --ssl-revoke-best-effort -o antigravity-install.cmd https://antigravity.google/cli/install.cmd
rem In a cmd of its own: it refuses to run when the command line that opened this window has a character such as "&" in it.
if not errorlevel 1 "%SystemRoot%\System32\cmd.exe" /d /c antigravity-install.cmd
rem That one can't work under a user name with letters outside the PC's own alphabet. Google's other installer can, but needs PowerShell.
if errorlevel 1 "%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -Command "irm https://antigravity.google/cli/install.ps1 | iex"
if errorlevel 1 echo Google's program was not installed. Everything else works. You can get it later from https://antigravity.google/download
if exist antigravity-install.cmd del antigravity-install.cmd
:done
echo.
echo Done. Go back to Chrome: the Tabside page moves on by itself.
if not defined CI pause
exit /b 0
:fail
echo.
echo The setup did not finish. The lines above say why.
if not defined CI pause
exit /b 1
