// Deterministic context transport checks. The stub agent does not judge factual answers.
import { test, expect, type Ext, type Panel } from "../fixtures";

const pages = (ext: Ext) => ext.prompts().at(-1)!.blocks.filter((b: any) => b.type === "text" && b.text.startsWith("<page tabId="));
const resources = (ext: Ext) => ext.prompts().at(-1)!.blocks.filter((b: any) => b.type === "resource");

async function mention(panel: Panel, query: string) {
  // The picker query ends at whitespace; match a longer title in the resulting list.
  await panel.input.fill(`@${query.split(" ")[0]}`);
  const option = panel.page.locator("#mentions li").filter({ hasText: query });
  await expect(option).toHaveCount(1);
  await panel.press(option);
}

test("contradictory tabs with the same title retain separate URLs, ids and evidence", async ({ ext }) => {
  const east = await ext.openTab("/site/alpha.html?office=east");
  const west = await ext.openTab("/site/beta.html?office=west");
  await east.setContent("<title>Office schedule</title><article><h1>East office</h1><p>EAST-EVIDENCE: closes at 17:00 on Friday.</p></article>");
  await west.setContent("<title>Office schedule</title><article><h1>West office</h1><p>WEST-EVIDENCE: closes at 20:00 on Friday.</p></article>");
  const eastId = await ext.tabId("office=east"), westId = await ext.tabId("office=west");
  const panel = await ext.openPanel({ over: east });
  await panel.ready();
  await mention(panel, "office=west");
  await expect(panel.chips).toHaveText([/Office schedule/, /Office schedule/]);
  await panel.askTimed("Compare the Friday closing times and identify each source.");
  const blocks = pages(ext);
  expect(blocks).toHaveLength(2);
  expect(blocks[0].text).toContain(`<page tabId="${eastId}" title="Office schedule" url="${east.url()}">`);
  expect(blocks[0].text).toContain("EAST-EVIDENCE: closes at 17:00");
  expect(blocks[0].text).not.toContain("WEST-EVIDENCE");
  expect(blocks[1].text).toContain(`<page tabId="${westId}" title="Office schedule" url="${west.url()}">`);
  expect(blocks[1].text).toContain("WEST-EVIDENCE: closes at 20:00");
  expect(blocks[1].text).not.toContain("EAST-EVIDENCE");
  expect(ext.nm("prompt", "in").at(-1)!.msg.contextTabIds).toEqual([eastId, westId]);
  // A context tab cannot be added a second time through the picker.
  await panel.input.fill("@office=west");
  await expect(panel.page.locator("#mentions")).toContainText("No matching tabs");
  await panel.input.press("Escape");
  expect(panel.errors).toEqual([]);
});

test("navigation in the attached tab refreshes its chip and prompt provenance before the next question", async ({ ext }) => {
  const page = await ext.openTab("/site/alpha.html");
  const id = await ext.tabId("alpha.html");
  const panel = await ext.openPanel({ over: page });
  await panel.ready();
  await panel.askTimed("Read the current page.");
  expect(pages(ext)[0].text).toContain("E2E-MARKER-ALPHA");
  await page.goto(`${ext.site.url}/site/beta.html`);
  await expect(panel.chips).toHaveText([/Beta Page/]);
  await expect(panel.chips.locator("span")).toHaveAttribute("title", page.url());
  await panel.askTimed("Read the current page again.");
  expect(pages(ext)).toHaveLength(1);
  expect(pages(ext)[0].text).toContain(`<page tabId="${id}" title="Beta Page" url="${page.url()}">`);
  expect(pages(ext)[0].text).toContain("E2E-MARKER-BETA");
  expect(ext.prompts().at(-1)!.text).not.toContain("E2E-MARKER-ALPHA");
  expect(ext.nm("prompt", "in").at(-1)!.msg.contextTabIds).toEqual([id]);
  expect(panel.errors).toEqual([]);
});

test("removing and then closing an explicitly attached tab excludes it from later prompts", async ({ ext }) => {
  const alpha = await ext.openTab("/site/alpha.html");
  const beta = await ext.openTab("/site/beta.html");
  const alphaId = await ext.tabId("alpha.html"), betaId = await ext.tabId("beta.html");
  const panel = await ext.openPanel({ over: alpha });
  await panel.ready();
  await mention(panel, "Beta Page");
  await panel.askTimed("Read both pages.");
  expect(pages(ext)).toHaveLength(2);
  await panel.press(panel.chips.filter({ hasText: "Beta Page" }).locator("button"));
  await panel.askTimed("Read the remaining page.");
  expect(ext.nm("prompt", "in").at(-1)!.msg.contextTabIds).toEqual([alphaId]);
  // Alpha was sent with the first prompt and is unchanged: one note, and nothing at all about the removed tab.
  expect(pages(ext)).toHaveLength(0);
  expect(ext.prompts().at(-1)!.text).toMatch(/The text of tab \d+ \("Alpha Page", [^)]*alpha\.html\) was sent earlier in this chat and has not changed\./);
  expect(ext.prompts().at(-1)!.text).not.toContain("E2E-MARKER-BETA");
  expect(ext.prompts().at(-1)!.text).not.toContain("Beta Page");
  await mention(panel, "Beta Page");
  await expect(panel.chips).toHaveCount(2);
  await beta.close();
  await expect(panel.chips).toHaveText([/Alpha Page/]);
  await panel.askTimed("Read after the other tab was closed.");
  expect(ext.nm("prompt", "in").at(-1)!.msg.contextTabIds).toEqual([alphaId]);
  expect(pages(ext)).toHaveLength(0);
  expect(ext.prompts().at(-1)!.text).toMatch(/The text of tab \d+ \("Alpha Page", [^)]*alpha\.html\) was sent earlier in this chat and has not changed\./);
  expect(ext.prompts().at(-1)!.text).not.toContain("E2E-MARKER-BETA");
  expect(ext.prompts().at(-1)!.text).not.toContain("Beta Page");
  expect(ext.nm("tool_call", "out").filter(r => r.t >= ext.nm("prompt", "in").at(-1)!.t && r.msg.args.tabId === betaId)).toEqual([]);
  expect(panel.errors).toEqual([]);
});

