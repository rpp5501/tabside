@echo off
rem Native-messaging launcher; Chrome starts this and talks over stdio.
node "%~dp0..\dist\helper\src\index.js"
