param(
    # Space-separated. Default: the IDs in register-host.mjs.
    [string]$ExtensionId = ''
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ($ExtensionId -notmatch '^([a-p]{32}( [a-p]{32})*)?$') {
    throw "Invalid -ExtensionId '$ExtensionId'. Expected IDs of 32 lowercase letters a-p, separated by spaces (copy the ID from chrome://extensions)."
}
. (Join-Path $PSScriptRoot 'outside-package.ps1')
if (Invoke-OutsidePackage $PSCommandPath "-ExtensionId '$ExtensionId'") { exit }

$ids = @($ExtensionId -split ' ' | Where-Object { $_ })
& node (Join-Path $PSScriptRoot 'register-host.mjs') @ids
exit $LASTEXITCODE
