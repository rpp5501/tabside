import { test, expect, type Ext, type Panel } from "../fixtures";

async function shareTabWithAt(panel: Panel, query: string, label: string) {
  await panel.input.fill(`@${query}`);
  const option = panel.page.locator("#mentions li[role='option']", { hasText: label });
  await expect(option).toHaveCount(1);
  await panel.press(option);
  await expect(panel.chips.filter({ hasText: label })).toHaveCount(1);
}

function assertWebSource(entry: any, expectedTitle?: string, expectedUrl?: string, expectedStatus?: "included" | "partial" | "unavailable") {
  expect(entry).toBeTruthy();
  expect(typeof entry).toBe("object");
  expect(Object.keys(entry).sort()).toEqual(["status", "title", "url"]);
  expect(typeof entry.title).toBe("string");
  if (expectedTitle !== undefined) expect(entry.title).toBe(expectedTitle);
  if (expectedStatus) expect(entry.status).toBe(expectedStatus);
  else expect(["included", "partial", "unavailable"]).toContain(entry.status);
  const parsed = new URL(entry.url);
  expect(["http:", "https:"]).toContain(parsed.protocol);
  expect(parsed.username).toBe("");
  expect(parsed.password).toBe("");
  if (expectedUrl !== undefined) expect(parsed.href).toBe(expectedUrl);
}

function assertComparisonFrame(ext: Ext, alphaId: number, betaId: number, exactKeys: boolean) {
  const out = ext.nm(undefined, "out");
  const frames = out.filter(r => r.msg.type === "comparison_sources");
  expect(frames).toHaveLength(1);
  const frameIdx = out.indexOf(frames[0]);
  const { sessionId, sources } = frames[0].msg;
  expect(typeof sessionId).toBe("string");
  const firstTextIdx = out.findIndex(r => r.msg.type === "text_delta" && r.msg.sessionId === sessionId);
  expect(firstTextIdx).toBeGreaterThan(frameIdx);

  expect(sources).toBeTruthy();
  expect(typeof sources).toBe("object");
  expect(Array.isArray(sources)).toBe(false);
  const keys = Object.keys(sources).sort();
  if (exactKeys) expect(keys).toEqual([`w-${alphaId}`, `w-${betaId}`].sort());
  else {
    for (const k of keys) expect(k).toMatch(/^w-\d+$/);
    expect(keys).toEqual(expect.arrayContaining([`w-${alphaId}`, `w-${betaId}`]));
  }
  for (const entry of Object.values(sources)) assertWebSource(entry);
  assertWebSource(sources[`w-${alphaId}`], "Alpha Page", `${ext.site.url}/site/alpha.html`, "included");
  assertWebSource(sources[`w-${betaId}`], "Beta Page", `${ext.site.url}/site/beta.html`, "included");
}

async function assertEvidenceRow(panel: Panel, ext: Ext, unknownAlias: string) {
  const row = panel.assistant.last().locator("table tbody tr").first();
  const alphaCell = row.locator("td").nth(1);
  const betaCell = row.locator("td").nth(2);
  const unknownCell = row.locator("td").nth(3);

  await expect(alphaCell.locator("a")).toHaveCount(1);
  await expect(alphaCell.locator("a")).toHaveAttribute("href", `${ext.site.url}/site/alpha.html#:~:text=quick%20brown%20fox`);
  await expect(betaCell.locator("a")).toHaveCount(1);
  await expect(betaCell.locator("a")).toHaveAttribute("href", `${ext.site.url}/site/beta.html#:~:text=five%20dozen%20liquor%20jugs`);
  await expect(unknownCell.locator("a")).toHaveCount(0);
  await expect(unknownCell.locator(".web-citation")).toHaveText("Source unavailable");
  await expect(unknownCell).toHaveText("Source unavailable");
  await expect(unknownCell).not.toContainText(unknownAlias);
}

