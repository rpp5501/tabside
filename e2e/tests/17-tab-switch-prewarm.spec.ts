// Switching to a PDF tab while the panel is open prepares it (fetch + convert) before any question.
import { test, expect } from "../fixtures";

test("switching to a PDF tab prewarms it (fetched before any question)", async ({ ext }) => {
  const alpha = await ext.openTab("/site/alpha.html");
  const pdf = await ext.openPdf(`${ext.site.url}/sample.pdf`);
  await alpha.bringToFront();
  const panel = await ext.openPanel({ over: alpha });
  await panel.ready();
  const before = ext.nm("prewarm", "in").length;
  const fetchesBefore = ext.nm("tool_call", "out").filter(r => r.msg.tool === "fetch_document").length;
  await pdf.bringToFront();
  const pdfTabId = await ext.tabId("sample.pdf");
  const w = await ext.until("prewarm for the pdf tab", () => ext.nm("prewarm", "in").slice(before).find(r => r.msg.contextTabIds?.includes(pdfTabId)));
  expect(w.msg.sessionId).toBeTruthy();
  await ext.until("pdf fetched without a question", () => ext.nm("tool_call", "out").filter(r => r.msg.tool === "fetch_document").length > fetchesBefore);
  expect(ext.prompts()).toHaveLength(0);
});

