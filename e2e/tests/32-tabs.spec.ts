// Multi-tab context parity with Gemini in Chrome: add/remove up to 10 tabs (picker or @), across windows. Pages are built in-test with setContent
// (the fixture server only serves a fixed file list), so e2e/fixtures-32/ stays empty.
import { test, expect, metric, type Ext, type Panel } from "../fixtures";
import type { Page } from "@playwright/test";

const pages = (ext: Ext) => ext.prompts().at(-1)!.blocks.filter((b: any) => b.type === "text" && b.text.startsWith("<page tabId="));
const lastIds = (ext: Ext): number[] | undefined => ext.nm("prompt", "in").at(-1)!.msg.contextTabIds;
/** The helper's one-line stand-in for a tab whose text was already sent in this chat and is unchanged. */
const sentNote = (title: string) => new RegExp(`The text of tab \\d+ \\("${title}", [^)]*\\) was sent earlier in this chat and has not changed\\.`);
const num = (i: number) => String(i).padStart(2, "0");

/** Opens a tab whose title is Tabfact<NN> and whose text carries a unique fact. */
async function factTab(ext: Ext, i: number, extra = ""): Promise<Page> {
  const p = await ext.openTab(`/site/alpha.html?fact=${num(i)}`);
  await p.setContent(`<title>Tabfact${num(i)}</title><article><h1>Fact ${num(i)}</h1><p>FACT-${num(i)}-ZEBRA-${i * 7}. ${extra}</p></article>`);
  return p;
}
/** Types @query and picks the single match by click. */
async function mention(panel: Panel, query: string) {
  await panel.input.fill(`@${query}`);
  const option = panel.page.locator("#mentions li").filter({ hasText: query });
  await expect(option).toHaveCount(1);
  await panel.press(option);
}
async function timed<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const t0 = Date.now();
  try { return await fn(); } finally { metric("tabs32", name, Date.now() - t0); }
}

test("@ autocomplete filters by title and url and selects by keyboard (arrows, Enter, Escape)", async ({ ext }) => {
  await timed("at-autocomplete", async () => {
    const first = await factTab(ext, 1);
    await factTab(ext, 2); await factTab(ext, 3);
    const panel = await ext.openPanel({ over: first });
    await panel.ready();
    const list = panel.page.locator("#mentions");
    await panel.input.fill("@");
    await expect(list.locator("li")).toHaveCount(3); // tabfact02, tabfact03, the panel tab; tabfact01 is already a chip
    await panel.input.fill("@TABFACT0"); // case-insensitive
    await expect(list.locator("li")).toHaveCount(2);
    await panel.input.fill("@fact=03"); // matches the URL too
    await expect(list.locator("li")).toHaveCount(1);
    await panel.input.fill("@tabfact0");
    await expect(list.locator("li")).toHaveCount(2);
    await panel.input.press("ArrowDown");
    await expect(list.locator("li").nth(1)).toHaveAttribute("aria-selected", "true");
    await panel.input.press("ArrowUp"); await panel.input.press("ArrowUp"); // wraps to last
    await expect(list.locator("li").nth(1)).toHaveAttribute("aria-selected", "true");
    await panel.input.press("Enter");
    await expect(panel.chips).toHaveCount(2);
    expect(ext.nm("prompt", "in")).toHaveLength(0); // Enter picked, did not send
    await panel.input.fill("x @tabfact0");
    await expect(list).toBeVisible();
    await panel.input.press("Escape");
    await expect(list).toBeHidden();
    expect(panel.errors).toEqual([]);
  });
});

test("ten tabs with distinct facts all reach the provider, each tagged with its tab id", async ({ ext }) => {
  await timed("ten-tabs", async () => {
    const tabs: Page[] = [];
    for (let i = 1; i <= 10; i++) tabs.push(await factTab(ext, i));
    const panel = await ext.openPanel({ over: tabs[0] });
    await panel.ready();
    for (let i = 2; i <= 10; i++) await mention(panel, `tabfact${num(i)}`);
    await expect(panel.chips).toHaveCount(10);
    await panel.askTimed("List every fact code.");
    expect(lastIds(ext)).toHaveLength(10);
    const blocks = pages(ext);
    expect(blocks).toHaveLength(10);
    for (let i = 1; i <= 10; i++) expect(blocks.filter((b: any) => b.text.includes(`FACT-${num(i)}-ZEBRA-${i * 7}.`))).toHaveLength(1);
    expect(panel.errors).toEqual([]);
  });
});

