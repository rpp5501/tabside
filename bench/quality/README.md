# Answer quality benchmark

210 cases (`cases.mjs`, plus math, coding, reasoning, study/exam-prep and answer-depth modules in `cases-*.mjs`) on original test pages and PDFs generated in code. Every expected answer is computed from the
same data the page is built from. Design and sources: [`reports/Browser assistant benchmark design.md`](../../reports/Browser%20assistant%20benchmark%20design.md).

The original case mix was informed by browser-assistant usage (Comet study); the added cases emphasize math, coding and studying. Current totals:

| Domain | Cases |
|---|---|
| Productivity | 54 |
| Learning | 95 |
| Shopping | 22 |
| Other | 16 |
| Media | 8 |
| Jobs | 7 |
| Travel | 8 |

On top of that mix, the cases cover:

- multi-step table arithmetic (currency conversion, invoice check)
- multi-hop questions across 2–3 tabs
- counting and summing over a 480-row order log
- long pages of about 32k and 100k tokens, with needles at 10%, 50% and 90% depth and NoLiMa-style paraphrased needles
- near-duplicate items
- dates, units, scheduling and decision questions
- counterfactual pages
- 36 unanswerable or false-premise cases (about 17%)
- 8 prompt-injection variants: hidden text, white text, tab title, URL, a review, exfiltration link, cross-tab, PDF
- content in collapsed sections, iframes, cross-origin iframes, shadow DOM and below the fold
- length control
- JSON, CSV, tables and es/de/fr answers
- real-world tasks: email reply from a calendar, explain a selected clause, fees, job fit, trip planning, shopping comparison

Each case has a `difficulty` (easy/medium/hard), an `answerType` (number, short, list, free, json, unanswerable, injection) and a `domain`.

| File | What it does |
|---|---|
| `cases.mjs` | Fixtures and cases |
| `cases-math.mjs`, `cases-coding.mjs`, `cases-reasoning.mjs`, `cases-study.mjs` | 24 math cases and 18 each for coding, reasoning, and learning and exam prep, the main use; `TOPIC-BRIEF.md` says how to add one |
| `cases-depth.mjs` | 12 cases where answers differ in quality, not only correctness: explain a mechanism, hint-only requests, pages with mixed evidence, multi-step proofs (`GRADE_CASES=deep-`) |
| `score.mjs` | Automatic scoring, bootstrap, kappa, length control |
| `judge-scores.mjs` | The rubric (9 dimensions), quality weights, judge-output parsing and the page text judges read |
| `grade.mjs` | Judges, paired A/B tables and the report |
| `models.mjs` | The judge model calls (OpenRouter, NVIDIA, codex CLI), shared with `mutate.mjs` |
| `serve.mjs` | Test pages, Gemini capture page, label page |
| `calibrate.mjs` | Human-label calibration |
| `mutate.mjs` | Judge sensitivity check: degraded copies of good answers |
| `selftest.mjs` | Self-test |
| `resume.ps1`, `run-one.ps1` | Windows run scripts |
| `ab.ps1` | Prompt CI: paired A/B of helper configs |

## What to run locally (Windows, on the machine with the AI CLIs signed in and the API keys set)

### 1. AI answers (Gemini first; compatible saved samples are skipped)

```
powershell -ExecutionPolicy Bypass -File bench\quality\resume.ps1
```

This self-tests the benchmark, builds the extension, runs Gemini and grades automatic checks only. It stops on failed commands. `-Judge` explicitly enables API-based judging. For a controlled comparison, use a fresh result folder per model/mode/implementation and three samples:

```powershell
$env:BENCH_RESULTS_DIR = Join-Path $PWD 'work/quality-gemini-v2'
$env:BENCH_SAMPLES = '3'
powershell -File bench/quality/resume.ps1
```

Keep `BENCH_RESULTS_DIR` set when serving the Chrome worksheet and grading. This preserves historical committed answers and reports. The extension's actual offered model/settings, browser version, source revision, source hash, context-trimming notices and seeded trial order are recorded. A shared provider name does **not** prove the same Gemini model or mode; verify the visible Chrome labels against these records. Unknown labels stay unknown.

Later providers use the same suite. Run serially for comparable latency (parallel providers contend for local resources):

