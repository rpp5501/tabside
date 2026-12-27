import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { getPageText, findInPage, executeTool } from "../tools.js";

const text = data => ({ nodeType: 3, data });
const element = (nodeName, ...childNodes) => ({ nodeType: 1, nodeName, childNodes });

function page(body, { url = "https://example.test/page", title = "Page", lead = null, parentReadable = false, isPdf = false } = {}) {
  const window = { location: { href: url }, frameElement: parentReadable ? {} : null };
  return {
    window, top: parentReadable ? {} : window,
    document: {
      body, title, contentType: isPdf ? "application/pdf" : "text/html",
      querySelector: () => null,
      querySelectorAll: selector => selector === "article" && lead ? [Object.assign(lead, { checkVisibility: () => true })] : [],
    },
    getComputedStyle: () => ({ content: "none" }),
    Node: { TEXT_NODE: 3, ELEMENT_NODE: 1, DOCUMENT_FRAGMENT_NODE: 11 },
  };
}

function harness(t, frames) {
  const originalChrome = globalThis.chrome;
  t.after(() => { globalThis.chrome = originalChrome; });
  const transfers = [];
  globalThis.chrome = {
    tabs: { get: async () => ({ id: 7, url: "https://example.test/page", title: "Fallback" }) },
    scripting: { executeScript: async ({ target, func, args }) => {
      assert.deepEqual(target, { tabId: 7, allFrames: true });
      // Chrome serializes the function without its closure, then serializes its results.
      const results = frames.map(({ frameId, context }) => ({ frameId,
        result: vm.runInNewContext(`(${func.toString()})(...args)`, { ...context, args }),
      }));
      const json = JSON.stringify(results);
      transfers.push(JSON.parse(json));
      return JSON.parse(json);
    } },
  };
  return { read: (offset, maxChars) => getPageText({ tabId: 7, offset, ...(maxChars !== undefined ? { maxChars } : {}) }), transfers };
}

test("page extraction bounds first-page transport while retaining the full length", async t => {
  const h = harness(t, [{ frameId: 0, context: page(element("BODY", text("x".repeat(3_200_000)))) }]);
  const first = await h.read();
  assert.deepEqual(first, { title: "Page", url: "https://example.test/page", text: "x".repeat(200_000),
    truncated: true, totalChars: 3_200_000, nextOffset: 200_000 });
  assert.ok(Buffer.byteLength(JSON.stringify(h.transfers[0])) < 201_000,
    "a 200k response must not transport the multi-megabyte tail from the content script");
});

test("paging keeps cross-origin frame headers and lengths even when their transported prefixes are clipped", async t => {
  const main = "m".repeat(200_003), child = "c".repeat(210_000);
  const childUrl = "https://other.test/frame";
  const full = main + `\n\n[Frame: ${childUrl}]\n` + child;
  const h = harness(t, [
    { frameId: 4, context: page(element("BODY", text(child)), { url: childUrl }) },
    { frameId: 0, context: page(element("BODY", text(main))) },
    { frameId: 5, context: page(element("BODY")) },
    { frameId: 6, context: page(element("BODY", text("already included")), { parentReadable: true }) },
  ]);
  let reconstructed = "";
  for (const offset of [0, 200_000, 400_000]) {
    const result = await h.read(offset);
    assert.equal(result.text, full.slice(offset, offset + 200_000));
    assert.equal(result.totalChars, full.length);
    reconstructed += result.text;
  }
  assert.equal(reconstructed, full);
  // Exercise a range inside the synthetic header, rather than just at page boundaries.
  assert.equal((await h.read(main.length + 3)).text, full.slice(main.length + 3, main.length + 200_003));
  assert.ok(h.transfers[0].filter(f => f.result.text).every(f => f.result.text.length <= 200_000));
});

