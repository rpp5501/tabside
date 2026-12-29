@echo off
chcp 65001 >nul
whoami
set npm_config_cache=
set npm_config_prefix=
whoami /groups | find "S-1-5-32-544" && echo ADMIN GROUP
echo PROFILE "%USERPROFILE%" "%LOCALAPPDATA%" CS=%PROCESSOR_ARCHITECTURE%
set "PATH=%SystemRoot%\System32"
where node & where winget
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -Command "echo POWERSHELL-RUNS"
set "TABSIDE_ZIP=file:///C:/pc-check/tabside-helper.zip"
rem The answer to the question about Gemini, then keys for the two pauses.
(echo y& echo.& echo.& echo.)>C:\pc-check\keys.txt
set CI=
"%SystemRoot%\System32\cmd.exe" /c C:\pc-check\tabside-setup.cmd <C:\pc-check\keys.txt
set CI=1
echo SETUP EXIT %errorlevel%
reg query HKCU\Software\Google\Chrome\NativeMessagingHosts\com.aisidepanel.helper /ve
type "%LOCALAPPDATA%\ai-side-panel\com.aisidepanel.helper.json"
set HTTPS_PROXY=http://127.0.0.1:3128
for /d %%n in ("%LOCALAPPDATA%\Programs\Tabside\node-v*") do "%%n\node.exe" C:\pc-check\host.mjs "%LOCALAPPDATA%\Programs\Tabside\helper\host.cmd" claude codex gemini
echo HOST EXIT %errorlevel%
