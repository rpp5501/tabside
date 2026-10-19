import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { getPageText } from "../tools.js";

const text = data => ({ nodeType: 3, data });
const element = (nodeName, ...childNodes) => ({ nodeType: 1, nodeName, childNodes });

function page(body, { url = "https://example.test/page", title = "Page", lead = null, parentReadable = false, isPdf = false } = {}) {
  const window = { location: { href: url }, frameElement: parentReadable ? {} : null };
  return {
    window, top: parentReadable ? {} : window,
    document: {
      body, title, contentType: isPdf ? "application/pdf" : "text/html",
      querySelector: selector => selector === "article" ? lead : null,
    },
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
  return { read: offset => getPageText({ tabId: 7, offset }), transfers };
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

test("paging preserves UTF-16 offsets across a surrogate pair at the chunk boundary", async t => {
  const prefix = "a".repeat(199_999);
  const h = harness(t, [{ frameId: 0, context: page(element("BODY", text(prefix + "😀z"))) }]);
  const first = await h.read();
  const second = await h.read(first.nextOffset);
  assert.equal(first.text, prefix + "\ud83d");
  assert.equal(second.text, "\ude00z");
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