test("paging clamps offsets and reads current DOM and URL on every call", async t => {
  const body = element("BODY", text("a".repeat(200_001)));
  const context = page(body);
  const h = harness(t, [{ frameId: 0, context }]);
  assert.equal((await h.read(-10)).nextOffset, 200_000);
  assert.equal((await h.read(200_000)).text, "a");
  for (const offset of [200_001, 999_999, Infinity]) {
    assert.deepEqual(await h.read(offset), { title: "Page", url: "https://example.test/page", text: "",
      totalChars: 200_001, truncated: false });
  }
  body.childNodes = [text("updated")];
  context.window.location.href = "https://example.test/updated";
  context.document.title = "Updated";
  assert.deepEqual(await h.read(), { title: "Updated", url: "https://example.test/updated", text: "updated",
    totalChars: 7, truncated: false });
});

test("paging never splits a surrogate pair at the chunk boundary", async t => {
  const prefix = "a".repeat(199_999);
  const h = harness(t, [{ frameId: 0, context: page(element("BODY", text(prefix + "😀z"))) }]);
  const first = await h.read();
  const second = await h.read(first.nextOffset);
  assert.equal(first.text, prefix);
  assert.equal(first.nextOffset, 199_999);
  assert.equal(second.text, "😀z");
  assert.equal(first.totalChars, 200_002);
  assert.equal(first.text + second.text, prefix + "😀z");
  assert.equal(second.truncated, false);
  assert.equal(second.nextOffset, undefined);
});

test("whole-page formatting and same-origin content remain included exactly once", async t => {
  const lead = element("ARTICLE", element("P", text(" lead  text ")));
  const shadow = element("WIDGET", text("unused light DOM"));
  shadow.shadowRoot = { nodeType: 11, nodeName: "#document-fragment", childNodes: [text("shadow")] };
  const slot = element("SLOT", text("fallback"));
  slot.assignedNodes = () => [text("assigned")];
  const iframe = element("IFRAME");
  iframe.contentDocument = { body: element("BODY", text("same origin")) };
  const cell = (value, cellIndex) => Object.assign(element("TD", text(value)), { cellIndex });
  const body = element("BODY", element("NAV", text("menu")), lead,
    element("DETAILS", element("SUMMARY", text("closed")), element("P", text("hidden"))),
    element("PRE", text("  a\n    b")), element("TABLE", element("TR", cell("A", 0), cell("B", 1))),
    element("P", shadow), element("P", slot), iframe, element("SCRIPT", text("excluded")));
  const h = harness(t, [
    { frameId: 0, context: page(body, { lead }) },
    { frameId: 2, context: page(iframe.contentDocument.body, { parentReadable: true }) },
  ]);
  const result = await h.read();
  assert.equal(result.text, "lead text\nmenu\nclosed\nhidden\na\n    b\nA | B\nshadow\nassigned\nsame origin");
  assert.equal(result.totalChars, result.text.length);
});

test("empty pages and PDF routing preserve their existing results", async t => {
  const context = page(null);
  const h = harness(t, [{ frameId: 0, context }]);
  assert.deepEqual(await h.read(), { title: "Page", url: "https://example.test/page", text: "",
    totalChars: 0, truncated: false });
  context.document.contentType = "application/pdf";
  await assert.rejects(h.read(), /doc_outline, doc_search, or doc_read with tabId 7/);
});

test("internal maxChars performs one bounded extraction for a 1,050,000-char page vs baseline pagination", async t => {
  const source = "0123456789".repeat(105_000);
  const baseline = harness(t, [{ frameId: 0, context: page(element("BODY", text(source))) }]);
  let baselinePrefix = "", offset = 0;
  while (offset !== undefined && baselinePrefix.length < 1_000_000) {
    const chunk = await baseline.read(offset);
    baselinePrefix += chunk.text;
    offset = chunk.nextOffset;
  }
  const baselineTransport = baseline.transfers.reduce((sum, frames) => sum + frames[0].result.text.length, 0);
  assert.equal(baseline.transfers.length, 5);
  assert.equal(baselineTransport, 3_000_000);

  const bounded = harness(t, [{ frameId: 0, context: page(element("BODY", text(source))) }]);
  const result = await bounded.read(0, 400_000);
  const boundedTransport = bounded.transfers.reduce((sum, frames) => sum + frames[0].result.text.length, 0);
  assert.equal(bounded.transfers.length, 1);
  assert.equal(boundedTransport, 400_000);
  assert.deepEqual(result, { title: "Page", url: "https://example.test/page", text: baselinePrefix.slice(0, 400_000),
    truncated: true, totalChars: 1_050_000, nextOffset: 400_000 });
  assert.equal((baselineTransport - boundedTransport) / baselineTransport, 2_600_000 / 3_000_000);
});

