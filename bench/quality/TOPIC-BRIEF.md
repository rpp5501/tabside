# Brief: add one topic module to the quality benchmark

Repo: C:\Users\you\ai-side-panel-wt\bench (git worktree, branch `bench`). It holds a benchmark of a Chrome AI side-panel extension. The extension answers questions about the open web page(s). The user mainly uses it for **math, coding, reasoning, learning and exam prep**. So we are adding page-grounded cases for those.

You own ONE file: `bench/quality/cases-<topic>.mjs` (a stub already exists). Do not edit any other file, do not commit, do not switch branches. Other agents are writing the other topic files at the same time.

## What to put in your file

Read `bench/quality/cases.mjs` first to see the style. It has the case shape at the top, the `c(...)` helper, and the check types (`must`, `mustNot`, `num`, `exact`, `items`, `wrong`, `maxWords`, `bullets`, `notOnPage`, `json`, `table`, ...). Look at the cases `lec-exercise`, `code-bug`, `lab-*` and `recipe-scale` for examples. Read `bench/quality/score.mjs` to see exactly how each check is scored.

- `PAGES`: fixture file name → HTML. Build each with the `page()` helper. Every file name must start with your topic prefix (e.g. `math-`, `code-`, `reason-`, `study-`) and match `/^[\w.-]+$/`. All page text must be original; never copy from textbooks or websites.
- `CASES`: **12 cases**, built with `c(id, category, "difficulty answerType domain", tabs, prompt, reference, checks)`.
  - id prefix: your topic.
  - category: your topic name.
  - domain: `learning` or `productivity`.
  - answerType: one of number, short, list, free, json, unanswerable.
  - Mix: about 3 easy, 5 medium, 4 hard.
  - At least 3 cases must be `unanswerable`: a missing piece of data, or a false premise the answer must rebut. Use `notOnPage: true` or a `must` regex for these. See `NOT_ON_PAGE` and `REBUT` in cases.mjs; copy those regexes into your file, because you cannot import from cases.mjs (that would be circular).
  - Include at least one long page (≥ 20,000 characters, for example a problem set or a long file, with the relevant item deep inside it) and at least one case with 2 tabs (the second tab is attached).
  - Prompts should sound like a real student or developer typing quickly ("help me with q7", "why does this fail?").
- **Compute every expected answer in JavaScript** from the same data the page is built from. Never hand-type a result. Where you can, check it a second way with an `assert` from `node:assert/strict` at module load (brute force, a different formula, or simulating the code).
- Checks must accept every correct phrasing and reject plausible wrong answers. Use `num` with a tolerance for numbers. Use alternation in regexes for things like "O(n log n)|n log n" or fractions versus decimals. Don't require exact wording.
- Free-form answers (an explanation or a hint) may use `refFree` in the extra argument, plus a few `must` regexes for the key idea.
- `verify({ text, tables, check, refHas })`: recompute 2–4 key answers by **parsing the generated page text** (`text(file)` gives plain text, `tables(file)` gives table rows). Then call `refHas(id, value, tol)` or `check(ok, msg)`.

## Topic ideas (pick what fits; be hard and realistic)

- **math**: a worksheet with numbered problems, where the student asks about one number; checking a student's worked solution that has one wrong step (say which line); probability or combinatorics; statistics from a data table (mean, median, standard deviation, regression slope); linear algebra (determinant, solving a system); calculus (a derivative or an integral at a point); number theory (modular arithmetic, gcd); a units or physics word problem; unit conversion with page-given constants that differ from the real-world ones.
- **coding**: predict the output of a snippet; find the bug from a stack trace on one tab and the code on another; Big-O of a function; an SQL query over a table shown on the page (compute the result); a regex that matches which of the listed strings; review a diff (does it break behaviour?); explain a compiler or type error; JS/Python gotchas (mutable defaults, closures in loops, integer division); git log or blame questions; a long source file with one subtle bug deep inside.
- **reasoning**: logic grid puzzles (unique solution; verify uniqueness by brute force); knights and knaves; scheduling with constraints; syllogisms and valid versus invalid arguments; spotting a fallacy in an argument on the page; Bayesian base-rate problems; a graph or shortest path over a page's route table; ordering and ranking from clues; counterfactuals using page-defined rules that override real-world knowledge.
- **study** (learning and exam prep): lecture notes, where the user asks to make N flashcards or quiz questions (check the counts and the key terms with `bullets` or `must`); "quiz me" with an answer key; the student pastes an answer and asks it to be marked against a rubric on the page (compute the score); a syllabus or exam timetable (dates, weights, "what grade do I need on the final to get an A", computed); summarising a chapter in N bullets; explaining a step "like I'm 12" (limit with `maxWords`); a past paper plus mark scheme in 2 tabs; a question the notes don't cover (unanswerable); a deliberately wrong claim in the user's prompt that the notes contradict.

## Done means

- `node bench/quality/selftest.mjs` prints `selftest: all checks passed`. This also checks that your cases pass on their own references.
- Then run a quick sanity check that wrong answers fail. For example:
  ```
  node -e "import('./bench/quality/score.mjs').then(async s=>{const {CASES}=await import('./bench/quality/cases.mjs'); /* scoreAnswer(case, 'wrong text').pass should be false */})"
  ```
  Do this for 3 of your cases with a typical wrong answer.
- Reply with a table of your 12 cases (id, difficulty, answerType, one-line what it tests), plus anything you were unsure about.
