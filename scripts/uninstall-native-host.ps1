Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$hostName     = 'com.aisidepanel.helper'
$manifestPath = Join-Path $env:LOCALAPPDATA "ai-side-panel\$hostName.json"
$keys = @(
    "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$hostName",
    "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$hostName",
    # Thorium reads the Chromium key (unverified).
    "HKCU:\Software\Chromium\NativeMessagingHosts\$hostName"
)

foreach ($key in $keys) {
    if (Test-Path -LiteralPath $key) {
        Remove-Item -LiteralPath $key -Recurse -Force
        Write-Host "Removed $key"
    } else {
        Write-Host "Not present: $key"
    }
}

if (Test-Path -LiteralPath $manifestPath) {
    Remove-Item -LiteralPath $manifestPath -Force
    Write-Host "Removed $manifestPath"
} else {
    Write-Host "Not present: $manifestPath"
}