test("internal maxChars supports 100k, custom caps, zero budget, 3M clamping, and rejects invalid limits", async t => {
  const source = "abcdefghij".repeat(305_000);
  const h = harness(t, [{ frameId: 0, context: page(element("BODY", text(source))) }]);
  for (const cap of [100_000, 37_500, 0]) {
    const before = h.transfers.length;
    const result = await h.read(0, cap);
    assert.equal(h.transfers.length - before, 1);
    assert.equal(h.transfers.at(-1)[0].result.text.length, cap);
    assert.deepEqual(result, { title: "Page", url: "https://example.test/page", text: source.slice(0, cap),
      truncated: true, totalChars: 3_050_000, nextOffset: cap });
  }
  const clamped = await h.read(0, 3_500_000);
  assert.equal(clamped.text.length, 3_000_000);
  assert.equal(clamped.totalChars, 3_050_000);
  assert.equal(clamped.truncated, true);
  assert.equal(clamped.nextOffset, 3_000_000);
  for (const bad of [-1, 1.5, NaN, Infinity, "100"]) {
    await assert.rejects(() => h.read(0, bad), /maxChars/);
  }
  const empty = harness(t, [{ frameId: 0, context: page(null) }]);
  assert.deepEqual(await empty.read(0, 0), { title: "Page", url: "https://example.test/page", text: "",
    totalChars: 0, truncated: false });
});

test("internal maxChars preserves frame headers, UTF-16 offsets, and unreadable-tab fallbacks", async t => {
  const main = "m".repeat(250_000), child = "c".repeat(300_000), childUrl = "https://other.test/embed";
  const full = main + `\n\n[Frame: ${childUrl}]\n` + child;
  const framed = harness(t, [
    { frameId: 0, context: page(element("BODY", text(main))) },
    { frameId: 3, context: page(element("BODY", text(child)), { url: childUrl }) },
  ]);
  const res = await framed.read(0, 400_000);
  assert.equal(framed.transfers.length, 1);
  assert.deepEqual(res, { title: "Page", url: "https://example.test/page", text: full.slice(0, 400_000),
    truncated: true, totalChars: full.length, nextOffset: 400_000 });

  const prefix = "a".repeat(99_999);
  const utf = harness(t, [{ frameId: 0, context: page(element("BODY", text(prefix + "😀z"))) }]);
  const first = await utf.read(0, 100_000);
  const second = await utf.read(first.nextOffset);
  assert.equal(first.text, prefix);
  assert.equal(second.text, "😀z");
  assert.equal(first.text + second.text, prefix + "😀z");

  const originalChrome = globalThis.chrome, originalFetch = globalThis.fetch;
  t.after(() => { globalThis.chrome = originalChrome; globalThis.fetch = originalFetch; });
  globalThis.chrome = {
    tabs: { get: async () => ({ id: 7, url: "https://example.test/blocked", title: "Blocked" }) },
    scripting: { executeScript: async () => { throw new Error("Cannot access page"); } },
  };
  globalThis.fetch = async () => new Response(null, { headers: { "content-type": "text/html" } });
  await assert.rejects(() => getPageText({ tabId: 7, maxChars: 100_000 }), /Cannot access page/);
  globalThis.fetch = async () => new Response(null, { headers: { "content-type": "application/pdf" } });
  await assert.rejects(() => getPageText({ tabId: 7, maxChars: 100_000 }), /doc_outline, doc_search, or doc_read with tabId 7/);
});

