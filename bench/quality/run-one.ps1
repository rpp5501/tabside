# One provider's benchmark run (resumes; saved answers are skipped). Used to run providers side by side.
#   powershell -File bench\quality\run-one.ps1 -Provider gemini [-Samples 3]
param([Parameter(Mandatory = $true)][ValidateSet("gemini", "claude", "codex", "nvidia", "openrouter")][string]$Provider, [ValidateRange(1,100)][int]$Samples = 1)
$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "..\..")
node bench/quality/selftest.mjs
if ($LASTEXITCODE -ne 0) { throw "Benchmark selftest failed ($LASTEXITCODE)" }
npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw "Build failed ($LASTEXITCODE)" }
$env:E2E_REAL = "1"; $env:E2E_HEADLESS = "1"; $env:BENCH_PROVIDERS = $Provider; $env:BENCH_RUN = [DateTime]::UtcNow.ToString("yyyyMMddTHHmmssfffZ"); $env:BENCH_SAMPLES = "$Samples"
if (-not $env:PLAYWRIGHT_BROWSERS_PATH) {
    $bundledBrowsers = Join-Path $PSScriptRoot "..\..\..\perf-codex\work\pw-browsers"
    if (Test-Path -LiteralPath $bundledBrowsers) { $env:PLAYWRIGHT_BROWSERS_PATH = (Resolve-Path -LiteralPath $bundledBrowsers).Path }
}
New-Item -ItemType Directory -Force -Path work | Out-Null
node e2e/run.mjs e2e/tests/90-quality-bench.spec.ts --output "work/out-bench-$Provider" *> "work/bench-$Provider.log"
if ($LASTEXITCODE -ne 0) { throw "$Provider benchmark failed ($LASTEXITCODE); see work/bench-$Provider.log" }
Write-Host "$Provider complete; records saved. Inspect error records before interpreting quality."
