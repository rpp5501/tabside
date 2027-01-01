# Optimization review — 2026-10-18

Initially reviewed integration `e99c4ca`; after a concurrent merge, reapplied the optimizations to `69cba2a` in the isolated `codex/startup-optimization` branch. These optimizations do not change provider models, permissions, or history-search behavior.

## Changes and evidence

| Workload | Previous behavior | Revised behavior |
| --- | --- | --- |
| Prune a synthetic 200-chat, 11,014,383-byte archive | 1,313.14 ms | 32.80 ms; the same 152 chats retained |
| Prune a 200-chat, 8,014,383-byte archive | 18.10 ms | 17.89 ms; all chats retained |
| Read the first chunk of a synthetic 3.2M-character page | 3,200,086 bytes transferred from the content script | 200,108 bytes; remaining text remains accessible through offsets |
| Attach the same PDF as a file and through two tabs | Three copies of document context in one prompt | One copy, including scanned-page images |

History timings are five-run Node 22.19.0 medians after one warm-up. They came from `scripts/benchmark-history.mjs`, since removed: the pruning function it measured was replaced by `pruneEntries` in `extension/chat-store.js`. The script asserted identical retained chat IDs on every run. Page-transfer measurements use a synthetic DOM and JSON transport, not a real-site timing comparison. The PDF regressions failed with three resource blocks before deduplication and passed with one afterward, for both text and scanned PDFs.

## Trade-offs

- Pruning still serializes the archive once and serializes removed entries individually. It uses temporary byte accounting; storage limits and retention policy are unchanged. There is no expected speed gain for archives below the limit.
- Page extraction still walks the DOM on every offset request. Only the prefix needed for that request crosses the content-script boundary. Savings shrink for later offsets, and this does not remove the helper's existing context budget.
- PDF deduplication uses the existing content-based document ID, preserves the first occurrence and its title, and does not combine distinct documents. Repeated aliases no longer produce duplicate document blocks.
- These changes reduce local work and redundant context. They do not establish faster live inference or parity with Gemini in Chrome.

## Validation scope

The latest combined worktree (`69cba2a` plus these changes) builds and passes all **245 unit/helper integration tests**, with test concurrency limited to two. This includes deduplication checks for text/scanned PDFs and preservation of distinct PDFs sharing a filename. One prewarm test timed out in the initial default-concurrency run on the older snapshot, passed in isolation, and passed in both combined runs; its assertion was not changed.

Browser validation on the latest worktree: **15/15 repeated startup/switch cases** (five providers, three independent contexts each) and **8/8 remaining site-compatibility cases** passed. These cover code formatting, international text, large DOMs, CSP, local files, restricted pages, navigation, and background-tab selection. An earlier run on the initial snapshot passed 23 history/page/PDF/site cases before its runner was interrupted; no assertion failure was reported. This is targeted browser validation, not a claim that the entire project's e2e suite was rerun after the concurrent merge.

Initial validation used a separate source snapshot of `e99c4ca`, excluding an unfinished DeepSeek edit. The subsequent `69cba2a` merge completed that provider work; validation now uses a coherent worktree with all five providers. The earlier five TypeScript errors are resolved by that upstream merge. Shared integration work was preserved rather than overwritten.

The earlier Gemini report measured initialization at 2.32–2.90 seconds **after preparation**, which itself took about 38 seconds. This review also measures authenticated session creation and reopening: see [the startup review](startup-review-2026-10-18.md). It does not demonstrate an unprepared first-ever launch below five seconds.
