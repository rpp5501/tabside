import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { fetchDocument, isPdfTab } from "../tools.js";

for (const header of ["etag", "last-modified", "content-length"]) {
  test(`PDF cache revalidates ${header} and downloads only when it changes`, async t => {
    const originalChrome = globalThis.chrome, originalFetch = globalThis.fetch;
    t.after(() => { globalThis.chrome = originalChrome; globalThis.fetch = originalFetch; });
    const url = "https://example.com/book.pdf";
    globalThis.chrome = { tabs: { get: async () => ({ id: 5, url, title: "Book" }) } };
    let version = "1", gets = 0;
    globalThis.fetch = async (_url, options) => {
      const headers = { "content-type": "application/pdf", [header]: version };
      if (options.method === "HEAD") return new Response(null, { headers });
      gets++;
      return new Response(`%PDF-${version}`, { headers });
    };
    const first = await fetchDocument({ tabId: 5 });
    const args = { tabId: 5, cachedUrls: [url], cachedValidators: { [url]: first.validator } };
    for (let i = 0; i < 3; i++) assert.equal((await fetchDocument(args)).cached, true);
    assert.equal(gets, 1);
    version = "2";
    const changed = await fetchDocument(args);
    assert.notEqual(changed.validator, first.validator);
    assert.equal(Buffer.from(changed.data, "base64").toString(), "%PDF-2");
    assert.equal(gets, 2);
  });
}

test("PDF cache falls back to GET when HEAD cannot validate it", async t => {
  const originalChrome = globalThis.chrome, originalFetch = globalThis.fetch;
  t.after(() => { globalThis.chrome = originalChrome; globalThis.fetch = originalFetch; });
  const url = "https://example.com/book.pdf";
  globalThis.chrome = { tabs: { get: async () => ({ id: 5, url }) } };
  for (const status of [200, 405]) {
    let gets = 0;
    globalThis.fetch = async (_url, options) => {
      if (options.method === "HEAD") return new Response(null, { status });
      gets++;
      return new Response("%PDF-new", { headers: { "content-type": "application/pdf" } });
    };
    const result = await fetchDocument({ tabId: 5, cachedUrls: [url], cachedValidators: { [url]: "old" } });
    assert.equal(Buffer.from(result.data, "base64").toString(), "%PDF-new");
    assert.equal(gets, 1);
  }
});

test("a reload re-fetches a same-size PDF when the server has no ETag or Last-Modified", async t => {
  const originalChrome = globalThis.chrome, originalFetch = globalThis.fetch;
  t.after(() => { globalThis.chrome = originalChrome; globalThis.fetch = originalFetch; });
  const url = "https://example.com/reloaded.pdf";
  let onUpdated, version = "A", gets = 0;
  globalThis.chrome = { tabs: {
    get: async () => ({ id: 5, url }),
    onUpdated: { addListener: fn => { onUpdated = fn; } },
  } };
  globalThis.fetch = async (_url, options) => {
    const headers = { "content-type": "application/pdf", "content-length": "6" };
    if (options.method === "HEAD") return new Response(null, { headers });
    gets++;
    return new Response(`%PDF-${version}`, { headers });
  };
  const { fetchDocument: fetchReloaded } = await import("../tools.js?reload-cache-test");
  const first = await fetchReloaded({ tabId: 5 });
  const args = { tabId: 5, cachedUrls: [url], cachedValidators: { [url]: first.validator } };
  assert.equal((await fetchReloaded(args)).cached, true);
  assert.equal(gets, 1);
  version = "B";
  onUpdated?.(5, { status: "loading" }, { url });
  const changed = await fetchReloaded(args);
  assert.equal(Buffer.from(changed.data ?? "", "base64").toString(), "%PDF-B");
  assert.equal(gets, 2);
});

function htmlContext(url, { contentType = "text/html", readyState = "complete", docUrl = url, match = () => null } = {}) {
  return {
    window: { location: { href: url } },
    document: {
      contentType,
      readyState,
      URL: docUrl,
      querySelector: selector => match(selector),
    },
  };
}

test("confirmed complete ordinary HTML tabs perform zero PDF network probes across prompts", async t => {
  const originalChrome = globalThis.chrome, originalFetch = globalThis.fetch;
  t.after(() => { globalThis.chrome = originalChrome; globalThis.fetch = originalFetch; });
  const tabs = new Map([11, 12, 13].map(id => [id, { id, url: `https://example.test/page-${id}`, title: `Page ${id}`, status: "complete" }]));
  let fetches = 0;
  globalThis.fetch = async () => { fetches++; throw new Error("unexpected network probe"); };
  globalThis.chrome = {
    tabs: { get: async id => tabs.get(id) },
    scripting: {
      executeScript: async ({ target, func }) => [{
        result: vm.runInNewContext(`(${func.toString()})()`, htmlContext(tabs.get(target.tabId).url)),
      }],
    },
  };
  for (let prompt = 0; prompt < 3; prompt++) {
    for (const tab of tabs.values()) {
      await assert.rejects(() => fetchDocument({ tabId: tab.id }), /This tab is not a PDF/);
      assert.equal(await isPdfTab(tab), false);
    }
  }
  assert.equal(fetches, 0);
});

