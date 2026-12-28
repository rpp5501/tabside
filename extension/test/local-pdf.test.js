import { test } from "node:test";
import assert from "node:assert/strict";
import { asLocalPdf, localPdfFile, localPdfUrl } from "../local-pdf.js";

globalThis.chrome = { runtime: { id: "me" } };

test("a file address survives the trip through the extension's address, page and odd characters included", () => {
  for (const url of ["file:///C:/a%20b/odd%20%231%20%26%20c%2541.pdf#page=3", "file://server/share/%C3%BCn%C3%AF.pdf", "file:///C:/100%.pdf"]) assert.equal(localPdfFile(localPdfUrl(url)), url);
  assert.equal(new URL(localPdfUrl("file:///C:/a%20b.pdf#page=3")).pathname, "/local/a%20b.pdf"); // the viewer shows this name
  assert.deepEqual(asLocalPdf({ id: 1, url: localPdfUrl("file:///a.pdf") }), { id: 1, url: "file:///a.pdf" });
});

test("only this extension's own address stands for a file, and only for a file", () => {
  for (const url of [undefined, "", "https://x.test/local/a.pdf?f=file:///a.pdf", "chrome-extension://other/local/a.pdf?f=file:///a.pdf", "chrome-extension://me/options.html?f=file:///a.pdf", "chrome-extension://me/local/a.pdf?f=https://x.test/a.pdf", "chrome-extension://me/local/a.pdf"]) assert.equal(localPdfFile(url), null, url);
});