test("an 11th tab is refused with a visible explanation (Gemini in Chrome caps at 10)", async ({ ext }) => {
  await timed("eleventh-tab", async () => {
    const tabs: Page[] = [];
    for (let i = 1; i <= 11; i++) tabs.push(await factTab(ext, i));
    const panel = await ext.openPanel({ over: tabs[0] });
    await panel.ready();
    for (let i = 2; i <= 10; i++) await mention(panel, `tabfact${num(i)}`);
    await expect(panel.chips).toHaveCount(10);
    await panel.input.fill("@tabfact11");
    const option = panel.page.locator("#mentions li").filter({ hasText: "tabfact11" });
    const offered = await option.count();
    if (offered) await panel.press(option);
    await panel.page.waitForTimeout(300);
    const chips = await panel.chips.count();
    const notice = (await panel.page.locator("#banner, #mentions").allInnerTexts()).join(" | ");
    expect(chips, `picker offered 11th=${offered}; chips=${chips}; notice=${JSON.stringify(notice)}`).toBeLessThanOrEqual(10);
    expect(notice, "a limit message is shown").toMatch(/10|limit|maximum|max/i);
  });
});

test("removing a chip excludes that tab from the next prompt", async ({ ext }) => {
  await timed("remove-chip", async () => {
    const a = await factTab(ext, 1); await factTab(ext, 2); await factTab(ext, 3);
    const panel = await ext.openPanel({ over: a });
    await panel.ready();
    await mention(panel, "tabfact02"); await mention(panel, "tabfact03");
    await panel.askTimed("all three");
    expect(pages(ext)).toHaveLength(3);
    await panel.press(panel.chips.filter({ hasText: "Tabfact02" }).locator("button"));
    await expect(panel.chips).toHaveCount(2);
    await panel.askTimed("two only");
    // Tabs 1 and 3 were sent with the first prompt and are unchanged: notes, no re-sent text. The removed tab leaves no trace at all.
    const text = ext.prompts().at(-1)!.blocks.map((b: any) => b.text ?? "").join("\n");
    expect(pages(ext)).toHaveLength(0);
    expect(text).toMatch(sentNote("Tabfact01")); expect(text).toMatch(sentNote("Tabfact03"));
    expect(text).not.toContain("FACT-02-"); expect(text).not.toContain("Tabfact02");
    expect(lastIds(ext)).toHaveLength(2);
    expect(panel.errors).toEqual([]);
  });
});

test("closing a referenced tab mid-chat drops its chip and later prompts keep the others", async ({ ext }) => {
  await timed("close-referenced", async () => {
    const a = await factTab(ext, 1); const b = await factTab(ext, 2); await factTab(ext, 3);
    const bId = await ext.tabId("fact=02");
    const panel = await ext.openPanel({ over: a });
    await panel.ready();
    await mention(panel, "tabfact02"); await mention(panel, "tabfact03");
    await panel.askTimed("first");
    expect(pages(ext)).toHaveLength(3);
    await b.close();
    await expect(panel.chips).toHaveCount(2);
    await panel.askTimed("after close");
    expect(lastIds(ext)).not.toContain(bId);
    // The survivors are unchanged since the first prompt: notes only. The closed tab is absent entirely.
    const text = ext.prompts().at(-1)!.blocks.map((b: any) => b.text ?? "").join("\n");
    expect(pages(ext)).toHaveLength(0);
    expect(text).toMatch(sentNote("Tabfact01")); expect(text).toMatch(sentNote("Tabfact03"));
    expect(text).not.toContain("FACT-02-"); expect(text).not.toContain("Tabfact02");
    expect(panel.errors).toEqual([]);
  });
});

