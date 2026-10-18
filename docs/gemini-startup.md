# Gemini startup, 2026-10-18

Measured on Windows with the real 86,098,784-byte `agy_acp_server.exe` (Python
3.14). No prompts were sent. Requests were limited to `initialize` and
`session/new`. No adapter, login, antivirus, registry, or policy settings were
changed. The native-host installer itself was not run because it writes registry
entries; its preparation command was exercised directly.

| Measurement | Before | After |
| --- | --- | --- |
| First adapter launch → ACP initialize | 25.63–26.81 s uncached here; previously reported 46–64 s | 2.90 s, first launch from directly extracted cache |
| Cached launch → initialize | Previously reported ~6 s | 2.32–2.90 s in direct launch samples |
| Panel open → authenticated session ready | Unmeasurable with this sandbox's login access | Unmeasurable: `session/new` returns authentication required |
| Real panel page open → sign-in gate | At least uncached initialization time without preparation | 4.76 s with a separately prepared fresh cache; warm-cache samples 5.06 s and 2.62 s |
| Session creation after adapter prewarm | — | 252 ms to sign-in gate (includes cold browser-bridge import) |
| Offline preparation | First chat paid the unpacking cost | 38.14 s / 37.95 s before panel launch |

The browser measurement uses real Chrome headless, the real panel HTML/JS, a real
native helper process and native-message frames, and the real adapter. Only the
Chrome API/background-port bridge is simulated, so no native-host registration
is required. Prewarm was emitted at 39–68 ms; provider discovery followed at
87–100 ms; session creation was requested at 322–421 ms. The last-used Gemini
provider, prewarm-before-discovery ordering, and hover/focus behavior are also
covered by panel unit tests.

These are individual samples, not a guarantee or an import-speed improvement
attributable to this change. One browser sample exceeded five seconds. The
cache/extraction paths avoid unpacking on first selection **after preparation
finishes**. Installing and immediately selecting Gemini before preparation ends
can still incur a cold start. Authenticated session readiness remains unverified
because the execution sandbox denies access to the user's existing
`.gemini/antigravity-acp/settings.json`. No credentials were copied or changed.
During an uncached repeat, process-tree cleanup was denied in this managed
sandbox. Automatic approval review blocked the follow-up cleanup command
("blocked by policy"); benchmark adapter child PID 8 and its own temp directory
`%TEMP%\aisp-gemini-bench-gylgLC` were retained. The pre-existing adapter PID 26264
was not touched. Cached-launch and fresh-cache browser benchmarks cleaned up
their processes and temporary caches.

## Profile findings

- The archive has 7,341 extracted files, 334,646,354 bytes (319 MiB), including
  5,106 `.py` files. The cookie precedes a signed-executable trailer; extraction
  searches backward rather than assuming the cookie is exactly at EOF.
- Python module bytecode is already in the embedded PYZ archive; all 155 entries
  in `base_library.zip` are `.pyc`. There is no cached `python.exe`, only
  `python314.dll`, so a direct interpreter launch is unavailable without adding
  another runtime and recreating the frozen application bootstrap.
- First stderr was at 2.78 s on the first extracted-cache launch, versus
  initialization at 2.90 s. A repeat with `PYTHONPROFILEIMPORTTIME=1` and
  `PYTHONUNBUFFERED=1` logged no import-time lines: first stderr 2.49 s,
  initialization 2.62 s. PyInstaller ignores interpreter environment options in
  its isolated interpreter ([official documentation](https://pyinstaller.org/en/stable/advanced-topics.html#environment-variables-used-by-frozen-applications)).
- Launching with the cached home as working directory measured 2.32 s, within
  the observed warm-run variation. The helper keeps its existing working
  directory and stdio behavior. No repeatable benefit justifies changing them.
- Stderr timing bounds most residual time before the server's first startup
  log, but does not separate per-module imports, DLL loading, OS file caching,
  or antivirus work. No claim about which specific heavy import dominates is
  supported. Vendor code and cached Python files were not patched.

The parser follows the upstream [CArchive reader](https://github.com/pyinstaller/pyinstaller/blob/develop/PyInstaller/archive/readers.py)
and [bootloader extraction types](https://github.com/pyinstaller/pyinstaller/blob/develop/bootloader/src/pyi_launch.c).
It leaves Python bootstrap scripts and PYZ in the original exe, extracts only
binary/data/zip entries, and rejects unsupported entries, invalid bounds, unsafe
Windows paths, size mismatches and malformed compression. Synthetic-fixture
tests exercise extraction, atomic readiness, cancellation, retry, opt-out,
worker pause/disconnect and a live preparation lock. Foreground cancellation
during bootloader unpacking no longer publishes a partial harvested cache.

## Reproduce

```powershell
npm.cmd run build
node dist/helper/src/index.js --prepare-gemini
node scripts/benchmark-gemini.mjs normal
node scripts/benchmark-gemini.mjs cached
node scripts/benchmark-gemini.mjs profile
node scripts/benchmark-gemini.mjs cached --cwd-home
node scripts/benchmark-gemini.mjs panel-warm
node scripts/benchmark-gemini-panel.mjs
node scripts/benchmark-gemini-panel.mjs --fresh
npm.cmd test
```

`--fresh` prepares a separate cache under its own temporary LOCALAPPDATA before
timing the first panel launch, then cleans it up. The browser benchmark requires
an installed Chrome; it does not install a browser or dependencies. The normal
launch benchmark uses its own TEMP and never touches another application's MEI
directories. Preparation respects `pyiCache: false` in the regular config.
