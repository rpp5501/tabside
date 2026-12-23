# Performance and resource use

The changes reduce local rendering, startup, transport and idle overhead. They do
not establish response-time parity with Chrome or its built-in AI features.

## Implemented changes

- Streaming Markdown retains completed blocks and reparses the changing tail.
  Thinking text appends to its existing text node. Citation context and math
  readiness refresh retained blocks when needed.
- Provider settings load in one storage read. Unchanged values avoid writes;
  writes are ordered before subsequent reads. Queued prompts wait until every
  requested model or reasoning choice is confirmed by the agent.
- The background performs one native-host handshake and applies saved settings
  before forwarding session requests. Messages from obsolete native connections
  cannot affect the replacement helper.
- Native-message decoding retains input fragments and assembles each completed
  frame once, avoiding repeated copies of a growing buffer.
- ACP and browser-bridge modules load on demand. Existing warm sessions reuse
  their local identity; suspended sessions restore using their saved directory.
  Normal Windows process-tree shutdown runs asynchronously and is awaited;
  process exit retains a synchronous cleanup fallback.
- The document cache retains at most four documents and eight million text
  characters. Concurrent reads share a load; evicted documents reload from disk.
  PDF extraction waits for every worker to exit on success and failure.

## Lifecycle defaults

Starting the browser alone does not start the helper. Opening the extension's
panel connects to the registered native host and launches it on demand.

With no panels open, the helper's default grace period is **1 minute** after
tracked work finishes. Saved **1 minute**, **15 minutes**, or **Always** choices
remain honored. Active answers, authentication, startup, prewarming and session
closing prevent idle disconnection until their completion events arrive.

Adapter idling is separate from the helper's grace period. Its default is
**60 seconds**, or 600 seconds for Gemini, configurable through `idleSeconds` in the helper configuration;
`0` disables adapter idle shutdown. A longer "Keep the AI ready" choice extends it
unless `idleSeconds` is set. A live session prevents adapter shutdown if
the provider advertises neither session resume nor session load. Explicitly
closing a chat or shutting down the helper still releases its resources.

## Reproduce the checks

Run from the repository root with dependencies installed:

```powershell
npm.cmd run build
npm.cmd test
npm.cmd run benchmark:render
npm.cmd run benchmark:native
npm.cmd run benchmark:runtime
npm.cmd run benchmark:docs -- --samples 5
```

The renderer benchmark compares full reparsing with incremental rendering on
the same fixture. The native benchmark reports the current decoder by default;
to compare an independently built baseline, supply its decoder module:

```powershell
npm.cmd run benchmark:native -- path/to/baseline/dist/helper/src/nm.js
```

Browser integration setup and commands are documented in
[the E2E guide](../e2e/README.md).

## Structural measurements and limits

| Fixture | Previous strategy | Optimized strategy |
| --- | ---: | ---: |
| 14,700 characters streamed in 60-character chunks: characters parsed | 1,808,100 | 28,094 |
| Same renderer fixture: allocated DOM test doubles | 356,540 | 5,734 |
| About 4 MiB native frame in 64 KiB fragments: buffer copy volume | About 134 MiB | About 4 MiB |

These are workload-specific operation counts, not browser RAM savings. The
renderer uses DOM test doubles and does not measure browser layout or painting.
Native copy volume counts buffer concatenation, excluding JSON parsing and
operating-system transport allocations. Long individual Markdown blocks may
still require reparsing their entire changing content.

Runtime and browser tests use stub providers. Their timings exclude provider
network latency, authentication services and model inference. Benchmark timing
and memory results depend on the machine, process state, cache state and other
running workloads; collect fresh results when comparing versions. No measured
Chrome parity, universal response-time target or fixed memory footprint is
claimed here.