test("ambiguous tabs keep HTTP PDF detection and validator checks", async t => {
  const originalChrome = globalThis.chrome, originalFetch = globalThis.fetch;
  t.after(() => { globalThis.chrome = originalChrome; globalThis.fetch = originalFetch; });
  const url = "https://example.test/ambiguous";
  const cases = [
    { name: "loading status", tab: { id: 5, url, status: "loading" }, ctx: htmlContext(url) },
    { name: "pending navigation", tab: { id: 5, url, status: "complete", pendingUrl: "https://example.test/next" }, ctx: htmlContext(url) },
    { name: "encoded pdf path", tab: { id: 5, url: "https://example.test/file%2epdf", status: "complete" }, ctx: htmlContext("https://example.test/file%2epdf") },
    { name: "interactive readyState", tab: { id: 5, url, status: "complete" }, ctx: htmlContext(url, { readyState: "interactive" }) },
    { name: "non-html contentType", tab: { id: 5, url, status: "complete" }, ctx: htmlContext(url, { contentType: "application/xhtml+xml" }) },
    { name: "location mismatch", tab: { id: 5, url, status: "complete" }, ctx: htmlContext("https://example.test/other") },
    { name: "document URL mismatch", tab: { id: 5, url, status: "complete" }, ctx: htmlContext(url, { docUrl: "https://example.test/other" }) },
    { name: "embed present", tab: { id: 5, url, status: "complete" }, ctx: htmlContext(url, { match: s => s === "embed" ? {} : null }) },
    { name: "object present", tab: { id: 5, url, status: "complete" }, ctx: htmlContext(url, { match: s => s === "object" ? {} : null }) },
    { name: "pdf-viewer present", tab: { id: 5, url, status: "complete" }, ctx: htmlContext(url, { match: s => s === "pdf-viewer" ? {} : null }), expectPdf: true },
    { name: "script error", tab: { id: 5, url, status: "complete" }, scriptError: true },
    { name: "cached pdf validator", tab: { id: 5, url, status: "complete" }, ctx: htmlContext(url), cached: true },
  ];
  for (const c of cases) {
    let fetches = 0;
    globalThis.fetch = async (_url, options) => {
      fetches++;
      const headers = c.expectPdf || c.cached
        ? { "content-type": "application/pdf", etag: "v1" }
        : { "content-type": "text/html" };
      if (options.method === "HEAD") return new Response(null, { headers });
      return new Response(c.expectPdf ? "%PDF-1" : "<html></html>", { headers });
    };
    globalThis.chrome = {
      tabs: { get: async () => c.tab },
      scripting: {
        executeScript: async ({ func }) => {
          if (c.scriptError) throw new Error("Cannot access page");
          return [{ result: vm.runInNewContext(`(${func.toString()})()`, c.ctx) }];
        },
      },
    };
    if (c.cached) {
      const result = await fetchDocument({ tabId: 5, cachedUrls: [url], cachedValidators: { [url]: JSON.stringify(["v1", null, null]) } });
      assert.equal(result.cached, true, c.name);
    } else if (c.expectPdf) {
      const result = await fetchDocument({ tabId: 5 });
      assert.equal(Buffer.from(result.data, "base64").toString(), "%PDF-1", c.name);
    } else {
      await assert.rejects(() => fetchDocument({ tabId: 5 }), /This tab is not a PDF/, c.name);
    }
    assert.ok(fetches > 0, `${c.name} should probe the network`);
  }
});

