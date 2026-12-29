@echo off
chcp 65001 >nul
set CI=1
whoami
whoami /groups | find "S-1-5-32-544" && echo ADMIN GROUP
echo PROFILE "%USERPROFILE%" "%LOCALAPPDATA%" CS=%PROCESSOR_ARCHITECTURE%
set "PATH=%SystemRoot%\System32"
where node & where winget
powershell -NoProfile -Command "echo POWERSHELL-RUNS"
set "TABSIDE_ZIP=file:///C:/pc-check/tabside-helper.zip"
call C:\pc-check\tabside-setup.cmd
echo SETUP EXIT %errorlevel%
reg query HKCU\Software\Google\Chrome\NativeMessagingHosts\com.aisidepanel.helper /ve
type "%LOCALAPPDATA%\ai-side-panel\com.aisidepanel.helper.json"
set HTTPS_PROXY=http://127.0.0.1:3128
for /d %%n in ("%LOCALAPPDATA%\Programs\Tabside\node-v*") do "%%n\node.exe" C:\pc-check\host.mjs "%LOCALAPPDATA%\Programs\Tabside\helper\host.cmd" claude codex
echo HOST EXIT %errorlevel%
