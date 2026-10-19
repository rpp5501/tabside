# Sidebar opening and provider-switch startup

Measured on Windows with the installed providers and existing sign-ins, using integration `2be6796` plus the pending optimizations on `codex/startup-optimization`. All five providers created sessions and completed a synthetic history-seeding prompt. PC access was disabled for the benchmark, no browser/document content was supplied, and default session options were used.

## Real provider results

| Provider | Cold open through native protocol | Cold provider activation, helper already connected | New session with adapter warm | Resume after session closed |
| --- | ---: | ---: | ---: | ---: |
| Claude | 2.68 s | 2.33 s | 1.58 s | 1.64 s |
| ChatGPT / Codex | 1.84 s | 1.35 s | 0.139 s | 0.227 s |
| Gemini | **7.16 s** | **6.89 s** | **2.73 s** | **3.15 s** |
| NVIDIA NIM | 0.831 s | 0.535 s | 0.0034 s | 0.0026 s |
| DeepSeek / OpenRouter | 0.851 s | 0.534 s | 0.0033 s | 0.0035 s |

Medians: three fresh helper/adapter launches per provider; nine warm new-session operations per provider; three actual close/resume operations per provider. Closing and resuming used one synthetic seed prompt per provider so history really existed. Seed inference was excluded from timing. No inference was requested in the cold/warm activation run.

**The extension's Gemini session startup is the slowest measured provider path.** Median adapter readiness was 2.75 seconds; post-adapter session work took about another 4.00 seconds (component medians need not sum to the median total). Warming the adapter therefore removes only part of the delay. Claude also pays about 1.6 seconds to create/resume a session even with its adapter running.

Helper startup and provider discovery each took roughly 0.1–0.2 seconds. The seconds-long provider-session work dominates those costs. The sidebar's `pagehide` removes its helper session; sub-millisecond reattachment to an unclosed helper session is **not** a valid estimate of reopening the sidebar. Vendor-side close is conditional on ACP capability support and errors are suppressed, so these results do not prove the vendor destroyed its remote session/process.

## Measurement boundaries

- Native timings include actual installed adapters and session setup, but exclude browser rendering, extension/background forwarding, animation, and restoring saved model settings. Cold provider activation isolates the main backend part of a cold switch; it is not an actual browser button-click measurement.
- Cold means new processes with existing disk caches, including the prepared Gemini extraction. No caches were deleted. This is not an unprepared first-ever launch or a machine reboot test.
- NIM and OpenRouter create local sessions quickly and contact their models when a prompt is sent. Their startup results say nothing about answer latency or answer quality.
- Live inference, Chrome's built-in Gemini, and page-context accuracy are separate measurements.
- The earlier measurement snapshot excluded an unfinished provider edit. The latest merge completed it; the results above include the configured DeepSeek/OpenRouter provider.

## Local UI benchmark with fake providers

All **15/15** browser cases passed: five provider rotations with three independent samples each. Each case covers cold open, reopen after helper session removal, cold provider switch, warm return, and warm switch. Seed prompts are outside the timed windows.

| Stub provider | Cold open, initialization to usable | Reopen | Cold switch | Warm switch |
| --- | ---: | ---: | ---: | ---: |
| Claude | 897 ms | 179 ms | 340 ms | 48 ms |
| ChatGPT / Codex | 780 ms | 109 ms | 317 ms | 45 ms |
| Gemini | 1,272 ms | 227 ms | 342 ms | 39 ms |
| NVIDIA NIM | 976 ms | 216 ms | 475 ms | 51 ms |
| DeepSeek / OpenRouter | 866 ms | 191 ms | 496 ms | 38 ms |

These include the panel, background/native bridge, helper, and fake adapter; they exclude actual vendor startup and toolbar animation. Do not add these medians to the native medians: their helper/adapter work overlaps. Provider differences in this table are local/harness variation, not measurements of real vendor performance. [Recorded samples and medians](startup-ui-2026-10-18.json).

The user supplied earlier single-sample fake-provider results from `6a6b2c8`: 823 ms cold open, 67 ms warm reopen, and 328–335 ms cold switch **through the answer**. That is useful historical context but not a matched before/after experiment: the revision, sample count, lifecycle behavior, and some endpoints differ. No startup speedup or regression is attributed to the new context/history optimizations from that comparison.

## Reproduction and raw results

Build a coherent checkout first, then run these alone (no competing browser tests):

```powershell
npm.cmd run build
node scripts/benchmark-startup.mjs --runs=3 --output=work/startup-native.json
node scripts/benchmark-startup.mjs --runs=3 --closed-resume --output=work/startup-closed-resume.json
```

The second command mode sends one synthetic `STARTUP_READY` prompt per provider, without browser or document data. It preserves login/cache state and shuts down the helpers it launches.

Raw native results: [cold/warm activation](startup-native-2026-10-18.json), [resume after helper session removal](startup-closed-resume-2026-10-18.json). The repeated Chromium test (`e2e/tests/40-startup-breakdown.spec.ts`) measures local panel/bridge overhead with stub providers, keeping it separate from real provider startup. The combined worktree also passed all 245 unit/helper integration tests and eight additional targeted site-compatibility browser cases.