// A small configured budget (contextChars) makes the shared-budget behavior cheap to exercise.
test.describe("shared budget", () => {
test.use({ setup: { flags: {}, config: { contextChars: { claude: 30_000 } }, sync: {}, noHost: false, args: [] } });
test("multiple long Unicode pages share one context budget and every attached tab keeps a share", async ({ ext }) => {
  const first = await ext.openTab("/site/alpha.html?budget=first");
  const second = await ext.openTab("/site/beta.html?budget=second");
  const third = await ext.openTab("/site/beta.html?budget=third");
  const unicode = "東京 café العربية 👩🏽‍💻 e\u0301";
  await first.setContent(`<title>Budget first</title><article><p>${unicode} FIRST-PAGE ${"a".repeat(18_000)}</p></article>`);
  await second.setContent(`<title>Budget second</title><article><p>SECOND-PAGE ${"b".repeat(18_000)} SECOND-TAIL</p></article>`);
  await third.setContent("<title>Budget third</title><article><p>THIRD-PAGE-EVIDENCE</p></article>");
  const thirdId = await ext.tabId("budget=third");
  const panel = await ext.openPanel({ over: first });
  await panel.ready();
  await mention(panel, "Budget second");
  await mention(panel, "Budget third");
  await panel.askTimed("Compare the attached pages.");
  const blocks = pages(ext);
  expect(blocks).toHaveLength(3); // each source is reserved a share before the rest is split (7654337)
  expect(blocks[0].text).toContain(unicode);
  expect(blocks[1].text).toContain("SECOND-PAGE");
  expect(blocks[1].text).not.toContain("SECOND-TAIL");
  expect(blocks[1].text).toMatch(/\[Included the first \d+ of \d+ characters; get_page_text has the rest\.\]/);
  expect(blocks.reduce((n: number, b: any) => n + b.text.split("\n").slice(1, -1).join("\n").replace(/\n\[Included the first[^\]]*\]$/, "").length, 0)).toBeLessThanOrEqual(30_000);
  expect(blocks[2].text).toContain(`<page tabId="${thirdId}"`);
  expect(blocks[2].text).toContain("THIRD-PAGE-EVIDENCE");
  expect(panel.errors).toEqual([]);
});
});

test("an unreadable tab does not erase readable evidence or inherit another tab's text", async ({ ext }) => {
  const alpha = await ext.openTab("/site/alpha.html");
  const internal = await ext.context.newPage();
  await internal.goto("chrome://version");
  const internalId = await ext.tabId("chrome://version");
  const panel = await ext.openPanel({ over: alpha });
  await panel.ready();
  await mention(panel, "chrome://version");
  await panel.askTimed("Compare the attached tabs using only the available evidence.");
  expect(pages(ext)).toHaveLength(1);
  expect(pages(ext)[0].text).toContain("E2E-MARKER-ALPHA");
  expect(pages(ext)[0].text).not.toContain(`<page tabId="${internalId}"`);
  expect(ext.prompts().at(-1)!.text).toContain('Unavailable (could not read; do not cite or guess): "About Version"'); // a comparison names it instead (7654337)
  expect(panel.errors).toEqual([]);
});

test("a tab navigated away from a converted PDF sends current HTML without stale document excerpts", async ({ ext }) => {
  const pdf = await ext.openPdf(`${ext.site.url}/sample.pdf`);
  const id = await ext.tabId("sample.pdf");
  const panel = await ext.openPanel({ over: pdf });
  await panel.ready();
  await panel.askTimed("Summarize section 7.1.");
  expect(resources(ext).some((b: any) => b.resource.text.includes("A convex set"))).toBe(true);
  await pdf.goto(`${ext.site.url}/site/beta.html`);
  await expect(panel.chips).toHaveText([/Beta Page/]);
  await panel.askTimed("What does page 1 of the current tab say?");
  expect(resources(ext)).toEqual([]);
  expect(pages(ext)).toHaveLength(1);
  expect(pages(ext)[0].text).toContain(`<page tabId="${id}" title="Beta Page" url="${pdf.url()}">`);
  expect(pages(ext)[0].text).toContain("E2E-MARKER-BETA");
  expect(ext.prompts().at(-1)!.text).not.toContain("A convex set");
  expect(ext.prompts().at(-1)!.text).not.toContain("sample.pdf");
  expect(panel.errors).toEqual([]);
});
