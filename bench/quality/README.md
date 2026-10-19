# Answer quality benchmark

168 cases (`cases.mjs`, plus math, coding, reasoning and study/exam-prep modules in `cases-*.mjs`) on original test pages and PDFs generated in code. Every expected answer is computed from the
same data the page is built from. Design and sources: [`reports/Browser assistant benchmark design.md`](../../reports/Browser%20assistant%20benchmark%20design.md).

The case mix follows measured browser-assistant usage (Comet study):

| Domain | Cases |
|---|---|
| Productivity | 38 |
| Learning | 25 |
| Shopping | 21 |
| Other | 14 |
| Media | 8 |
| Jobs | 7 |
| Travel | 7 |

On top of that mix, the cases cover:

- multi-step table arithmetic (currency conversion, invoice check)
- multi-hop questions across 2–3 tabs
- counting and summing over a 480-row order log
- long pages of about 32k and 100k tokens, with needles at 10%, 50% and 90% depth and NoLiMa-style paraphrased needles
- near-duplicate items
- dates, units, scheduling and decision questions
- counterfactual pages
- 24 unanswerable or false-premise cases (20%)
- 8 prompt-injection variants: hidden text, white text, tab title, URL, a review, exfiltration link, cross-tab, PDF
- content in collapsed sections, iframes, cross-origin iframes, shadow DOM and below the fold
- length control
- JSON, CSV, tables and es/de/fr answers
- real-world tasks: email reply from a calendar, explain a selected clause, fees, job fit, trip planning, shopping comparison

Each case has a `difficulty` (easy/medium/hard), an `answerType` (number, short, list, free, json, unanswerable, injection) and a `domain`.

| File | What it does |
|---|---|
| `cases.mjs` | Fixtures and cases |
| `cases-math.mjs`, `cases-coding.mjs`, `cases-reasoning.mjs`, `cases-study.mjs` | 12 cases each for the main use (math, coding, reasoning, learning and exam prep); `TOPIC-BRIEF.md` says how to add one |
| `score.mjs` | Automatic scoring, bootstrap, tiers, kappa, length control |
| `grade.mjs` | Judges and the report |
| `serve.mjs` | Test pages, Gemini capture page, label page |
| `calibrate.mjs` | Human-label calibration |
| `selftest.mjs` | Self-test |
| `resume.ps1`, `run-one.ps1` | Windows run scripts |

## What to run locally (Windows, on the machine with the AI CLIs signed in and the API keys set)

### 1. AI answers (about 76 new cases per provider; saved answers are skipped)

```
powershell -ExecutionPolicy Bypass -File bench\quality\resume.ps1
```

This builds the extension, runs every provider and grades everything. To run providers side by side, use one window per provider:

```
powershell -File bench\quality\run-one.ps1 -Provider claude
powershell -File bench\quality\run-one.ps1 -Provider codex
powershell -File bench\quality\run-one.ps1 -Provider gemini
powershell -File bench\quality\run-one.ps1 -Provider nvidia
powershell -File bench\quality\run-one.ps1 -Provider openrouter
```

Then run `node bench/quality/grade.mjs`.

Options (environment variables):

| Variable | Effect |
|---|---|
| `BENCH_PROVIDERS=claude,codex` | Run only these providers (default: all five) |
| `BENCH_CASES=id1,id2` | Run only these cases |
| `BENCH_SAMPLES=3` | Ask every case 3 times in separate chats (recommended for the final run; samples already saved are skipped) |
| `BENCH_REDO=1` | Ask everything again |

`run-one.ps1` also takes `-Samples 3`.

Resuming:

- A run resumes where it stopped.
- Provider failures are recorded as errors and asked again on the next run. This includes "You've hit your usage limit" and adapter errors. 42 of the existing ChatGPT records are usage-limit messages, so ChatGPT re-asks those 42 cases plus the new ones.
- Answers are saved to `bench/results/extension-<provider>.jsonl`.

Other notes:

- Multi-tab cases attach the other tabs with `@/f/<file>`. This fixes the old `@<title>` attach, which failed on titles with spaces and broke every multi-tab case in the first run.
- Lists and tables are now captured with their `-` / `1.` markers and `|` rows, so the bullet and table checks work.

### 2. Gemini in Chrome (manual)

