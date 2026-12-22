# Documents and context

Verified against `main` @ `0b10760`

This page covers how PDFs and page text become part of a prompt. The reading tools the model can call afterwards are on [Browser tools and safety](Browser-tools-and-safety.md).

## Where text comes from

| Source | Path |
| --- | --- |
| Web page in a shared tab | `get_page_text`, 200,000 characters per call, up to about 1 million ([browser-mcp.ts:238-250](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/browser-mcp.ts#L238-L250)) ([tools.js:410](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/tools.js#L410)) |
| Local PDF (`file://`) | The helper reads the file itself ([browser-mcp.ts:209-214](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/browser-mcp.ts#L209-L214)) |
| PDF on the web | The extension downloads it with the user's cookies, up to 48 MB ([tools.js:1057-1090](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/tools.js#L1057-L1090)) |
| Larger PDF on the web | The helper downloads it without cookies, up to 300 MB ([browser-mcp.ts:64-73](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/browser-mcp.ts#L64-L73)) |
| Attached PDF | Up to 100 MB ([helper.ts:698-712](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/helper.ts#L698-L712)) |

A web PDF is downloaded again only when its server reports a different validator ([tools.js:1052-1055](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/tools.js#L1052-L1055)). A local PDF is converted again when its time or size changes ([browser-mcp.ts:209-213](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/browser-mcp.ts#L209-L213)).

## Conversion

1. Up to four worker threads extract text, so the helper stays responsive ([converter.ts:9-42](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/docs/converter.ts#L9-L42)).
2. Pages are classed as text, scanned, garbled or math-heavy. Garbled text is dropped ([converter.ts:114-138](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/docs/converter.ts#L114-L138)).
3. Repeated headers and footers are removed ([page-quality.ts:56-73](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/docs/page-quality.ts#L56-L73)).
4. Each page starts with a marker such as `<!-- p. 12 (printed 3) -->` ([converter.ts:206-211](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/docs/converter.ts#L206-L211)).
5. The outline comes from bookmarks, or from headings when there are none ([converter.ts:150-199](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/docs/converter.ts#L150-L199)).

The result is stored under the SHA-256 of the file ([cache.ts:18-50](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/docs/cache.ts#L18-L50)). Nothing deletes old entries. Memory keeps at most four documents or 8 million characters ([engine.ts:28-36](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/docs/engine.ts#L28-L36)).

## Budget

Each provider has one character budget per turn for page and PDF text ([providers.ts:15-17](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/providers.ts#L15-L17)):

| Claude | Gemini | ChatGPT | NVIDIA, OpenRouter |
| --- | --- | --- | --- |
| 400,000 | 400,000 | 300,000 | 100,000 |

The helper fills it in this order ([helper.ts:749-799](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/helper.ts#L749-L799)):

1. PDFs. A document that fits goes in whole. Otherwise the parts the question names go in, or its outline ([context.ts:151-181](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/docs/context.ts#L151-L181)).
2. Web pages, in the order of the tabs. A page is cut when the budget runs out, and left out below 500 characters.

The panel tells the user what was cut or left out ([panel.js:1484-1491](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/panel.js#L1484-L1491)).

Text already sent in this chat is not sent again while it is unchanged. The model gets a one-line note instead ([helper.ts:761-762](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/helper.ts#L761-L762)) ([helper.ts:790-792](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/helper.ts#L790-L792)). Large context goes first and the question last, so the provider can cache the start ([helper.ts:815-818](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/helper.ts#L815-L818)).

## Page images

PDF text loses formulas and scans have no text. For providers that accept images, the helper also sends up to 6 rendered pages, 4 MB in total ([context.ts:5-16](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/docs/context.ts#L5-L16)). It picks pages the question names, then the page in view, then the nearest ones ([context.ts:26-35](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/docs/context.ts#L26-L35)). Images the user attached count against the 6 ([helper.ts:773-778](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/helper.ts#L773-L778)).

The page in view is known only from `#page=N` in the address, so scrolling does not update it ([panel.js:2728-2733](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/panel.js#L2728-L2733)).

## Document tools

| Tool | Result |
| --- | --- |
| `doc_outline` | Sections with page ranges ([engine.ts:97-108](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/docs/engine.ts#L97-L108)) |
| `doc_search` | Keyword search by page, with prefixes and small typos ([engine.ts:72-76](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/docs/engine.ts#L72-L76)) ([engine.ts:110-166](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/docs/engine.ts#L110-L166)) |
| `doc_read` | A section or page range, about 60,000 characters at a time ([engine.ts:168-280](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/docs/engine.ts#L168-L280)) |

There is no vector index. See [decision 0002](../decisions/0002-keyword-search-for-documents.md).
