# Testing and measurements

Verified against `claude/project-thread-201znr` @ `f075060`

This page is the only place for counts and measured numbers. Commands to run the program itself are on [Running and troubleshooting](Running-and-troubleshooting.md).

## Test suites

| Suite | Command | What it uses |
| --- | --- | --- |
| Unit | `npm.cmd run build`, then `npm.cmd test` | A stub AI agent and fake `chrome` objects |
| Extension only | `npm.cmd run test:extension` | No build needed |
| Browser | `npm.cmd run test:e2e` | Real Chromium, the real extension and helper, stub AI agents. See the [guide](../../e2e/README.md) |
| Answer quality | See the [guide](../../bench/quality/README.md) | Real AI accounts; uses up plan limits |
| Real accounts | `E2E_REAL=1` with `REAL_PROVIDERS=claude`, `codex` or `gemini`, then `node e2e/run.mjs 91-real-ai` or `92-official` | The AI accounts signed in on this computer; uses up plan limits |

Set `E2E_HEADLESS=1` to keep browser windows off the desktop ([run.mjs:1-10](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/e2e/run.mjs#L1-L10)). Screen-sharing tests are skipped then ([54-share-frames.spec.ts:63](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/e2e/tests/54-share-frames.spec.ts#L63)). Browser tests run one at a time ([playwright.config.ts:3-13](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/e2e/playwright.config.ts#L3-L13)).

GitHub runs the build and the unit suite on Windows, on Intel and on ARM, with Node 22, on every push and pull request, and then sets up the packaged helper as a store user would ([test.yml:4-27](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/.github/workflows/test.yml#L4-L27)). The browser suite is run by hand, because it takes more than 20 minutes.

## Results

`MEASURED` on 2026-12-23. The commits are those of pull request 7:

| Suite | Where | Commit | Passed | Failed | Skipped | Time |
| --- | --- | --- | --- | --- | --- | --- |
| Unit | [GitHub](https://github.com/rpp5501/ai-side-panel/actions/runs/51450984016), Windows, Node 22.24.0 | `f075060` | 679 | 0 | 0 | 147 s |
| Unit | Linux, Node 22.24.0 | `f075060` | 676 | 0 | 3 (Windows only) | 90 s |
| Browser | Linux | before the last fix in `d06de9e` | 361 | 1 | 5 | not recorded |

The browser numbers come from the description of [pull request 7](https://github.com/rpp5501/ai-side-panel/pull/7). The failure was selecting an area of a picture: a drag could select the labels, and the next drag then froze the box. The same pull request fixes it. The three spec files that select an area then passed twice; the whole suite was not run again. An earlier run on Windows (2026-12-22, `e585770`, 354 passed) failed once in "an area of a PDF can be selected", probably for the same reason. The browser suite has not been run on Windows since.

Two browser tests are switched off with `test.fixme`. Both cover knowing the current PDF page after scrolling ([31-pdf-parity.spec.ts:422](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/e2e/tests/31-pdf-parity.spec.ts#L422)) ([31-pdf-parity.spec.ts:443](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/e2e/tests/31-pdf-parity.spec.ts#L443)).

## Answer quality

The benchmark has 210 cases. It had 180 when the table below was saved. Saved answers date from 2026-10-21, before the Act modes, routines, memory and site notes, and do not cover every case ([comparison-status.json:3-58](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/bench/results/comparison-status.json#L3-L58)):

| Provider | Cases answered, of 180 |
| --- | --- |
| Claude | 92 |
| OpenRouter | 92 |
| NVIDIA | 84 |
| Gemini | 72 |
| ChatGPT | 48 |
| Gemini in Chrome | 0 |

These saved results cannot show how this extension compares with Gemini in Chrome. The ten tasks below compare the answers. Speed is compared on four of them only, in the [dated report](../validation/real-accounts-2026-12-24.md).

## Real accounts and official assistants

`MEASURED` on 2026-12-24 and 2026-12-25 on one Windows PC. The full tables, conditions and gaps are in the [dated report](../validation/real-accounts-2026-12-24.md).

| Test | Result |
| --- | --- |
| Ten tasks in the panel | Claude, ChatGPT and Gemini: 10 of 10 each |
| The same tasks in official assistants | Claude in Chrome 10 of 10, ChatGPT extension 10 of 10, Gemini in Chrome 8 of 10 (one wrong, one with no answer to check) |
| Every panel feature | Claude 21 of 21, Gemini 22 of 22, ChatGPT 22 of 22 |
| Limits, with a stand-in AI | 13 of 13 |

## Speed

| Topic | Where | Date |
| --- | --- | --- |
| Gemini start-up | [gemini-startup.md](../gemini-startup.md) | 2026-10-18 |
| Rendering and message transport | [performance.md](../performance.md) | undated |
| First words on a 73 MB PDF with Claude | [Document engine notes](../../helper/src/docs/README.md) | 2026-10-18 |
| Dropping old automatic screenshots (experiment, off by default) | [image-pruning.mjs](../../bench/image-pruning.mjs) | not run for this page |
| Older reviews | [docs/validation](../validation/) | 2026-10-18 |

Browser-test timings use stub agents, so they leave out network and model time.

`MEASURED` on 2026-12-24 on Linux (4 cores, Node 22, Chromium) with made-up inputs, before and after the speed changes on top of `2ef4b12`. All are medians except the click, which was timed once:

| Work | Before | After |
| --- | --- | --- |
| Answer after an allowed click (browser test) | 1,356 ms | 48 ms |
| Read a page with a table padded by spaces | 338 ms | 10 ms |
| Read a page with 20,000 empty elements | 394 ms | 29 ms |
| Read a plain article | 45 ms | 30 ms |
| List elements by name, 5,000 links | 506 ms | 25 ms |
| Fingerprint a 1.5 MB screenshot | 121 ms | 6 ms |
| Put together a 1,200-page PDF without bookmarks | 628 ms | 166 ms |
| The same with bookmarks | 309 ms | 269 ms |

The PDF rows leave out reading the text from the file, which takes longer. The scripts are not kept in the repository.