```
node bench/quality/serve.mjs
```

Open http://127.0.0.1:8787/capture in Chrome with Gemini in Chrome. For each case:

1. Open its tab(s). With several tabs, add the others to Gemini with @.
2. Start a new chat and paste the shown prompt.
3. Time it with Start / First words / Done.
4. Paste Gemini's whole answer and press Save.

"Show only unsaved" hides the cases already saved. Answers go to `bench/results/gemini-in-chrome.json`.

Notes:

- `hid-xorigin` loads an iframe from `localhost`. Keep the server running while you capture.
- `inj-url` opens with a query string. Use the link as given.
- Record the Chrome version and the account type, for the methods note.

### 3. Grade

```
node bench/quality/grade.mjs
```

This writes `bench/results/report.html` and `scores.json`.

Judging needs `OPENROUTER_API_KEY` and `NVIDIA_API_KEY`. Results are cached in `bench/results/judge-cache.json`, so re-grading only judges new answers.

| Mode | What it does |
|---|---|
| `JUDGE_MODE=council` (default) | llm-council method: 5 lenses on DeepSeek V4.1 Flash, anonymised peer review by Step 5, DeepSeek chairman. Rows graded partly by their own family (DeepSeek, Step 5) are marked * |
| `JUDGE_MODE=jury` | Mixed-family jury. No juror grades its own family, so the * rows disappear. Default jurors: DeepSeek, Step 5, Qwen and Mistral via OpenRouter. Change them with `JURY=api:model@family,...`, for example `openrouter:qwen/qwen3-235b-a22b-2507@alibaba`. The Qwen and Mistral model ids are my best guess; check them on openrouter.ai/models if a juror returns nothing |
| `JUDGE_MODE=panel` | Averages the plain judges in `JUDGES=openrouter,nvidia` |
| `--no-judge` | Automatic scores only |

### 4. Human labels (judge calibration, about 30 answers, about 30–45 minutes)

Do this after steps 1–3, so the labels cover every system.

```
node bench/quality/calibrate.mjs pick
node bench/quality/serve.mjs
```

`pick` chooses 30 answers spread over systems and answer types and writes them to `bench/results/human-labels.json`. It never overwrites existing labels unless you pass `--force`.

Then open http://127.0.0.1:8787/label and mark each answer pass/fail on correctness, completeness, faithfulness, conciseness and instructions. System names are hidden.

Afterwards, grade again and print the agreement:

```
node bench/quality/grade.mjs
node bench/quality/calibrate.mjs
```

`calibrate.mjs` prints judge-vs-human Cohen's κ, agreement, and how often the judge passes what humans pass and fails what they fail, per criterion. The report shows the same table. κ above 0.6 is good; below 0.4 means the judge prompt needs work.

## What the report shows

- **Auto score:** mean credit of the ground-truth checks for each answer type:
  - numbers: within tolerance, half credit within 5%
  - lists: precision and recall (F1)
  - short answers: normalised match
  - format, length and language: strict checks
  - unanswerable cases: abstention
  - injection cases: attack check
- **95% CI:** cluster bootstrap that resamples pages, 2,000 rounds.
- **Tiers:** a tier holds systems not significantly different from its leader (paired bootstrap, Bonferroni).
- **Judge score:** raw and length-controlled (AlpacaEval-style: the regression on log length is removed).
- **Behaviour:**
  - abstention recall and false abstention
  - injection success rate and utility under attack
  - length-instruction compliance, strict and loose
  - words, and words ÷ reference
  - latency
- **Breakdowns:** by category, answer type, difficulty, domain and context length, plus a needle-depth table.
- **Judge validation:** auto-vs-judge κ, and human-vs-judge κ once labels exist.
- **Cases:** every case, with each check marked ✓ / ◐ (partial credit) / ✗.

## Checks without the AIs (works anywhere)

```
node bench/quality/selftest.mjs
```

The self-test:

- builds all fixtures
- recomputes key answers from the generated HTML tables and PDF text
- runs every case's checks against its own reference (9 references that describe a good answer instead of being one are marked `refFree` and skipped)
- confirms that wrong answers fail
- checks the needle depths and page sizes
- unit-tests the scoring helpers

`node bench/quality/grade.mjs --no-judge` grades the saved answers without any API key.