test("findInPage locates far-tail EXCEPTION-42 at ~970k using get_page_text normalization", async t => {
  const lead = element("ARTICLE", element("P", text("  intro   heading  ")));
  const filler = "alpha beta gamma delta\n".repeat(42_173);
  const body = element(
    "BODY",
    element("SCRIPT", text("EXCEPTION-42 ignored in script")),
    lead,
    element("P", text(filler)),
    element("P", text("tail   marker  EXCEPTION-42  after")),
  );
  const h = harness(t, [{ frameId: 0, context: page(body, { lead }) }]);
  const result = await findInPage({ tabId: 7, query: "EXCEPTION-42" });

  assert.equal(result.tabId, 7);
  assert.equal(result.matches.length, 1);
  assert.equal(result.truncated, false);
  assert.equal(result.coverage.status, "complete");
  assert.equal(result.coverage.complete, true);
  assert.equal(result.coverage.scannedChars, result.coverage.totalChars);
  assert.deepEqual(result.coverage.reasons, []);
  assert.ok(result.matches[0].offset > 969_000 && result.matches[0].offset < 971_000);
  assert.equal(result.matches[0].frameId, 0);
  assert.equal(result.matches[0].frameOffset, result.matches[0].offset);
  assert.equal(result.matches[0].length, "EXCEPTION-42".length);
  assert.ok(result.matches[0].snippet.includes("tail marker EXCEPTION-42 after"));
  assert.ok(Buffer.byteLength(JSON.stringify(h.transfers[0]), "utf8") < 4096);
  assert.ok(Buffer.byteLength(JSON.stringify(result), "utf8") <= 8192);

  const pageSlice = await h.read(result.matches[0].offset, result.matches[0].length);
  assert.equal(pageSlice.text, "EXCEPTION-42");
  assert.equal(pageSlice.totalChars, result.coverage.totalChars);
});

test("findInPage handles duplicate hits, cross-origin offsets, no hits, literal queries, and match caps", async t => {
  const main = "first EXCEPTION-42 middle exception-42 " + "z".repeat(200_000);
  const child = "embed EXCEPTION-42 end";
  const childUrl = "https://other.test/frame";
  const full = main + `\n\n[Frame: ${childUrl}]\n` + child;
  const h = harness(t, [
    { frameId: 4, context: page(element("BODY", text(child)), { url: childUrl }) },
    { frameId: 0, context: page(element("BODY", text(main))) },
    { frameId: 5, context: page(element("BODY")) },
    { frameId: 6, context: page(element("BODY", text("already included EXCEPTION-42")), { parentReadable: true }) },
  ]);

  const allHits = await findInPage({ tabId: 7, query: "EXCEPTION-42" });
  assert.deepEqual(allHits.matches.map(m => [m.frameId, m.offset, m.frameOffset]), [
    [0, 6, 6],
    [0, 26, 26],
    [4, 200_081, 6],
  ]);
  for (const hit of allHits.matches) {
    assert.equal(full.slice(hit.offset, hit.offset + hit.length).toLowerCase(), "exception-42");
  }
  assert.equal(allHits.coverage.status, "complete");
  assert.equal(allHits.coverage.searchedFrames, 2);
  assert.equal(allHits.coverage.mergedSameOriginFrames, 1);

  const exactHits = await findInPage({ tabId: 7, query: "EXCEPTION-42", caseSensitive: true });
  assert.deepEqual(exactHits.matches.map(m => m.offset), [6, 200_081]);

  const capped = await findInPage({ tabId: 7, query: "EXCEPTION-42", maxMatches: 2 });
  assert.deepEqual(capped.matches.map(m => m.offset), [6, 26]);
  assert.equal(capped.truncated, true);
  assert.equal(capped.coverage.status, "partial");
  assert.equal(capped.coverage.complete, false);
  assert.ok(capped.coverage.reasons.includes("match_limit"));

  const none = await findInPage({ tabId: 7, query: "NOT-PRESENT-999" });
  assert.deepEqual(none.matches, []);
  assert.equal(none.truncated, false);
  assert.equal(none.coverage.status, "complete");
  assert.equal(none.coverage.complete, true);
  assert.deepEqual(none.coverage.reasons, []);

  const literal = harness(t, [{ frameId: 0, context: page(element("BODY", text("price: cost [a+b]*(c)? today"))) }]);
  const literalHit = await findInPage({ tabId: 7, query: "cost [a+b]*(c)?" });
  assert.equal(literalHit.matches.length, 1);
  assert.equal(literalHit.matches[0].offset, 7);
  assert.equal((await literal.read(7, 15)).text, "cost [a+b]*(c)?");
});

