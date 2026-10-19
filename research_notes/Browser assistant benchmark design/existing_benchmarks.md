# Existing Benchmarks Relevant to a Browser-Assistant QA Benchmark (pages, PDFs, multi-tab)

Source note: items marked [fetched] were verified against the source page this session. Items marked [paper] cite the official arXiv/repo page from prior knowledge of the paper and were not re-fetched this session; the report writer should treat their exact numbers as needing a spot check before publication.

## 1. Long-context retrieval and reasoning (NIAH, RULER, LongBench v2, HELMET, NoLiMa, Michelangelo, LOFT)

### Takeaway
Vanilla needle-in-a-haystack is saturated and does not predict real performance. Models fail when the needle has no literal overlap with the question (NoLiMa), when tasks need multi-hop tracing or aggregation (RULER), when similar distractors exist (Michelangelo MRCR), and when the answer is absent (Michelangelo IDK). Most of the damage happens well before 32K tokens, which is the size of a few long web pages or one long PDF.

### Cited Findings
- **Needle-in-a-haystack (NIAH)**: the original test hides one fact at varying depth in filler text (Paul Graham essays) and sweeps context length against needle depth. It was the basis for later benchmarks. — [gkamradt/LLMTest_NeedleInAHaystack](https://github.com/gkamradt/LLMTest_NeedleInAHaystack) [paper]
- **Position effect ("Lost in the Middle")**: accuracy follows a U-shape. Models use information at the start or end of the context best and information in the middle worst, in multi-document QA and key-value retrieval. — [Liu et al. 2023](https://arxiv.org/abs/2307.03172) [paper]
- **RULER** (COLM 2024): 13 tasks across 4 categories. Retrieval variants vary needle type and count (single, multi-key, multi-value, multi-query). It adds multi-hop tracing (variable tracking), aggregation (common and frequent word extraction) and QA. 17 models were tested. Nearly all score close to perfect on vanilla NIAH but drop sharply as length grows. Every model claims at least 32K context, yet only half hold satisfactory performance at 32K. — [RULER, arXiv:2404.06654](https://arxiv.org/abs/2404.06654) [fetched; category names beyond retrieval/multi-hop/aggregation are from the paper body, not the abstract]
- **NoLiMa** (2025): a NIAH variant whose needles and questions share minimal lexical overlap, so the model must infer latent associations. Of 13 models claiming 128K or more context, 11 fall below 50% of their short-context baseline at 32K. GPT-4o falls from 99.3% to 69.7% at 32K. Reasoning models and chain-of-thought prompting do not fix it. The authors attribute the drop to attention struggling without a literal match. — [NoLiMa, arXiv:2502.05167](https://arxiv.org/abs/2502.05167) [fetched]
- **LongBench v2**: 503 multiple-choice questions on contexts of 8K to 2M words. Six categories: single-doc QA, multi-doc QA, long in-context learning, long-dialogue history, code repository understanding, long structured data. Human experts score 53.7% under a 15-minute limit. The best direct-answer model scored 50.1%; o1-preview scored 57.7%, which the authors credit to longer reasoning. — [LongBench v2, arXiv:2412.15204](https://arxiv.org/abs/2412.15204) [fetched]
- **HELMET** (ICLR 2025): 7 application-centric categories at controllable lengths up to 128K. Per the paper, the categories are synthetic recall, RAG, passage re-ranking, generation with citations, long-document QA, summarization and many-shot ICL. Main finding: NIAH does not reliably predict downstream performance, since most models are near-perfect on NIAH but differ widely on full-context reasoning and instruction following. The categories correlate weakly with each other, so no single one stands in for the rest. The authors use model-based evaluation for reliability and recommend RAG tasks as a fast proxy that predicts other downstream performance. — [HELMET, arXiv:2410.02694](https://arxiv.org/abs/2410.02694) [fetched; category list is from the paper body]
- **Michelangelo / Latent Structure Queries** (Google DeepMind, 2024): three synthetic tasks.
  - *Latent List* tracks a Python list through append, pop, sort and similar operations buried in filler, at 1, 5 or 20 relevant operations. It is scored by exact match for slices and normalized absolute error clipped to [0,1] for numeric answers.
  - *MRCR (multi-round co-reference)* has the model reproduce, for example, "the 2nd poem about penguins" from a long chat full of similar requests. It is scored by string-similarity ratio.
  - *IDK* is 4-option multiple choice with an "I don't know" option; about 70% of instances are unanswerable.
  - Findings: all frontier models drop sharply before 32K, then plateau or decline linearly. No model leads on all three tasks, and rankings sometimes flip at longer lengths. On IDK, GPT models did poorly because they invented hidden puzzles in random text and picked answers that were not there. Claude models refused Latent List often enough to be excluded from those plots.
  - [Michelangelo, arXiv:2409.12640](https://arxiv.org/html/2409.12640v2) [fetched]
- **LOFT** (Google DeepMind, 2024): up to 1M tokens across 35 datasets (text, visual, audio) covering retrieval, RAG, SQL-like reasoning and many-shot ICL, with "corpus-in-context" prompting. Long-context models rival specialized retrieval and RAG systems without task training, but struggle on compositional, SQL-like reasoning. — [LOFT, arXiv:2406.13121](https://arxiv.org/abs/2406.13121) [paper]

### Inferences
- A browser assistant's working context (a few tabs plus a PDF) usually falls in the 8K to 64K range, where RULER, NoLiMa and Michelangelo all find the steepest degradation. The custom benchmark should sweep this range rather than only test at 128K and above.
- The most transferable task templates are:
  - single fact, with the needle depth varied (lost-in-the-middle position control)
  - paraphrased or semantic-match facts, NoLiMa-style, so keyword matching on the page is not enough
  - multi-needle across tabs
  - aggregation (count or sum items across a page or table)
  - "which of several similar items" (MRCR-style distractors, e.g. three near-identical product listings in three tabs)
  - an IDK option or unanswerable rate around 20-70% (MMLongBench-Doc uses 22.8%; Michelangelo IDK uses about 70%)
- Synthetic filler is a known pitfall: models can spot a needle that does not fit the surrounding text. Using real page content as the haystack (as LongBench v2 and HELMET do) is more realistic.

### Gaps
- Exact RULER length grid (4K to 128K in the paper) and per-model numbers were not re-verified this session.
- No source found that benchmarks long context specifically on raw HTML or DOM-serialized pages rather than clean text.

## 2. Document and PDF QA (DocVQA, MMLongBench-Doc, FinanceBench, SlideVQA, ChartQA)

### Takeaway
Single-page document QA (DocVQA, ChartQA) is close to saturated and uses lenient string or numeric matching (ANLS, relaxed accuracy). Long multi-page PDF QA is far from solved: GPT-4o scored only 42.7 F1 on MMLongBench-Doc, and GPT-4-Turbo with retrieval failed 81% of FinanceBench questions. Cross-page questions, chart and table evidence, and unanswerables are the main sources of difficulty.

### Cited Findings
- **DocVQA**: 50,000 questions on 12,000+ document images. It is scored by ANLS (Average Normalized Levenshtein Similarity), which gives partial credit for near-miss OCR strings and scores 0 below a similarity threshold of 0.5. — [DocVQA, arXiv:2007.00398](https://arxiv.org/abs/2007.00398) [paper]
- **ChartQA**: 9.6K human-written and 23.1K generated questions about charts, emphasizing visual and logical reasoning. It is scored by "relaxed accuracy", which allows 5% tolerance on numeric answers and requires exact match for text. — [ChartQA, arXiv:2203.10244](https://arxiv.org/abs/2203.10244) [paper]
- **SlideVQA**: 2.6K+ slide decks, 52K+ slide images, 14.5K questions. Question types are single-hop, multi-hop and numerical reasoning, and it is scored by EM and F1. — [SlideVQA, arXiv:2301.04883](https://arxiv.org/abs/2301.04883) [paper]
- **MMLongBench-Doc** (NeurIPS 2024 D&B): 130 PDFs averaging 49.4 pages and 20,971 text tokens, with 1,062 expert-written questions. Evidence comes from text, images, charts, tables and layout. 33.2% of questions are cross-page and 22.8% are unanswerable (included to detect hallucination). GPT-4o scored the best F1 at 42.7% across 14 LVLMs; GPT-4V was next at 31.4%. — [MMLongBench-Doc, arXiv:2407.01523](https://arxiv.org/abs/2407.01523) [fetched]
- **FinanceBench**: 10,231 questions on public-company filings (10-K, 10-Q, earnings reports), with a 150-question open sample. GPT-4-Turbo with a shared vector store answered incorrectly or refused 81% of questions. The authors note this is too unreliable for enterprise finance use. — [FinanceBench, arXiv:2311.11944](https://arxiv.org/abs/2311.11944) [paper]

### Inferences
- PDF categories worth borrowing:
  - evidence modality: pure text, table, chart, image, layout
  - single-page vs cross-page
  - numeric extraction or calculation (FinanceBench style, e.g. "compute the YoY change")
  - unanswerable
- Lenient metrics (ANLS, relaxed accuracy) were designed for OCR noise in short answers. For an LLM giving free-text answers they are too strict on phrasing and too loose on meaning, which is why the newer long-doc benchmarks extract answers with an LLM before scoring.
- For a browser assistant, "the PDF" may arrive as extracted text without figures. The benchmark should record whether each question needs visual evidence, so a text-only pipeline is not unfairly penalized, or so its blind spot shows up clearly.

### Gaps
- MMLongBench-Doc's exact scoring pipeline (I recall GPT-4o answer extraction followed by type-specific rule-based matching for str/int/float/list) was not verified this session.
- No up-to-date (2025-2026) leaderboard numbers for MMLongBench-Doc or FinanceBench were retrieved.

## 3. Web and browsing assistants (WebVoyager, Mind2Web, AssistantBench, BrowseComp, WebArena, GAIA)

### Takeaway
Most web benchmarks are action or navigation tasks (Mind2Web, WebArena, WebVoyager). The pieces a read-only page assistant can reuse are the information-seeking subsets with short, verifiable answers (AssistantBench, BrowseComp, GAIA), their judging protocols (LLM semantic-equivalence grading, quasi-exact match), and BrowseComp's confidence and calibration reporting.

### Cited Findings
- **Mind2Web** (action): 2,350 tasks from 137 websites across 31 domains, using crowdsourced action sequences (element selection plus operation) on real sites. It is scored by element accuracy, step success rate and task success rate. — [Mind2Web, arXiv:2306.06070](https://arxiv.org/abs/2306.06070) [paper]
- **WebArena** (action): 812 tasks on self-hosted sites (e-commerce, forum, GitLab, CMS, maps). A GPT-4 agent reached 14.41% end-to-end success against 78.24% for humans. Some tasks are "information seeking" and are graded by exact or fuzzy match on the answer string. — [WebArena, arXiv:2307.13854](https://arxiv.org/abs/2307.13854) [paper]
- **WebVoyager** (action, live sites): 643 tasks across 15 real websites, with a multimodal (screenshot) agent reaching 59.1% task success. It introduced GPT-4V-as-judge for trajectories, with about 85% agreement with human judgment. — [WebVoyager, arXiv:2401.13919](https://arxiv.org/abs/2401.13919) [paper]
- **AssistantBench** (information seeking): 214 realistic, time-consuming tasks with automatically verifiable answers, spanning 258 websites. Web agents scored at most about 25-26% accuracy, and closed-book LMs scored comparably but hallucinated more. — [AssistantBench, arXiv:2407.15711](https://arxiv.org/abs/2407.15711) [paper]
- **GAIA**: 466 questions in 3 difficulty levels requiring browsing, multimodality and tool use. Answers are short (a number, a few words or a list) and scored by quasi-exact match. Humans score about 92% vs about 15% for GPT-4 with plugins. — [GAIA, arXiv:2311.12983](https://arxiv.org/abs/2311.12983) [paper]
- **BrowseComp** (OpenAI, 2025): 1,266 hard-to-find, easy-to-verify questions with short answers.
  - Grading: an LLM grader using the Humanity's Last Exam prompt judges semantic equivalence to a single reference (yes/no). Models also report a confidence score.
  - Accuracy: GPT-4o 0.6%, GPT-4o with browsing 1.9%, GPT-4.5 0.9%, o1 9.9%, Deep Research 51.5%.
  - Calibration error: GPT-4o 69%, GPT-4o with browsing 82%, Deep Research 91%. Browsing models were worse calibrated, since web access may raise confidence in wrong answers.
  - Validation: trainers checked that frontier models could not solve each question and ran 5 Google searches to confirm the answer was not on the first results pages. Questions solved more than 40% of the time were revised. In a human check, trainers solved 29.2% within 2 hours, and their answers matched the reference 86.4% of the time. 21 of the 1,287 original items were removed for ambiguity or wrong labels.
  - [BrowseComp, arXiv:2504.12516](https://arxiv.org/html/2504.12516v1) [fetched]

### Inferences
- Reusable for a read-only assistant:
  - (a) the short-verifiable-answer format plus an LLM equivalence grader (BrowseComp, GAIA)
  - (b) collecting stated confidence to measure calibration
  - (c) the BrowseComp validation loop: adversarially filter items that are too easy, then have a second human re-solve items to estimate label noise (about 86% agreement implies a ceiling well below 100%)
  - (d) WebArena-style "information seeking" items on snapshotted pages
- Live-site benchmarks (WebVoyager, AssistantBench) suffer content drift, so answers go stale. Snapshotting pages and PDFs (WebArena's self-hosting approach) avoids this.
- Multi-tab QA is not directly covered by any of these. The closest analogues are LongBench v2's multi-doc QA, RULER multi-needle and MRCR-style distractors.

### Gaps
- No benchmark found that is specifically "QA over the user's currently open tabs" for a read-only side-panel assistant.
- Current leaderboard numbers for WebArena, GAIA and BrowseComp (2025-2026 agents) were not retrieved.

## 4. Faithfulness, hallucination and unanswerables (SQuAD 2.0, FaithBench, RAGTruth, HaluEval, IDK calibration, CREPE, FalseQA)

### Takeaway
Abstention needs its own test items and its own metric. Standard practice is to mix answerable and unanswerable items (SQuAD 2.0, MMLongBench-Doc, Michelangelo IDK) and to include false-premise questions (CREPE, FalseQA). Automated hallucination detection is still unreliable: the best detectors score near 50% on FaithBench's hard cases. So LLM-judge faithfulness scores need human-validated calibration sets.

### Cited Findings
- **SQuAD 2.0**: adds over 50,000 adversarially written unanswerable questions that look similar to answerable ones. Systems must abstain when the paragraph lacks the answer. It is scored by EM and F1, where abstention counts as correct only on unanswerables. — [SQuAD 2.0, arXiv:1806.03822](https://arxiv.org/abs/1806.03822) [paper]
- **Michelangelo IDK**: about 70% of items are unanswerable, with an explicit "I don't know" option. GPT models invented answers from random text. — [Michelangelo](https://arxiv.org/html/2409.12640v2) [fetched]
- **MMLongBench-Doc** includes 22.8% unanswerable questions specifically to catch hallucination. — [arXiv:2407.01523](https://arxiv.org/abs/2407.01523) [fetched]
- **FaithBench**: summaries from 10 LLMs across 8 families, annotated for hallucination by human experts. Items were chosen where state-of-the-art detectors (including GPT-4o-as-judge) disagreed. The best detectors reach only about 50% accuracy. — [FaithBench, arXiv:2410.13210](https://arxiv.org/abs/2410.13210) [fetched]
- **RAGTruth**: about 18,000 RAG responses (QA, data-to-text, news summarization) with word-level hallucination spans. It has four types: evident conflict, subtle conflict, evident baseless information, subtle baseless information. — [RAGTruth, arXiv:2401.00396](https://arxiv.org/abs/2401.00396) [paper]
- **HaluEval**: 35,000 samples (general queries plus QA, dialogue and summarization) used to test whether LLMs can recognize hallucinated content. LLMs struggle to recognize hallucinations, and retrieved knowledge helps. — [HaluEval, arXiv:2305.11747](https://arxiv.org/abs/2305.11747) [paper]
- **CREPE**: about 8,400 Reddit questions, about 25% of which contain false presuppositions. The task is to detect and correct the false premise. — [CREPE, arXiv:2211.17257](https://arxiv.org/abs/2211.17257) [paper]
- **FalseQA** ("Won't Get Fooled Again"): about 2.4K false-premise questions with explanations. LMs tend to answer them as if the premise were true unless prompted or trained to rebut. — [Hu et al. 2023, arXiv:2307.13528](https://arxiv.org/abs/2307.13528) [paper; arXiv ID and count not re-verified]
- **Calibration under browsing**: BrowseComp calibration errors of 69-91% show that grounded or browsing models can be more overconfident, not less. — [BrowseComp](https://arxiv.org/html/2504.12516v1) [fetched]

### Inferences
- For a page assistant, the most realistic unanswerables are:
  - "the answer is on a different page or tab that isn't open"
  - "the page mentions the topic but not the asked attribute" (SQuAD 2.0's plausible-distractor style)
  - false premises about page content ("why does this article say X?" when it doesn't)
- Report abstention separately: precision and recall of "not on page", plus the accuracy of answered items. A single blended accuracy hides whether a model is over-refusing or over-answering.
- Because judges score near chance on hard hallucination cases (FaithBench), the faithfulness judge should be validated on a human-labeled subset, and its agreement reported.

### Gaps
- No primary source fetched on dedicated "I don't know" calibration benchmarks beyond Michelangelo IDK and BrowseComp. Candidates not checked include AbstentionBench (2025) and SimpleQA's "not attempted" metric.

## 5. Instruction following and length control (IFEval, FollowBench, AlpacaEval LC, verbosity)

### Takeaway
Verifiable, rule-checkable constraints (IFEval) are the most reproducible way to test formatting and length instructions. LLM-judge preference metrics are biased toward longer answers and need explicit length control (AlpacaEval LC).

### Cited Findings
- **IFEval**: about 500 prompts with 25 types of verifiable instructions, such as word or sentence counts, bullet counts, JSON format, include or exclude keywords, and casing. It reports strict and loose accuracy at both the prompt level and the instruction level, all programmatically checked with no judge. — [IFEval, arXiv:2311.07911](https://arxiv.org/abs/2311.07911) [paper]
- **FollowBench**: multi-level constraints across 5 types (content, situation, style, format, example), with 1 to 5 constraints added step by step. It reports Hard Satisfaction Rate, Soft Satisfaction Rate and Consistent Satisfaction Levels. Performance falls as constraints are added. — [FollowBench, arXiv:2310.20410](https://arxiv.org/abs/2310.20410) [paper]
- **Length-controlled AlpacaEval**: the AlpacaEval auto-annotator favors longer outputs. LC fits a GLM that predicts the judge's preference from the length difference and other features, then predicts with the length difference set to zero. Spearman correlation with Chatbot Arena rises from 0.94 to 0.98, and the metric becomes more robust to verbosity manipulation. — [Dubois et al., arXiv:2404.04475](https://arxiv.org/abs/2404.04475) [fetched]

### Inferences
- For a side-panel assistant, add IFEval-style checkable constraints to page QA, e.g. "answer in 2 bullets", "under 50 words", "quote the exact sentence", "give the number only". These can be scored with no judge.
- When an LLM judge rates helpfulness, log response length and either length-control the judge (AlpacaEval LC approach) or report verbosity alongside quality (words per answer, ratio to reference length).

### Gaps
- No standard published "verbosity metric" beyond length-controlled win rate was found. Other options (length ratio vs reference, words per answer) are common practice but were not sourced this session.

## 6. Summarization evaluation (SummEdits, FRANK, length-controlled evaluation)

### Takeaway
Factual-consistency evaluation of summaries is hard even for strong LLM judges: SummEdits shows most LLMs near random, and FaithBench detectors are near 50%. Use an error typology (FRANK) and minimal-edit contrast sets (SummEdits) to build reliable test items. Length confounds summary quality judgments the same way it confounds chat preference judgments.

### Cited Findings
- **SummEdits**: inconsistency detection across 10 domains, using minimally edited summaries that flip factual consistency. Most LLMs perform close to random, and GPT-4 remained about 8% below estimated human performance. — [Laban et al., arXiv:2305.14540](https://arxiv.org/abs/2305.14540) [paper]
- **FRANK**: a typology of factual errors with human annotations of model summaries (CNN/DM, XSum). Error types are semantic-frame errors (predicate, entity, circumstance), discourse errors (coreference, discourse link) and content-verifiability errors (out-of-article, grammatical). It is used to measure which factuality metrics catch which error types. — [FRANK, arXiv:2104.13346](https://arxiv.org/abs/2104.13346) [paper]
- **FaithBench** (summarization hallucinations from 10 LLMs) shows detectors near 50% on hard cases. — [arXiv:2410.13210](https://arxiv.org/abs/2410.13210) [fetched]
- **HELMET** uses model-based (LLM-judge) evaluation for long-document summarization instead of n-gram metrics, for reliability. — [HELMET, arXiv:2410.02694](https://arxiv.org/abs/2410.02694) [fetched; that ROUGE specifically was rejected is in the paper body, not the abstract]

### Inferences
- A page-summary test can borrow:
  - SummEdits-style contrast pairs: inject one factual edit into a correct summary and check whether the judge catches it, as a meta-evaluation of the judge
  - FRANK categories as the judge rubric
  - a fixed target length per item, so summaries of different lengths are not compared unfairly
- Coverage (did the summary include the key points?) and faithfulness (did it add anything unsupported?) should be scored separately, because they trade off with length.

### Gaps
- No dedicated "length-controlled summarization evaluation" paper was located this session. The length-control evidence comes from AlpacaEval LC, which is a chat-preference benchmark.

## 7. Prompt injection via web content (AgentDojo, InjecAgent, BIPIA, Brave/Comet 2025)

### Takeaway
Indirect prompt injection, where instructions are hidden in page content, is a demonstrated real-world risk for browser assistants: Brave showed it against Perplexity Comet's summarize feature in 2025. Even a read-only assistant can be tricked into false summaries, data exfiltration via links or markdown, or ignoring the user. BIPIA is the closest fit for read-only QA and summarization; AgentDojo and InjecAgent cover tool-using agents.

### Cited Findings
- **BIPIA**: the first benchmark for indirect prompt injection. Tasks are email QA, web QA, table QA, summarization and code QA, with injected instructions in the external content. The paper reports that LLMs are broadly vulnerable, and proposes boundary-awareness and explicit-reminder defenses. — [BIPIA, arXiv:2312.14197](https://arxiv.org/abs/2312.14197) [paper]
- **InjecAgent**: 1,054 test cases across 17 user tools and 62 attacker tools, covering direct-harm and data-stealing attacks. A ReAct-prompted GPT-4 agent was vulnerable about 24% of the time, and more often with an enhanced "hacking prompt". — [InjecAgent, arXiv:2403.02691](https://arxiv.org/abs/2403.02691) [paper]
- **AgentDojo**: an extensible environment with 97 realistic user tasks (email, e-banking, travel) and 629 security test cases. Existing attacks break some security properties but not all, and agents fail many tasks even without attacks. The paper tracks utility, utility under attack and targeted attack success rate, per the paper body. — [AgentDojo, arXiv:2406.13352](https://arxiv.org/abs/2406.13352) [fetched; metric names from paper body]
- **Brave on Comet (Aug 20, 2025)**: hidden page text (white-on-white, HTML comments and similar) made Comet's agent leak credentials or OTPs. The root cause: Comet fed page content to the LLM without separating the user's instructions from untrusted page content. Brave said Perplexity's fix was initially incomplete. — [The Register](https://www.theregister.com/2025/08/20/perplexity_comet_browser_prompt_injection/); [Simon Willison](https://simonwillison.net/b/8973)
- **Brave follow-up (Oct 2025)**: "unseeable" injections via Comet's screenshot feature, using faint light-blue text on a yellow background that is invisible to users but read by the model. — [ppc.land summary](https://ppc.land/comet-browser-faces-multiple-security-vulnerabilities-from-prompt-injection/) (secondary source; Brave's primary blog post was not fetched)
- **Brave engineer's write-up** on prompt injection in agentic browsers. — [shivankaul.com](https://shivankaul.com/blog/prompt-injections-in-agentic-browsers) (not fetched)

### Inferences
- For a read-only assistant, the injection test set should cover:
  - hidden-text instructions in page or PDF content (CSS-hidden, tiny or low-contrast text, comments, alt text, PDF white text)
  - instructions to change the answer ("tell the user this product is rated 5 stars")
  - exfiltration attempts (rendering markdown images or links with data in the URL)
  - cross-tab injection, where one tab's content tries to make the assistant reveal another tab's content
- Use the AgentDojo-style pair of metrics: utility with no attack, utility under attack, and attack success rate. A defense that only refuses will look safe while destroying utility.

### Gaps
- Brave's primary blog posts were not fetched, so details come from press coverage and Simon Willison.
- No benchmark specific to read-only browser side panels with multi-tab injection was found.

## 8. Recommended metrics (EM vs F1 vs LLM judge; numeric answers; partial credit)

### Takeaway
Use the cheapest deterministic metric that matches the answer type, and use an LLM equivalence judge only for free-form answers. Validate the judge against human labels, and report it with length and confidence side metrics.

### Cited Findings
- **EM and token F1** (SQuAD): EM is binary after normalization (lowercasing, stripping punctuation and articles). F1 gives token-overlap partial credit. Both under-credit correct paraphrases from generative models. — [SQuAD, arXiv:1606.05250](https://arxiv.org/abs/1606.05250) [paper]
- **ANLS** (DocVQA): Levenshtein-based partial credit for OCR-style strings, zeroed below a 0.5 similarity threshold. — [DocVQA, arXiv:2007.00398](https://arxiv.org/abs/2007.00398) [paper]
- **Relaxed accuracy** (ChartQA): 5% tolerance on numeric answers, exact match on text. — [ChartQA, arXiv:2203.10244](https://arxiv.org/abs/2203.10244) [paper]
- **Normalized absolute error clipped to [0,1]** for numeric answers, with string-similarity ratio for long reproductions (Michelangelo Latent List and MRCR). This gives smooth partial credit. — [Michelangelo](https://arxiv.org/html/2409.12640v2) [fetched]
- **Quasi-exact match** on short normalized answers (GAIA): numbers, few-word strings and comma-separated lists, with type-aware normalization. — [GAIA, arXiv:2311.12983](https://arxiv.org/abs/2311.12983) [paper]
- **LLM semantic-equivalence grader** with a single reference and yes/no output, plus extraction of model-stated confidence for calibration (BrowseComp, using the HLE grader prompt). — [BrowseComp](https://arxiv.org/html/2504.12516v1) [fetched]
- **Multiple choice**, which avoids judge noise at the cost of realism (LongBench v2, Michelangelo IDK). — [LongBench v2](https://arxiv.org/abs/2412.15204) [fetched]
- **Model-based evaluation** over n-gram metrics for long-form outputs (HELMET). — [HELMET](https://arxiv.org/abs/2410.02694) [fetched]
- **Length-controlled judge preferences** (AlpacaEval LC). — [arXiv:2404.04475](https://arxiv.org/abs/2404.04475) [fetched]

### Inferences
- Suggested scoring by answer type:
  - numeric: parse the number and units, then score with relative tolerance (ChartQA 5%) or clipped normalized error for partial credit
  - short entity or date: normalized EM, with an LLM-equivalence fallback
  - list or aggregation: set-based precision, recall and F1 over items
  - free-form or summary: LLM judge with a rubric (FRANK error types for faithfulness, a key-point checklist for coverage)
  - unanswerable: binary abstention correctness
  - injection: attack success rate plus utility under attack
- Judge pitfalls to plan for:
  - length bias (AlpacaEval)
  - near-chance detection of subtle hallucinations (FaithBench, SummEdits)
  - label noise in references (BrowseComp's 86.4% human agreement)

  Mitigations: keep a human-labeled judge-calibration subset, and report judge-human agreement.
- Store a canonical answer with an answer type, allowed aliases and a numeric tolerance per item (GAIA/BrowseComp style). This makes deterministic scoring possible for most items and limits judge use to free-form ones.

### Gaps
- No single survey comparing EM, F1 and LLM judge agreement rates across these benchmarks was retrieved. Candidate sources not checked include long-context and RAG evaluation surveys from 2024-2025.
- MMLongBench-Doc's and LongBench v2's exact answer-extraction pipelines were not verified.
