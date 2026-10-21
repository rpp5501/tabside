# Prompt CI: a paired A/B of helper configs (e.g. the assistant prompt) on the same cases, then one paired grade.
#   .\bench\quality\ab.ps1 -Providers claude,gemini -Arms 'off={"assistantPrompt":"off"}','append={"assistantPrompt":"append"}' -Cases work\ab-cases.txt -Samples 3
# The first arm is the base. Answers go to work\ab\<Name>\extension-<provider>@<arm>.jsonl; run again with the same -Name to resume.
# -Cases: a file of case ids (spaces, commas or lines; # comments); default all cases. Call it in-process as above:
# powershell -File strips the quotes inside the JSON.
param(
    [Parameter(Mandatory = $true)][ValidateSet("gemini", "claude", "codex", "nvidia", "openrouter")][string[]]$Providers,
    [Parameter(Mandatory = $true)][string[]]$Arms,
    [string]$Cases,
    [ValidateRange(1, 100)][int]$Samples = 1,
    [ValidatePattern('^[\w.-]+$')][string]$Name = "ab-" + [DateTime]::UtcNow.ToString("yyyyMMddTHHmmssZ"),
    [string]$Seed = $Name
)
$ErrorActionPreference = "Stop"
$armSpecs = foreach ($a in $Arms) {
    $i = $a.IndexOf("=")
    $n = if ($i -gt 0) { $a.Substring(0, $i) } else { "" }
    if ($n -notmatch '^[\w-]+$') { throw "Arm '$a' must be name=configJSON, the name of letters, digits, _ and -" }
    $json = $a.Substring($i + 1).Trim()
    if (-not $json.StartsWith("{")) { throw "Arm '$n': the config must be a JSON object" }
    try { $null = $json | ConvertFrom-Json } catch { throw "Arm '$n': the config is not valid JSON: $json" }
    [pscustomobject]@{ Name = $n; Config = $json }
}
if (@($armSpecs).Count -lt 2 -or @($armSpecs.Name | Sort-Object -Unique).Count -ne @($armSpecs).Count) { throw "Give at least two arms with distinct names; the first is the base" }
$ids = if ($Cases) { @((Get-Content -LiteralPath $Cases) -replace '#.*$', '' -split '[\s,]+' | Where-Object { $_ }) -join "," } else { "" }
if ($Cases -and -not $ids) { throw "No case ids in $Cases" }

$root = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$dir = Join-Path $root "work\ab\$Name"
$codexLock = Join-Path ([IO.Path]::GetTempPath()) "ai-side-panel-codex-arm.lock" # written by run-one.ps1 during a codex run
# Run in-process, so leave the caller's session as it was: a leftover BENCH_CONFIG would put later runs in an arm.
$vars = "BENCH_RESULTS_DIR", "BENCH_VARIANT", "BENCH_CONFIG", "BENCH_SEED", "BENCH_CASES", "BENCH_PROVIDERS", "BENCH_RUN", "BENCH_SAMPLES", "E2E_REAL", "E2E_HEADLESS", "GRADE_PAIR", "JUDGE_MODE"
$saved = @{}; foreach ($v in $vars) { $saved[$v] = [Environment]::GetEnvironmentVariable($v) }
Push-Location $root
try {
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    $env:BENCH_RESULTS_DIR = $dir; $env:BENCH_SEED = $Seed; $env:BENCH_CASES = $ids # same cases, same trial order in every arm
    $failures = @()
    foreach ($p in $Providers) {
        foreach ($a in $armSpecs) { # one provider's arms back to back, so time-of-day and model drift hit them alike
            Write-Host "== $p@$($a.Name): $($a.Config)"
            $env:BENCH_VARIANT = $a.Name; $env:BENCH_CONFIG = $a.Config
            try { & (Join-Path $PSScriptRoot "run-one.ps1") -Provider $p -Samples $Samples } # selftest, build, run
            catch { $failures += "$p@$($a.Name): $($_.Exception.Message)"; Write-Warning $failures[-1] }
        }
    }
    $env:GRADE_PAIR = ($armSpecs.Name -join ","); if (-not $saved["JUDGE_MODE"]) { $env:JUDGE_MODE = "jury" } # the jury never grades its own family
    $grade = "`$env:BENCH_RESULTS_DIR='$dir'; `$env:GRADE_PAIR='$env:GRADE_PAIR'; `$env:JUDGE_MODE='$env:JUDGE_MODE'; node bench/quality/grade.mjs"
    $holder = if (Test-Path -LiteralPath $codexLock) { Get-Process -Id ([int](Get-Content -LiteralPath $codexLock -Raw)) -ErrorAction SilentlyContinue }
    if ($holder -and $holder.Id -ne $PID) { throw "A codex run (pid $($holder.Id)) is using the ChatGPT quota the GPT juror needs; not grading. When it ends: $grade" }
    node bench/quality/grade.mjs
    if ($LASTEXITCODE -ne 0) { throw "Grading failed ($LASTEXITCODE). Again with: $grade" }
    if ($failures) { Write-Warning "Some arms had failed trials (counted under Errors). Fill them in with the same command and -Name $Name." }
    Write-Host "Report: $(Join-Path $dir 'report.html')"
} finally {
    Pop-Location
    foreach ($v in $vars) { [Environment]::SetEnvironmentVariable($v, $saved[$v]) }
}
