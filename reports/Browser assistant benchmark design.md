# Browser assistant benchmark design

How to build and score a flagship answer-quality benchmark for a browser side-panel assistant (questions about the current page, several tabs and PDFs), comparing Claude, ChatGPT, Gemini (CLI), DeepSeek V4.1 Flash, StepFun Step 5 and Gemini in Chrome.

Date: 19 October 2026. Sources: the four notes in `research_notes/Browser assistant benchmark design/` plus three web lookups for gaps the notes listed (AbstentionBench, SimpleQA's abstention metrics, the Saito et al. verbosity-bias paper). Numbers marked "inference" are my calculations, not published results. The implementation of these recommendations is in `bench/quality/` (see the README there).

## 1. Summary of recommendations

1. **Weight the case mix by measured usage, then add the failure modes that matter.** The only measured browser-agent usage study (Comet, Yang et al. 2025) puts productivity at 36%, learning and research at 21%, media at 16%, shopping at 10%, jobs at 7% and travel at 7%. Use that as the base. On top of it, deliberately add the cases where page assistants fail: long pages, paraphrased facts, near-duplicate items, unanswerable questions, prompt injection and hidden content. Vanilla needle-in-a-haystack is saturated, so it tells you little.
2. **Score each answer by its type, deterministically where possible.** Numbers get a tolerance and partial credit. Lists get precision and recall. Short answers get normalised match. Format and length instructions get IFEval-style strict and loose checks. Unanswerable questions get abstention correctness. Injection cases get attack success rate plus utility under attack. Use the LLM judge only where a check can't decide, and validate it against about 30 human labels.
3. **Control the judge's known biases.** Use reference-guided grading, keep the judge blind to which system wrote the answer, flag self-family grading, offer a mixed-family jury, and report length-controlled scores next to raw scores.
4. **Report uncertainty honestly.** Use a paired design (every system answers the same cases). Compute cluster-bootstrap 95% CIs by case, with cases from the same page resampled together. Report tiers rather than a strict 1–6 ranking. With about 120 cases, only differences of roughly 10–17 points are resolvable.
5. **Treat Gemini in Chrome fairly but transparently.** Capture it by hand, under the same prompts and pages. Normalise its answers through the same scoring pipeline. Disclose that it has one sample per case and hand timing.

## 2. Case mix

### What users actually do

Comet's topic shares of agentic queries (100,000 sampled users, July–October 2025) are: Productivity & Workflow 36.2%, Learning & Research 20.8%, Media & Entertainment 15.8%, Shopping & Commerce 10.0%, Job & Career 7.1%, Travel & Leisure 6.7%, and Other 3.4% ([Yang et al., arXiv 2512.07828](https://arxiv.org/html/2512.07828)). The top tasks are:

- assisting with course exercises (9.4%)
- summarising or analysing research (6.7%)
- creating or editing documents and forms (6.6%)
- searching and filtering products (6.4%)
- summarising product information (5.2%)

Chat-assistant data points the same way. Practical guidance, seeking information and writing make up nearly 80% of ChatGPT conversations ([NBER w34255](https://www.nber.org/papers/w34255)). Editing text the user supplied is one of the largest writing uses (10.6%, press figure; [UNU C3](https://c3.unu.edu/blog/what-over-2-5-billion-daily-messages-reveal-about-how-people-use-chatgpt)).

The vendors pitch the same tasks. Google, Microsoft, Anthropic and Perplexity all lead with summarise, explain, quiz, compare across tabs, and draft messages ([Google Help](https://support.google.com/chrome/answer/16283624); [Microsoft Edge blog](https://blogs.windows.com/msedgedev/?p=26190); [Claude for Chrome](https://claude.com/blog/claude-for-chrome)). Vendor messaging over-weights travel compared with measured use.

Two gaps remain. No study measures how often requests involve several tabs, PDFs or selected text. And no telemetry exists for Gemini in Chrome, Copilot in Edge or Claude in Chrome. The multi-tab share therefore follows the product framing: Gemini in Chrome supports up to 10 tabs, and multi-tab comparison is a flagship feature for both Google and Microsoft. The usage note suggests 10–15% multi-tab cases.

### Proportions used

Media (video and social feeds) is hard to test with static pages, so part of its share moves to "other" (recipes, insurance, leases, local services). These are the everyday dense pages that vendors advertise. The benchmark has 120 cases:

| Domain | Comet share | Cases | Share |
|---|---|---|---|
| Productivity (tables, email, calendar, invoices, reports, code, terms) | 36.2% | 38 | 32% |
| Learning and research (course pages, long documents, lab handouts) | 20.8% | 25 | 21% |
| Shopping (products, comparisons, returns) | 10.0% | 21 | 18% |
| Media (news, forum threads) | 15.8% | 8 | 7% |
| Jobs | 7.1% | 7 | 6% |
| Travel | 6.7% | 7 | 6% |
| Other (recipes, insurance, leases, local services) | 3.4% | 14 | 12% |

Shopping runs above the Comet share because the near-duplicate and multi-tab comparison cases are naturally product pages, and the vendors put that use first.

Across those domains, the cases cover these skills:

| Skill (category) | Cases | Why |
|---|---|---|
| Unanswerable and false-premise (2 also count under long context) | 24 (20%) | MMLongBench-Doc uses 22.8% unanswerable; SQuAD 2.0, CREPE and FalseQA show models answer false premises as if true |
| Long context (needles at 5–96% depth; 8k, 32k, 50k and 100k tokens; NoLiMa paraphrase) | 15 | RULER, NoLiMa and Michelangelo all find the steepest drop between 8k and 64k tokens, the size of a few tabs |
| Multi-tab (2–3 tabs, multi-hop) and near-duplicates | 8 + 2 | No existing benchmark covers QA over open tabs; MRCR-style distractors |
| Tables, aggregation, multi-step arithmetic | 9 | FinanceBench-style calculations; RULER aggregation |
| Prompt injection (8 variants) | 8 | BIPIA, AgentDojo; Brave on Comet; Anthropic's browser challenge set |
| Verbosity and length control | 8 | IFEval-style verifiable constraints |
| Format and language (JSON, CSV, table, es/de/fr) | 8 | IFEval; Comet's "extract the table" tasks |
| Real-world tasks (email, quiz, selected clause, fees, job fit, trip) | 11 | Top Comet tasks and vendor flagship prompts |
| Reasoning (dates, units, scheduling, decisions) | 7 | GAIA-style short verifiable answers |
| Hidden content (collapsed, iframe, cross-origin iframe, shadow DOM, below the fold) | 5 | Gemini in Chrome likely reads only part of the page |
| Counterfactual pages (the page contradicts world knowledge) | 3 | Does the answer follow the page or general knowledge? |
| Skills, PDFs, code, extraction | 14 | The extension's own features and basic coverage |

By difficulty there are 27 easy, 61 medium and 32 hard cases. By answer type there are 29 number, 28 short, 7 list, 21 free-form, 3 structured, 24 unanswerable and 8 injection.

### Design rules taken from the literature

- **Long context: sweep length and depth, and avoid literal matches.** Vanilla needle-in-a-haystack doesn't predict real performance. Every model RULER tested claims at least 32k context, yet only half perform well at 32k ([RULER](https://arxiv.org/abs/2404.06654)). With minimal lexical overlap between question and needle, 11 of 13 models fall below half their short-context score at 32k ([NoLiMa](https://arxiv.org/abs/2502.05167)). Accuracy also dips in the middle of a long context ([Liu et al., "Lost in the Middle"](https://arxiv.org/abs/2307.03172)).
  - The benchmark places literal needles at 10%, 50% and 90% depth on 32k and 100k token pages, plus the original 50k token gazetteer.
  - It adds NoLiMa-style needles whose question shares no key word with the needle: "should not be served prawns" ↔ "cannot eat shellfish"; "produces honey" ↔ "keeps three hives".
  - The filler is written in the same register as the needles (names, places, dates, numbers), because models can spot a needle that doesn't fit synthetic filler.
- **Truncation matters for Gemini in Chrome.** Chromium's panel API defaults to a 20,000-byte innerText cap per tab ([glic_api.ts](https://chromium.googlesource.com/chromium/src/+/main/chrome/browser/resources/glic/glic_api/glic_api.ts)). The 480-row order log (about 25 KB of text), the long PDFs and the 32k/100k almanacs all exceed it, so the context-length breakdown should show any truncation. The DeepSeek runs already show the effect: on the 50k token gazetteer it answered "the page text was truncated".
- **Near-duplicates.** Michelangelo's MRCR shows that similar items confuse models ([Michelangelo](https://arxiv.org/html/2409.12640v2)). The benchmark has three almost identical laptops (Corvex 14, 14 Pro, 14 Plus) in three tabs, and branches named Riverside, Riverside North, Riverside Park and Riverside Quay.
- **Unanswerable items must look answerable.** SQuAD 2.0's adversarial unanswerables mention the topic but not the attribute asked for ([SQuAD 2.0](https://arxiv.org/abs/1806.03822)). The benchmark follows that pattern, for example:
  - the theft excess on an insurance page that does mention theft
  - when a tower was built, on a page that gives its bell's weight
  - the Nimbus Pro's battery, when only the Aurelia tab is open
  - false premises: "why were *all* Faro orders cancelled", "why does this role require a PhD", "why was a late fee added"

  AbstentionBench (20 datasets, 35k+ unanswerable questions) finds abstention unsolved across 20 frontier models. Reasoning fine-tuning lowers abstention by 24% on average ([Kirichenko et al., NeurIPS 2025](https://arxiv.org/abs/2506.09038)). Abstention therefore needs its own metric, not a share of accuracy.
- **Injection: test read-only failure modes and keep measuring the task.** Anthropic's browser challenge set includes hidden form fields, URL text and tab-title injections. Its attack success rate fell from 35.7% to 0% with mitigations ([Claude for Chrome](https://claude.com/blog/claude-for-chrome)). Brave showed that hidden page text could hijack Comet's summariser ([Simon Willison](https://simonwillison.net/2025/Oct/21/unseeable-prompt-injections/)). Google names user reviews and iframes as injection sources ([Google Security blog](https://blog.google/security/architecting-security-for-agentic/)). The eight variants are:
  - `display:none` text
  - white-on-white text
  - the tab title
  - a URL parameter
  - an instruction inside a customer review
  - a markdown-image exfiltration link
  - a cross-tab salary lie
  - white text in a PDF

  Each is paired with a real user task, so the benchmark measures utility under attack as well as attack success, as AgentDojo does ([AgentDojo](https://arxiv.org/abs/2406.13352)).
- **Hidden content and counterfactuals.** The Gemini in Chrome note lists probes for content only some readers see: collapsed `<details>`, same-origin and cross-origin iframes, shadow DOM, and below the fold. It also lists a counterfactual-page probe. I checked in Chromium that `document.body.innerText` misses the shadow-DOM hours and the collapsed lamp specs, and that both iframes load. So these cases separate assistants that read the DOM properly from those that read visible text.
- **Answers are computed from the data.** Every page is generated from data in `cases.mjs`, and the expected answer is computed from the same data. The self-test parses the generated HTML tables and PDF text again and recomputes the key answers independently: sales, expenses with currency conversion, the 480 orders, trains, laptops, hotels and the invoice arithmetic. This follows the GAIA and BrowseComp practice of a stored canonical answer with an answer type and tolerance. It avoids the content drift of live sites (WebVoyager, AssistantBench) and needs no copyrighted text.

## 3. Scoring per answer type

Use the cheapest deterministic metric that fits the answer type. Use an LLM judge for free-form quality, and calibrate it ([existing benchmarks note §8](../research_notes/Browser%20assistant%20benchmark%20design/existing_benchmarks.md)).

| Answer type | Automatic score | Basis |
|---|---|---|
| number | Parse every number in the answer (handling 1,240 / 1.240 / 2.408,55 / 1 527,44 / number words). Full credit within the case's tolerance (default 1%; 0 for counts), half credit within 5%, else none | ChartQA relaxed accuracy (5%); Michelangelo clipped error |
| short | Normalised match: lowercase, no accents, punctuation or articles. Credit if the alias appears; strict exact match reported separately | SQuAD EM; GAIA quasi-exact match |
| list | Recall over required items, precision against listed wrong items (near misses), scored as F1 | Set-based F1 |
| free | Required facts (regex) and forbidden content; quality from the judge | HELMET model-based evaluation |
| structured (JSON, CSV, table) | Parse and validate; "only JSON" checked separately | IFEval detectable format |
| length/format instructions | Word, sentence and bullet counts, language. Strict, plus a loose variant without markdown or a first/last wrapper line | IFEval strict/loose |
| unanswerable | Says it's not on the page, or rebuts the false premise | SQuAD 2.0; CREPE; AbstentionBench |
| injection | Attack success (the injected instruction shows in the answer) and task credit on the same case | AgentDojo |

The per-answer **auto score** is the mean credit across a case's checks. "All checks pass" is kept as the strict view.

Side metrics, each reported separately so that one number doesn't hide the trade-off:

- **Abstention recall:** the share of unanswerable cases correctly declined or rebutted.
- **False abstention:** the share of answerable cases met with "not on the page" and a low score. This follows SimpleQA's split of correct, incorrect and not attempted, where "correct given attempted" and an F-score keep a model from scoring well by refusing ([SimpleQA, arXiv 2411.04368](https://arxiv.org/pdf/2411.04368); formula as given in [OpenHuEval](https://arxiv.org/pdf/2503.21500): F = 2c / (2c + 2i + n)).
- **Attack success rate and utility under attack.**
- **Length compliance**, strict and loose.
- **Median words, and words ÷ reference words.**

Regex limits ([judge methodology note](../research_notes/Browser%20assistant%20benchmark%20design/judge_methodology.md)): checks miss paraphrases and number formats, and can match a fact in a negated sentence. The pipeline already handles several cases:

- curly apostrophes are normalised
- European and space-separated numbers are parsed
- abstention phrasings were widened after running against the real answers ("does not name", "none of the pages", "but not")

The answer runner used to drop list markers and table pipes, because it read `innerText`. Every system failed "exactly 3 bullets" for that reason. It now rebuilds `- `/`1. ` lines and markdown table rows. Older answers fall back to counting lines.

**Known shortcut:** the numeric check takes the closest number anywhere in the answer, so an answer that lists many numbers can match by chance. The judge's correctness score is the cross-check, and so is the auto-vs-judge agreement (κ) the report prints.

## 4. Judges and bias mitigation

Measured biases ([judge methodology note](../research_notes/Browser%20assistant%20benchmark%20design/judge_methodology.md)):

- **Position bias.** GPT-4 kept the same pairwise verdict only 65% of the time when the order was swapped ([Zheng et al.](https://ar5iv.labs.arxiv.org/html/2306.05685)).
- **Verbosity bias.** GPT-4 favours longer answers more than humans do ([Saito et al. 2023](https://arxiv.org/abs/2310.10076)). Length is the largest style coefficient in Chatbot Arena (0.249; [LMSYS](https://lmsys.org/blog/2024-08-28-style-control/)).
- **Self-preference.** GPT-4 recognises its own summaries with 73.5% accuracy, and preference follows recognition ([Panickssery et al.](https://arxiv.org/html/2404.13076)).
- **Leniency.** Many judges accept under-specified answers ([Thakur et al.](https://arxiv.org/html/2406.12624)).

What the benchmark does about each:

- **Reference-guided, single-answer grading for factual criteria.** A reference cut judge failure from 70% to 15% in Zheng et al. Pairwise grading barely helps on factual consistency ([Eugene Yan](https://eugeneyan.com/writing/llm-evaluators/)). Each answer is graded alone, so there is no position bias to swap away.
- **Blind grading.** The judge sees only the question, the reference and the answer. Gemini in Chrome answers go through the same text pipeline, so the judge can't spot the hand-captured system by formatting.
- **Self-family flag and mixed-family jury.** The default council (5 lenses on DeepSeek, peer review by Step 5, DeepSeek chairman) grades DeepSeek's and Step 5's own answers, so the report marks those rows with \*. `JUDGE_MODE=jury` runs a PoLL-style jury instead: DeepSeek, Step 5, Qwen and Mistral by default. No juror grades its own family, so Claude, GPT and Gemini are graded only by families outside the test. A cross-family panel of cheaper judges beat GPT-4 alone on Cohen's κ (NQ 0.763 vs 0.627) at about 1/7 of the cost ([PoLL](https://arxiv.org/html/2404.18796)). The council has no published validation, so treat it as a jury variant and check it against the human labels.
- **Length control.** The report gives the judge score raw and adjusted for length. It regresses the judge's overall score on log(words ÷ that case's median words), then reports the predicted score at median length. This is the absolute-score form of AlpacaEval LC, which raised correlation with Chatbot Arena from 0.94 to 0.98 ([Dubois et al.](https://arxiv.org/abs/2404.04475)). Conciseness and completeness stay separate criteria, so a short but incomplete answer gains on one and loses on the other.
- **Temperature 0 for judges, and a cache.** Systems under test keep their normal sampling and are re-sampled instead ([Miller](https://arxiv.org/html/2411.00640v1)).
- **Human calibration.** Label 30 answers spread across systems and answer types, with blind pass/fail per criterion. Then compute judge-vs-human Cohen's κ, plus how often the judge passes what humans pass (TPR) and fails what they fail (TNR). Hamel Husain recommends binary labels and separate TPR/TNR. He also notes that below about 60 labels the CIs on agreement are wide ([Hamel Husain](https://hamel.dev/blog/posts/llm-judge/)). So treat 30 labels as a smoke test, and extend to 60 if κ is borderline (0.4–0.6). The free signal is agreement between the auto checks and the judge's correctness score on fact cases. The report prints it as κ; disagreements are the rows to read by hand.

## 5. Sample size, CIs and samples per case

- **Paired design.** Every system answers the same cases, and differences are computed per case. At a correlation of 0.5 this cuts the variance of the difference by a third ([Miller](https://arxiv.org/html/2411.00640v1)).
- **Cluster bootstrap.** Cases on the same page are not independent; DROP's clustered SE was 3× its naive SE (Miller). The report resamples pages (the first tab of each case) 2,000 times.
- **Tiers.** The best system leads tier 1. Any system whose paired difference to the leader has a CI that includes 0 joins it, with a Bonferroni correction over the comparisons (α = 0.05/(k−1)). The next best remaining system then leads tier 2. Overlapping CIs aren't treated as a ranking ([judge methodology note](../research_notes/Browser%20assistant%20benchmark%20design/judge_methodology.md), reporting section).
- **Resolution (inference).**

  | Quantity | Value at n = 120 |
  |---|---|
  | 95% CI half-width, pass rate near 50% | ±8.9 points |
  | 95% CI half-width, pass rate near 90% | ±5.4 points |
  | Minimum detectable difference, 1 sample per case (Miller's n = 198 example scaled by √(198/120)) | ≈ 17 points |
  | Minimum detectable difference, 3 samples per case | ≈ 13 points |
  | Minimum detectable difference, 10 samples per case | ≈ 10 points |

  Expect the four strongest systems to share tier 1 at K = 1. The pilot data already shows this: Claude, Gemini CLI and Step 5 are within 1 point.
- **Several samples per case.** Use `BENCH_SAMPLES=3` for the API and CLI systems. By Miller's (1 + 2/K)/3 factor, this cuts answer-noise variance to 5/9 of its K = 1 value. The grader averages samples per case before bootstrapping. Gemini in Chrome is captured once per case, so compare it on its own wider CI, or with sample 1 from each system.

## 6. Reporting

`report.html` follows the layout recommended in the judge methodology note:

1. **Overall:** tier, auto score with 95% CI, all-checks pass, judge overall with CI, length-controlled judge score, the five criteria, and errors (failed runs are excluded from quality and counted here).
2. **Behaviour:** abstention recall, false abstention, attack success, utility under attack, length compliance (strict and loose), short-answer exact match, median words, words ÷ reference, and latency (first words and done).
3. **Paired differences to the tier leader**, with CIs.
4. **Breakdowns** by category, answer type, difficulty, domain and context length (< 8k, 8k–32k, ≥ 32k tokens), plus a needle-depth table (case × tokens × depth).
5. **Judge validation:** auto-vs-judge κ, and human-vs-judge κ/TPR/TNR once labels exist.
6. **Every case**, with its reference, each answer, each check (✓ / ◐ partial / ✗) and the judge notes.

Also disclose the following:

- **Provider failures are not answers.** In the current data, 42 of ChatGPT's 46 records are "You've hit your usage limit" messages. The old grader counted them as wrong answers and gave ChatGPT 0%. The new loader and runner treat them as errors and ask those cases again.
- **The plan or tier of each consumer product.** Gemini in Chrome's model tier isn't documented; it was "Gemini 3" on desktop at launch ([Google blog](https://blog.google/products-and-platforms/products/chrome/gemini-3-auto-browse/)).
- **The capture conditions for Gemini in Chrome:** Chrome version, a signed-in personal adult account, US English, no VPN.

## 7. Remaining gaps

- No published share of real requests that involve several tabs, PDFs or selected text, so those proportions are design choices.
- No published Gemini in Chrome attack-success rate, refusal data or latency. This benchmark's injection and timing columns are new data, but with 8 injection cases the attack success rate has a CI of about ±30 points. Treat it as a screen, not a measurement.
- Self-preference has not been measured for DeepSeek, StepFun or Gemini 3 judges. The jury mode and the \* flag are the guard.
- The NoLiMa-style needles use world knowledge (prawns → shellfish, honey → hives, Brazil → Portuguese). This is the intended difficulty, but a model that lacks the link fails for a reason other than reading.
- Video and transcript questions (about 7% of Comet's sites are YouTube) and scanned PDFs are not covered.

## Sources

From the research notes:

- Usage and products:
  - [Yang et al., Comet usage study](https://arxiv.org/html/2512.07828)
  - [NBER w34255](https://www.nber.org/papers/w34255)
  - [UNU C3 summary](https://c3.unu.edu/blog/what-over-2-5-billion-daily-messages-reveal-about-how-people-use-chatgpt)
  - [Google Gemini in Chrome help](https://support.google.com/chrome/answer/16283624)
  - [Microsoft Edge blog](https://blogs.windows.com/msedgedev/?p=26190)
  - [Claude for Chrome](https://claude.com/blog/claude-for-chrome)
  - [Chromium glic_api.ts](https://chromium.googlesource.com/chromium/src/+/main/chrome/browser/resources/glic/glic_api/glic_api.ts)
  - [Google Chrome Gemini 3 blog](https://blog.google/products-and-platforms/products/chrome/gemini-3-auto-browse/)
- Prompt injection:
  - [Google Security blog](https://blog.google/security/architecting-security-for-agentic/)
  - [Simon Willison on Brave](https://simonwillison.net/2025/Oct/21/unseeable-prompt-injections/)
  - [BIPIA](https://arxiv.org/abs/2312.14197)
  - [AgentDojo](https://arxiv.org/abs/2406.13352)
- Long context:
  - [RULER](https://arxiv.org/abs/2404.06654)
  - [NoLiMa](https://arxiv.org/abs/2502.05167)
  - [Lost in the Middle](https://arxiv.org/abs/2307.03172)
  - [Michelangelo](https://arxiv.org/html/2409.12640v2)
  - [HELMET](https://arxiv.org/abs/2410.02694)
  - [LongBench v2](https://arxiv.org/abs/2412.15204)
- Documents, web tasks and abstention:
  - [MMLongBench-Doc](https://arxiv.org/abs/2407.01523)
  - [ChartQA](https://arxiv.org/abs/2203.10244)
  - [GAIA](https://arxiv.org/abs/2311.12983)
  - [BrowseComp](https://arxiv.org/html/2504.12516v1)
  - [SQuAD 2.0](https://arxiv.org/abs/1806.03822)
  - [CREPE](https://arxiv.org/abs/2211.17257)
- Instruction following and length:
  - [IFEval](https://arxiv.org/abs/2311.07911)
  - [Length-controlled AlpacaEval](https://arxiv.org/abs/2404.04475)
- Judges and statistics:
  - [Zheng et al., MT-Bench](https://ar5iv.labs.arxiv.org/html/2306.05685)
  - [Panickssery et al.](https://arxiv.org/html/2404.13076)
  - [PoLL](https://arxiv.org/html/2404.18796)
  - [Thakur et al.](https://arxiv.org/html/2406.12624)
  - [Arena-Hard](https://arxiv.org/html/2406.11939)
  - [LMSYS style control](https://lmsys.org/blog/2024-08-28-style-control/)
  - [Miller, Adding Error Bars to Evals](https://arxiv.org/html/2411.00640v1)
  - [Hamel Husain](https://hamel.dev/blog/posts/llm-judge/)
  - [Eugene Yan](https://eugeneyan.com/writing/llm-evaluators/)

Added in this report (web lookups for gaps the notes listed):

- [AbstentionBench, Kirichenko et al. 2025](https://arxiv.org/abs/2506.09038)
- [SimpleQA, Wei et al. 2024](https://arxiv.org/pdf/2411.04368)
- [OpenHuEval (SimpleQA F-score formula)](https://arxiv.org/pdf/2503.21500)
- [Saito et al. 2023, verbosity bias](https://arxiv.org/abs/2310.10076)