test("findInPage reports partial coverage for scan limits, unreadable/PDF frames, and strict 8 KiB result cap", async t => {
  const source = "EARLY-1 " + "x".repeat(500) + " LATE-2";
  harness(t, [{ frameId: 0, context: page(element("BODY", text(source))) }]);

  const missedByLimit = await findInPage({ tabId: 7, query: "LATE-2", maxScannedChars: 200 });
  assert.deepEqual(missedByLimit.matches, []);
  assert.equal(missedByLimit.truncated, true);
  assert.equal(missedByLimit.coverage.status, "partial");
  assert.equal(missedByLimit.coverage.complete, false);
  assert.equal(missedByLimit.coverage.scannedChars, 200);
  assert.equal(missedByLimit.coverage.totalChars, source.length);
  assert.equal(missedByLimit.coverage.truncatedFrames, 1);
  assert.ok(missedByLimit.coverage.reasons.includes("scan_limit"));

  const hitBeforeLimit = await findInPage({ tabId: 7, query: "EARLY-1", maxScannedChars: 200 });
  assert.equal(hitBeforeLimit.matches.length, 1);
  assert.equal(hitBeforeLimit.matches[0].offset, 0);
  assert.equal(hitBeforeLimit.coverage.status, "partial");
  assert.ok(hitBeforeLimit.coverage.reasons.includes("scan_limit"));

  const originalChrome = globalThis.chrome;
  t.after(() => { globalThis.chrome = originalChrome; });
  globalThis.chrome = {
    tabs: { get: async () => ({ id: 7, url: "https://example.test/page", title: "Page" }) },
    scripting: { executeScript: async ({ func, args }) => [
      { frameId: 0, result: vm.runInNewContext(`(${func.toString()})(...args)`, { ...page(element("BODY", text("ok hit"))), args }) },
      { frameId: 3, error: "Cannot access frame" },
      { frameId: 4, result: { isPdf: true, url: "https://example.test/embed.pdf" } },
    ] },
  };
  const partialFrames = await findInPage({ tabId: 7, query: "hit" });
  assert.equal(partialFrames.matches.length, 1);
  assert.equal(partialFrames.coverage.status, "partial");
  assert.equal(partialFrames.coverage.complete, false);
  assert.equal(partialFrames.coverage.unreadableFrames, 2);
  assert.ok(partialFrames.coverage.reasons.includes("unreadable_frame"));
  assert.ok(partialFrames.coverage.reasons.includes("pdf_frame"));

  const longUrl = "https://example.test/" + "u".repeat(1_500);
  const query = "HIT-" + "😀".repeat(60);
  const repeated = (query + " " + "😀".repeat(150) + " ").repeat(25);
  globalThis.chrome = {
    tabs: { get: async () => ({ id: 7, url: longUrl, title: "T".repeat(1_000) }) },
    scripting: { executeScript: async ({ func, args }) => [
      { frameId: 0, result: vm.runInNewContext(`(${func.toString()})(...args)`, { ...page(element("BODY", text(repeated)), { url: longUrl, title: "T".repeat(1_000) }), args }) },
    ] },
  };
  const capped = await findInPage({ tabId: 7, query, contextChars: 400, maxMatches: 25 });
  assert.ok(Buffer.byteLength(JSON.stringify(capped), "utf8") <= 8192);
  assert.equal(capped.truncated, true);
  assert.equal(capped.coverage.status, "partial");
  assert.equal(capped.coverage.complete, false);
  assert.ok(capped.coverage.reasons.includes("result_cap"));
  assert.ok(capped.matches.length >= 1 && capped.matches.length < 25);
});

