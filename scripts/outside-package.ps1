# Dot-sourced by the install/uninstall scripts.
# Inside a Windows app package (e.g. a terminal in the Claude desktop app), writes to %LOCALAPPDATA% and HKCU
# are silently redirected into that package's private copy, so Chrome/Thorium never see them.
# Invoke-OutsidePackage re-runs the calling script through WMI, which starts it outside the package.

function Test-PackageVirtualized {
    $probe = "aisp-probe-$([guid]::NewGuid()).tmp"
    Set-Content -LiteralPath (Join-Path $env:LOCALAPPDATA $probe) -Value x
    $redirected = @(Get-ChildItem -Path (Join-Path $env:LOCALAPPDATA "Packages\*\LocalCache\Local\$probe") -ErrorAction SilentlyContinue)
    Remove-Item -LiteralPath (Join-Path $env:LOCALAPPDATA $probe) -Force
    return $redirected.Count -gt 0
}

# Returns $true if it re-ran the script outside the package (the caller should then exit).
function Invoke-OutsidePackage([string]$ScriptPath, [string]$Arguments) {
    if (-not (Test-PackageVirtualized)) { return $false }
    Write-Host "Running inside an app package; re-running outside it so the browser can see the registration..."
    $log = Join-Path $env:TEMP "aisp-$([guid]::NewGuid()).log"
    $cmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -Command `"& '$ScriptPath' $Arguments *> '$log'; exit `$LASTEXITCODE`""
    $r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $cmd }
    if ($r.ReturnValue -ne 0) { throw "Could not start the script outside the package (WMI error $($r.ReturnValue)). Run it from a normal PowerShell window instead." }
    Wait-Process -Id $r.ProcessId -ErrorAction SilentlyContinue
    if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log; Remove-Item -LiteralPath $log -Force }
    return $true
}
