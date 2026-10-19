# Resume saved chats while rebuilding their transcript

This change on `codex/startup-optimization`, based on `7adccb2`, moves the existing session acquisition request ahead of synchronous history rendering in `openChat()`. It does not create an additional session, add a cache, or extend process idle times. A synchronous port failure goes through the existing read-only error handling, while the saved conversation remains visible.

## Matched browser measurements

Three disposable Chromium profiles per variant, the actual extension/native helper and a stub provider. Each saved transcript contains 36 messages and 2,160 Markdown bullet points. The provider session already exists and is resumed. These measurements exclude live model inference and do not establish faster fresh Gemini startup.

| Median, milliseconds | Before | After |
| --- | ---: | ---: |
| Click to helper receiving resume request | 268 | 7 |
| Click to transcript rendered | 268 | 278 |
| Click to usable chat | 379 | 315 |
| Transcript rendering after helper received the request | 0 | 270 |

The usable-chat median improved about 17% in this workload. Rendering's median increased 10 ms; the three-sample ranges were 241-548 ms before and 262-293 ms after, so this small experiment cannot establish that every individual timing improves. The robust result is earlier dispatch of the same request, enabling overlap with backend session setup. Empty chats and provider startup itself are unaffected. Raw samples are in [history-overlap-measurements.json](history-overlap-measurements.json).

The fresh real Gemini check (three cold process launches, nine warm new sessions, existing prepared cache and sign-in) measured 7.22 seconds cold and 2.87 seconds warm. This change does not target those adapter/session costs. A separate isolated-environment run without the installed Gemini configuration was excluded from that comparison.

## Content and settings preservation

The production change is confined to request ordering and synchronous error handling in `extension/panel.js`. Context budgets, extraction, document selection, model/reasoning choices, permission policy, helper lifetimes and provider commands are unchanged.

Tests require exactly one acquisition, the original provider/remote ID, close-before-acquire ordering, all saved user/assistant messages, image attachment labels, code and Unicode, PDF citation links, and an unchanged saved-chat object. A queued follow-up waits for confirmation of both saved model and reasoning settings. A disconnected port must still leave the full saved transcript readable, with continuation disabled. Active-tab discovery starts before acquisition, preserving the previous ordering even when the backend resumes faster than the transcript renders.

The browser scenario checks all 36 messages, final evidence markers and PDF links, the original remote session, active-tab context, and the saved model/reasoning actually used by the stub reply. It verifies that the saved transcript is intact after continuation.

These tests provide evidence for preserving inputs and functionality. They are not a guarantee of identical generated answers, which can vary even for identical inputs, or of faster startup on every computer.

The initial matched timing experiment preceded the final disconnect and active-tab ordering guards. The final browser regression run passed all 15 history/settings/restore cases, including three further long-transcript cases that verified the actual saved model/reasoning in the stub answer. Those further timing samples ran concurrently with helper tests and are used for functional validation, not a second controlled speed comparison. The final panel suite passes 20/20 cases, including both guards.

## Reproduction

The final source builds successfully and passes all **250/250 unit/helper integration tests** with test concurrency two. The targeted Chromium run passes **15/15 cases** for settings, history and restore, including the three long-transcript scenarios. The final panel-only run passes **20/20**. Regression assertions for early request dispatch, disconnected-port readability and active-tab lookup ordering were each observed failing before their corresponding corrections and passing afterward.

Build with `npm.cmd run build`. Run `node --test --test-concurrency=2 "dist/helper/test/**/*.test.js" "extension/test/*.test.js"` for unit/helper regressions. The browser regression is `node e2e/run.mjs 41-history-overlap.spec.ts`; use the browser path and headless settings documented in `e2e/README.md`.