test("navigating a referenced (non-active) tab updates its chip and the next prompt carries the new page", async ({ ext }) => {
  await timed("navigate-referenced", async () => {
    const a = await factTab(ext, 1); const b = await factTab(ext, 2);
    const panel = await ext.openPanel({ over: a });
    await panel.ready();
    await mention(panel, "tabfact02");
    await panel.askTimed("before");
    await b.goto(`${ext.site.url}/site/beta.html`);
    await expect(panel.chips.filter({ hasText: "Beta Page" })).toHaveCount(1);
    await panel.askTimed("after");
    // The unchanged tab becomes a note; the navigated tab is re-sent with its new page and the old page's text is gone.
    expect(pages(ext)).toHaveLength(1);
    const text = ext.prompts().at(-1)!.blocks.map((b: any) => b.text ?? "").join("\n");
    expect(pages(ext)[0].text).toContain("E2E-MARKER-BETA"); expect(pages(ext)[0].text).toContain('title="Beta Page"');
    expect(text).toMatch(sentNote("Tabfact01"));
    expect(text).not.toContain("FACT-02-"); expect(text).not.toContain("Tabfact02");
    expect(panel.errors).toEqual([]);
  });
});

test("tabs in a second window appear in the picker and reach the provider", async ({ ext }) => {
  await timed("second-window", async () => {
    const a = await factTab(ext, 1);
    const created = ext.context.waitForEvent("page");
    await ext.sw.evaluate((url) => chrome.windows.create({ url, focused: false }), `${ext.site.url}/site/beta.html?fact=02`);
    const w2 = await created;
    await w2.waitForLoadState("load");
    await w2.setContent("<title>Tabfact02</title><article><p>FACT-02-ZEBRA-14. second window</p></article>");
    const wins = await ext.sw.evaluate(async () => (await chrome.tabs.query({})).filter(t => t.url?.includes("fact=")).map(t => t.windowId));
    expect(new Set(wins).size).toBe(2);
    const panel = await ext.openPanel({ over: a });
    await panel.ready();
    await mention(panel, "tabfact02");
    await expect(panel.chips).toHaveCount(2);
    await panel.askTimed("both windows");
    expect(pages(ext)).toHaveLength(2);
    expect(pages(ext).map((p: any) => p.text).join("\n")).toContain("FACT-02-ZEBRA-14");
    await w2.close();
    await expect(panel.chips).toHaveCount(1);
    expect(panel.errors).toEqual([]);
  });
});

test("two tabs with the same URL are both attachable and sent as separate pages", async ({ ext }) => {
  await timed("duplicate-urls", async () => {
    const one = await ext.openTab("/site/alpha.html?same=1");
    const two = await ext.openTab("/site/alpha.html?same=1");
    await one.setContent("<title>Same</title><p>COPY-ONE-TEXT</p>");
    await two.setContent("<title>Same</title><p>COPY-TWO-TEXT</p>");
    const panel = await ext.openPanel({ over: one });
    await panel.ready();
    await panel.input.fill("@same");
    await expect(panel.page.locator("#mentions li")).toHaveCount(1); // the other copy, not the already-chipped one
    await panel.input.press("Enter");
    await expect(panel.chips).toHaveCount(2);
    await panel.askTimed("compare");
    expect(new Set(lastIds(ext)).size).toBe(2);
    const text = pages(ext).map((p: any) => p.text).join("\n");
    expect(pages(ext)).toHaveLength(2);
    expect(text).toContain("COPY-ONE-TEXT"); expect(text).toContain("COPY-TWO-TEXT");
    expect(panel.errors).toEqual([]);
  });
});

test("the active-tab chip follows tab switches without disturbing explicit chips; dismissing stops it", async ({ ext }) => {
  await timed("auto-chip-toggle", async () => {
    const a = await factTab(ext, 1); const b = await factTab(ext, 2); const c = await factTab(ext, 3);
    await a.bringToFront();
    const panel = await ext.openPanel({ over: a });
    await panel.ready();
    await mention(panel, "tabfact02"); // explicit
    await expect(panel.chips).toHaveText([/Tabfact01/, /Tabfact02/]);
    await c.bringToFront();
    await expect(panel.chips).toHaveText([/Tabfact02/, /Tabfact03/]); // auto chip moved, explicit stays
    await b.bringToFront(); // switching to the explicit tab must not duplicate or lose it
    await expect(panel.chips).toHaveCount(1);
    await a.bringToFront();
    await expect(panel.chips.filter({ hasText: "Tabfact02" })).toHaveCount(1);
    await expect(panel.chips.filter({ hasText: "Tabfact01" })).toHaveCount(1);
    await panel.press(panel.chips.filter({ hasText: "Tabfact01" }).locator("button"));
    await c.bringToFront(); await panel.page.waitForTimeout(300);
    await expect(panel.chips.filter({ hasText: "Tabfact03" })).toHaveCount(0);
  });
});