test("findInPage rejects stale navigation, invalid args, non-HTML/PDF tabs, and dispatches through executeTool with validated args", async t => {
  const originalChrome = globalThis.chrome;
  t.after(() => { globalThis.chrome = originalChrome; });

  let scriptCalls = 0;
  let currentTab = { id: 7, url: "https://example.test/a", title: "A" };
  let tabSequence = [];
  let frameContext = page(element("BODY", text("EXCEPTION-42")), { url: "https://example.test/a" });
  globalThis.chrome = {
    tabs: { get: async () => (tabSequence.length ? tabSequence.shift() : currentTab) },
    scripting: { executeScript: async ({ func, args }) => {
      scriptCalls += 1;
      return [{ frameId: 0, result: vm.runInNewContext(`(${func.toString()})(...args)`, { ...frameContext, args }) }];
    } },
  };

  for (const badTabId of [undefined, null, -1, 1.5, "7"]) {
    await assert.rejects(() => findInPage({ tabId: badTabId, query: "x" }), /tabId/);
  }
  for (const badQuery of ["", "   ", "q".repeat(513), 42]) {
    await assert.rejects(() => findInPage({ tabId: 7, query: badQuery }), /query/);
  }

  await assert.rejects(
    () => findInPage({ tabId: 7, query: "EXCEPTION-42", expectedUrl: "https://example.test/old" }),
    /Stale navigation/
  );
  assert.equal(scriptCalls, 0);

  currentTab = { id: 7, url: "https://example.test/a", pendingUrl: "https://example.test/b", title: "A" };
  await assert.rejects(() => findInPage({ tabId: 7, query: "EXCEPTION-42" }), /navigating/);
  assert.equal(scriptCalls, 0);

  currentTab = { id: 7, url: "https://example.test/a", title: "A" };
  frameContext = page(element("BODY", text("EXCEPTION-42")), { url: "https://example.test/b" });
  await assert.rejects(() => findInPage({ tabId: 7, query: "EXCEPTION-42" }), /Stale navigation/);

  frameContext = page(element("BODY", text("EXCEPTION-42")), { url: "https://example.test/a" });
  tabSequence = [
    { id: 7, url: "https://example.test/a", title: "A" },
    { id: 7, url: "https://example.test/c", title: "C" },
  ];
  await assert.rejects(() => findInPage({ tabId: 7, query: "EXCEPTION-42" }), /Stale navigation/);

  frameContext = page(element("BODY", text("plain text")));
  frameContext.document.contentType = "text/plain";
  frameContext.window.location.href = "https://example.test/a";
  await assert.rejects(() => findInPage({ tabId: 7, query: "plain" }), /not an HTML document/);

  frameContext = page(element("BODY", text("pdf")), { url: "https://example.test/a", isPdf: true });
  await assert.rejects(() => findInPage({ tabId: 7, query: "pdf" }), /doc_outline, doc_search, or doc_read with tabId 7/);

  currentTab = { id: 7, url: "https://example.test/a", title: "A" };
  tabSequence = [];
  frameContext = page(element("BODY", text("EXCEPTION-42")), { url: "https://example.test/a" });

  const dispatched = await executeTool("find_in_page", { tabId: 7, query: "  EXCEPTION-42  " });
  assert.equal(dispatched.tabId, 7);
  assert.equal(dispatched.query, "EXCEPTION-42");
  assert.equal(dispatched.matches.length, 1);
  await assert.rejects(() => executeTool("find_in_page", { query: "EXCEPTION-42" }), /explicit integer/);
  await assert.rejects(() => executeTool("find_in_page", { tabId: 7, query: "   " }), /non-empty string/);
});
