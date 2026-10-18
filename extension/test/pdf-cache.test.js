import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchDocument } from "../tools.js";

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
