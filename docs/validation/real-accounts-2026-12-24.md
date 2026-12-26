# Real accounts, official assistants and limits: 2026-12-24

Three tests of the panel: the same ten tasks as the official browser assistants, the full feature check with signed-in accounts, and the limits test. All real-account runs were on one Windows 11 PC (Intel Core Ultra 7 258V). Answers and account details are not kept here.

## Compared with the official assistants

Ten tasks on public websites, with right answers read from each site beforehand ([tasks.mjs](../../bench/official/tasks.mjs)). Seconds per task; every finished task was right:

| Task | Panel: Claude | Panel: ChatGPT | Panel: Gemini | Claude in Chrome | ChatGPT extension | Gemini in Chrome |
| --- | --- | --- | --- | --- | --- | --- |
| `long-page` | 2 | 5 | 32 | 11 | 204 | right |
| `pdf-table` | 11 | 11 | 13 | 16 | 315 | right |
| `two-tabs` | 4 | 10 | 12 | 15 | 100 | right |
| `book-cover` | 7 | 9 | 11 | 14 | 189 | right |
| `filter-pages` | 19 | 42 | 93 | 14 | 192 | right |
| `cheapest` | 12 | 23 | 32 | 36 | 191 | not run |
| `endless-scroll` | 21 | 40 | 74 | 29 | 244 | not run |
| `find-release` | 6 | 26 (13) | 29 | 26 | 187 | not run |
| `fill-form` | 21 | 39 (50) | 61 | 27 | 480 | not run |
| `fill-cart` | 28 | 46 (47) | 57 | 62 | 429 | not run |
| **Right** | **10 of 10** | **10 of 10** | **10 of 10** | **10 of 10** | **10 of 10** | **5 of 5** |

The runs are in [official-2026-12-24.jsonl](../../bench/results/official-2026-12-24.jsonl).

How to read the times:

- Each time is one run, so small differences mean little.
- The panel started with the page already open. Claude in Chrome and the ChatGPT extension also had to open it.
- Claude used Sonnet 5.6 in both places. Gemini in the panel reported the model `gemini-helium` with high thinking.
- ChatGPT used GPT-6.3 Astra on Ultra for its first seven tasks in both places. The extension's last three used GPT-6.2 Sol on High. The numbers in brackets are the panel on that same model.
- In the panel, the test pressed each Allow card itself. The ChatGPT extension's times for `pdf-table` and `fill-form` include waiting for a person to deny its request to control all of Chrome.
- The ChatGPT extension was started from ChatGPT's own app, and single steps often took 10 to 30 seconds or timed out. The cause was not found.
- Gemini in Chrome was run by hand, without a timer. Its last five tasks were not run.

Not counted, or scored again:

- The first `find-release` try in the ChatGPT extension (184 s, right). Chrome was closed, so it answered without the page.
- `filter-pages` in Claude in Chrome was first marked wrong, because the scoring rejected answers that named the books they left out. The rule was changed and the saved answer passes.
- `book-cover` first expected "no author on this page". The author is on the cover picture, so the expected answer was corrected.

Before [pull request 17](https://github.com/rpp5501/ai-side-panel/pull/17), Gemini in the panel failed `long-page` and `filter-pages`. Its program cut long messages, which lost the question, and it could not open the panel's screenshots.

### Read-only answers with Gemini on Low, 2026-12-26

The four reading tasks with the real helper and the same account, Gemini Helium on Low, timed by [read-only.mjs](../../bench/official/read-only.mjs) on the same PC. Middle of 3 runs before and 5 after, in seconds; every answer was right:

| Task | Before | After | Range after | What changed |
| --- | --- | --- | --- | --- |
| `long-page` | 13.4 | 3.7 | 3.1 to 4.7 | The passages the question is about go with the page, so Gemini no longer searches for them |
| `pdf-table` | 8.4 | 8.0 | 4.4 to 10.1 | Gemini is ready before the question |
| `two-tabs` | 22.0 | 11.0 | 9.9 to 23.8 | No request for exact quotes in every cell |
| `book-cover` | 6.1 | 3.8 | 2.9 to 6.0 | Gemini is ready before the question |
| **Together** | **50.0** | **26.5** | | |

- "After" waits 3 s between opening the chat and asking, as a person who types does; "before" asked at once. Asked at once, the first question still waits about 2.3 s for Gemini, and in one of 8 such runs it waited 15 s. The cause of that one is unknown.
- What is left is Gemini's own thinking, which varies from run to run.
- The times leave out the panel's own drawing.

## Every feature, with signed-in accounts

[91-real-ai.spec.ts](../../e2e/tests/91-real-ai.spec.ts) covers page questions, History, stopping and editing, comparing tabs, attachments, PDFs, memory, watching, schedules, screenshots, Guide mode, dry run and Act mode.

| AI | First run | Last run | Code in the last run |
| --- | --- | --- | --- |
| Claude | 17 of 21 | 21 of 21 | Pull request 17 plus the page search change, before pull request 18 |
| Gemini | 20 of 21 | 22 of 22 | `0a3e26e`, the code merged as `99afb5b` |
| ChatGPT | 22 of 22 | not repeated | `99afb5b` |

- The first runs were on `930f01c`. What failed there is fixed in [pull request 16](https://github.com/rpp5501/ai-side-panel/pull/16).
- ChatGPT used GPT-6.2 Sol on High. Most answers took 2 to 8 seconds, a very long page 13, and Act mode tasks 12 to 23.
- Claude and ChatGPT each took over a chat started by the other.
- With PC access off, no AI could read a test file. Before [pull request 18](https://github.com/rpp5501/ai-side-panel/pull/18), Gemini could read its own `.gemini` folder.

## At its limits

[62-limits.spec.ts](../../e2e/tests/62-limits.spec.ts) uses a stand-in AI, so it times the panel and not a real AI. Longest freeze on the same PC, before (`930f01c`) and after (`68d529b`):

| Case | Before | After |
| --- | --- | --- |
| Opening a chat of 400 questions | 4.5 s | 1.2 s |
| A task of 500 steps | 0.44 s | 0.05 s |
| A 300 KB table in one answer | 1.0 s | 0.5 s |
| Opening History with 1,000 chats | 0.44 s | 0.43 s |
| The helper stops during an answer | the chat was dead | it restarts and the chat goes on |

After the fixes, all 13 limits tests and all 9 attachment tests passed on that PC. On a Linux cloud machine, a task of 5,000 steps froze the panel for 1.2 s, a chat of 2,000 questions for 2.2 s, and twenty panels answering at once all finished.

## Automated suites

On the code merged as `99afb5b`: 689 unit tests passed, 0 failed, 3 skipped (Windows only). The browser suite passed 385, with 0 failed and the real-account tests skipped.

## Not tested

- DeepSeek, because the OpenRouter key had expired.
- Step 5, because NVIDIA's service did not answer.
- What the panel shows when ChatGPT reaches its usage limit.
- Gemini in Chrome on the last five tasks.
- The installed panel in the person's own Chrome. The runs used a separate test browser.