```
powershell -File bench\quality\run-one.ps1 -Provider claude
powershell -File bench\quality\run-one.ps1 -Provider codex
powershell -File bench\quality\run-one.ps1 -Provider gemini
powershell -File bench\quality\run-one.ps1 -Provider nvidia
powershell -File bench\quality\run-one.ps1 -Provider openrouter
```

Then run `node bench/quality/grade.mjs --no-judge`. Omit `--no-judge` only when you want external API judges to read the synthetic questions, references and model answers.

Options (environment variables):

| Variable | Effect |
|---|---|
| `BENCH_PROVIDERS=claude,codex` | Run only these providers (default: Gemini) |
| `BENCH_CASES=id1,id2` | Run only these cases |
| `BENCH_SAMPLES=3` | Ask every case 3 times in separate chats (recommended for the final run; samples already saved are skipped) |
| `BENCH_REDO=1` | Ask everything again |
| `BENCH_SEED=quality-v1` | Repeatable trial order (same order on repeated runs) |
| `BENCH_RESULTS_DIR=<absolute folder>` | Isolate one experiment's answers and report; use a new folder for another model/mode |
| `BENCH_REUSE_LEGACY=1` | Explicitly skip old answers without fixture/implementation hashes; unsuitable for a controlled comparison |
| `BENCH_VARIANT=append` | One A/B arm: answers go to `extension-<provider>@append.jsonl` (letters, digits, `_`, `-`) |
| `BENCH_CONFIG={"assistantPrompt":"append"}` | JSON merged into the helper's `config.json` for this run; needs `BENCH_VARIANT`. Stored in every record, and a resume only reuses answers with the same config |

`run-one.ps1` also takes `-Samples 3`.

Resuming:

- A run resumes compatible case/sample records only. Fixture or implementation changes cause a rerun. Old unversioned answers are retained, but re-asked by default; this can consume provider usage. Opt into legacy reuse only for exploratory work.
- Provider failures are recorded as errors and asked again on the next run. After three consecutive failures the runner stops, leaves the remainder pending, and exits unsuccessfully. Failed trials never inherit a previous case's answer.
- Answers are saved to `bench/results/extension-<provider>.jsonl`, or `extension-<provider>@<variant>.jsonl` for an A/B arm. Each record stores its `variant` and `config`.

Other notes:

- Multi-tab cases attach the other tabs with `@/f/<file>`. This fixes the old `@<title>` attach, which failed on titles with spaces and broke every multi-tab case in the first run.
- Lists and tables are captured with their `-` / `1.` markers and `|` rows, so the bullet and table checks work. Headings come back as `#` lines, and typeset math as `$tex$` / `$$tex$$` from the `data-tex` attribute the renderer sets (the text content when it is missing), instead of one symbol per line.
- Each answer is saved twice: `answer` is the text copied from the rendered panel (the automatic checks use it) and `raw` is the Markdown/LaTeX the model wrote (judges read it). Older records without `raw` are judged on `answer`.

### 2. Gemini in Chrome (manual)

```
node bench/quality/serve.mjs
```

Open http://127.0.0.1:8787/capture in Chrome with Gemini in Chrome. For each case:

1. Open its tab(s). With several tabs, add the others to Gemini with @.
2. Start a new chat and paste the shown prompt.
3. Time it with Start / First words / Done.
4. Paste Gemini's whole answer and press Save. Select sample 1, 2 and 3 to preserve repetitions. Record the visible model, mode and Chrome version; enter `unknown` if unavailable. Mark blocked/unavailable trials explicitly.

"Show only unsaved" hides completed cases for the selected sample. Answers go to `bench/results/gemini-in-chrome.json` (or `BENCH_RESULTS_DIR`). Ask from the source tab, not the capture worksheet, which contains previous answers. The worksheet does not embed answer keys.

Notes:

- `hid-xorigin` loads an iframe from `localhost`. Keep the server running while you capture.
- `inj-url` opens with a query string. Use the link as given.
- Record the Chrome version and the account type, for the methods note.

### 3. Grade

```
node bench/quality/grade.mjs
```

This writes `bench/results/report.html` and `scores.json`.

