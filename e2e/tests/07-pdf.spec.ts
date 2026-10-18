// Feature 7: PDFs - served over http and opened from a file:// path, section injection, document_ready, clickable [p. N] citations, a 550-page book.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, expect, metric, BENCH_BOOK, ensureBenchBook, knownBug, rssMb, samplePdfBytes, type Ext, type Panel } from "../fixtures";

/** Resource blocks (the injected document context) of the last prompt the agent received. */
const injected = (ext: Ext) => ext.prompts().at(-1)!.blocks.filter((b: any) => b.type === "resource").map((b: any) => b.resource.text as string).join("\n");

async function openPdf(ext: Ext, url: string) {
  const page = await ext.context.newPage();
  // Chrome's PDF viewer navigations "fail" from Playwright's point of view (the viewer takes over the response): do not wait for load.
  await page.goto(url, { waitUntil: "commit" }).catch(() => {});
  await ext.until("pdf tab url", async () => (await ext.sw.evaluate(() => chrome.tabs.query({}))).some((t: any) => t.url === url));
  return page;
}

for (const kind of ["http", "http (no .pdf in the url, detected by content type)", "file"] as const) {
  test(`${kind} PDF: "summarize 7.1" injects that section, document_ready reaches the panel, [p. N] citations open the PDF at that page`, async ({ ext }) => {
    const url = kind === "file" ? `file://${join(ext.dir, "notes.pdf")}` : `${ext.site.url}/${kind === "http" ? "sample.pdf" : "viewer/sample"}`;
    if (kind === "file") writeFileSync(join(ext.dir, "notes.pdf"), await samplePdfBytes());
    const pdf = await openPdf(ext, url);
    const panel = await ext.openPanel({ over: pdf });
    await panel.ready();
    await expect(panel.chips).toHaveCount(1);

    await panel.input.fill("summarize 7.1");
    await panel.arm();
    const t0 = Date.now();
    await panel.input.press("Enter");
    await panel.turnMarks();
    const done = Date.now();
    metric("pdf", `${kind} sample PDF (4 pages): "summarize 7.1" first question -> answer`, done - t0);

    // The helper fetched the document through the extension (fetch_document) and converted it once.
    const fetches = ext.nm("tool_call", "out").filter(r => r.msg.tool === "fetch_document");
    expect(fetches.length).toBeGreaterThanOrEqual(1);
    const result = ext.nm("tool_result", "in").find(r => r.msg.callId === fetches[0].msg.callId)!.msg;
    expect(result.ok).toBe(true);
    if (kind === "file") expect(result.result.filePath).toBe(join(ext.dir, "notes.pdf"));
    else expect(result.result.data).toBeTruthy(); // http: the extension downloaded it and sent base64

    // Section 7.1 (and only the section) went into the prompt, with page markers and the citation instruction.
    const text = injected(ext);
    expect(text).toContain("7.1 Convex sets");
    expect(text).toContain("A convex set contains the line segment");
    expect(text).not.toContain("maximum margin"); // 7.2 is not part of "7.1"
    expect(text).toMatch(/<!-- p\. 3 -->/);
    expect(ext.prompts().at(-1)!.text).toContain("Cite as [p. N]");
    expect(ext.prompts().at(-1)!.text).not.toContain("browser tab ids"); // a PDF chip is replaced by the document, not passed as a tab

    // document_ready reached the panel, which shows the converted document.
    const ready = ext.nm("document_ready", "out");
    expect(ready).toHaveLength(1);
    expect(ready[0].msg).toMatchObject({ pages: 4, source: url });
    await expect(panel.page.locator(".doc-ready-chip")).toHaveText(/Converted: .* \(4 pages\)/);

    // The second question in the same chat reuses the document: no new fetch, no new conversion.
    const a2 = await panel.askTimed("and what about 7.2?");
    metric("pdf", `${kind} sample PDF: second question -> answer`, a2.done);
    expect(injected(ext)).toContain("maximum margin");
    // Each question asks the extension again, but the second answer is "cached" (http) / only a path (file): no download, no new conversion.
    const fetchResults = ext.nm("tool_result", "in").filter(r => r.msg.ok && r.msg.result?.contentType === "application/pdf");
    expect(fetchResults.length).toBeGreaterThanOrEqual(2);
    const second = fetchResults.at(-1)!.msg.result;
    if (kind === "file") expect(second.filePath).toBe(join(ext.dir, "notes.pdf"));
    else { expect(second.cached).toBe(true); expect(second.data).toBeUndefined(); expect(ext.nm("tool_call", "out").filter(r => r.msg.tool === "fetch_document").at(-1)!.msg.args.cachedUrls).toContain(url); }
    // BUG helper.ts:535 (cancelPending in prompt()'s finally) -> browser-mcp.ts:237 (cancelSession empties sentDocs): the
    // end of every turn forgets which documents were announced, so each later question sends document_ready again and
    // the panel stacks another "Converted: ..." chip per question.
    await knownBug("document_ready-repeated-every-question", async () => {
      expect(ext.nm("document_ready", "out")).toHaveLength(1);
      await expect(panel.page.locator(".doc-ready-chip")).toHaveCount(1, { timeout: 500 });
    });

    // Citations from the answer are links that open the PDF tab at the cited page.
    await panel.askTimed("where? #cite");
    const cite = panel.assistant.last().locator("a.citation-link", { hasText: "[p. 3]" });
    await expect(cite).toHaveAttribute("data-url", `${url}#page=3`);
    await (await panel.assistant.last().locator("a.citation-link", { hasText: "[p. 4]" })).dispatchEvent("click");
    await ext.until("pdf tab navigated to page 4", async () => (await ext.sw.evaluate(() => chrome.tabs.query({}))).some((t: any) => t.url === `${url}#page=4`));
    const tabs = await ext.sw.evaluate(() => chrome.tabs.query({}));
    expect(tabs.filter((t: any) => t.url?.startsWith(url))).toHaveLength(1); // focused the existing tab instead of opening a duplicate
    expect(tabs.find((t: any) => t.url === `${url}#page=4`).active).toBe(true);
    expect(panel.errors).toEqual([]);
  });
}

