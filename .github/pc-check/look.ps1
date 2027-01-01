# Where is every copy, and what does the helper pick with the PATH Chrome already had, and with a new one?
$old = $env:Path
Remove-Item "$env:LOCALAPPDATA\ai-side-panel\cli-choice.json" -ErrorAction Ignore
node .github/pc-check/found.mjs "SAME CHROME: $args"
$env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User") + ";$(Split-Path (Get-Command node).Source)"
Remove-Item "$env:LOCALAPPDATA\ai-side-panel\cli-choice.json" -ErrorAction Ignore
node .github/pc-check/found.mjs "CHROME RESTARTED: $args"
"== FILES"
foreach ($n in "claude", "codex", "agy") { where.exe "$n" 2>$null; }
foreach ($r in $env:USERPROFILE, $env:ProgramData, "C:\Program Files", "C:\nvm4w", "D:\apps", "C:\apps") { if (Test-Path $r) { cmd /d /c "dir /s /b `"$r\claude.exe`" `"$r\codex.exe`" `"$r\agy.exe`" `"$r\claude.cmd`" `"$r\codex.cmd`" `"$r\claude-code-win32-*`" 2>nul" | Sort-Object -Unique } }
foreach ($c in (Get-Command claude.cmd, codex.cmd -ErrorAction Ignore)) { "== $($c.Source)"; Get-Content $c.Source }
exit 0
