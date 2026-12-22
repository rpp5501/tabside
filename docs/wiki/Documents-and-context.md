# Documents and context

Verified against `main` @ `e585770`

This page covers how PDFs and page text become part of a prompt. The reading tools the model can call afterwards are on [Browser tools and safety](Browser-tools-and-safety.md).

## Where text comes from

| Source | Path |
| --- | --- |
| Web page in a shared tab | One read of up to the provider's budget, at most 1 million characters ([browser-mcp.ts:335-424](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/browser-mcp.ts#L335-L424)) ([tools.js:550](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/tools.js#L550)) |
| Local PDF (`file://`) | The helper reads the file itself ([browser-mcp.ts:306-311](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/browser-mcp.ts#L306-L311)) |
| PDF on the web | The extension downloads it with the user's cookies, up to 48 MB ([tools.js:1621-1654](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/tools.js#L1621-L1654)) |
| Larger PDF on the web | The helper downloads it without cookies, up to 300 MB ([browser-mcp.ts:123-132](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/browser-mcp.ts#L123-L132)) |
| Attached PDF | Up to 100 MB ([helper.ts:947-960](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/helper.ts#L947-L960)) |

A web PDF is downloaded again only when its server reports a different validator ([tools.js:1616-1619](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/tools.js#L1616-L1619)). A local PDF is converted again when its time or size changes ([browser-mcp.ts:306-310](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/browser-mcp.ts#L306-L310)).

## Conversion

1. Up to four worker threads extract text, so the helper stays responsive ([converter.ts:9-66](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/docs/converter.ts#L9-L66)).
2. Pages are classed as text, scanned, garbled or math-heavy. Garbled text is dropped ([converter.ts:132-150](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/docs/converter.ts#L132-L150)).
3. Repeated headers and footers are removed ([page-quality.ts:56-73](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/docs/page-quality.ts#L56-L73)).
4. Each page starts with a marker such as `<!-- p. 12 (printed 3) -->` ([converter.ts:240-242](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/docs/converter.ts#L240-L242)).
5. The outline comes from bookmarks, or from headings when there are none ([converter.ts:177-233](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/docs/converter.ts#L177-L233)).

The result is stored under the SHA-256 of the file. A stored copy whose page positions are wrong is converted again ([cache.ts:74-113](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/docs/cache.ts#L74-L113)). Nothing deletes old entries. Memory keeps at most four documents or 8 million characters ([engine.ts:28-36](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/docs/engine.ts#L28-L36)).

## Budget

Each provider has one character budget per turn for page and PDF text ([providers.ts:15-17](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/providers.ts#L15-L17)):

| Claude | Gemini | ChatGPT | NVIDIA, OpenRouter |
| --- | --- | --- | --- |
| 400,000 | 400,000 | 300,000 | 100,000 |

One source can use the whole budget. Several sources share it: small ones go in whole, and the rest is split evenly ([source-budget.ts:1-20](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/docs/source-budget.ts#L1-L20)). The helper fills it in this order ([helper.ts:1146-1204](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/helper.ts#L1146-L1204)):

1. PDFs. A document that fits goes in whole. Otherwise the parts the question names go in, or its outline ([context.ts:154-159](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/docs/context.ts#L154-L159)) ([context.ts:262-285](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/docs/context.ts#L262-L285)). When several sources share the budget, the start of the document can go instead of its outline ([helper.ts:1181-1194](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/helper.ts#L1181-L1194)).
2. Web pages, in the order of the tabs. A page is cut at its share. A lone page is left out if fewer than 500 characters are free ([helper.ts:1225-1245](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/helper.ts#L1225-L1245)).

The panel tells the user what was cut or left out ([panel.js:2101-2109](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/panel.js#L2101-L2109)).

Text already sent in this chat is not sent again while it is unchanged. The model gets a one-line note instead. If only the start was sent and more fits now, the longer text goes ([helper.ts:1081-1088](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/helper.ts#L1081-L1088)) ([helper.ts:1094-1108](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/helper.ts#L1094-L1108)). Large context goes first and the question last, so the provider can cache the start ([helper.ts:1277-1280](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/helper.ts#L1277-L1280)).

## Only the asked section

`IMPLEMENTED`, off by default. With the Options setting on, a narrow question such as "summarize 7.1" sends only that section and says so in the chat, with a button to ask again with the whole document ([options.html:52-58](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/options.html#L52-L58)) ([panel.js:2125-2147](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/panel.js#L2125-L2147)).

It applies only when all of this holds ([context.ts:219-234](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/docs/context.ts#L219-L234)):

- the chat has one PDF, which has not been sent in full ([helper.ts:1071-1078](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/helper.ts#L1071-L1078))
- the question names exactly one part, and that part is found once
- the question asks about that part, not the whole document or a comparison
- the part is at most half of the document

## Comparing sources

When the question asks for a comparison and at least two sources are shared, the helper asks for a table and a citation in each cell ([helper.ts:233-245](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/helper.ts#L233-L245)) ([helper.ts:1110](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/helper.ts#L1110)). It also tells the model which sources were cut or could not be read.

| Source | Citation | Opens |
| --- | --- | --- |
| The only PDF | `[p. 12]` | That page |
| One of several PDFs | `[p. 12 \| d-<12 characters>]` | That page of that PDF ([helper.ts:1035-1065](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/helper.ts#L1035-L1065)) |
| Web page | `[w-<tab id>: exact words]` | The page |

The panel links a citation only to a source the helper named, never to an address from the model ([panel.js:1415-1428](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/panel.js#L1415-L1428)) ([markdown.js:59-65](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/markdown.js#L59-L65)).

## Page images

PDF text loses formulas and scans have no text. For providers that accept images, the helper also sends up to 6 rendered pages, 4 MB in total ([context.ts:5-16](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/docs/context.ts#L5-L16)). It picks pages the question names, then the page in view, then the nearest ones ([context.ts:26-35](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/docs/context.ts#L26-L35)). Images the user attached count against the 6 ([helper.ts:1208-1218](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/helper.ts#L1208-L1218)).

The page in view is known only from `#page=N` in the address, so scrolling does not update it ([panel.js:3488-3493](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/panel.js#L3488-L3493)).

## Document tools

| Tool | Result |
| --- | --- |
| `doc_outline` | Sections with page ranges ([engine.ts:97-108](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/docs/engine.ts#L97-L108)) |
| `doc_search` | Keyword search by page, with prefixes and small typos ([engine.ts:72-76](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/docs/engine.ts#L72-L76)) ([engine.ts:110-166](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/docs/engine.ts#L110-L166)) |
| `doc_read` | A section or page range, about 60,000 characters at a time ([engine.ts:168-280](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/docs/engine.ts#L168-L280)) |

There is no vector index. See [decision 0002](../decisions/0002-keyword-search-for-documents.md).