test("new chat resets chips to just the active tab (documented default)", async ({ ext }) => {
  await timed("new-chat-reset", async () => {
    const a = await factTab(ext, 1); await factTab(ext, 2); const c = await factTab(ext, 3);
    await a.bringToFront();
    const panel = await ext.openPanel({ over: a });
    await panel.ready();
    await mention(panel, "tabfact02"); await mention(panel, "tabfact03");
    await expect(panel.chips).toHaveCount(3);
    await c.bringToFront();
    await panel.press(panel.page.locator("#new-chat"));
    await panel.ready();
    await expect(panel.chips).toHaveText([/Tabfact03/]);
    await panel.askTimed("fresh");
    expect(lastIds(ext)).toHaveLength(1);
    expect(panel.errors).toEqual([]);
  });
});

test("a very large combined context is truncated with an announcement to the model and to the user", async ({ ext }) => {
  await timed("huge-context", async () => {
    const big = "lorem ipsum ".repeat(15000); // 180k chars each: three of them exceed the 400k budget
    const a = await factTab(ext, 1, big); await factTab(ext, 2, big); await factTab(ext, 3, big); await factTab(ext, 4, "SMALL");
    const panel = await ext.openPanel({ over: a });
    await panel.ready();
    for (const n of [2, 3, 4]) await mention(panel, `tabfact0${n}`);
    await panel.askTimed("summarize all");
    const prompt = ext.prompts().at(-1)!;
    const blocks = pages(ext);
    expect(blocks.reduce((n: number, b: any) => n + b.text.length, 0)).toBeLessThan(401_000); // one shared 400k budget plus <page> wrappers
    expect(blocks.some((b: any) => /\[Included the first|\[Truncated/.test(b.text)), "truncation marker in a page block").toBe(true);
    // Every tab keeps a share of the budget (7654337); one that still does not fit is listed with a get_page_text hint.
    const hinted = /attached browser tab ids?: ([\d, ]+)\./.exec(prompt.text)?.[1].split(", ") ?? [];
    expect(blocks.length + hinted.length, "every tab included or listed with a get_page_text hint").toBe(4);
    // The user, not just the model, should see that part of their tabs was cut.
    const visible = await panel.page.locator("#banner, #chips, #messages .msg.user, #messages .msg:not(.assistant):not(.user)").allInnerTexts();
    expect(visible.join("\n"), "user-visible truncation notice").toMatch(/truncat|omitted|too (large|long)|partial|not (fully )?included|cut/i);
  });
});

test("a chat stays with its tab: another tab gets a new chat, and coming back reopens the first one", async ({ ext }) => {
  await timed("chat-per-tab", async () => {
    const a = await factTab(ext, 1); const b = await factTab(ext, 2);
    await a.bringToFront();
    const panel = await ext.openPanel({ over: a });
    await panel.ready();
    await panel.askTimed("about tab one");
    await b.bringToFront(); // the old chat must not pick up tab two
    await panel.ready();
    await expect(panel.page.locator("#messages .msg.user")).toHaveCount(0);
    await expect(panel.chips).toHaveText([/Tabfact02/]);
    await panel.askTimed("about tab two");
    expect(lastIds(ext)).toHaveLength(1);
    await a.bringToFront(); // back to tab one: its conversation returns
    await expect(panel.page.locator("#messages .msg.user .msg-text")).toHaveText(["about tab one"]);
    await panel.ready();
    await expect(panel.chips).toHaveText([/Tabfact01/]);
    await b.bringToFront();
    await expect(panel.page.locator("#messages .msg.user .msg-text")).toHaveText(["about tab two"]);
    expect(panel.errors).toEqual([]);
  });
});
