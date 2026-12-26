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

As multiples, on the same model: [against Claude in Chrome](../../store/images/speed-claude-in-chrome.png), 1.9 times as fast over all ten tasks and slower on `filter-pages`; [against the ChatGPT extension](../../store/images/speed-chatgpt-extension.png), 9.2 times as fast over the eight tasks where it did not wait for a person.

How to read the times:

- Each time is one run, so small differences mean little.
- The panel started with the page already open. Claude in Chrome and the ChatGPT extension also had to open it.
- Claude used Sonnet 5.6 in both places. Gemini in the panel reported the model `gemini-helium` with high thinking.
- ChatGPT used GPT-6.3 Astra on Ultra for its first seven tasks in both places. The extension's last three used GPT-6.2 Sol on High. The numbers in brackets are the panel on that same model.
- In the panel, the test pressed each Allow card itself. The ChatGPT extension's times for `pdf-table` and `fill-form` include waiting for a person to deny its request to control all of Chrome.
- The ChatGPT extension was started from ChatGPT's own app, and single steps often took 10 to 30 seconds or timed out. The cause was not found.
- Gemini in Chrome was run by hand, without a timer. Its last five tasks were not run that day; the timed runs are below.

Not counted, or scored again:

- The first `find-release` try in the ChatGPT extension (184 s, right). Chrome was closed, so it answered without the page.
- `filter-pages` in Claude in Chrome was first marked wrong, because the scoring rejected answers that named the books they left out. The rule was changed and the saved answer passes.
- `book-cover` first expected "no author on this page". The author is on the cover picture, so the expected answer was corrected.

Before [pull request 17](https://github.com/rpp5501/ai-side-panel/pull/17), Gemini in the panel failed `long-page` and `filter-pages`. Its program cut long messages, which lost the question, and it could not open the panel's screenshots.

### Gemini in Chrome, timed

The person ran all ten tasks again in Gemini in Chrome with a timer. The panel ran them again with Gemini Helium on Low, the level the person reports for Chrome. Every task started with its page open. Seconds:

| Task | Gemini in Chrome | Panel: Gemini on Low | Panel: Claude, from the table above |
| --- | --- | --- | --- |
| `long-page` | 10 | 12 | 2 |
| `pdf-table` | 17 | 11 | 11 |
| `two-tabs` | 11 | 16 | 4 |
| `book-cover` | 6 | 7 | 7 |
| `filter-pages` | 61 | 81 | 19 |
| `cheapest` | 42 | 21 | 12 |
| `endless-scroll` | 174 | 73 | 21 |
| `find-release` | 43 | 61 | 6 |
| `fill-form` | 62 | 37 | 21 |
| `fill-cart` | 60 | 38 | 28 |
| **Total** | **486** | **357** | **131** |
| **Right** | **8 of 10** | **10 of 10** | **10 of 10** |

The runs are in [official-2026-12-25.jsonl](../../bench/results/official-2026-12-25.jsonl).

- Over the total, the panel was [1.4 times as fast on the same model](../../store/images/speed-gemini-same-model.png), but slower on five of the ten tasks. It was [3.7 times as fast with Claude Sonnet 5.6](../../store/images/speed-gemini-in-chrome.png), where most of the gain comes from the model.
- Gemini in Chrome said the `book-cover` page names no author. Its `fill-form` answer was empty, so that task could not be checked and is not counted as right.
- In Gemini in Chrome, `filter-pages` ran at the same time as `find-release`, and `fill-form` at the same time as `fill-cart`. That may have slowed them. Without those four, the panel was still faster in total with both models.
- A script pressed each Allow card in the panel within a few seconds. That wait is in the panel's times.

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
- The installed panel in the person's own Chrome. The runs used a separate test browser.
