param(
    # Space-separated. Default: the copy loaded from this repository, then the Chrome Web Store copy.
    [string]$ExtensionId = 'cbobhdegaecakgiibjdikmebcjlgbipn pddabbdocfdgebiikdekodaaamhdccig'
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ($ExtensionId -notmatch '^[a-p]{32}( [a-p]{32})*$') {
    throw "Invalid -ExtensionId '$ExtensionId'. Expected IDs of 32 lowercase letters a-p, separated by spaces (copy the ID from chrome://extensions)."
}
. (Join-Path $PSScriptRoot 'outside-package.ps1')
if (Invoke-OutsidePackage $PSCommandPath "-ExtensionId '$ExtensionId'") { exit }

$hostName     = 'com.aisidepanel.helper'
$repoRoot     = Split-Path -Parent $PSScriptRoot
$launcher     = Join-Path $repoRoot 'helper\host.cmd'
$manifestDir  = Join-Path $env:LOCALAPPDATA 'ai-side-panel'
$manifestPath = Join-Path $manifestDir "$hostName.json"
if (-not (Test-Path -LiteralPath $launcher)) { Write-Warning "Launcher not found: $launcher" }

$manifest = [ordered]@{
    name            = $hostName
    description     = 'Tabside native messaging helper'
    path            = $launcher
    type            = 'stdio'
    allowed_origins = @($ExtensionId -split ' ' | ForEach-Object { "chrome-extension://$_/" })
}
New-Item -ItemType Directory -Force -Path $manifestDir | Out-Null
$json = $manifest | ConvertTo-Json -Depth 3
[System.IO.File]::WriteAllText($manifestPath, $json + "`n", (New-Object System.Text.UTF8Encoding($false)))
Write-Host "Wrote manifest: $manifestPath"

# Extraction is optional (and honors pyiCache:false); complete it before the first panel launch.
$helperEntry = Join-Path $repoRoot 'dist\helper\src\index.js'
if (Test-Path -LiteralPath $helperEntry) {
    try {
        & node $helperEntry --prepare-gemini
        if ($LASTEXITCODE -ne 0) { Write-Warning 'Gemini preparation failed; the helper will retry in the background.' }
    } catch { Write-Warning "Gemini preparation failed; the helper will retry in the background. $_" }
} else { Write-Warning 'Build the helper (npm.cmd run build) before preparing Gemini.' }

$keys = @(
    "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$hostName",
    "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$hostName",
    # Thorium reads the Chromium key (verified with Thorium 138).
    "HKCU:\Software\Chromium\NativeMessagingHosts\$hostName"
)
foreach ($key in $keys) {
    New-Item -Path $key -Force | Out-Null
    Set-Item -Path $key -Value $manifestPath
    Write-Host "Set $key (default) = $manifestPath"
}
Write-Host "Done. Extension ID: $ExtensionId"
