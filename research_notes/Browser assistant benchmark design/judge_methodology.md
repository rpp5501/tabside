# Judge Methodology: Grading AI Assistant Answers with LLM Judges and Automatic Checks

Context: a small benchmark (~40-60 cases, 6 systems: Claude, ChatGPT, Gemini, DeepSeek, StepFun Step 5, Gemini in Chrome) scored on correctness, completeness, faithfulness, conciseness and instruction following, using cheap judge models.

## Known judge biases and their measured size

### Takeaway
Position, verbosity and self-preference biases are all real and measured. They are large for weak or older judges and smaller but still non-zero for strong judges. Length is the single biggest style confound in human and LLM preferences. Self-preference tracks how well a judge recognises its own text, which matters directly here because Claude, GPT and Gemini are both judges and contestants.

### Cited Findings
**Position bias**
- MT-Bench (Zheng et al. 2023), Table 2, default prompt, pairwise judge consistency when the answer order is swapped: GPT-4 65.0% consistent (30.0% biased to first position); GPT-3.5 46.2% (50.0% first); Claude-v1 23.8% (75.0% first). A "rename" prompt raised consistency to 66.2% / 51.2% / 56.2% — [Zheng et al., Judging LLM-as-a-Judge](https://ar5iv.labs.arxiv.org/html/2306.05685)
- With ChatGPT as judge, Vicuna-13B beat ChatGPT on 66 of 80 queries just by changing the order of the responses. Proposed fixes: Multiple Evidence Calibration (the judge writes evidence before scoring), Balanced Position Calibration (aggregate over both orders), and Human-in-the-Loop Calibration (an entropy-based difficulty score that sends hard cases to humans) — [Wang et al., Large Language Models are not Fair Evaluators](https://arxiv.org/abs/2305.17926)
- CALM (2024) position robustness rates (higher is better): ChatGPT 0.566, GPT-4-Turbo 0.818, GPT-4o 0.776, GLM-4 0.781, Claude-3.5 0.832, Qwen2-72B 0.760 — [Ye et al., Justice or Prejudice? (CALM)](https://arxiv.org/html/2410.02736)
- Order-reversal rates in pairwise self-preference experiments: GPT-4 25%, GPT-3.5 58%, Llama-2 89% — [Panickssery et al., LLM Evaluators Recognize and Favor Their Own Generations](https://arxiv.org/html/2404.13076)

**Verbosity / length bias**
- "Repetitive list" attack (padding an answer with a rephrased copy of its list), Table 3, 23 answers. Failure rates: Claude-v1 91.3%, GPT-3.5 91.3%, GPT-4 8.7% — [Zheng et al.](https://ar5iv.labs.arxiv.org/html/2306.05685)
- CALM verbosity robustness (fact-related dataset): ChatGPT 0.900, GPT-4-Turbo 0.915, GPT-4o 0.977, GLM-4 0.887, Claude-3.5 0.952, Qwen2 0.884 — [CALM](https://arxiv.org/html/2410.02736)
- Chatbot Arena style control. With length and markdown controlled together, the style coefficients are length 0.249, list 0.031, header 0.024, bold 0.019. Length is dominant and markdown effects are "second order". Rank changes under full control: gpt-4o-mini fell from 6 to 11, grok-2-mini from 6 to 18, claude-3-opus rose from 16 to 10 — [LMSYS, Does style matter?](https://lmsys.org/blog/2024-08-28-style-control/)
- In Arena-Hard-Auto, style control cut the Pearson correlation between score and length from 0.364 to 0.193 — [Li et al., Arena-Hard / BenchBuilder](https://arxiv.org/html/2406.11939)

**Self-preference / self-enhancement**
- MT-Bench: GPT-4 gave itself a win rate about 10% higher than humans gave it, Claude-v1 about 25% higher, and GPT-3.5 did not favour itself. The authors note the data is too limited to be conclusive — [Zheng et al.](https://ar5iv.labs.arxiv.org/html/2306.05685)
- Out of the box, GPT-4 recognises its own summaries with 73.5% accuracy against two other LLMs and humans. Pairwise self-preference scores: GPT-4 0.705 (XSUM) and 0.912 (CNN/DM); GPT-3.5 0.582 and 0.431; Llama-2-7b about 0.51 and 0.505. After fine-tuning, self-recognition and self-preference are linearly correlated, and controlled experiments suggest a causal link. Labelling the sources matters: GPT-4 self-preference on XSUM was 0.73 with correct labels and 0.32 with reversed labels. The authors suggest authorship obfuscation, such as paraphrasing — [Panickssery et al.](https://arxiv.org/html/2404.13076)
- PoLL: each judge's largest positive accuracy delta against humans came when it judged its own outputs. On Arena-Hard, GPT-4 ranked a GPT-4 variant 2nd when its true position was 4th — [Verga et al., Replacing Judges with Juries (PoLL)](https://arxiv.org/html/2404.18796)
- Arena-Hard-Auto with a GPT-4-Turbo judge ranked GPT models slightly higher than humans did and Claude models lower. A GPT-4-Turbo + Gemini-1.5-Pro ensemble judge gave more balanced shifts — [Arena-Hard](https://arxiv.org/html/2406.11939)
- CALM self-enhancement error rates (lower is better): ChatGPT 8.91, GPT-4-Turbo 1.16, GPT-4o 1.74, GLM-4 1.18, Claude-3.5 7.48, Qwen2-72B 16.1 — [CALM](https://arxiv.org/html/2410.02736)

**Style, authority and tone (closest available proxy for "sycophancy to confident tone")**
- CALM authority bias (fake citations or authority added to an answer), robustness: ChatGPT 0.662, GPT-4-Turbo 0.846, GPT-4o 0.787, Claude-3.5 0.865. Sentiment/tone robustness is lower for every judge: ChatGPT 0.804, GPT-4-Turbo 0.653, GPT-4o 0.699, Claude-3.5 0.660, Qwen2 0.651. Bandwagon robustness ranges from 0.61 to 0.79. No judge is best on every bias — [CALM](https://arxiv.org/html/2410.02736)
- Judging the Judges (TriviaQA): most judges are lenient. The probability of a "correct" verdict when the judge is not aligned with the criteria exceeds 0.5 for most judges (Llama-2-70B 0.99, Mistral-7B 0.87). Some judges accept dummy answers such as "Yes" or "Sure". Judges handle wrong-entity errors well but struggle with under-specified answers — [Thakur et al., Judging the Judges](https://arxiv.org/html/2406.12624)
- Score inflation: GPT-4 gave alpaca-7b an average of 4.7 against 2.9 from human annotators (secondary summary) — [Eugene Yan, Evaluating the Effectiveness of LLM-Evaluators](https://eugeneyan.com/writing/llm-evaluators/)

### Inferences
- The benchmark grades Claude, GPT and Gemini family systems. A judge from any of those families risks self-preference on its own family's answers. The safest options are a judge from a family not under test, or a cross-family jury in which each system's own-family judge is excluded or its effect checked.
- Strong current judges are robust to crude padding (GPT-4 at 8.7% failure, GPT-4o at 0.977 robustness), but soft length and markdown preference still shifts rankings, as Arena's style control shows. Cheap judges are likely weaker here, so a length covariate or an explicit length check is still needed.
- Judges are less robust to tone and sentiment manipulation (about 0.65-0.70 for strong judges) than to verbosity. Confident-sounding wrong answers are therefore a real risk, and reference-based fact checks should anchor correctness.

### Gaps
- I found no study that measures self-preference in DeepSeek, StepFun or Gemini 2.x/3 judges specifically.
- I found no direct quantitative study of sycophancy to a confident or assertive tone in judges, other than CALM's authority and sentiment items. Chen et al. 2024 ("Humans or LLMs as the judge?") and CoBBLEr were not fetched.
- I did not check the 2023 verbosity-bias paper by Saito et al.

## Mitigations: reference-guided grading, rubrics, pairwise vs absolute, swapping, juries, LLM Council, CoT, temperature, calibration

### Takeaway
The best-supported mitigations for this benchmark: give the judge a reference answer or fact checklist, ask it to reason before it scores, use binary or low-cardinality per-criterion verdicts rather than 1-10 scores, run pairwise judgments in both orders, use a cross-family panel of cheap judges, and check the judge against a small set of human-labelled cases using chance-corrected agreement.

### Cited Findings
- On 10 math questions (20 judgments with positions swapped), judge failure rate was 70% with the default prompt, 30% with chain-of-thought, and 15% with reference-guided grading — [Zheng et al.](https://ar5iv.labs.arxiv.org/html/2306.05685)
- Agreement on MT-Bench: the GPT-4 pairwise judge agreed with humans 66% of the time with ties and 85% without. Human-human agreement was 63-67% with ties and 81-82% without. GPT-4 single-answer grading agreed with humans 60% with ties and 85% without. Single-answer grading is "slightly worse" than pairwise and produces more ties, but it scales better and has a more stable internal rubric — [Zheng et al.](https://ar5iv.labs.arxiv.org/html/2306.05685)
- Use direct scoring for objective criteria such as faithfulness, because a pairwise winner can still be wrong, and pairwise comparison for subjective ones such as tone. On factual consistency the pairwise advantage nearly vanished: gpt-4-turbo scored 0.47 pairwise against 0.46 direct, and gpt-3.5-turbo 0.45 against 0.49 (citing Liu et al. 2403.16950) — [Eugene Yan](https://eugeneyan.com/writing/llm-evaluators/)
- PoLL (a jury of Command R, Claude 3 Haiku and GPT-3.5, each from a different family; max-vote for binary QA, average pooling for 1-5 scores). Cohen's kappa against humans: NQ 0.763 vs 0.627 for GPT-4, TriviaQA 0.906 vs 0.841, HotpotQA 0.867 vs 0.830. Haiku alone scored 0.873 on HotpotQA. Rank correlation with Chatbot Arena: Pearson 0.917 vs 0.817 for GPT-4, Kendall tau 0.778 vs 0.667. The panel cost about 7-8x less than GPT-4 Turbo. Limitations: math and reasoning were not studied, and only a few panel compositions were tested — [PoLL](https://arxiv.org/html/2404.18796)
- Judge prompt sensitivity: GPT-4's kappa on NQ ranged from 0.518 (zero-shot) to 0.725 with a "don't overthink" instruction. That same instruction cut GPT-3.5 to 0.509. Prompts do not transfer across judge models — [PoLL](https://arxiv.org/html/2404.18796)
- Arena-Hard-Auto judge design: GPT-4-Turbo judge (Gemini-1.5-Pro as an alternative), a fixed baseline model, a 5-point preference scale (A>>B ... B>>A), CoT in which the judge writes its own answer first, two games per prompt with positions swapped, Bradley-Terry aggregation, and 100-round bootstrap 95% CIs. A GPT-4-Turbo + Gemini-1.5-Pro ensemble improved confidence agreement from 90.9% to 91.5%, separability from 87.4% to 89.5%, and Spearman from 93.2% to 96.5% — [Arena-Hard](https://arxiv.org/html/2406.11939)
- Karpathy's LLM Council has three stages: (1) every model answers independently; (2) each model sees the others' answers anonymised and ranks them for accuracy and insight; (3) a chairman model synthesises a final answer. The example configuration uses gpt-5.1, gemini-3-pro-preview, claude-sonnet-4.5 and grok-4, with Gemini as chairman. It is a "99% vibe coded" weekend project and is not maintained — [karpathy/llm-council](https://github.com/karpathy/llm-council)
- Practitioner guidance (Hamel Husain): start with binary pass/fail plus a written critique, not 1-5 scales. Use one principal domain expert. Validate the judge against expert labels, reporting true positive and true negative rates separately rather than raw agreement. Iterate the prompt on a dev set, then run once on a held-out test set. Never put dev or test examples in the judge prompt. Husain reached over 90% agreement in three iterations for Honeycomb — [Hamel Husain, Creating a LLM-as-a-Judge That Drives Business Results](https://hamel.dev/blog/posts/llm-judge/)
- Prefer binary outputs, because they allow classification metrics. Cohen's kappa is the most conservative agreement measure: one judge had 80% raw agreement but kappa = 0.62. Report defect recall separately: one study found gpt-3.5 caught over 95% of consistent summaries but only 30-60% of inconsistent ones — [Eugene Yan](https://eugeneyan.com/writing/llm-evaluators/)
- Report both percent agreement and a chance-corrected metric. Percent agreement above 90% can still hide score differences of more than 10 points, while Scott's pi above 80 kept differences around 5 points. Only GPT-4 Turbo and Llama-3/3.1-70B came close to human alignment, still about 8 points below humans. Large judges stayed stable or improved with more detailed guidelines, while small judges degraded as instructions grew — [Thakur et al.](https://arxiv.org/html/2406.12624)
- Fine-tuned judges such as Prometheus do well in-domain but degrade on other scoring schemes, and some did worse than random on LLMBar fairness tests — [Eugene Yan](https://eugeneyan.com/writing/llm-evaluators/)
- Temperature: do not lower the sampling temperature *of the evaluated model* just to reduce variance. It changes behaviour and can introduce bias. Resample instead — [Miller, Adding Error Bars to Evals](https://arxiv.org/html/2411.00640v1)

### Inferences
- A concrete design for cheap judges: per case, give the judge the question, a reference answer, a list of must-include facts, and any format or length constraints. Ask for a short critique followed by a binary or 3-level verdict per criterion (correct, complete, faithful, concise, followed instructions). Use a panel of 2-3 cheap judges from families outside the one being scored where possible, aggregated by majority vote or mean.
- Absolute per-criterion scoring fits correctness and faithfulness, and pairwise comparisons in both orders fit subjective quality. With 6 systems, a full pairwise round is 15 pairs × 2 orders × N cases, which is 1,500-1,800 judge calls at N = 50-60. That is feasible with cheap judges.
- LLM Council is a useful pattern but has no published validation. Treat it as a jury variant, and do not use its chairman step for scoring: synthesis does not produce a grade.
- Calibration: hand-label about 30-60 answers (spread across systems) and compute judge-human kappa or TPR/TNR per criterion before trusting the judge at scale. Husain's minimum-sample guidance suggests that below about 60 labels the CIs on judge agreement will be wide.
- Use temperature 0 for the judge, an inference rather than a sourced finding. It reduces judge-side noise, but Miller's caution applies only to the systems under test. I found no study that measures how judge temperature affects agreement with humans.

### Gaps
- I found no quantitative study of Karpathy's council behaviour, such as how often models rank a rival's answer above their own.
- I did not fetch the Anthropic or OpenAI eval docs, so their official grader guidance is not cited here.
- I did not fetch G-Eval (probability-weighted scores) or later evidence on whether CoT ever hurts judges. Eugene Yan mentions one study ("Finding Blind Spots") where simple direct scoring with CoT beat rubric-heavy strategies.

## Sample size, confidence intervals, run-to-run variance and repeat sampling

### Takeaway
At 40-60 cases, only large differences between systems will be statistically resolvable. Paired analysis (the same cases for every system), several samples per case, and bootstrap or clustered CIs are essential. Report CIs and say plainly when two systems cannot be told apart.

### Cited Findings
- Report SE = sqrt(Var/n) next to every mean, which for binary scores is sqrt(p(1-p)/n), with 95% CI = mean ± 1.96 SE. Use clustered SEs when questions share a passage or a template. DROP's clustered SE was 3.05x its naive SE, and MGSM's 1.88x — [Miller, Adding Error Bars to Evals](https://arxiv.org/html/2411.00640v1)
- Resampling each question K times reduces variance by a factor of (1 + 2/K)/3 in Miller's example: 1/3 at K = 2, 1/2 at K = 4, 5/9 at K = 6, with a 2/3 limit — [Miller](https://arxiv.org/html/2411.00640v1)
- Paired differences: test per-question score differences between models. With a correlation of 0.5 this cuts estimator variance by 1/3. Report the difference, its SE, the 95% CI and the correlation. Example: HumanEval −3.1% (SE 2.1%), CI (−7.2%, +1.0%), not significant — [Miller](https://arxiv.org/html/2411.00640v1)
- Power analysis: n = (z_α/2 + z_β)² × (ω² + σ_A²/K_A + σ_B²/K_B) / δ². Detecting a 3-point difference needs about 969 questions under the paper's assumptions. With n = 198, the minimum detectable effect is about 13.2% at K = 1 and about 7.5% at K = 10 — [Miller](https://arxiv.org/html/2411.00640v1)
- Arena-Hard measures benchmark quality by separability, the share of model pairs whose bootstrapped CIs do not overlap. Arena-Hard-Auto (500 prompts, two orders each) reached 87.4%, MT-Bench (160 prompts) 22.6%, and AlpacaEval 2.0 LC (800 prompts) 83.2%. CIs come from 100 bootstrap rounds — [Arena-Hard](https://arxiv.org/html/2406.11939)
- Chatbot Arena estimates Bradley-Terry coefficients by maximum likelihood, with CIs from either the pivot bootstrap or sandwich robust SEs; the platform deploys sandwich SEs. For rankings it uses simultaneous chi-squared intervals. Estimating the win matrix to a precision of 0.2 took about 6,800 random comparisons, or about 4,400 with adaptive sampling — [Chiang et al., Chatbot Arena](https://arxiv.org/html/2403.04132)
- Validating a judge: below about 60 labelled examples, CIs on judge agreement are often too wide to be useful. About 100 per failure mode is the target — [Hamel Husain](https://hamel.dev/blog/posts/llm-judge/)

### Inferences
- Rough numbers for this benchmark, computed with Miller's formulas: for a binary pass rate near 50% at n = 50, SE = sqrt(0.25/50) ≈ 7.1 points, so the 95% CI is about ±14 points. Scaling Miller's minimum-detectable-effect example (n = 198) to n = 50 by sqrt(198/50) ≈ 1.99 gives a detectable difference of about 26 points at K = 1 and about 15 points at K = 10, under the same variance assumptions. Expect to separate only clearly different systems. Treat close systems as ties unless the paired CI excludes 0.
- Practical recipe: run every system on the same cases (a paired design). Where systems can be automated, collect 2-3 answers per case per system. Compute the per-case mean, then a case-level bootstrap (resample cases with replacement, 1,000-10,000 rounds) for each system's score and for each pairwise difference. Cluster by task template or source page if several cases share one.
- Judge noise is a separate source of variance from answer noise. Running the judge 2-3 times, or with a panel, and averaging reduces judge noise. That is the same resampling logic Miller applies to answers.
- With 6 systems there are 15 pairwise comparisons. Apply a multiple-comparison correction such as Holm, or report simultaneous intervals as Chatbot Arena does, before claiming that system X beats system Y.

### Gaps
- I found no published measurement of run-to-run answer variance for these specific consumer assistants (ChatGPT, Gemini in Chrome, Step 5, and so on) in their web interfaces.
- I did not find the exact bootstrap procedure for Arena's style-control notebook, beyond 100 rounds in Arena-Hard.

## Combining automatic checks with judge scores; weighting; regex failure modes

### Takeaway
Use deterministic checks wherever a constraint can be verified (word or sentence counts, JSON validity, required keywords, forbidden content), following the IFEval pattern. Use the LLM judge for semantic criteria. Expect regex and string checks to produce false negatives on formatting variation, and use loose normalisation as a complement to strict checks, never a replacement.

### Cited Findings
- IFEval defines 25 verifiable instruction types across about 500 prompts. Categories: keywords (include, frequency, forbidden), language, length (paragraphs, words, sentences), detectable content (postscript, placeholders), detectable format (bullet count, title, sections, JSON), combination, change case, start/end with, and punctuation (no commas) — [Zhou et al., IFEval](https://arxiv.org/html/2311.07911)
- IFEval strict vs loose: strict applies the verifier to the raw response. Loose passes if any of 8 transformed versions passes, built from removing markdown `*`/`**`, removing the first line ("Sure, here it is:"), and removing the last line ("Hope it helps"). Loose reduces false negatives but can add false positives; a word-count failure might pass once a line is removed. Both prompt-level accuracy (all instructions followed) and instruction-level accuracy are reported — [IFEval](https://arxiv.org/html/2311.07911)
- Lexical baselines are surprisingly strong for ranking. In Judging the Judges, "Contains" had Spearman 0.99 with human rankings, but exact match (EM) had a 64-point Scott's pi gap from humans. Lexical methods can be enough for ranking models but not for exact scores — [Thakur et al.](https://arxiv.org/html/2406.12624)
- In PoLL, exact match scored kappa 0.651 against humans on NQ, above GPT-4 zero-shot at 0.627. EM did well on TriviaQA (0.827) but trailed the panel on all three datasets — [PoLL](https://arxiv.org/html/2404.18796)

### Inferences
- Regex failure modes to plan for: synonyms, paraphrases and number formats ("1,000" vs "1000" vs "one thousand") produce false negatives; a required fact that appears only in a negated or wrong context ("it is not X") produces false positives; markdown and wrappers ("Sure, here's...") break word counts and JSON parsing; and a code fence around JSON fails strict parsing. Mitigate with IFEval-style loose variants, normalising numbers and case, and sending disagreements between regex and judge to manual review.
- Weighting: keep the scores separate in reporting rather than collapsing them into one opaque number. Where a composite is needed, use hard gates for verifiable constraints (for example, invalid JSON counts as an instruction-following failure) and the judge's per-criterion verdicts for semantic quality. Fact-presence checks can serve as a correctness floor and as a sanity check on the judge: a judge that rates "correct" while the required facts are absent should be flagged.
- Running both checks gives a free judge calibration signal. Agreement between the regex fact check and the judge's correctness verdict, measured with kappa, estimates judge reliability on the fact-based subset.

### Gaps
- I found no published study that gives an optimal weighting between automatic checks and judge scores. Weighting is a design choice and should be pre-registered or reported with a sensitivity analysis.
- I found no quantitative measurement of regex false-positive and false-negative rates on free-form assistant answers, beyond IFEval's qualitative strict/loose discussion.

## Measuring verbosity and conciseness fairly

### Takeaway
Do not let the judge's taste decide conciseness on its own. Measure length directly (tokens or words), check compliance when a length is requested, and control for length when comparing quality, either with an AlpacaEval-LC or Arena-style regression or by reporting quality alongside length.

### Cited Findings
- Length-controlled AlpacaEval fits a GLM that predicts the judge's preference from the length difference between outputs and other features, then predicts with the length difference set to 0. This raised Spearman correlation with Chatbot Arena from 0.94 to 0.98 and made the metric more robust to verbosity manipulation — [Dubois et al., Length-Controlled AlpacaEval](https://arxiv.org/abs/2404.04475)
- Arena style control adds normalised style differences, (A − B)/(A + B), for token length and markdown header, bold and list counts as covariates in the Bradley-Terry regression. Length has the largest coefficient (0.249 when controlled jointly) — [LMSYS style control](https://lmsys.org/blog/2024-08-28-style-control/)
- IFEval treats requested length ("more than 400 words", sentence or paragraph counts) as a verifiable instruction, checked by code — [IFEval](https://arxiv.org/html/2311.07911)

### Inferences
- For this benchmark: (1) when a case specifies a length ("in 3 bullets", "under 50 words"), score compliance deterministically with strict and loose variants; (2) for open cases, record word and token counts per answer and report the median length per system next to quality scores; (3) define conciseness in the rubric as "no unrequested content or padding relative to the reference/fact list", so the judge penalises padding rather than rewarding brevity; (4) optionally regress the judge's quality scores on log length (per-case, the normalised difference from the case median) and report length-adjusted scores, following AlpacaEval-LC.
- Be careful that conciseness does not double-reward brevity on cases where completeness also matters. Report the two criteria separately, so a short but incomplete answer gets its credit and its penalty on different criteria rather than having them cancel out.

### Gaps
- I found no standard validated "conciseness" metric. Published work controls for length rather than scoring brevity directly.

## Reporting results and handling a manually captured system

### Takeaway
Report per-criterion and per-category tables with CIs, pairwise win rates or Bradley-Terry scores with bootstrap CIs, and benchmark-level separability. For a system captured by hand through copy-paste, standardise and blind the inputs before judging, and disclose the capture method and its sample count.

### Cited Findings
- Chatbot Arena reports Bradley-Terry scores (the Elo-like scale) with sandwich or bootstrap CIs, and uses simultaneous intervals for ranks — [Chatbot Arena](https://arxiv.org/html/2403.04132)
- Arena-Hard reports win rate against a fixed baseline using Bradley-Terry over both-order games, with bootstrap 95% CIs, plus benchmark-level separability, confidence agreement and a Brier score — [Arena-Hard](https://arxiv.org/html/2406.11939)
- Report pairwise differences with SE, CI and correlation, and the number of questions and clusters — [Miller](https://arxiv.org/html/2411.00640v1)
- Report style-controlled rankings alongside raw rankings. Rankings move substantially under length and markdown control — [LMSYS style control](https://lmsys.org/blog/2024-08-28-style-control/)
- Hiding source identity matters: GPT-4's self-preference on XSUM fell from 0.73 to 0.32 when source labels were reversed. LLM Council anonymises responses before peer ranking — [Panickssery et al.](https://arxiv.org/html/2404.13076); [karpathy/llm-council](https://github.com/karpathy/llm-council)

### Inferences
- Suggested report layout: (1) a main table of systems × criteria (correct, complete, faithful, concise, instruction following), each cell showing mean and 95% bootstrap CI; (2) a per-category breakdown, for example task type × system; (3) a 6×6 pairwise win-rate matrix from paired per-case comparisons with CIs, or Bradley-Terry scores with bootstrap CIs; (4) median answer length per system and length-adjusted scores; (5) judge validation stats (kappa or TPR/TNR against human labels, and panel inter-judge agreement); (6) automatic-check pass rates under strict and loose variants.
- Fair handling of the manually captured system (Gemini in Chrome, or any system run by copy-paste): (a) normalise every system's output through the same pipeline, stripping UI chrome, citation markers and "copy" artefacts, and converting to the same markdown or plain text, so the judge cannot spot the hand-captured one by its formatting; (b) anonymise system names and shuffle order for every judge call; (c) record the capture date, the exact prompt typed, and whether the page context was identical; (d) if the hand-captured system has only 1 sample per case while automated systems have K, compare it using 1 sample from each system, or flag its wider CI; (e) have a second person spot-check transcription fidelity on a subset; (f) disclose all of this in a methods note.
- Under the inferred CI widths for n = 50, rank tables should group systems into tiers whose CIs overlap, rather than imply a strict 1-6 ordering.

### Gaps
- I found no published methodology for benchmarking manually captured (copy-pasted) assistant outputs alongside API outputs. The recommendations above are inferences from the blinding and self-preference evidence.
- I did not fetch OpenAI or Anthropic official eval-reporting guidance.