test("compare open tabs sends comparison sources, links text fragments per cell, leaves unknown unlinked, and persists after reload", async ({ ext }) => {
  const alpha = await ext.openTab("/site/alpha.html");
  await ext.openTab("/site/beta.html");
  const alphaId = await ext.tabId("/site/alpha.html");
  const betaId = await ext.tabId("/site/beta.html");
  const unknownAlias = `w-${Math.max(alphaId, betaId, 999998) + 1}`;

  const panel = await ext.openPanel({ over: alpha });
  await panel.ready();

  // Remove the auto-attached active tab so both pages are explicitly shared with @.
  const removeButtons = panel.chips.locator("button");
  while ((await removeButtons.count()) > 0) await panel.press(removeButtons.first());
  await expect(panel.chips).toHaveCount(0);

  await shareTabWithAt(panel, "alpha", "Alpha Page");
  await shareTabWithAt(panel, "beta", "Beta Page");

  await panel.ask("Compare Alpha and Beta with evidence #compare-evidence");
  await panel.answer();

  const prompts = ext.prompts();
  expect(prompts).toHaveLength(1);
  expect(prompts[0].text).toContain(`w-${alphaId}`);
  expect(prompts[0].text).toContain(`w-${betaId}`);
  expect(prompts[0].text).toMatch(/unavailable/i);

  assertComparisonFrame(ext, alphaId, betaId, true);
  await assertEvidenceRow(panel, ext, unknownAlias);

  // Reload the panel and verify the saved comparison renders from history with the same links and unlinked unknown.
  await panel.page.reload({ waitUntil: "domcontentloaded" });
  await panel.ready();
  await assertEvidenceRow(panel, ext, unknownAlias);
  expect(ext.prompts()).toHaveLength(1);
  expect(panel.errors).toEqual([]);
});

test("compare open tabs preserves PDF page citations alongside web comparison sources", async ({ ext }) => {
  const pdfUrl = `${ext.site.url}/sample.pdf`;
  const pdf = await ext.openPdf(pdfUrl);
  await ext.openTab("/site/alpha.html");
  await ext.openTab("/site/beta.html");
  const pdfId = await ext.tabId("/sample.pdf");
  const alphaId = await ext.tabId("/site/alpha.html");
  const betaId = await ext.tabId("/site/beta.html");
  const unknownAlias = `w-${Math.max(alphaId, betaId, pdfId, 999998) + 1}`;

  const panel = await ext.openPanel({ over: pdf });
  await panel.ready();
  await shareTabWithAt(panel, "alpha", "Alpha Page");
  await shareTabWithAt(panel, "beta", "Beta Page");

  await panel.ask("Compare the PDF with Alpha and Beta #compare-evidence");
  await panel.answer();

  const prompts = ext.prompts();
  expect(prompts).toHaveLength(1);
  expect(prompts[0].text).toContain(`w-${alphaId}`);
  expect(prompts[0].text).toContain(`w-${betaId}`);
  expect(prompts[0].text).toMatch(/unavailable/i);

  assertComparisonFrame(ext, alphaId, betaId, false);
  await assertEvidenceRow(panel, ext, unknownAlias);

  const pdfRow = panel.assistant.last().locator("table tbody tr").nth(1);
  await expect(pdfRow.locator("td").nth(1).locator("a")).toHaveAttribute("href", `${pdfUrl}#page=3`);
  await expect(pdfRow.locator("td").nth(2).locator("a")).toHaveAttribute("href", `${pdfUrl}#page=4`);

  await panel.page.reload({ waitUntil: "domcontentloaded" });
  await panel.ready();
  await assertEvidenceRow(panel, ext, unknownAlias);
  const reloadedPdfRow = panel.assistant.last().locator("table tbody tr").nth(1);
  await expect(reloadedPdfRow.locator("td").nth(1).locator("a")).toHaveAttribute("href", `${pdfUrl}#page=3`);
  await expect(reloadedPdfRow.locator("td").nth(2).locator("a")).toHaveAttribute("href", `${pdfUrl}#page=4`);
  expect(ext.prompts()).toHaveLength(1);
  expect(panel.errors).toEqual([]);
});
