# 0002: Keyword search for documents, no vector database

Status: `IMPLEMENTED` since 2026-10-17 (`b4e26ac`). Recorded afterwards from the evidence below.

**Choice.** PDFs become Markdown with page markers. The model gets an outline, a keyword search and a page reader.

**Why.** A question about section 7.1 of an open PDF had run for more than five minutes, because the agent searched the user's disk instead. The plan asked for search driven by the model, without a vector database ([PLAN.md:73-80](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/PLAN.md#L73-L80)).

**Cost.** Search matches words, with prefixes and small typos ([engine.ts:72-76](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/docs/engine.ts#L72-L76)). A question that uses other words than the document can miss.