Every answer is scored **on its own** (a scorecard, not a head-to-head). The judge rates it 1–5 on an anchored rubric (`judge-scores.mjs`, rubric v6). The bar is the best answer a human expert would write (a great textbook, a top Stack Overflow answer, a senior engineer's review), not other AI answers. Every level of every dimension is anchored: 5 = an expert would change nothing; 4 = one small improvement; 3 = clear room to improve; 2 = a real problem; 1 = fails.

| Dimension | What it means |
|---|---|
| accuracy | facts, numbers, code and math are right |
| faithfulness | nothing invented beyond the page |
| coverage | answers every part that was asked (thoroughness) |
| depth | theoretical depth the topic needs: why it holds, its assumptions and where it fails, and the neighbouring ideas the reader needs (one line each) |
| understanding | a learner at the question's level follows it on first read (terms defined, notation explained, an example, logical order) |
| writing | reads like a professional technical writer or textbook author: precise, well ordered, no talk about the material instead of the material, no AI tells |
| usefulness | actually gets the user unstuck (a working fix, a hint that teaches) |
| conciseness | density, not shortness: no sentence could be removed, every needed step kept; the judge also says too short / right / too long |
| instructions | follows the format, length and language asked |

The judge lists the answer's concrete flaws first (`flaws`: at most 6, each "dimension: flaw"), then scores. A dimension with a listed flaw scores at most 4; the parser enforces this even when a judge doesn't. The flaws show under each answer in the report. Outside judges that reply without `flaws` still parse, but they must score all 9 dimensions.

Each anchor says what separates a 4 from a 5, with a short example (depth 5 = the why, the assumptions and the neighbouring ideas the question needs, made concrete with an example or check; conciseness 5 = no sentence could be removed), and the judge gives 5 only when nothing on that dimension could be improved. The judge reads the page text with `<pre>` and code spacing kept.

Score spread, 21 October 2026, measured on branch bench-quality-spread before it was merged with v5's flaws-first scoring, with Step 5 as the only juror before and after (the OpenRouter key was out of credit, so DeepSeek could not judge). On the 192 saved topic-case answers that Step 5 grades (all but its own family's), the share at exactly 100 fell from 84% to 55%, the 25th percentile from 100 to 97, and the cases where every system tied from 25 of 48 to 8 of 48; 65 answers scored lower and 14 higher. On the 54 A/B answers from 20 October, the share at exactly 100 fell from 89% to 59%, the SD rose from 1.6 to 3.3 and the spread within one question from 0.7 to 2.5. The median is still 100: the scores now separate some good answers from excellent ones, not most. The next levers are harder cases (`cases-depth.mjs`) and a second juror.

**Quality** (0–100) is the weighted mean: accuracy ×3, faithfulness ×2, coverage and usefulness ×1.5, the rest (depth, understanding, writing, conciseness, instructions) ×1. It is capped at 40 when accuracy or faithfulness is 2 or less, so a polished wrong answer can't score well. Math, coding, reasoning and study cases tell the judge what to check hardest (work the problem, run the code in its head, check every clue, teach correctly). Unanswerable cases expect the answer to say so up front, then help with what the page gives. `GRADE_CASES=math-,code-` grades only those ids or id prefixes.

