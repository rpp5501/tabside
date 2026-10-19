# Real-world usage of AI browser assistants: request taxonomy and frequencies

Research date: 2026-10-19. "Measured" means telemetry or classified logs. "Marketing" means vendor launch posts and help pages. Secondary press figures are labeled as such.

## Q1. Which usage studies quantify task categories for browser assistants or chat assistants used on web pages?

### Takeaway
Only one large measured study covers a browser assistant directly: Yang et al. (Harvard + Perplexity), Dec 2025, on Comet, with hundreds of millions of queries from Jul 9 to Oct 22, 2025. It gives topic, subtopic, task and website shares. The best chat-assistant baselines are OpenAI's NBER paper (2025) and Anthropic's Clio and Economic Index. I found no Pew, YouGov or AP-NORC survey that asks which tasks people give AI browsers. Their 2025-2026 data covers AI search summaries only.

### Cited Findings
**Comet study (measured, Jul 9 to Oct 22, 2025)**
- Samples: the full population of Comet users ("millions of users, hundreds of millions of queries") for adoption. The use-case sample is 100,000 random agent users with all their agentic queries. Occupation analysis uses 100,000 random users. The classifier was validated on a 1,000-query golden set. The paper uses a 3-level taxonomy (topic > subtopic > task) with 90 tasks. — [arXiv 2512.07828 HTML](https://arxiv.org/html/2512.07828); [abstract](https://arxiv.org/abs/2512.07828)
- Topic shares of agentic queries:

  | Topic | Share |
  |---|---|
  | Productivity & Workflow | 36.2% |
  | Learning & Research | 20.8% |
  | Media & Entertainment | 15.8% |
  | Shopping & Commerce | 10.0% |
  | Job & Career | 7.1% |
  | Travel & Leisure | 6.7% |
  | Other | 3.4% |

  — [arXiv HTML](https://arxiv.org/html/2512.07828)
- Subtopic shares (% of all agentic queries):

  | Subtopic | Share |
  |---|---|
  | Courses | 12.86% |
  | Goods shopping | 8.94% |
  | Research | 7.88% |
  | Document & Form Editing | 7.78% |
  | Account Management | 7.43% |
  | Social Media & Messaging | 6.69% |
  | Email Management | 5.73% |
  | Spreadsheet & Data Editing | 4.01% |
  | Computer Programming | 3.73% |
  | Professional Networking | 3.56% |
  | Job Search & Application | 3.52% |
  | Movies/TV/Videos | 3.17% |
  | Online Games | 3.08% |
  | Flights & Transportation | 2.73% |
  | Investments & Banking | 2.25% |
  | Multimedia Editing | 2.22% |
  | Project Management | 1.85% |
  | Lodging | 1.83% |
  | Trip Itineraries | 1.66% |
  | Services shopping | 1.03% |
  | Calendar Management | 0.91% |

  — [arXiv HTML](https://arxiv.org/html/2512.07828)
- Top 10 tasks (together 55% of queries):

  | Rank | Task | Share |
  |---|---|---|
  | 1 | Assist exercises (Courses) | 9.41% |
  | 2 | Summarize/analyze research information | 6.71% |
  | 3 | Create/edit documents/forms | 6.58% |
  | 4 | Search/filter products | 6.43% |
  | 5 | Search/filter research information | 5.95% |
  | 6 | Summarize/analyze product information | 5.18% |
  | 7 | Manage settings/profiles | 4.33% |
  | 8 | Summarize/analyze course materials | 3.69% |
  | 9 | Navigate courses | 3.31% |
  | 10 | Search/filter social media posts/messages | 3.29% |

  — [arXiv HTML](https://arxiv.org/html/2512.07828)
- Websites where queries happen:

  | Website | Share |
  |---|---|
  | docs.google.com | 11.97% |
  | Email services combined | 11.23% |
  | linkedin.com | 9.42% |
  | youtube.com | 7.03% |
  | amazon.com | 3.46% |
  | instagram.com | 2.56% |
  | Messenger services | 2.47% |
  | maps.google.com | 2.20% |
  | coursera.org | 2.04% |
  | x.com | 2.00% |
  | github.com | 1.85% |
  | facebook.com | 1.77% |
  | netacad.com | 1.75% |
  | canva.com | 1.49% |
  | canvas.com | 1.44% |
  | notion.so | 1.13% |

  The top 5 sites carry 43% of queries and the top 16 carry 64%. Music, video and professional-networking queries are about 96-97% concentrated in their top 5 sites. Account management is only 28% concentrated. — [arXiv HTML](https://arxiv.org/html/2512.07828)
- Context: about 55% personal, 30% professional and 16% educational. Personal use is 62% productivity + media. Professional use is 80% productivity + career. Educational use is 89% learning. — [arXiv HTML](https://arxiv.org/html/2512.07828)
- Over time, query shares shift from travel and media toward productivity, learning and career. — [arXiv HTML](https://arxiv.org/html/2512.07828)
- The only example query in the paper: "unsubscribe me from all promotional emails that I receive more than twice per month" (Email Management). — [arXiv HTML](https://arxiv.org/html/2512.07828)
- Adopters skew toward digital and knowledge-intensive sectors: digital technology, academia, finance, marketing and entrepreneurship. Secondary coverage gives Digital Technology as 28% of adopters and 30% of queries, and students as 15.6% of queries. I did not verify these two figures in the paper. — [arXiv abstract](https://arxiv.org/abs/2512.07828); [CFA UK discussion](https://connect.cfauk.org/discussion/the-adoption-and-usage-of-ai-agents-early-evidence-from-perplexity-collab-with-harvard-university)
- Caveat: the data covers Comet's agent only and is not representative of AI agents in general. — [onlinemarketing.de](https://onlinemarketing.de/technologie/so-nutzen-menschen-ai-agents)

**OpenAI "How People Use ChatGPT" (NBER w34255, measured, Nov 2022 to Jul 2025)**
- Practical Guidance, Seeking Information and Writing make up nearly 80% of conversations. Non-work messages grew from 53% to over 70% of usage. Writing dominates work use. Programming and self-expression are small shares. — [NBER w34255](https://www.nber.org/papers/w34255)
- From press coverage, not verified in the paper:
  - Asking 49%, Doing 40%, Expressing 11%. — [TechRadar](https://www.techradar.com/ai-platforms-assistants/chatgpt/openai-reveals-biggest-ever-study-of-how-people-are-using-chatgpt-here-are-3-things-weve-learned)
  - Writing is 40% of work messages vs 4.2% for programming (June 2025). — [Gizmodo](https://gizmodo.com/openai-how-people-use-chatgpt-2000658906)
  - Writing fell from 36% to 24% and Seeking Information rose from 14% to 24% over a year. About two-thirds of writing tasks modify text the user supplied. Editing/critiquing provided text is 10.6%, vs 8% for personal writing and communication. — [UNU C3](https://c3.unu.edu/blog/what-over-2-5-billion-daily-messages-reveal-about-how-people-use-chatgpt); [TechSpot](https://techspot.com/news/109483-openai-reveals-how-people-really-use-chatgpt-personal.html)
  - Reported dataset sizes differ between outlets (1.5M classified conversations vs 2.5-2.6B daily messages). — [Computing](https://www.computing.co.uk/news/2025/ai/openai-reveals-what-chatgpt-users-look-for)

**Anthropic Clio (Dec 2024, older) and Economic Index (Jan 2026)**
- Clio sampled 1M Claude.ai Free and Pro conversations. Web and mobile app development was over 10%, education and learning support over 7%, and business planning and operations nearly 6%. — [Anthropic Clio](https://www.anthropic.com/research/clio)
- Economic Index, January 2026 (data from Nov 2025): the top 10 tasks make up 24% of Claude.ai usage. Usage is 52% augmented and 45% automated. The index covers Claude.ai and the API only, with no browser-extension breakdown. — [Anthropic Economic Index Jan 2026](https://anthropic.com/research/anthropic-economic-index-january-2026-report)

**Surveys (adjacent topic only)**
- Pew 2026: 60% of U.S. adults read AI search summaries. By age, this ranges from 72% of 18-29s to 38% of those 65+. — [Pew chart](https://www.pewresearch.org/chart/a-majority-of-americans-overall-say-they-read-ai-search-summaries-but-adults-65-and-up-are-least-likely/)
- Pew 2025 browsing-panel study (900 adults): Google users clicked a standard link in 8% of visits when an AI summary appeared, vs 15% when none did. — [CNY Central on Pew](https://cnycentral.com/news/nation-world/millions-of-web-page-visits-examined-to-see-how-ai-touches-our-online-lives-pew-research-center-artificial-intelligence-web-browsing-generative-ai-summaries-ai-literacy-technology)

### Inferences
- Comet's agentic queries are action-heavy: forms, accounts, email and social. Chat-assistant data is advice- and writing-heavy. A sidebar benchmark that covers both Q&A and agent modes should mix the two distributions rather than use only one.
- Ignoring site context, "summarize/analyze X" tasks (research, product, course material) add up to about 15.6% of Comet agent queries. Coursework help ("assist exercises" + "navigate courses") is about 12.7%.

### Gaps
- No published share of Comet queries that involve multiple tabs, PDFs or selected text.
- No telemetry published for Gemini in Chrome, Copilot in Edge, Claude in Chrome, Dia or Opera Aria.
- I could not access the OpenAI blog (403), so the topic sub-shares above come from press.
- No AP-NORC data found on AI browser tasks.

## Q2. Which task categories dominate, and what are their shares?

### Takeaway
In measured browser-agent data, the top categories are coursework help, research summarization and search, document/form editing, product search and comparison, account settings, email and social. Travel (6.7%) and jobs (7.1%) are smaller than the marketing suggests. Coding is 3.7%. Pure translation is not a top-level category in the Comet taxonomy.

### Cited Findings
- The task and subtopic shares are in the Q1 tables. — [arXiv HTML](https://arxiv.org/html/2512.07828)
- In chat data, editing or critiquing supplied text (10.6%) beats writing from scratch. This press figure maps onto "rewrite selected text" in a browser. — [UNU C3](https://c3.unu.edu/blog/what-over-2-5-billion-daily-messages-reveal-about-how-people-use-chatgpt)

### Inferences (draft benchmark weights; my synthesis, not measured)
Each weight is anchored to Comet subtopic shares, renormalized, and adjusted toward chat-assistant Q&A for side-panel use.

| Category | Draft weight | Basis |
|---|---|---|
| Summarize/analyze current page, article or video | ~18% | research + product + course summarize ≈ 15.6%, plus YouTube at 7% of sites |
| Learning/coursework help (explain, solve, quiz) | ~14% | Courses 12.9% |
| Draft/edit text in page (docs, forms, email reply) | ~14% | Doc & Form 7.8% + Email 5.7% |
| Search/filter/extract info on a page or site (research, social, data tables) | ~12% | search research 6.0% + social 3.3% + spreadsheet 4.0% |
| Shopping: find and compare products across tabs | ~10% | Shopping 10% |
| Account/settings/navigation actions (agentic) | ~8% | Account Mgmt 7.4% |
| Jobs/LinkedIn (profile, networking, applications) | ~7% | Job & Career 7.1% |
| Travel planning/comparison | ~6% | 6.7% |
| Coding help on GitHub/docs pages | ~4% | 3.7% |
| Media/social browsing Q&A | ~4% | remainder of Media |
| Translate / other | ~3% | Other 3.4%; translation is not measured separately |

### Gaps
- No measured share for "explain selected text" or "translate page" in any browser assistant.

## Q3. What do Google, Microsoft, Perplexity and Anthropic present as flagship use cases (marketing)?

### Takeaway
All four vendors lead with summarize, explain, compare across tabs, and draft messages. Agentic actions are presented as premium or gated: auto browse, Browse with Copilot, and Claude's calendar, email and expense tasks. Google and Microsoft both stress multi-tab comparison for shopping and travel.

### Cited Findings
- **Gemini in Chrome (help center).**
  - Uses the current tab by default, and you can share "up to 10 of your open tabs".
  - Listed uses: summarize articles, explain complex topics, quiz you, adapt recipes to dietary needs, compare across pages, give recommendations, draft Gmail messages, and answer questions about audio and video you have played.
  - Auto browse can "Complete multi-step actions on your behalf" for adults 18+.
  - Requires sign-in and is not available in Incognito.

  — [support.google.com/chrome/answer/16283624](https://support.google.com/chrome/answer/16283624)
- **Gemini multi-tab.** The launch promised multi-tab later, and the current version supports multiple tabs, framed around comparing items when shopping or buying trip tickets. One reviewer compared 4 laptop tabs. An "Ask Gemini about this group" option for tab groups was in Canary testing in July 2026. — [Android Authority](https://www.androidauthority.com/gemini-in-chrome-sidebar-test-3636732); [Android Headlines](https://www.androidheadlines.com/2026/07/chrome-is-about-to-make-tab-groups-much-smarter-with-gemini.html); [Engadget](https://engadget.com/ai/google-is-bringing-gemini-to-chrome-so-it-can-answer-questions-about-your-open-tabs-174903787.html?src=rss)
- **Gemini Skills (Apr 14, 2026).**
  - Lets you save a prompt from chat history, then run it with "/" or the "+" button.
  - Runs on the active page plus selected tabs.
  - Ships with more than 50 pre-built Skills, for example YouTube video summaries and gift recommendations.
  - Sensitive actions such as sending email or adding calendar events need confirmation.
  - At launch it required Chrome set to U.S. English on desktop.

  — [SiliconANGLE](https://siliconangle.com/2026/04/14/google-adds-reusable-prompts-gemini-chrome/); [SEJ](https://beta.searchenginejournal.com/google-chrome-skills-turn-gemini-prompts-into-reusable-workflows/571994/)
- **Microsoft Edge (May 13, 2026).**
  - Copilot Mode is retired. Multi-tab reasoning, Journeys, and Vision + Voice are available to everyone on desktop and mobile.
  - Copilot Actions became "Browse with Copilot", limited to M365 Premium subscribers in the U.S.
  - Flagship uses: compare across tabs (trip planning across wineries, restaurants and routes), Journeys (resume past browsing by topic), Study and Learn quizzes and flashcards, an in-page writing assistant (draft, rewrite, tone), turning tabs into a podcast, and screen-share voice help.

  — [Microsoft Edge blog](https://blogs.windows.com/msedgedev/?p=26190)
- **Earlier Edge examples.** Comparing travel rentals ("closest to the beach with kitchens"), unsubscribing from newsletters, and booking reservations. — [Croma](https://www.croma.com/unboxed/microsoft-edge-gets-an-ai-upgrade-with-copilot-mode); [Computerworld](https://www.computerworld.com/article/4030690/microsoft-is-turning-edge-into-an-ai-browser.html)
- **Claude for Chrome (Aug 25, 2025; widened to Pro, Team and Enterprise on Dec 18, 2025).**
  - Tested uses: managing calendars and scheduling meetings, drafting email replies, handling expense reports, and testing website features.
  - Prompt-injection attack success was 23.6% without mitigations and 11.2% with them, on 123 tests across 29 scenarios. The browser challenge set fell from 35.7% to 0%.

  — [claude.com/blog/claude-for-chrome](https://claude.com/blog/claude-for-chrome)
- **Claude in Chrome via Claude Code docs.** Examples are testing a local app's login form and searching a docs site, then reporting results. — [code.claude.com/docs/en/chrome](https://code.claude.com/docs/en/chrome.md)
- **Perplexity Comet (reviews and guides, not official docs).**
  - YouTube summarization and timestamp jumps.
  - Working across all open tabs, for example grouping tabs and closing duplicates.
  - Drafting email follow-ups and scheduling.
  - A budget table and a multi-viewpoint news roundup (Tom's Guide test).
  - Sourced product-comparison tables.

  — [Tom's Guide](https://www.tomsguide.com/ai/i-just-put-perplexitys-ai-comet-browser-to-the-test-with-7-tasks-heres-my-verdict); [rumjahn Substack](https://rumjahn.substack.com/p/most-people-arent-using-perplexity)

### Inferences
- Vendor messaging matches the measured Comet ranking on summarize, learn, write and shop. It over-indexes travel compared with measured usage (6.7%).

### Gaps
- I did not fetch official pages for Arc/Dia, Opera Aria or Perplexity's own Comet help pages.

## Q4. How long are the pages users ask about, and how often do requests involve multiple tabs, PDFs or selected text?

### Takeaway
I found no published measurement of page length, multi-tab rate, PDF rate or selected-text rate for any browser assistant. The proxies are product limits (Gemini allows up to 10 tabs) and website mix (Docs, email, LinkedIn and YouTube are long, dynamic pages).

### Cited Findings
- Gemini in Chrome accepts up to 10 shared tabs, with the current tab as the default. — [Google help](https://support.google.com/chrome/answer/16283624)
- The Comet paper does not report multi-tab share. Multi-tab multitasking arrived after the data window. — [arXiv HTML](https://arxiv.org/html/2512.07828)
- About 31% of Comet queries happen on Google Docs, email and LinkedIn. Another 7% happen on YouTube, so video transcripts are the context there. — [arXiv HTML](https://arxiv.org/html/2512.07828)

### Inferences
- Because multi-tab is the default framing of a flagship feature (Google, Microsoft), a benchmark should include about 10-15% multi-tab cases (2-10 tabs) even without telemetry. Video and transcript cases should be about 5-7%.

### Gaps
- No data on token length of pages, PDF frequency, or selection-based prompts.

## Q5. Which example prompts appear in official docs or popular guides?

### Takeaway
The official phrasings are short and imperative: summarize, explain, quiz, compare, draft, modify.

### Cited Findings
- Google: "Summarize key takeaways from an article"; "Explain a complex topic in a different way"; "Modify a recipe to meet dietary needs"; "Draft messages to send to others using Gmail". — [Google help](https://support.google.com/chrome/answer/16283624)
- Microsoft: "Quiz me on this topic"; "compare options across tabs"; "Create a podcast about trail running in Seattle." — [Edge blog](https://blogs.windows.com/msedgedev/?p=26190)
- Comet study: "unsubscribe me from all promotional emails that I receive more than twice per month". — [arXiv HTML](https://arxiv.org/html/2512.07828)
- Gemini pre-built Skills include YouTube-video summaries and gift recommendations. — [SiliconANGLE](https://siliconangle.com/2026/04/14/google-adds-reusable-prompts-gemini-chrome/)

### Inferences
- Benchmark prompt templates, built from the categories above:
  - "Summarize this article in 5 bullets"
  - "Which of these 3 laptops has the best battery life?" (multi-tab)
  - "Explain this paragraph simply" (selection)
  - "Help me answer question 3" (course page)
  - "Draft a reply to this email"
  - "Find all posts mentioning X on this page"
  - "Extract the table as CSV"
  - "Change my notification settings" (agentic)
  - "Rewrite my LinkedIn headline"
  - "Compare these hotels by price and distance"

### Gaps
- Official Perplexity, Dia and Opera Aria prompt examples were not collected.