test.describe("550-page book", () => {
  test.skip(!ensureBenchBook(), "scripts/bench.mjs could not generate /tmp/aisp-bench-book.pdf");
  test("http: a 69 MB PDF is over Chrome's 64 MiB native-message limit and fails fast with a clear message", async ({ ext }) => {
    const pdf = await openPdf(ext, `${ext.site.url}/bench.pdf`);
    const panel = await ext.openPanel({ over: pdf });
    await panel.ready();
    await panel.input.fill("summarize 3.2");
    const t0 = Date.now();
    await panel.input.press("Enter");
    await expect(panel.banner).toContainText("48 MB limit", { timeout: 30_000 });
    metric("pdf-large", "http 69 MB PDF: time to the 'too large' error", Date.now() - t0);
    await expect(panel.send).toBeVisible(); // the composer is usable again, the helper did not wait for its 60 s tool timeout
    expect(ext.nm("tool_result", "in").some(r => r.msg.ok === false && /48 MB/.test(r.msg.error))).toBe(true);
  });

  for (const kind of ["file"] as const) {
    test(`${kind}: first question, second question, and a second new chat on the same PDF`, async ({ ext }) => {
      test.setTimeout(Number(process.env.E2E_BIG_TIMEOUT ?? 420_000));
      const url = kind === "file" ? `file://${BENCH_BOOK}` : `${ext.site.url}/bench.pdf`;
      const pdf = await openPdf(ext, url);
      const panel = await ext.openPanel({ over: pdf });
      await panel.ready();
      await expect(panel.chips).toHaveCount(1);
      const label = `550-page book via ${kind}`;

      // Worst case: Enter right after typing, so nothing was prepared in the background yet.
      const q1 = await panel.askTimed("summarize 3.2", 240_000);
      metric("pdf-large", `${label}: first question (read + hash + convert) -> answer`, q1.done);
      await expect(panel.page.locator(".doc-ready-chip")).toHaveText(/\(550 pages\)/);
      const text = injected(ext);
      expect(text).toContain("3.2 Section 3.2");
      expect(text.length).toBeLessThanOrEqual(45_000); // capped context, not the whole book
      metric("pdf-large", `${label}: injected context`, text.length, "chars");
      metric("pdf-large", `${label}: helper RSS after first conversion`, rssMb(ext.helperPid()!)!, "MB");

      const q2 = await panel.askTimed("and what about 3.3?", 240_000);
      metric("pdf-large", `${label}: second question, same chat -> answer`, q2.done);
      expect(injected(ext)).toContain("3.3 Section 3.3");

      await panel.press(panel.page.locator("#new-chat"));
      await panel.ready();
      await expect(panel.chips).toHaveCount(1);
      const q3 = await panel.askTimed("summarize 4.1", 240_000);
      metric("pdf-large", `${label}: first question of a second new chat (document cached on disk) -> answer`, q3.done);
      expect(injected(ext)).toContain("4.1 Section 4.1");
      metric("pdf-large", `${label}: helper RSS after three questions`, rssMb(ext.helperPid()!)!, "MB");
      console.log("[pdf-large] helper timing:", ext.timing(/prompt prepared|turn done/).join(" | "));
    });
  }
});