test("same-URL reload checks PDF detection again without caching negative results by URL", async t => {
  const originalChrome = globalThis.chrome, originalFetch = globalThis.fetch;
  t.after(() => { globalThis.chrome = originalChrome; globalThis.fetch = originalFetch; });
  const url = "https://example.test/dynamic";
  let onUpdated, onRemoved, fetches = 0;
  const ctxByTab = new Map([
    [5, htmlContext(url)],
    [6, htmlContext(url, { readyState: "interactive" })],
  ]);
  globalThis.chrome = {
    tabs: {
      get: async id => ({ id, url, status: "complete" }),
      onUpdated: { addListener: fn => { onUpdated = fn; } },
      onRemoved: { addListener: fn => { onRemoved = fn; } },
    },
    scripting: {
      executeScript: async ({ target, func }) => [{
        result: vm.runInNewContext(`(${func.toString()})()`, ctxByTab.get(target.tabId)),
      }],
    },
  };
  globalThis.fetch = async (_url, options) => {
    fetches++;
    const headers = { "content-type": "application/pdf", etag: "v2" };
    if (options.method === "HEAD") return new Response(null, { headers });
    return new Response("%PDF-reloaded", { headers });
  };
  const { fetchDocument: fetchReloaded } = await import("../tools.js?reload-html-test");
  await assert.rejects(() => fetchReloaded({ tabId: 5 }), /This tab is not a PDF/);
  assert.equal(fetches, 0);

  // Another tab at the same URL is not skipped by URL alone.
  assert.equal(Buffer.from((await fetchReloaded({ tabId: 6 })).data, "base64").toString(), "%PDF-reloaded");
  assert.ok(fetches > 0);

  const beforeReload = fetches;
  onUpdated?.(5, { status: "loading" }, { url });
  assert.equal(Buffer.from((await fetchReloaded({ tabId: 5 })).data, "base64").toString(), "%PDF-reloaded");
  assert.ok(fetches > beforeReload);

  const afterReloadHtml = fetches;
  onUpdated?.(5, { status: "complete" }, { url });
  await assert.rejects(() => fetchReloaded({ tabId: 5 }), /This tab is not a PDF/);
  assert.equal(fetches, afterReloadHtml);

  ctxByTab.set(5, htmlContext(url, { contentType: "application/pdf" }));
  assert.equal(Buffer.from((await fetchReloaded({ tabId: 5 })).data, "base64").toString(), "%PDF-reloaded");
  assert.ok(fetches > afterReloadHtml);
  onRemoved?.(5);
});

test("a site that stops answering doesn't hold up a PDF that is already here, and the helper downloads one that isn't", async t => {
  const originalChrome = globalThis.chrome, originalFetch = globalThis.fetch;
  t.after(() => { globalThis.chrome = originalChrome; globalThis.fetch = originalFetch; });
  const url = "https://example.com/book.pdf";
  globalThis.chrome = { tabs: { get: async () => ({ id: 5, url, title: "Book" }) } };
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(AbortSignal, "timeout", (ms) => { const c = new AbortController(); setTimeout(() => c.abort(new DOMException("late", "TimeoutError")), ms); return c.signal; });
  let asked;
  const waiting = () => new Promise((r) => { asked = r; });
  globalThis.fetch = (_url, { signal }) => new Promise((_, fail) => { signal.addEventListener("abort", () => fail(signal.reason)); asked(); });
  let hang = waiting();
  const known = fetchDocument({ tabId: 5, cachedUrls: [url], cachedValidators: { [url]: "v" } });
  await hang; t.mock.timers.tick(3_000);
  assert.deepEqual(await known, { url, title: "Book", contentType: "application/pdf", validator: "v", cached: true });
  hang = waiting();
  const unknown = fetchDocument({ tabId: 5 });
  await hang; hang = waiting(); t.mock.timers.tick(3_000);
  await hang; t.mock.timers.tick(20_000);
  assert.equal((await unknown).tooLarge, true);

  // Seen with arxiv.org: the download began, then nothing came for four minutes.
  let pulls = 0;
  globalThis.fetch = async (_url, { method, signal }) => method === "HEAD" ? new Response(null, { headers: { "content-type": "application/pdf" } })
    : new Response(new ReadableStream({ start(c) { signal.addEventListener("abort", () => c.error(signal.reason)); }, pull(c) { if (pulls++ < 2) c.enqueue(new Uint8Array(9)); else asked(); } }, { highWaterMark: 0 }), { headers: { "content-type": "application/pdf", etag: "w" } });
  hang = waiting();
  const stalled = fetchDocument({ tabId: 5 });
  await hang; t.mock.timers.tick(10_000);
  assert.equal((await stalled).slow, true);

  // One that trickles for ever is given up too.
  globalThis.fetch = async (_url, { method, signal }) => method === "HEAD" ? new Response(null, { headers: { "content-type": "application/pdf" } })
    : new Response(new ReadableStream({ start(c) { signal.addEventListener("abort", () => c.error(signal.reason)); }, pull(c) { c.enqueue(new Uint8Array(9)); return new Promise(r => setTimeout(r, 5_000)); } }, { highWaterMark: 0 }), { headers: { "content-type": "application/pdf" } });
  let trickled;
  void fetchDocument({ tabId: 5 }).then(r => { trickled = r; });
  for (let s = 0; s <= 45 && !trickled; s += 5) { await new Promise(setImmediate); await new Promise(setImmediate); t.mock.timers.tick(5_000); await new Promise(setImmediate); }
  assert.equal(trickled?.slow, true);
});