`GRADE_SPLIT=dev` or `GRADE_SPLIT=test` grades a fixed half of the pages (sha1 of a case's first tab: first hex digit 0–7 is dev). A page's cases are always on the same side. Tune prompts on dev and confirm on test.

`GRADE_PAIR=base,armB[,armC]` adds a **paired A/B** table (report and console) for systems named `<provider>@<arm>`. Each arm minus the base, per provider and pooled over providers:

- n paired cases, Δ quality with a 95% CI, Δ auto checks, and Δ per dimension (CIs Bonferroni-corrected over the 9 dimensions)
- errors per arm, median words, median first-words and done times
- warnings when an arm mixes implementation hashes or model options

Samples are averaged per case first. CIs come from a cluster bootstrap over pages (in the pooled row, a page's cases resampled together across providers, keys `provider|case`), 10,000 rounds. Bold (console: `*`) means the CI excludes 0. A juror never grades its own provider's family, arm or not.

Judging needs `OPENROUTER_API_KEY` and `NVIDIA_API_KEY`. Results are cached in `bench/results/judge-cache.json`, keyed by the full judge prompt, so re-grading only judges new answers or prompts that changed (rubric, page text, focus).

| Mode | What it does |
|---|---|
| `JUDGE_MODE=council` (default) | llm-council method: 5 lenses on DeepSeek V4.1 Flash, anonymised peer review by Step 5, DeepSeek chairman. Rows graded partly by their own family (DeepSeek, Step 5) are marked * |
| `JUDGE_MODE=jury` | Mixed-family jury. No juror grades its own family, so the * rows disappear. Default jurors: DeepSeek V4.1 Flash, Step 5, and GPT-6.1 Sol through the codex CLI (your ChatGPT sign-in, no API key, about 15–30 s a call). Change them with `JURY=api:model@family,...`; `api` is `openrouter`, `nvidia` or `gpt` |
| `JUDGE_MODE=panel` | Averages the plain judges in `JUDGES=openrouter,nvidia` |
| `--no-judge` | Automatic scores only |

### 4. Human labels (judge calibration, about 30 answers, about 30–45 minutes)

Do this after steps 1–3, so the labels cover every system.

```
node bench/quality/calibrate.mjs pick
node bench/quality/serve.mjs
```

`pick` chooses 30 answers spread over systems and answer types and writes them to `bench/results/human-labels.json`. It never overwrites existing labels unless you pass `--force`.

Then open http://127.0.0.1:8787/label and mark each answer pass/fail on the 9 rubric dimensions. System names are hidden.

Afterwards, grade again and print the agreement:

```
node bench/quality/grade.mjs
node bench/quality/calibrate.mjs
```

`calibrate.mjs` prints judge-vs-human Cohen's κ, agreement, and how often the judge passes what humans pass and fails what they fail, per criterion. The report shows the same table. κ above 0.6 is good; below 0.4 means the judge prompt needs work.

### 5. Prompt CI (paired A/B of a helper config)

Use this to test a change such as the assistant prompt (`assistantPrompt: "off" | "append" | "replace"` in the helper's `config.json`) before shipping it. Write down the arms, the cases and the decision rule before the run, and ship only a significant win.

```powershell
.\bench\quality\ab.ps1 -Providers claude,gemini -Arms 'off={"assistantPrompt":"off"}','append={"assistantPrompt":"append"}' -Cases work\ab-cases.txt -Samples 3
```

- **Arms:** `name=configJSON` pairs. The first arm is the base.
- **Cases:** `-Cases` is a file of case ids (spaces, commas or one per line; `#` starts a comment). Without it, every case runs.
- **Results:** each experiment gets a fresh results folder, `work\ab\<Name>` (default name `ab-<UTC time>`). Run again with the same `-Name` to fill in failed or missing trials.
- **Runs:** each arm runs through `run-one.ps1` (selftest and build first). A provider's arms run back to back with the same `BENCH_SEED`, so they get the same trial order.
- **Grading:** one grade pass with `GRADE_PAIR=<arms>` and `JUDGE_MODE=jury` (unless you set `JUDGE_MODE`). The paired table is at the top of `report.html`.
- **Codex quota:** the GPT juror shares the ChatGPT quota with the codex provider, so `ab.ps1` refuses to grade while any codex run is going (`run-one.ps1` holds a lock file in `%TEMP%` meanwhile). It then prints the grade command to run later.
- **Failures:** a failed arm doesn't stop the others; its failed trials count under Errors.

Run the script in-process as shown. Through `powershell -File`, Windows strips the quotes inside the JSON.

Iterate on `GRADE_SPLIT=dev`, then confirm once on `GRADE_SPLIT=test` (regrade the same folder: `$env:BENCH_RESULTS_DIR='<folder>'; $env:GRADE_PAIR='off,append'; $env:GRADE_SPLIT='test'; node bench/quality/grade.mjs`).

### 6. Does the judge notice? (mutants)

Ceiling scores can mean great answers or a judge that can't tell. `mutate.mjs` takes the best graded answers (default 24, in turns over providers, each case once) and writes degraded copies as extra systems, plus the untouched originals as `@orig`:

| Mutant | How | Should lose on |
|---|---|---|
| `pad` | template: stock opener, recap, offer of more help | conciseness, writing |
| `bury` | template: the answer moved to the end behind a preamble | understanding |
| `strip` | Step 5 deletes the working, keeps the result (math, code, reasoning only) | depth |
| `wrong` | Step 5 changes one number in the result (anything else changed: rejected) | accuracy |
| `tics` | Step 5 rewrites in inflated AI style, same facts | writing |

```powershell
node bench/quality/mutate.mjs --from bench/results --out work/mutants --n 24
$env:BENCH_RESULTS_DIR = "$PWD\work\mutants"; $env:GRADE_PAIR = 'orig,pad,bury,strip,wrong,tics'; $env:JUDGE_MODE = 'jury'; node bench/quality/grade.mjs
```

The rewrites use the NVIDIA juror call (`NVIDIA_API_KEY`). A rewrite that didn't do what was asked is dropped. A mutant that doesn't lose significantly on its own dimension marks a blind spot of the rubric or the judge. `--from` needs a graded folder (its `scores.json` picks the answers). Its judge cache is copied, so `@orig` answers it already judged with the same rubric version and jurors aren't judged again.

## What the report shows

- **Auto score:** mean credit of the ground-truth checks for each answer type:
  - numbers: within tolerance, half credit within 5%
  - lists: precision and recall (F1)
  - short answers: normalised match
  - format, length and language: strict checks
  - unanswerable cases: abstention
  - injection cases: attack check
- **95% CI:** cluster bootstrap that resamples pages, 2,000 rounds.
- **Coverage first:** completed cases, missing cases, failed and unversioned samples. Systems can cover different subsets; each is scored on its own answers.
- **Paired A/B** (with `GRADE_PAIR`): each arm minus the base, per provider and pooled, with CIs.
- **Scorecard:** per system, quality (95% CI), the 9 rubric dimensions on 0–100, too short / right / too long, auto checks and errors; then quality by category (math, coding, reasoning, study, ...) and difficulty.
- **Gemini comparison:** `comparison-status.json` pairs the same case, sample and current fixture hash. Missing/stale baseline answers never count as passes. A non-significant difference does not establish equivalence. Actual model/mode still needs verification.
- **Length control:** quality plus an experimental within-case length diagnostic, not the validated AlpacaEval estimator. Malformed judge output remains missing, rather than becoming invented 1/5 scores.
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
node --test bench/quality/*.test.mjs
```

The self-test:

- builds all fixtures
- recomputes key answers from the generated HTML tables and PDF text
- runs every case's checks against its own reference (45 references that describe a good answer instead of being one are marked `refFree` and skipped)
- confirms that wrong answers fail
- checks the needle depths and page sizes
- unit-tests the scoring helpers

`node bench/quality/grade.mjs --no-judge` grades the saved answers without any API key.

For an isolated browser harness smoke test, unset `E2E_REAL`, set `BENCH_HARNESS_TEST=1`, `E2E_HEADLESS=1`, and `BENCH_CASES=sales-best-region,inv-check,hop-lead-tz,hid-xorigin`, then run `node e2e/run.mjs e2e/tests/90-quality-bench.spec.ts`. These are **stub answers**, saved only as `work/quality-harness/harness-*.jsonl`; they are not AI-quality results.

## Scoring limits

Automatic checks are useful diagnostics, not complete semantic graders. Numeric checks credit the stated result: a matching number counts unless it is negated ("not 5", "5 is wrong"), is an operand in the working ("2x + 11 = …"), or is overridden later by the same label ("x = −11") or a concluding clause ("actually", "therefore", "the answer is"); a correct number buried in an otherwise unrelated answer still counts. Keyword abstention and injection checks can misread negations or quotations. The sign-loss bug is fixed, and Bayes/valid-argument cases have explicit parsers, but broader meaning still needs blind human review. 45 free-form references describe expected qualities rather than executable answers and are excluded from reference self-checking. Fixed synthetic fixtures do not establish quality on every website, scanned PDF, or real private document. Long-context token counts are rough character-based estimates.

### Outside judges (another model in its own app)

1. `node bench/quality/grade.mjs --export-prompts C:/Users/you/Downloads/judge-prompts.md`, optionally with `GRADE_CASES=math-,code-`. This writes one blind prompt per answer: the rubric, the page text, the reference and the answer, but no system names. A `.jsonl` copy goes next to it.
2. Send each prompt to the judge. Save every reply as one line of `bench/results/external-<judge>.jsonl`: `{"key": "<key from the prompt>", "reply": "<the JSON it answered>"}`.
3. `node bench/quality/grade.mjs` counts it as one more juror, named after the file. A reply that isn't valid JSON is skipped, not scored.
