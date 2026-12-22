# Testing and measurements

Verified against `main` @ `e585770`

This page is the only place for counts and measured numbers. Commands to run the program itself are on [Running and troubleshooting](Running-and-troubleshooting.md).

## Test suites

| Suite | Command | What it uses |
| --- | --- | --- |
| Unit | `npm.cmd run build`, then `npm.cmd test` | A stub AI agent and fake `chrome` objects |
| Extension only | `npm.cmd run test:extension` | No build needed |
| Browser | `npm.cmd run test:e2e` | Real Chromium, the real extension and helper, stub AI agents. See the [guide](../../e2e/README.md) |
| Answer quality | See the [guide](../../bench/quality/README.md) | Real AI accounts; uses up plan limits |

Set `E2E_HEADLESS=1` to keep browser windows off the desktop ([run.mjs:1-10](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/e2e/run.mjs#L1-L10)). Screen-sharing tests are skipped then ([54-share-frames.spec.ts:63](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/e2e/tests/54-share-frames.spec.ts#L63)). Browser tests run one at a time ([playwright.config.ts:3-13](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/e2e/playwright.config.ts#L3-L13)).

There is no CI, so nothing runs these on a push.

## Results

`MEASURED` on 2026-12-22, Windows 11, Node 26.15.0, at the commit above:

| Suite | Passed | Failed | Skipped | Time |
| --- | --- | --- | --- | --- |
| Unit, helper | 281 | 0 | 0 | 108 s |
| Unit, extension | 281 | 0 | 0 | 4 s |
| Browser, headless, two halves at once | 354 | 1 | 5 | 23 min |

The browser failure was "an area of a PDF can be selected": the picture did not arrive within 10 seconds. It passed four times out of four when run alone, so it is intermittent. The cause was not found. In an earlier full unit run, "equation PDF prompt" also timed out while the computer was busy, and passed alone.

Two browser tests are switched off with `test.fixme`. Both cover knowing the current PDF page after scrolling ([31-pdf-parity.spec.ts:422](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/e2e/tests/31-pdf-parity.spec.ts#L422)) ([31-pdf-parity.spec.ts:443](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/e2e/tests/31-pdf-parity.spec.ts#L443)).

## Answer quality

The benchmark has 180 cases. Saved answers date from 2026-10-21, before the Act modes, routines, memory and site notes, and do not cover every case ([comparison-status.json:3-58](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/bench/results/comparison-status.json#L3-L58)):

| Provider | Cases answered, of 180 |
| --- | --- |
| Claude | 92 |
| OpenRouter | 92 |
| NVIDIA | 84 |
| Gemini | 72 |
| ChatGPT | 48 |
| Gemini in Chrome | 0 |

The saved results therefore cannot show how this extension compares with Gemini in Chrome.

## Speed

| Topic | Where | Date |
| --- | --- | --- |
| Gemini start-up | [gemini-startup.md](../gemini-startup.md) | 2026-10-18 |
| Rendering and message transport | [performance.md](../performance.md) | undated |
| First words on a 73 MB PDF with Claude | [Document engine notes](../../helper/src/docs/README.md) | 2026-10-18 |
| Dropping old automatic screenshots (experiment, off by default) | [image-pruning.mjs](../../bench/image-pruning.mjs) | not run for this page |
| Older reviews | [docs/validation](../validation/) | 2026-10-18 |

Browser-test timings use stub agents, so they leave out network and model time.
