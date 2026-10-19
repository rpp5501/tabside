# Finish the benchmark after a restart: answers already saved are skipped, then everything is graded.
# Set BENCH_SAMPLES=3 first to ask every case 3 times (samples already saved are skipped).
#   powershell -ExecutionPolicy Bypass -File C:\Users\you\ai-side-panel-wt\bench\bench\quality\resume.ps1
Set-Location (Join-Path $PSScriptRoot "..\..")
npm.cmd run build
$env:E2E_REAL = "1"; $env:E2E_HEADLESS = "1"
$env:PLAYWRIGHT_BROWSERS_PATH = "C:\Users\you\ai-side-panel-wt\perf-codex\work\pw-browsers"
node e2e/run.mjs e2e/tests/90-quality-bench.spec.ts --output work/out-bench
node bench/quality/selftest.mjs
node bench/quality/grade.mjs
Write-Host "Report: $(Resolve-Path bench\results\report.html)"
