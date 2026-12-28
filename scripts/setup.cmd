@echo off
rem The one file a user downloads and double-clicks: fetches the helper zip, unpacks it and runs its install.cmd.
setlocal
if not defined TABSIDE_ZIP set "TABSIDE_ZIP=https://github.com/rpp5501/ai-side-panel/releases/latest/download/tabside-helper.zip"
set "TARGET=%LOCALAPPDATA%\Programs\Tabside"
echo Setting up the Tabside helper in %TARGET%
if not exist "%TARGET%" mkdir "%TARGET%"
"%SystemRoot%\System32\curl.exe" -fL --retry 3 -o "%TARGET%\helper.zip" "%TABSIDE_ZIP%"
if errorlevel 1 goto fail
"%SystemRoot%\System32\tar.exe" -xf "%TARGET%\helper.zip" -C "%TARGET%"
if errorlevel 1 goto fail
del "%TARGET%\helper.zip"
call "%TARGET%\install.cmd"
exit /b
:fail
echo.
echo The helper could not be downloaded or unpacked. The lines above say why.
if not defined CI pause
exit /b 1
