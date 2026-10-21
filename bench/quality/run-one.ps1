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
$tag = if ($env:BENCH_VARIANT) { "$Provider@$env:BENCH_VARIANT" } else { $Provider } # A/B arms (ab.ps1) keep their own logs
# ab.ps1 refuses to grade while this lock names a live process: the GPT juror shares codex's ChatGPT quota.
$codexLock = Join-Path ([IO.Path]::GetTempPath()) "ai-side-panel-codex-arm.lock"
if ($Provider -eq "codex") { Set-Content -LiteralPath $codexLock -Value $PID }
# Windows PowerShell turns any stderr line (e.g. a Node warning) into a terminating error under "Stop"; the exit code decides.
try { $ErrorActionPreference = "Continue"; node e2e/run.mjs e2e/tests/90-quality-bench.spec.ts --output "work/out-bench-$tag" *> "work/bench-$tag.log" }
finally { if ($Provider -eq "codex") { Remove-Item -LiteralPath $codexLock -ErrorAction SilentlyContinue } }
if ($LASTEXITCODE -ne 0) { throw "$tag benchmark failed ($LASTEXITCODE); see work/bench-$tag.log" }
Write-Host "$tag complete; records saved. Inspect error records before interpreting quality."
