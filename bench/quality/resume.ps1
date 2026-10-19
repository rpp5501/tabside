# Finish the benchmark after a restart: answers already saved are skipped, then everything is graded.
# Set BENCH_SAMPLES=3 first to ask every case 3 times (samples already saved are skipped).
#   powershell -ExecutionPolicy Bypass -File C:\Users\you\ai-side-panel-wt\bench\bench\quality\resume.ps1
param([switch]$Judge)
$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "..\..")
node bench/quality/selftest.mjs
if ($LASTEXITCODE -ne 0) { throw "Benchmark selftest failed ($LASTEXITCODE)" }
node --test bench/quality/*.test.mjs
if ($LASTEXITCODE -ne 0) { throw "Benchmark regression tests failed ($LASTEXITCODE)" }
npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw "Build failed ($LASTEXITCODE)" }
$env:E2E_REAL = "1"; $env:E2E_HEADLESS = "1"
if (-not $env:BENCH_PROVIDERS) { $env:BENCH_PROVIDERS = "gemini" }
if (-not $env:PLAYWRIGHT_BROWSERS_PATH) {
    $bundledBrowsers = Join-Path $PSScriptRoot "..\..\..\perf-codex\work\pw-browsers"
    if (Test-Path -LiteralPath $bundledBrowsers) { $env:PLAYWRIGHT_BROWSERS_PATH = (Resolve-Path -LiteralPath $bundledBrowsers).Path }
}
node e2e/run.mjs e2e/tests/90-quality-bench.spec.ts --output work/out-bench
if ($LASTEXITCODE -ne 0) { throw "Benchmark browser run failed ($LASTEXITCODE); saved records were preserved" }
if ($Judge) { node bench/quality/grade.mjs } else { node bench/quality/grade.mjs --no-judge }
if ($LASTEXITCODE -ne 0) { throw "Grading failed ($LASTEXITCODE)" }
Write-Host "Report: $(Resolve-Path bench\results\report.html)"
