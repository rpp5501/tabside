@echo off
rem Native-messaging launcher; Chrome starts this and talks over stdio.
rem A Chrome that was open while Node was installed still has the old PATH.
set "PATH=%PATH%;%ProgramFiles%\nodejs"
node "%~dp0..\dist\helper\src\index.js"
