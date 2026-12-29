@echo off
setlocal
rem Native-messaging launcher; Chrome starts this and talks over stdio.
rem install.cmd leaves a Node.js of its own beside the helper. A copy of the repository uses the one on PATH;
rem a Chrome that was open while that was installed still has the old PATH.
set "PATH=%PATH%;%ProgramFiles%\nodejs"
set "NODE=node"
set "NODE_FOLDER="
if exist "%~dp0..\node-folder.txt" set /p NODE_FOLDER=<"%~dp0..\node-folder.txt"
if defined NODE_FOLDER set "NODE=%~dp0..\%NODE_FOLDER%\node.exe"
rem The AI programs reach the helper on this PC directly, also when a company proxy is set.
if defined NO_PROXY (set "NO_PROXY=127.0.0.1,localhost,%NO_PROXY%") else set "NO_PROXY=127.0.0.1,localhost"
if defined HTTPS_PROXY set "NODE_USE_ENV_PROXY=1"
"%NODE%" "%~dp0..\dist\helper\src\index.js"
