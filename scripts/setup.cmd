@echo off
rem The one file a user downloads and double-clicks: fetches the helper zip, unpacks it and runs its install.cmd.
setlocal
if not defined TABSIDE_ZIP set "TABSIDE_ZIP=https://github.com/rpp5501/tabside/releases/latest/download/tabside-helper.zip"
set "TARGET=%LOCALAPPDATA%\Programs\Tabside"
echo Setting up the Tabside helper in "%TARGET%"
if not exist "%TARGET%" mkdir "%TARGET%"
rem Short names from here on: curl and tar can't open a path with letters outside the PC's own alphabet.
cd /d "%TARGET%" || goto fail
rem curl and npm don't look at Windows' proxy setting. A proxy given as a setup script (PAC) can't be read here.
if not defined HTTPS_PROXY for /f "tokens=3" %%e in ('reg query "HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings" /v ProxyEnable 2^>nul ^| find "0x1"') do (
  for /f "tokens=3" %%p in ('reg query "HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings" /v ProxyServer 2^>nul ^| find "REG_SZ" ^| find /v "="') do set "HTTPS_PROXY=http://%%p"
)
"%SystemRoot%\System32\curl.exe" -fL --retry 3 --ssl-revoke-best-effort -o helper.zip "%TABSIDE_ZIP%"
if errorlevel 1 goto fail
"%SystemRoot%\System32\tar.exe" -xf helper.zip
if errorlevel 1 goto fail
del helper.zip
call .\install.cmd
exit /b
:fail
echo.
echo The helper could not be downloaded or unpacked. The lines above say why.
if not defined CI pause
exit /b 1
