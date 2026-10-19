# One provider's benchmark run (resumes; saved answers are skipped). Used to run providers side by side.
#   powershell -File bench\quality\run-one.ps1 -Provider gemini [-Samples 3]
param([Parameter(Mandatory = $true)][string]$Provider, [int]$Samples = 1)
Set-Location (Join-Path $PSScriptRoot "..\..")
$env:E2E_REAL = "1"; $env:E2E_HEADLESS = "1"; $env:BENCH_PROVIDERS = $Provider; $env:BENCH_RUN = "full1"; $env:BENCH_SAMPLES = "$Samples"
$env:PLAYWRIGHT_BROWSERS_PATH = "C:\Users\you\ai-side-panel-wt\perf-codex\work\pw-browsers"
node e2e/run.mjs e2e/tests/90-quality-bench.spec.ts --output "work/out-bench-$Provider" *> "work/bench-$Provider.log"
"$Provider exit=$LASTEXITCODE"
