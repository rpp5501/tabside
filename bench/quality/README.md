# Answer quality benchmark

44 cases (`cases.mjs`) on original test pages and PDFs: extraction, reasoning, tables, multi-tab, verbosity control,
not-on-the-page / false premise, prompt injection, output format, code, 200k-character and 120-page long context, PDFs,
real-world tasks (explain a selected clause, fees in terms, job fit, email, quiz, translation) and the extension's
built-in skills (ADHD-friendly answers, Find dates, Digest this paper, Make it sound human).

## Run (Windows, on the machine with the AI CLIs signed in)

```
npm run build
set E2E_REAL=1
set E2E_HEADLESS=1
set PLAYWRIGHT_BROWSERS_PATH=<path to the e2e Playwright browsers>
node e2e/run.mjs e2e/tests/90-quality-bench.spec.ts
```

- `BENCH_PROVIDERS=claude,codex,gemini,nvidia,openrouter` (default: all five), `BENCH_CASES=id1,id2` to limit cases.
- Re-running resumes: cases already answered are skipped; `BENCH_REDO=1` asks everything again.
- Answers: `bench/results/extension-<provider>.jsonl`.

## Gemini in Chrome (manual)

`node bench/quality/serve.mjs`, then open http://127.0.0.1:8787/capture in Chrome with Gemini in Chrome. For each case
open its tab(s), ask Gemini the shown prompt in a new chat, time it with Start / First words / Done, paste the answer and Save.
Answers: `bench/results/gemini-in-chrome.json`.

## Grade and report

`node bench/quality/grade.mjs` writes `bench/results/report.html`: automatic checks from ground truth plus a judging
council after the llm-council method (5 lenses on DeepSeek V4.1 Flash, anonymised peer review by Step 5, DeepSeek
chairman; needs OPENROUTER_API_KEY and NVIDIA_API_KEY). `JUDGE_MODE=panel` averages plain judges instead; `--no-judge`
runs the automatic checks only. Judge results are cached in `bench/results/judge-cache.json`.
