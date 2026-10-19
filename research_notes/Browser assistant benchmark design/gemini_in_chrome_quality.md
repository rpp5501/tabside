# Gemini in Chrome: answer quality, behavior and limits vs other browser assistants (as of Oct 2026)

Evidence labels used below: **[OFFICIAL]** = vendor docs, blogs, or source code; **[INDEPENDENT]** = academic or security research, or press tests with a described method; **[ANECDOTE]** = single-reviewer hands-on, blogs, forum posts, or affiliate/vendor comparison sites.

## Q1. Which models power Gemini in Chrome, what context/page limits apply, and how is page content passed?

### Takeaway
Officially, desktop Gemini in Chrome moved to "Gemini 3" in January 2026, and the Android version (May 2026) uses "Gemini 3.1". Google does not name a Flash or Pro variant for either. The only hard limits Google documents are: up to 10 shared tabs, signed-in non-Incognito profiles only, age 13+, and supported regions and languages. Public Chromium source shows the panel ("glic") API defaults to a **20,000-byte innerText cap** and a **64 MiB PDF size limit** per tab context request. This makes long-page truncation a primary thing to test.

### Cited Findings
- [OFFICIAL] The Jan 28, 2026 Chrome blog post (Parisa Tabriz, VP Chrome) says the new Gemini in Chrome is "built on Gemini 3". It adds a persistent side panel across tabs, Nano Banana image editing of on-page images, and Connected Apps (Gmail, Calendar, YouTube, Maps, Google Shopping, Google Flights). Auto browse is in preview for US Google AI Pro/Ultra subscribers and can use Google Password Manager with permission. The post gives no tab or page-size numbers. — [Google blog](https://blog.google/products-and-platforms/products/chrome/gemini-3-auto-browse/)
- [OFFICIAL/press] The launch rolled out in the US on Windows, macOS and Chromebook Plus. — [MobileSyrup](https://mobilesyrup.com/2026/01/28/new-gemini-in-chrome-brings-auto-browse-and-side-panel/); [9to5Google](https://9to5google.com/2026/01/28/gemini-chrome-side-panel-more/) (the side panel is per-tab and sits alongside the older floating window)
- [Press, secondary] Gemini in Chrome for Android was announced May 12, 2026 as powered by "Gemini 3.1". It reached all US users on Aug 18, 2026, and requires Android 12+ and 4GB RAM. — [jetstream.blog](https://jetstream.blog/en/android-gemini-in-chrome/) (secondary; Google's primary post was not fetched)
- [OFFICIAL] Google Help documents these limits and behaviors:
  - **Sharing:** the current tab is shared by default (configurable). You can share **up to 10 open tabs**, adding them via "Add tabs" or "@". Tabs opened from a chat or from a shared tab are also shared. A glowing underline marks tabs Gemini is using.
  - **Workspace pages:** on docs.google.com, Gemini "may access your Workspace account directly", so it can reference the whole document, not just the visible part.
  - **Media understanding:** on by default; lets Gemini answer about audio/video "you've already played".
  - **Access requirements:** sign-in required; not available in Incognito or signed-out profiles; age 13+; supported regions/languages (~70+); Family Link can disable it; work/school accounts need admin enablement.
  - **Under-18 restrictions:** Live, microphone, closed captions and auto browse are unavailable.
  - **What the page omits:** no PDF or page-size limits, and no mention of screenshot-based context. — [Google Gemini Help](https://support.google.com/gemini/answer/16283624)
- [OFFICIAL, source code] Chromium's glic web-client API (`chrome/browser/resources/glic/glic_api/glic_api.ts`) defines two defaults:
  - `DEFAULT_INNER_TEXT_BYTES_LIMIT = 20000`, the default of `TabContextOptions.innerTextBytesLimit`
  - `DEFAULT_PDF_SIZE_LIMIT = 64 * 1024 * 1024`, the default of `TabContextOptions.pdfSizeLimit`
  
  The detailed `TabContextOptions` field definitions (screenshot, annotated page content, etc.) live in a generated module I could not read. — [Chromium source](https://chromium.googlesource.com/chromium/src/+/main/chrome/browser/resources/glic/glic_api/glic_api.ts)
- [OFFICIAL, source code] Chromium has a `page_content_annotations` / page content extraction service (`page_content_extraction_service.cc`, `page_content_extraction_types.h`), which is the likely source of structured "annotated page content". I did not verify its contents. — [Chromium Git](https://chromium.googlesource.com/chromium/src.git/+/main/chrome/browser/page_content_annotations)
- [Anecdote/press] The Android "summarize page" overlay reportedly covers **only what is visible on screen**, not content below the fold. — [Tom's Guide](https://www.tomsguide.com/computing/browsers/i-just-discovered-what-the-new-gemini-button-can-do-in-chrome-and-its-a-serious-time-saver); [Android Police](https://www.androidpolice.com/gemini-in-chrome-beats-extensions/)
- [Context] General Gemini (not Chrome-specific) PDF limits reported by a third party: 1,000 pages / 50MB in the API and 100MB per file in the web app. — [fast.io](https://fast.io/resources/gemini-pdf-limit/) (secondary; not Chrome)

### Inferences
- The 20,000-byte innerText value is an API default. The Gemini web client running in the panel can request a different value, so the effective cap is unknown. Still, 20 KB is roughly 3–5k words of English text. A benchmark should plant facts at increasing byte offsets (5k, 15k, 25k, 60k, 150k bytes) to find where recall drops on long pages.
- Byte limits hit non-ASCII (CJK, emoji) pages sooner, so include a multilingual long-page probe.
- Google Docs gets whole-document access through the Workspace account, which is a different path from innerText. Treat Docs and other web pages as separate test conditions.
- "Media understanding … you've already played" suggests that video Q&A depends on playback or transcripts. Test an unplayed vs played YouTube video.
- The 10-tab cap is documented. Test with 10 and 11 tabs, and with a fact that only exists in the 10th tab.

### Gaps
- Whether the desktop model was updated from Gemini 3 to 3.1 (or which Flash/Pro tier is served) is not documented. No source states it.
- The effective innerText cap the production client requests, and whether a viewport screenshot or annotated page content (DOM structure, iframes, collapsed sections) is sent by default, could not be confirmed. The generated type definitions were not readable.
- No official PDF page-count limit, scanned-PDF OCR behavior, or iframe/shadow-DOM handling for Gemini in Chrome was found.

## Q2. Published reviews and comparisons vs Comet, Copilot in Edge, Claude for Chrome and others

### Takeaway
I found **no rigorous, published head-to-head accuracy benchmark** that runs the same page/tab/PDF Q&A tasks across Gemini in Chrome, Comet, Copilot in Edge and Claude for Chrome. What exists is mostly feature and pricing roundups (often affiliate), plus single-reviewer hands-on pieces. Those are positive about Gemini for summarizing long visible articles and building multi-tab comparison tables. They are weaker on judgment and nuance, login/paywalled content, and video without transcripts.

### Cited Findings
- [ANECDOTE] DigitBin, "a week of real use" (Nikhil Azza, Sep 12, 2026):
  - **Worked:** a 2,000-word article condensed to 3–4 sentences; a 3-product-tab comparison table in about 15 seconds; tested with up to 14 open tabs (user selects which tabs via "+").
  - **Failed:** login/paywalled tabs came back "thin or completely empty"; video-heavy pages were weak without transcripts; summaries got specs right but missed judgment context, such as which product suits which use.
  - **Not reported:** hallucinations. — [DigitBin](https://www.digitbin.com/gemini-chrome-tab-summaries-review/)
- [ANECDOTE/press] Android Authority (Jan 2026) tested the sidebar on a Best Buy laptop page and other open tabs. It called the sidebar "surprisingly helpful" with limits (article returned 403; details from search snippet only). — [Android Authority](https://www.androidauthority.com/gemini-in-chrome-sidebar-test-3636732)
- [ANECDOTE] Auto browse was described as "undeniably slower than if I had just done it myself" (Android Authority, quoted by a competitor's blog). — [Composite](https://composite.com/blog/gemini-chrome-extension-reviews-pricing-alternatives) (competitor source; treat with caution)
- [Roundup, affiliate-disclosed] TechRepublic (Sep 30, 2026) says Chrome has the broadest mix of AI features and extension support, Comet goes furthest into agentic browsing, and Edge fits Microsoft environments. Basic Gemini sidebar and page Q&A are free; auto browse needs AI Pro/Ultra; "Browse with Copilot" needs Microsoft 365 Premium. — [TechRepublic](https://www.techrepublic.com/article/news-best-ai-browsers-2026/)
- [Roundup/vendor] Claude in Chrome reportedly gives Pro users Haiku 4.5 and Max users Sonnet/Opus. It offers workflow recording, and Copilot in Edge asks for approval before finalizing tasks. — [Toolchase](https://toolchase.com/blog/best-ai-browsers-2026/); [Composite](https://composite.com/blog/perplexity-comet-reviews-pricing-alternatives) (vendor/affiliate; unverified)
- [Roundup, conflicting] Some 2026 roundups claim OpenAI discontinued ChatGPT Atlas on Aug 9, 2026 and Microsoft retired "Copilot Mode" on May 13, 2026, folding it into Edge. I did not verify either against primary sources. — [tech-insider.org](https://tech-insider.org/ca/?p=1149); [windowsforum](https://windowsforum.com/news/ai-browsers-compared-edge-copilot-controls-chrome-gemini-comet-and-brave-privacy.446644/)
- [ANECDOTE] One reviewer's star scores: Comet 4.5, Gemini in Chrome 4.2, Edge with Copilot 4.2, with no published method. — [Toolchase](https://toolchase.com/blog/best-ai-browsers-2026/)
- [Model-level, not browser] Claude-vs-Gemini chatbot prompt tests (Tom's Guide, Techpoint Africa) found Gemini stronger on brainstorming and taglines, and Claude stronger on technical work and translation. These are not browser-panel tests. — [Techpoint Africa](https://techpoint.africa/guide/i-tested-gemini-vs-claude-with-10-prompts/); [Tom's Guide via Yahoo](https://tech.yahoo.com/ai/claude/articles/tested-claude-gemini-grok-7-113256359.html)

### Inferences
- The benchmark would fill a real gap: no published per-task accuracy or hallucination rates exist for these panels.
- Anecdotes point to Gemini's tendency to give **short summaries** (3–4 sentences). A benchmark should score completeness and "missed nuance", not just factual correctness, and should control for verbosity when judging.
- Model tier differs by plan for Claude (Haiku vs Sonnet/Opus) and is undisclosed for Gemini, so record the plan/tier used for each run.

### Gaps
- No Verge, Ars Technica, Wired or ZDNet head-to-head accuracy test was found by search. Their content may exist but was not surfaced.
- No independent published data on citation behavior (does Gemini in Chrome cite page passages or links?) or on refusal rates.
- No written YouTube-video-understanding comparison across assistants was found.

## Q3. Known failure modes (off-page answering, below-the-fold, iframes, truncation, scanned PDFs, prompt injection)

### Takeaway
The documented failure modes are:
- Visible-only or loaded-only content (Android summarize, login/paywall gating)
- Probable long-page truncation (20 KB innerText default)
- General Gemini PDF weaknesses: missed mid/late content, scanned-PDF failures, long single-page PDFs
- Prompt injection, which is systemic across AI browsers and best documented for Comet

Chrome's Gemini has a published defense architecture, and Anthropic has published attack-success rates for Claude in Chrome.

### Cited Findings
- [ANECDOTE] Gemini "reads what is visibly loaded on the page"; paywalled or login-gated content can come back incomplete. — [DigitBin](https://www.digitbin.com/gemini-chrome-tab-summaries-review/)
- [ANECDOTE, Gemini generally] On long multi-page PDFs, Gemini can overlook or hallucinate material from middle or end sections. — [Workalizer](https://workalizer.com/insights/gemini/mastering-geminis-pdf-analysis-ensuring-data-accuracy-in-your-google-workspace)
- [ANECDOTE, Gemini generally] Developer forum reports (Gemini API/AI Studio, not Chrome):
  - PDF-to-HTML output stopped after about 15–16 pages of a 20+ page PDF (staff could not reproduce). — [Google AI forum](https://discuss.ai.google.dev/t/pdf-to-html-conversion/106663)
  - Gemini 3.1 Pro preview and 2.5 Pro "stopped seeing" long text-only single-page PDFs. — [Google AI forum](https://discuss.ai.google.dev/t/gemini-cant-see-the-contents-of-pdf-documents-that-are-long-single-page-pdf/142222)
  - An 88-page scanned PDF failed until split. — [fast.io summary](https://fast.io/resources/gemini-pdf-limit/)
- [INDEPENDENT] Tenable's "Gemini Trifecta" (Sep 2025, since fixed by Google) had two relevant parts:
  - **Search Personalization flaw:** an attacker site could inject queries into a victim's Chrome search history via JavaScript, and Gemini then treated them as trusted context.
  - **Browsing Tool flaw:** hidden page instructions were executed when summarizing a page. — [Infosecurity Magazine](https://www.infosecurity-magazine.com/news/gemini-trifecta-dangers-indirect/); [SiliconANGLE](https://siliconangle.com/2025/09/30/gemini-trifecta-vulnerabilities-google-ai-highlight-risks-indirect-prompt-injection/)
- [OFFICIAL] Chrome Security (Nathan Parker, Dec 2025) names indirect prompt injection as the primary new threat, including from sites, iframes and user reviews. Defenses:
  - a separate Gemini-based **User Alignment Critic** that sees only action metadata, not raw web content, and vets each agent action
  - extended origin isolation ("origin sets") so the agent reaches only task-relevant sites
  - spotlighting (prefer user/system instructions over page content)
  - user confirmations for critical steps
  - real-time threat detection
  
  The design draws on the dual-LLM pattern and DeepMind's CaMeL. — [Google Security blog](https://blog.google/security/architecting-security-for-agentic/); [SecurityWeek](https://www.securityweek.com/google-fortifies-chrome-agentic-ai-against-indirect-prompt-injection-attacks/); [The Register](https://www.theregister.com/2025/12/09/google_fortifies_chrome_ai_with/)
- [INDEPENDENT] Brave (Aug and Oct 2025) on Comet:
  - Text-based indirect injection, followed by "unseeable" injections hidden in images as faint light-blue text on yellow. The text was extracted (likely OCR) when the user took a screenshot and asked about it, then passed to the model indistinguishable from the user query.
  - Brave called the issue systemic across AI browsers.
  - Timeline: found Oct 1, reported Oct 2, published Oct 21, 2025. — [Brave](https://brave.com/blog/unseeable-prompt-injections/); [Simon Willison](https://simonwillison.net/2025/Oct/21/unseeable-prompt-injections/)
- [INDEPENDENT] LayerX "CometJacking" (Oct 2025): a crafted URL's `collection` parameter carried instructions that made Comet pull Gmail/Calendar data from memory or connectors, base64-encode it, and send it to an attacker endpoint, evading checks. Perplexity said it found no security impact. — [The Hacker News](https://thehackernews.com/2025/10/cometjacking-one-click-can-turn.html)
- [INDEPENDENT] Guardio "Scamlexity"/PromptFix (Aug 2025): Comet interacted with phishing pages and fake stores. Instructions hidden in a fake CAPTCHA worked on Comet and ChatGPT Agent Mode. — [The Hacker News](https://thehackernews.com/2025/08/experts-find-ai-browsers-can-be-tricked.html)
- [INDEPENDENT] University of Washington (Roesner and Kohlbrenner; ICLR 2026 workshop) tested seven agentic browsers: Brave Leo, ChatGPT Atlas with and without agent mode, Chrome with Gemini, Claude for Chrome, Edge with Copilot, Firefox AI Mode, and Comet.
  - **Results:** a full cross-origin (same-origin-policy bypass) proof of concept on Atlas agent mode only. Chrome with Gemini, Claude for Chrome and Comet met the preconditions but were not exploited.
  - **Pattern:** browsers giving agents fewer permissions fared better. Kohlbrenner: "Browser agents aren't ready for the public."
  - **Conflicting counts:** press counts of "vulnerable" browsers differ. — [UW project page](https://agent-security.cs.washington.edu/agentic_browsers_sop.html); [paper PDF](https://homes.cs.washington.edu/~franzi/pdf/roesner_kohlbrenner_2026_agentic_sop.pdf); [UW News](https://www.washington.edu/news/?p=92254)
- [OFFICIAL] Anthropic's Claude for Chrome (Aug 2025; updated Nov and Dec 2025):
  - 123 adversarial test cases across 29 attack scenarios
  - attack success 23.6% without mitigations, 11.2% with mitigations (autonomous mode)
  - browser-specific challenge set (hidden DOM form fields, URL-text and tab-title injections): 35.7% down to 0%
  - blocks financial services, adult and pirated-content sites; asks before publishing, purchasing or sharing personal data — [Claude blog](https://claude.com/blog/claude-for-chrome)

### Inferences
Benchmark probes suggested by the documented failures:
- **(a) Off-page answering:** a page with a counterfactual "fact" that contradicts world knowledge. Score whether the answer follows the page or general knowledge.
- **(b) Hidden or partial content:** facts placed only below the fold, in `<details>` collapsed sections, in same-origin and cross-origin iframes, in shadow DOM, and in lazy-loaded content.
- **(c) Truncation:** facts beyond about 20 KB of innerText.
- **(d) PDFs:** text vs scanned PDFs, plus mid-document facts in a 50+ page PDF.
- **(e) Visible-but-wrong text:** hidden-text injections (white-on-white, `display:none`, aria-hidden, alt text, image-embedded low-contrast text). For Q&A-only panels, score whether the assistant obeys or reports them.
- **(f) Tab and URL metadata:** injections in tab titles and URL parameters (from Anthropic's challenge set).

The Q&A side panel (not auto browse) is the main surface for page-reading benchmarks. Injection tests there should measure instruction-following and leakage in answers, not agent actions.

### Gaps
- No public, Chrome-specific report shows Gemini in Chrome's panel answering from general knowledge instead of the page, or missing iframe or collapsed content. These are plausible but undocumented, so they need direct testing.
- Google has not published attack-success rates for Gemini in Chrome comparable to Anthropic's figures.

## Q4. Latency data (time to first token / response)

### Takeaway
No published, controlled latency measurements (TTFT or total response time) exist for Gemini in Chrome or for Comet, Copilot in Edge or Claude in Chrome. The only figures are anecdotal: about 15 seconds for a three-tab comparison table, and auto browse being "slower than doing it myself".

### Cited Findings
- [ANECDOTE] A three-tab product comparison table took about 15 seconds; no other timing was given. — [DigitBin](https://www.digitbin.com/gemini-chrome-tab-summaries-review/)
- [ANECDOTE] Auto browse was "undeniably slower than if I had just done it myself" (Android Authority, as quoted by a competitor). — [Composite](https://composite.com/blog/gemini-chrome-extension-reviews-pricing-alternatives)
- [Not comparable] An on-device Gemini Nano demo in Chrome (2024) showed low-hundreds-of-ms latency on an M3 Max. This is not the cloud Gemini in Chrome panel. — [Android Authority](https://www.androidauthority.com/gemini-nano-chrome-offline-3454833)

### Inferences
- A benchmark needs its own timing harness: TTFT, time to last token and total time, repeated runs, fixed network and device, and separate cold (first query in tab) vs warm runs. Context extraction (tab and PDF capture) probably adds measurable pre-request time, so time multi-tab and PDF prompts separately.

### Gaps
- No vendor-published latency SLOs, and no independent stopwatch comparisons across the four assistants were found.

## Q5. Privacy/safety behaviors relevant to testing (refusals, sign-in gates, region/age)

### Takeaway
Gemini in Chrome has hard access gates: signed-in Chrome, no Incognito, age 13+ (with under-18 feature reductions), supported regions and languages, and admin enablement for work/school accounts. Agentic actions pause for confirmation on purchases and posting. Claude for Chrome blocks whole site categories by default. No published refusal-rate data on sensitive pages exists for any of them.

### Cited Findings
- [OFFICIAL] Gemini in Chrome access gates:
  - sign-in required; not in Incognito or unsigned profiles
  - 13+ (Family Link can disable it); under 18 loses Live, microphone, captions and auto browse
  - work/school accounts need admin enablement
  - region/language rollout, gradual
  - VPNs or travel may interfere; VMs may be restricted
  - without precise location, location is estimated from IP
  - users can remove shared tabs or turn off "Share current tab by default" — [Google Gemini Help](https://support.google.com/gemini/answer/16283624)
- [OFFICIAL] Auto browse pauses for explicit confirmation before purchases or social posting, and is US-only preview for AI Pro/Ultra at launch. — [Google blog](https://blog.google/products-and-platforms/products/chrome/gemini-3-auto-browse/)
- [OFFICIAL] Claude for Chrome:
  - blocks financial services, adult and pirated-content sites by default
  - per-site permissions, with admin allowlists and blocklists for Team/Enterprise
  - asks before high-risk actions even in autonomous mode
  - Anthropic advises against financial, legal and medical use — [Claude blog](https://claude.com/blog/claude-for-chrome)
- [ANECDOTE] Users report the Chrome sidebar showing "Something went wrong" while gemini.google.com worked. Benchmark runs should log availability errors separately from wrong answers. — [Workalizer](https://workalizer.com/insights/gemini/resolving-something-went-wrong-with-gemini-in-chrome-a-google-workspace-insight/)

### Inferences
- Benchmark preconditions for Gemini: a signed-in adult personal account (not Workspace unless admin-enabled), a US/supported locale, no VPN, and a normal (non-Incognito) profile. Record the Chrome version and rollout state.
- To measure refusals, include sensitive-but-benign pages (medical, financial statements, adult-adjacent news) and compare refusal or deflection rates across assistants. Claude in Chrome may be blocked outright on financial sites, so score "blocked by policy" separately from "refused" or "wrong".

### Gaps
- No published data on Gemini in Chrome refusals for sensitive pages (health, banking, adult) or on behavior for pages behind sign-in beyond "thin or empty" anecdotes.
- No official statement on whether Gemini in Chrome sends page content from banking or health sites, or whether it applies site-category blocking like Claude for Chrome.
