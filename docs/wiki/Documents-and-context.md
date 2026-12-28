# Documents and context

Verified against `claude/project-thread-201znr` @ `f075060`

This page covers how PDFs and page text become part of a prompt. The reading tools the model can call afterwards are on [Browser tools and safety](Browser-tools-and-safety.md).

## Where text comes from

| Source | Path |
| --- | --- |
| Web page in a shared tab | One read of up to the provider's budget, at most 3 million characters ([browser-mcp.ts:335-424](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/browser-mcp.ts#L335-L424)) ([tools.js:549](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/tools.js#L549)) |
| Local PDF (`file://`) | The helper reads the file itself ([browser-mcp.ts:306-311](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/browser-mcp.ts#L306-L311)) |
| PDF on the web | The extension downloads it with the user's cookies, up to 48 MB ([tools.js:1629-1662](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/tools.js#L1629-L1662)) |
| Larger PDF on the web | The helper downloads it without cookies, up to 300 MB ([browser-mcp.ts:123-132](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/browser-mcp.ts#L123-L132)) |
| Attached PDF | Up to 100 MB ([helper.ts:980-993](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L980-L993)) |

Page text also carries what the user sees but the document's text lacks (`extractPageTextInContent` in `extension/tools.js`): `[Image: ...]` for a picture's description, `[Drawing: ...]` for the labels of an SVG chart, and `[value: ...]`, `[selected: ...]` or `[x]` for form fields. A secret field (password, card, code or PIN, or one the page masks) gives only `[value hidden]`. Decorative icons are left out, and so are descriptions that repeat their link or caption; a button or link with only an icon gives its name. The active tab, page or option is followed by `[selected]`, a crossed-out price is written `~~$80~~`, an empty field shows its hint as `[empty: ...]`, and a video gives the captions its player has loaded. Closed shadow roots are read through `chrome.dom.openOrClosedShadowRoot`. Words that a style sheet puts before or after an element, such as a "Sold out" badge, are read too, for the first 15,000 elements.

A picture of at least 100 by 80 pixels has a number, `[Image 3: Red shoe]` or just `[Image 3]`, which stays the same until the page reloads. A model that takes images can open it with `get_page_images`. `[Not shown on the page ...]` at the end holds up to 3,000 characters from the page's description and its product data (JSON-LD), such as an article number or stock, and only what the text doesn't already say.

`[Chart 1 data ...]` holds the numbers behind a chart. `readChartsInPage` runs in the page's own world and reads what the chart library left there: the Chart.js, ECharts or Plotly object, the points on Highcharts, ApexCharts and D3 elements, or the props of the React component. It changes nothing on the page. Chart.js, ECharts and uPlot charts that a site bundles without React keep their numbers private; for those, the screenshot or `get_page_images` is the only source.

`readPicturesInPage` reads charts and maps that a site paints as one picture, from the site's own objects: the last 200 bars of a TradingView chart, the bars on screen of a ChartIQ chart (Yahoo Finance), the formulas and tables of a Desmos or GeoGebra graph, Windy's forecast at 25 points of the map (wind, gusts, temperature, pressure and rain only), and the position, markers and place names of a Leaflet, Mapbox or MapLibre map that the page keeps in a global variable. Other maps, such as OpenStreetMap's own and Google Earth, are only in the screenshot.

Link addresses are not in the text; `get_page_html` gives them.

`[List 1, all 2000 rows ...]` holds the rows of a long list that draws only the ones on screen. `readListsInPage` finds them in the React or Vue component around the list, or in AG Grid. It gives only the columns whose values the rows on screen show, because the data can hold fields the site never shows; a column shown in another format, such as a date, is left out too. A list that keeps its rows in a private variable gives only the rows on screen. `find_in_page` does not search the chart and list data.

`[Editor 1, all 600 lines]` holds the whole text of a code editor that draws only the lines on screen: CodeMirror, Ace, Monaco, or GitHub's file page (`readEditorsInPage`). When a page keeps Monaco to itself, the text says that only the lines on screen could be read. `[Not loaded yet: 23 of this page's 30 screens ...]` means that the page keeps the place of content it hasn't drawn (`readGapsInPage`). A table that states more rows than it draws (`aria-rowcount`), such as a Spotify playlist, gets a similar line. A hidden field with more than 500 characters is left out: Baidu keeps 200,000 characters of its own code in one.

`[Chat, the 10 messages loaded so far ...]` holds a ChatGPT chat past the messages near the screen, which are the only ones in the page (`readChatInPage`). ChatGPT and Gemini open a long chat with its last messages and load earlier ones when someone scrolls up, so the text then says that the start may be missing.

`get_page_text` with `whole: true` loads such parts first (`readWholeInPage`): it scrolls the page's largest scrolling part up to a chat's beginning, or down to a list's end, and puts the page back where it was. A list may drop the rows that leave the screen, so the text of each step is kept, under `[The whole list, collected by scrolling ...]`. The page moves visibly for a few seconds. It stops after 25 s or when the person uses the page, and `[Not read to the end: ...]` then says so. The tab has to be visible on the screen: sites load nothing more in a background tab, or in a window that another window covers completely. A model with tools decides itself when to ask for this. For NVIDIA and OpenRouter, which have no tools, the helper does it whenever the first read comes back `incomplete`.

Chrome runs the reader in a frame only once the frame has loaded, and an advert may never finish. After 1 s the reader takes what the frames hold by then, and 1.5 s later only the page itself, in case a frame is too busy to answer (`inEveryFrame`).

Hidden parts are read as well, such as a closed answer in a list of questions. One with more than 2,000 characters goes to the end, under `[Hidden on the page now ...]`: Gmail keeps the inbox behind an open mail. A hidden part with its own `<main>` is left out while another `<main>` is on screen, because it is an earlier view: ChatGPT keeps the last chats that were opened.

### Files shown inside a page

Google Docs, Sheets and Slides, Drive, GitHub, Dropbox, Canvas file pages, Word, Excel and PowerPoint on the web, and PDF.js viewers show a file as pictures or load only its first pages. `viewerFile` in `extension/viewer-files.js` knows the download address of the file behind such a page, and it is fetched with the user's own sign-in, as the site's Download button would. A PDF then goes through the steps below. A Word, PowerPoint or Excel file becomes text in the extension (`officeText`), with tables, comments, notes, and sheet and slide numbers; hidden text, sheets, rows and columns are left out. This text goes first, under `[Whole file]`, and is cut at 2 million characters. If the site refuses, for example because the owner has turned downloads off, or takes more than 8 s, the page's own text is sent with a line that says it is only the loaded part. `find_in_page` doesn't search these files.

A web PDF is downloaded again only when its server reports a different validator ([tools.js:1624-1627](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/tools.js#L1624-L1627)). If the server doesn't answer that check within 3 s, the saved copy is used; if the download has no answer after 20 s, stops for 10 s or takes over 40 s, the helper tries it itself for 15 s and then says that the website is too slow (`fetchDocument` in `extension/tools.js`, `downloadPdf` in `helper/src/browser-mcp.ts`). A local PDF is converted again when its time or size changes ([browser-mcp.ts:306-310](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/browser-mcp.ts#L306-L310)).

### Text selected in a PDF

Text selected in Chrome's PDF viewer becomes the Selected chip. The panel asks the viewer for it every 800 ms (`watchPdf` in `extension/panel.js`), and the viewer answers only a page of the PDF's own origin. A `file:` page has none, so a local PDF is shown at an address of the extension instead: `/local/<file name>?f=<file address>` (`extension/local-pdf.js`). The service worker answers that address with the file's bytes, and Chrome shows them in the same viewer.

- Every local PDF is reopened there as it opens, whether or not the panel is open (`extension/background.js`). One that was open before the extension was loaded, or that the user went back to, gets a Reopen button in the panel instead, because reopening drops what was typed into it.
- The rest of the extension, the helper and the AI still see the `file://` address (`asLocalPdf`).
- Reloading or updating the extension closes these tabs, as Chrome does with every page of an extension.
- Websites cannot open the address, and it needs "Allow access to file URLs".

## Conversion

1. Up to four worker threads extract text, so the helper stays responsive ([converter.ts:9-66](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/docs/converter.ts#L9-L66)).
2. Pages are classed as text, scanned, garbled or math-heavy. Garbled text is dropped ([converter.ts:132-150](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/docs/converter.ts#L132-L150)).
3. Repeated headers and footers are removed ([page-quality.ts:56-73](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/docs/page-quality.ts#L56-L73)).
4. Lines are put in reading order (`helper/src/docs/page-layout.ts`): a column is read to its end before the next, a table with three or more columns gets ` | ` between its cells so that an empty cell doesn't shift the rest, and raised or lowered text stays with its word (`10^-3`, `H_2O`). Sideways text follows the upright text.
5. Form values stand beside their labels as `[value: ...]`, `[x]`, `[ ]` or `[empty]`, and secret ones as `[value hidden]`; comments and up to 20 link addresses per page follow the page's text (`helper/src/docs/page-notes.ts`). What someone types into a form in Chrome's PDF viewer without saving isn't in the file, so it can't be read.
6. Each page starts with a marker such as `<!-- p. 12 (printed 3) -->` ([converter.ts:240-242](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/docs/converter.ts#L240-L242)).
7. The outline comes from bookmarks, or from headings when there are none ([converter.ts:177-233](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/docs/converter.ts#L177-L233)).

The result is stored under the SHA-256 of the file. A stored copy made by an older version of these steps (`LAYOUT` in `helper/src/docs/converter.ts`), or whose page positions are wrong, is converted again ([cache.ts:74-113](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/docs/cache.ts#L74-L113)). Nothing deletes old entries. Memory keeps at most four documents or 8 million characters ([engine.ts:28-36](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/docs/engine.ts#L28-L36)).

## Budget

Each provider has one character budget per turn for page and PDF text ([providers.ts:17-19](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/providers.ts#L17-L19)):

| Claude | Gemini | ChatGPT | NVIDIA, OpenRouter |
| --- | --- | --- | --- |
| 400,000 | 160,000 | 300,000 | 100,000 |

Gemini's number is lower because its adapter drops everything after about 180,000 bytes of a message ([providers.ts:20-22](https://github.com/rpp5501/ai-side-panel/blob/9cbc06359102d35d9cdf26034710be1c27587938/helper/src/providers.ts#L20-L22)). If a message is still longer than that, for example with text in another script, the question also goes first ([helper.ts:1342-1345](https://github.com/rpp5501/ai-side-panel/blob/9cbc06359102d35d9cdf26034710be1c27587938/helper/src/helper.ts#L1342-L1345)).

One source can use the whole budget. Several sources share it: small ones go in whole, and the rest is split evenly ([source-budget.ts:1-20](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/docs/source-budget.ts#L1-L20)). The helper fills it in this order ([helper.ts:1186-1247](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L1186-L1247)):

1. PDFs. A document that fits goes in whole. Otherwise the sections the question names go in, or its outline with the passages that hold the question's rarer words, each with its page ([context.ts:154-159](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/docs/context.ts#L154-L159)) ([context.ts:262-286](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/docs/context.ts#L262-L286)). When several sources share the budget, and always with Gemini, the start of the document goes with those passages instead of its outline, once per chat: each search costs Gemini several seconds. NVIDIA and OpenRouter models have no tools to read the rest, so they get the start too, and are told that the user can ask for a page or section by number ([helper.ts:1220-1239](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L1220-L1239)).
2. Web pages, in the order of the tabs. A page is cut at its share: its beginning goes, plus up to a quarter of the share for passages further down that hold the question's rarer words, each with its position (`relevantPassages` in `helper/src/page-passages.ts`). A broad question gets only the beginning. A later question about the same long page or PDF brings its own passages, without the beginning again. A lone page is left out if fewer than 500 characters are free ([helper.ts:1268-1288](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L1268-L1288)).

The panel tells the user what was cut or left out ([panel.js:2334-2342](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L2334-L2342)).

Text already sent in this chat is not sent again while it is unchanged. The model gets a one-line note instead. If only the start was sent and at least half as much again fits now, the longer text goes ([helper.ts:1121-1128](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L1121-L1128)) ([helper.ts:1134-1148](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L1134-L1148)). Large context goes first and the question last, so the provider can cache the start ([helper.ts:1320-1323](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L1320-L1323)).

Under a question that looks like a lookup about a page or document (who, when, which, how many, a price, a date), Gemini gets one more line: give just the facts, briefly, without rechecking (`isLookup` in `helper/src/helper.ts`). On Low it otherwise rechecks and pads a simple answer, which doubled its time. Questions that ask why or how, or for a summary, a list or a draft, go without it, and so does every question while an answer style is on. The words are English, so a lookup in another language only takes longer.

## Only the asked section

`IMPLEMENTED`, off by default. With the Options setting on, a narrow question such as "summarize 7.1" sends only that section and says so in the chat, with a button to ask again with the whole document ([options.html:49-55](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/options.html#L49-L55)) ([panel.js:2361-2383](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L2361-L2383)).

It applies only when all of this holds ([context.ts:219-234](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/docs/context.ts#L219-L234)):

- the chat has one PDF, which has not been sent in full ([helper.ts:1111-1118](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L1111-L1118))
- the question names exactly one part, and that part is found once
- the question asks about that part, not the whole document or a comparison
- the part is at most half of the document

## Comparing sources

When the question asks for a comparison and at least two sources are shared, the helper asks for a table and a citation in each cell ([helper.ts:250-262](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L250-L262)) ([helper.ts:1150](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L1150)). Gemini is asked for the table but not for quotes from web pages, because on its Low level they made it think for about 7 s longer (18 s instead of 11 s for one question, the middle of seven runs each). The "Compare open tabs" skill still asks every AI for quotes. It also tells the model which sources were cut or could not be read.

| Source | Citation | Opens |
| --- | --- | --- |
| The only PDF | `[p. 12]` | That page |
| One of several PDFs | `[p. 12 \| d-<12 characters>]` | That page of that PDF ([helper.ts:1070-1100](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L1070-L1100)) |
| Web page | `[w-<tab id>: exact words]`, shown as the page's title | The page |

The panel links a citation only to a source the helper named, never to an address from the model ([panel.js:1516-1529](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L1516-L1529)) ([markdown.js:59-65](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/markdown.js#L59-L65)).

## Page images

PDF text loses formulas and scans have no text. For providers that accept images, the helper also sends up to 6 rendered pages, 4 MB in total ([context.ts:5-16](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/docs/context.ts#L5-L16)). It picks pages the question names, then the page in view, then the nearest ones ([context.ts:26-35](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/docs/context.ts#L26-L35)). Images the user attached count against the 6 ([helper.ts:1251-1261](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L1251-L1261)). They are drawn in a separate process, because on Windows a thread that had loaded the drawing library sometimes never closed.

The page in view is known only from `#page=N` in the address, so scrolling does not update it ([panel.js:3814-3819](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L3814-L3819)).

## Document tools

| Tool | Result |
| --- | --- |
| `doc_outline` | Sections with page ranges ([engine.ts:97-108](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/docs/engine.ts#L97-L108)) |
| `doc_search` | Keyword search by page, with prefixes and small typos ([engine.ts:72-76](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/docs/engine.ts#L72-L76)) ([engine.ts:110-166](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/docs/engine.ts#L110-L166)) |
| `doc_read` | A section or page range, about 60,000 characters at a time. For a single longer page it points to `doc_search` ([engine.ts:168-280](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/docs/engine.ts#L168-L280)) |

There is no vector index. See [decision 0002](../decisions/0002-keyword-search-for-documents.md).
