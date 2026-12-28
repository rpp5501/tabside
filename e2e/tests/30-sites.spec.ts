// Current-page context extraction across many site types. A stub agent records exactly what reached the provider;
// each scenario asserts the unique fact(s), "no hang > 10 s", no permission UI, and a usable composer, and logs send -> delivered time.
import { pathToFileURL } from "node:url";
import { join } from "node:path";
import { test as base, expect, metric, type Ext, type Panel } from "../fixtures";
import { startSites30, DIR, LONG_FACTS, type Sites30 } from "../fixtures-30/server";

const test = base.extend<{ s: Sites30 }>({ s: async ({}, use) => { const s = await startSites30(); await use(s); await s.close(); } });

interface Turn { all: string; pages: string[]; hint: string; ms: number; errors: string[]; banner: string }
/** Types the question, sends it, waits (max 10 s) until the provider has the prompt, then checks the turn ends and the composer is usable. */
async function ask(ext: Ext, panel: Panel, name: string, question: string): Promise<Turn> {
  const before = ext.agent("session/prompt").length, tabsBefore = ext.context.pages().length, nmBefore = ext.nm("error", "out").length;
  await panel.input.fill(question);
  await panel.arm(); // (turnMarks is not used: instant turns on restricted pages finish inside one task and the harness' in-page 'done' stamp misses them)
  const t0 = Date.now();
  await panel.input.press("Enter");
  const rec = await ext.until("HANG: prompt delivered to the provider within 10 s", () => ext.agent("session/prompt")[before], 10_000);
  const ms = rec.t - t0;
  metric("sites", `${name}: send -> context delivered`, ms);
  await panel.answer(10_000).catch(async e => {
    console.log(`[sites30] ${name}: TURN NEVER ENDED IN PANEL: sendHidden=${await panel.send.evaluate(el => (el as HTMLElement).hidden)} msgs=${JSON.stringify((await panel.messages.innerText()).slice(-300))} nmOut=${JSON.stringify(ext.nm(undefined, "out").slice(-3).map(r => r.msg.type))}`);
    throw e;
  });
  const blocks: any[] = rec.params.prompt;
  const all = blocks.map(b => b.text ?? b.resource?.text ?? "").join("\n");
  const pages = blocks.filter(b => b.text?.startsWith("<page tabId=")).map(b => b.text as string);
  // Unrelated permission UI: permission cards, extra tabs/windows opened by the extension.
  expect.soft(await panel.page.locator(".perm").count(), `${name}: permission card shown`).toBe(0);
  expect.soft(ext.context.pages().length, `${name}: extra tab/window opened while asking`).toBe(tabsBefore);
  // Composer stays usable.
  await expect.soft(panel.input, `${name}: composer enabled after turn`).toBeEnabled();
  await expect.soft(panel.send, `${name}: send button back`).toBeVisible();
  await panel.input.fill("follow-up draft");
  await expect.soft(panel.input, `${name}: composer accepts typing`).toHaveValue("follow-up draft");
  await panel.input.fill("");
  const errors = ext.nm("error", "out").slice(nmBefore).map(r => String(r.msg.message));
  const banner = (await panel.banner.isVisible()) ? (await panel.banner.innerText()).trim() : "";
  console.log(`[sites30] ${name}: delivered=${ms}ms pages=${pages.length} pageChars=${pages.map(p => p.length).join(",")} hint=${/attached browser tab ids/.test(all)} errors=${JSON.stringify(errors)} banner=${JSON.stringify(banner)}`);
  return { all, pages, hint: /attached browser tab ids/.test(all) ? all : "", ms, errors, banner };
}
/** Soft-checks each fact; for a missing one also records whether the get_page_text tool (the agent's fallback) can still reach it. */
async function facts(ext: Ext, panel: Panel, name: string, t: Turn, present: string[], absent: string[] = [], tabId?: number) {
  const missing: string[] = [];
  for (const f of present) { const ok = t.all.includes(f); if (!ok) missing.push(f); expect.soft(ok, `${name}: ${f} reaches the provider inline`).toBe(true); }
  for (const f of absent) expect.soft(t.all.includes(f), `${name}: ${f} must not be present`).toBe(false);
  if (missing.length && tabId !== undefined) {
    const via = await panel.askTimed(`read #mcp:get_page_text:{"tabId":${tabId}}`, 30_000);
    console.log(`[sites30] ${name}: MISSING inline ${JSON.stringify(missing)}; via get_page_text tool: ${JSON.stringify(Object.fromEntries(missing.map(f => [f, via.text.includes(f)])))}`);
  } else console.log(`[sites30] ${name}: inline present=${JSON.stringify(present)} missing=${JSON.stringify(missing)}`);
}
async function setup(ext: Ext, url: string, bg?: string) {
  const page = await ext.openTab(url);
  if (bg) await ext.openTab(bg);
  await page.bringToFront();
  const panel = await ext.openPanel({ over: page });
  await panel.ready();
  return { page, panel, tabId: await ext.tabId(new URL(url.startsWith("file:") ? "http://x/" : url).pathname.split("/").pop() || "x").catch(() => undefined) };
}

test("long article (>200 KB): the whole article is inline within the provider budget, and still reachable by tool via offset paging", async ({ ext, s }) => {
  const { panel, tabId } = await setup(ext, `${s.a}/long.html`);
  const t = await ask(ext, panel, "long", "Summarize this article.");
  expect.soft(t.ms, "long: delivered under 10 s").toBeLessThan(10_000);
  const page = t.pages[0] ?? "";
  console.log(`[sites30] long: inlined page block ${page.length} chars, truncated marker=${page.includes("[Truncated")}`);
  // ~262 KB fits the 400k Claude budget: every fact, including those past get_page_text's 200k chunk, is inline and nothing is flagged truncated.
  expect.soft(page.length, "long: page block holds more than one 200k get_page_text chunk").toBeGreaterThan(200_000);
  expect.soft(page.length, "long: page block stays inside the 400k budget").toBeLessThan(400_600);
  await facts(ext, panel, "long", t, Object.keys(LONG_FACTS), [], tabId);
  expect.soft(/\[Truncated|\[Included the first/.test(page), "long: a page that fits the budget carries no truncation marker").toBe(false);
  // The tool path still works for the agent: first chunk is 200k chars with a nextOffset, the rest is reachable with that offset.
  const via = await panel.askTimed(`read #mcp:get_page_text:{"tabId":${tabId}}`, 30_000);
  const next = Number(/"nextOffset\\?":(\d+)/.exec(via.text)?.[1]);
  expect.soft(next, "long: first chunk ends at 200,000 chars with a nextOffset").toBe(200_000);
  const rest = await panel.askTimed(`read #mcp:get_page_text:{"tabId":${tabId},"offset":${next}}`, 30_000);
  for (const f of Object.keys(LONG_FACTS)) console.log(`[sites30] long: ${f} inline=${t.all.includes(f)} viaTool=${via.text.includes(f) || rest.text.includes(f)}`);
  expect.soft(via.text.includes("LONG-FACT-AT-100K"), "long: LONG-FACT-AT-100K reachable via get_page_text").toBe(true);
  expect.soft(via.text.includes("LONG-FACT-AT-190K"), "long: LONG-FACT-AT-190K reachable via get_page_text").toBe(true);
  expect.soft(rest.text.includes("LONG-FACT-AT-250K"), "long: LONG-FACT-AT-250K reachable via get_page_text with offset").toBe(true);
});

test("SPA: content rendered after load, then pushState to a new route", async ({ ext, s }) => {
  const { page, panel, tabId } = await setup(ext, `${s.a}/spa/home`);
  await page.waitForSelector("main p");
  const t1 = await ask(ext, panel, "spa-home", "What does this page say?");
  await facts(ext, panel, "spa-home", t1, ["SPA-HOME-FACT-5512"], ["SPA-NEXT-FACT-8830"], tabId);
  await page.evaluate(() => (window as any).go("/spa/next"));
  await expect(panel.chips.first().locator("span")).toHaveAttribute("title", /\/spa\/next$/); // chip follows pushState
  await expect(panel.chips).toHaveText([/SPA next/]);
  const t2 = await ask(ext, panel, "spa-next", "And now?");
  await facts(ext, panel, "spa-next", t2, ["SPA-NEXT-FACT-8830"], ["SPA-HOME-FACT-5512"], tabId);
  expect.soft(t2.pages[0] ?? "", "spa-next: provenance url is the pushState url").toContain("/spa/next");
});

test("iframes: same-origin, cross-origin and srcdoc", async ({ ext, s }) => {
  const { panel, tabId } = await setup(ext, `${s.a}/frames.html`);
  const t = await ask(ext, panel, "iframes", "What do the embedded frames say?");
  await facts(ext, panel, "iframes", t, ["FRAME-MAIN-FACT-1001", "SAMEORIGIN-IFRAME-FACT-2002", "CROSSORIGIN-IFRAME-FACT-3003", "SRCDOC-IFRAME-FACT-4004"], [], tabId);
});

test("open shadow DOM: light, open shadow root, custom element + slot", async ({ ext, s }) => {
  const { panel, tabId } = await setup(ext, `${s.a}/shadow.html`);
  const t = await ask(ext, panel, "shadow", "What does this page say?");
  await facts(ext, panel, "shadow", t, ["SHADOW-LIGHT-FACT-1", "SHADOW-OPEN-FACT-2", "SHADOW-SLOTTED-FACT-3", "SHADOW-CE-FACT-4"], [], tabId);
});

test("picture descriptions, chart data, long lists, code editors, filled-in fields, states and closed components are read, secret fields never are", async ({ ext, s }) => {
  const { panel, tabId } = await setup(ext, `${s.a}/visible.html`);
  const t = await ask(ext, panel, "visible", "What does this page show?");
  await facts(ext, panel, "visible", t, ["[Image: Cover of ALT-FACT-61 by A. Writer]", "[Drawing: Revenue; SVG-FACT-62 41M; NODE-FACT-63]", "[selected: SELECT-FACT-64]",
    "[value: INPUT-FACT-65]", "NOTE-FACT-66\nsecond line", "[x]", "[ ]", "[value hidden]",
    "CLOSED-FACT-67", "[value: SEARCHBOX-FACT-74]", "SYLLABLE-FACT-75 $345.7\n", "~~$80.67~~", "CURRENT-FACT-68 [selected]", "[ICON-FACT-69]", "SWITCH-FACT-70 [x]", "[71 of 100]", "[empty: HINT-FACT-72]", "[Captions: CAPTION-FACT-73]",
    "[Chart 1 data under \"Sales chart\"]\nmonth May, sales 41.74; month June, sales 27.75", "[Chart 2 data under \"Traffic chart\"]\nVisits: Mon: 1276; Tue: 1377",
    "[List 1, all 50 rows under \"Order list\"]\nname | total\nROW-FACT-0 | 1200.5\n", "ROW-FACT-49 | 1249.5",
    "CM6-FACT-39", "ACE-FACT-39", "[Editor 3, all 40 lines]\nMONACO-FACT-0", "MONACO-FACT-39", "[Editor 4: only the 2 lines on screen could be read; the rest can be read after scrolling]"], ["SECRET-", "ICON-NOISE", "[Image: SAME-TEXT]", "Basic-OPTION", "old note"], tabId);
});

test("frames that never finish loading, or are too busy to answer, don't hold the page up", async ({ ext, s }) => {
  await ext.context.route("https://busy.test/**", route => route.fulfill({ contentType: "text/html", body: "<p>BUSY</p><script>const end=Date.now()+20_000;while(Date.now()<end);</script>" }));
  const page = await ext.openTab("about:blank");
  for (const kind of ["", "?busy"]) {
    await page.goto(`${s.a}/adverts.html${kind}`, { waitUntil: "commit" });
    await page.waitForTimeout(1500);
    await page.bringToFront();
    const panel = await ext.openPanel({ over: page });
    await panel.ready();
    const t = await ask(ext, panel, `adverts${kind}`, "What does this page say?");
    await facts(ext, panel, `adverts${kind}`, t, kind ? ["ADVERTS-MAIN-FACT"] : ["ADVERTS-MAIN-FACT", "DRIP-FACT-97", "WAITS-FACT-98"]);
    expect(t.ms).toBeLessThan(5_000);
    await panel.page.close();
  }
});

test("a long ChatGPT chat is read past the messages on screen, without the chats opened before it", async ({ ext }) => {
  await ext.context.route("https://chatgpt.com/**", route => route.fulfill({ contentType: "text/html", path: join(DIR, "chat.html") }));
  await ext.context.route("https://music.test/**", route => route.fulfill({ contentType: "text/html", path: join(DIR, "chat.html") }));
  const { panel } = await setup(ext, "https://chatgpt.com/c/1");
  const tabId = await ext.tabId("chatgpt.com");
  const t = await ask(ext, panel, "chat", "What does this chat say?");
  await facts(ext, panel, "chat", t, ["CHAT-LAST-ANSWER", "[Chat, the 6 messages loaded so far", "User: CHAT-QUESTION-1\n\nChatGPT: CHAT-ANSWER-1\n\nUser: CHAT-QUESTION-2", "[This site loads a long chat in parts"], ["SECRET-", "turn0search1"]);
  const page = t.pages[0] ?? "";
  // A closed menu keeps its place; a long hidden part goes last, under its own heading.
  expect(page).toMatch(/NAV-FACT\s+CLOSED-MENU-FACT\s+NAV-END[\s\S]*\[Hidden on the page now[^\]]*\]\s+EARLIER-LIST-FACT/);
  const html = await panel.askTimed(`read #mcp:get_page_html:{"tabId":${tabId}}`, 30_000);
  expect(html.text).toContain("CHAT-LAST-ANSWER");
  expect(html.text).not.toContain("SECRET-OLD-CHAT");
  await ext.context.pages().find(p => p.url().startsWith("https://chatgpt.com/"))!.goto("https://music.test/chat.html");
  await panel.ready();
  const other = await ask(ext, panel, "table", "How many rows does it have?");
  await facts(ext, panel, "table", other, ["[Not loaded yet: a table on this page has 50 rows, and the text here holds 2 of them"], ["SECRET-"]);
});

test("whole: true scrolls to load the start of a chat, all of a playlist and the rest of a feed, and puts the page back", async ({ ext, s }) => {
  await ext.context.route("https://chatgpt.com/**", route => route.fulfill({ contentType: "text/html", path: join(DIR, "grow.html") }));
  for (const [url, item, total] of [["https://chatgpt.com/grow.html?chat", "MESSAGE", 40], [`${s.a}/grow.html?list`, "SONG", 80], [`${s.a}/grow.html?feed`, "POST", 40]] as const) {
    const { page, panel } = await setup(ext, url);
    const tabId = await ext.tabId("grow.html");
    await page.waitForTimeout(500);
    const at = () => page.evaluate(end => { const b = document.getElementById("box")!; return end ? b.scrollHeight - b.scrollTop : b.scrollTop; }, item === "MESSAGE");
    const before = await at();
    const plain = (await panel.askTimed(`read #mcp:get_page_text:{"tabId":${tabId}}`, 30_000)).text;
    expect(plain, item).not.toContain(item === "MESSAGE" ? `${item}-1.` : `${item}-${total}.`);
    const t0 = Date.now();
    const text = (await panel.askTimed(`read #mcp:get_page_text:{"tabId":${tabId},"whole":true}`, 40_000)).text;
    console.log(`[sites30] whole ${item}: ${Date.now() - t0} ms`);
    for (let i = 1; i <= total; i++) expect.soft(text.includes(`${item}-${i}.`), `${item}-${i}`).toBe(true);
    expect(text).not.toMatch(/Not loaded yet|may be missing|Not read to the end/);
    if (item === "SONG") expect(text.split("collected by scrolling")[1].match(/Same Artist/g)).toHaveLength(80);
    expect(Math.abs(await at() - before), `${item}: the page is back where it was`).toBeLessThan(3);
    await panel.page.close();
    await page.close();
  }
});

test("charts and maps painted as one picture are read from the site's own objects, without running anything of the page's", async ({ ext, s }) => {
  const { page, panel, tabId } = await setup(ext, `${s.a}/painted.html`);
  const t = await ask(ext, panel, "painted", "What do the charts show?");
  await facts(ext, panel, "painted", t, ["YAHOO-1, interval 5 minute, the part on screen, all 1 bars", "1970-01-01 00:00, 1, 2.5, 0.5, 2, 300", "TV-1, interval D, the last 200 of 250 bars", "1970-09-07 00:00, 249, 250, 248, 249.5, 10",
    "[Graph data: Desmos, x from -10 to 10, y from -5 to 5 on screen]\ny=ax^2\nx_1: 1, 2", "function f(x) = x²", "[Map data: centre 40.70000, -74.00000, zoom 13; the places and markers on it]\n40.71000, -74.01000: Shop; SHOP-1 open", "9.00, 1.00: 5kt"], [], tabId);
  expect(await page.evaluate(() => (window as any).ran)).toBeUndefined();
});

test("a page that shows a PDF as pictures: the file behind it is read; without a file, the page says that most of it isn't loaded", async ({ ext, s }) => {
  const { page, panel } = await setup(ext, `${s.a}/viewer.html?file=book.pdf`);
  const t = await ask(ext, panel, "viewer", "What does this file say?");
  await facts(ext, panel, "viewer", t, ["<!-- p. 1", "<!-- p. 2"], ["VIEWER-MENU-FACT-96"]);
  await page.goto(`${s.a}/viewer.html?file=gone.pdf`);
  await panel.ready();
  const gone = await ask(ext, panel, "viewer without its file", "What does this file say?");
  await facts(ext, panel, "viewer without its file", gone, ["VIEWER-MENU-FACT-96", "[This page shows a file, and only the part it has loaded is below.", "[Not loaded yet: "], []);
});

test("a page's description, product data and CSS text are read; its pictures and links can be opened without what it hides", async ({ ext, s }) => {
  const { page, panel, tabId } = await setup(ext, `${s.a}/pictures.html`);
  const t = await ask(ext, panel, "pictures", "What does this page show?");
  await facts(ext, panel, "pictures", t, ["description: DESCRIPTION-FACT-80", "Product.sku: SKU-FACT-81", "Product.offers.availability: InStock", "CSS-FACT-82 59.90", "[Image 1: Side view]", "[Image: Badge]"],
    ["SECRET-", "HIDDEN-TIP", "Product.offers.price"], tabId);
  const numbers = [...t.pages[0].matchAll(/\[Image (\d+)/g)].map(m => Number(m[1]));
  expect(numbers).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]); // the grey stand-in gets none

  // once.png can't be downloaded again; late.png is far down the page, not loaded yet, and needs the site's cookie.
  const colour = async (images: number[]) => {
    const before = ext.agent("mcp/image").length;
    const text = (await panel.askTimed(`look #mcp:get_page_images:{"tabId":${tabId},"images":[${images}]}`)).text;
    const rgb = await page.evaluate(async list => Promise.all(list.map(async ({ mimeType, data }) => {
      const bmp = await createImageBitmap(new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))], { type: mimeType }));
      const g = new OffscreenCanvas(bmp.width, bmp.height).getContext("2d")!; g.drawImage(bmp, 0, 0);
      return [...g.getImageData(bmp.width >> 1, bmp.height >> 1, 1, 1).data].slice(0, 3).map(v => Math.round(v / 85)).join(""); // 0 to 3 per channel
    })), ext.agent("mcp/image").slice(before) as any);
    return { text, rgb };
  };
  const first = await colour([1, 2, 3, 4]);
  expect(first.rgb, first.text).toEqual(["003", "300", "300", "020"]); // served once, SVG, CSS background, canvas
  expect(first.text).toContain("Image 1: Side view");
  const rest = await colour([5, 6, 7]);
  expect(rest.rgb, rest.text).toEqual(["003"]);
  expect(rest.text).toContain("Image 5: this drawing can't be read from the page; take a screenshot");
  expect(rest.text).toContain("Image 7: it could not be opened: its address is on the user's own network"); // another origin, on 127.0.0.1
  const waiting = await colour([8, 9]); // a 1 x 1 pixel holds the place of a picture that loads late; the second one says which
  expect(waiting.rgb, waiting.text).toEqual(["300"]);
  expect(waiting.text).toContain("Image 8: it hasn't loaded yet");
  for (const n of [10, 11]) expect((await panel.askTimed(`look #mcp:get_page_images:{"tabId":${tabId},"images":[${n}]}`)).text).toContain(`Picture ${n}: it hasn't loaded yet`); // a blank CSS background; no address
  await page.locator("#seen").scrollIntoViewIfNeeded();
  await expect.poll(() => page.locator("#seen").evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
  expect((await colour([11])).rgb).toEqual(["300"]); // scrolling to it is enough
  expect((await panel.askTimed(`look #mcp:get_page_images:{"tabId":${tabId},"images":[99]}`)).text).toContain("mcp-error: Picture 99: no picture with this number");

  const html = (await panel.askTimed(`look #mcp:get_page_html:{"tabId":${tabId}}`)).text;
  for (const f of ["CLOSED-FACT-85", "CITY-FACT-84", "DESCRIPTION-FACT-80", "token=[hidden]"]) expect.soft(html, f).toContain(f);
  expect(html).not.toContain("SECRET-");
  const link = (await panel.askTimed(`look #mcp:get_page_html:{"tabId":${tabId},"containing":"buy link-fact-83"}`)).text;
  expect(link).toContain("/buy?item=7"); expect(link).not.toContain("/help"); expect(link).not.toContain("SECRET-");
});

test("inspect_page gives failed requests, what the scripts do and page data, without code or secrets and without asking the site again", async ({ ext, s }) => {
  await ext.context.unrouteAll(); // a routed browser keeps no answers
  const { page, panel, tabId } = await setup(ext, `${s.a}/inspect.html`);
  await expect.poll(() => page.evaluate(() => performance.getEntriesByType("resource").filter(e => e.name.includes("/api/")).length)).toBe(3);
  const inspect = async (args: object) => (await panel.askTimed(`look #mcp:inspect_page:${JSON.stringify({ tabId, ...args })}`)).text;
  const all = await inspect({});
  for (const f of [`503 ${s.a}/api/members`, "from its own site:\n/api/usage", "sent data to:\n127.0.0.1", 'On click of #place (button "Place order")', 'only if zip.value starts with "995"', "ORDER-FACT-91"]) expect.soft(all, f).toContain(f); // the other origin is on 127.0.0.1 too
  expect(all).not.toMatch(/=>|onclick|function/);
  const found = await inspect({ find: "place|wide-fact|typed|secret" });
  for (const f of ["ORDER-FACT-91", "shop.variants: price WIDE-FACT-90, size 12"]) expect.soft(found, f).toContain(f);
  expect(await inspect({ find: "zebra" })).toContain("None of these words");
  const before = s.hits.length, answer = await inspect({ open: `${s.b}/api/usage` });
  expect(answer).toContain("came from another site");
  const own = await inspect({ open: `${s.a}/api/usage` });
  expect(own).toContain("used USAGE-FACT-92");
  expect(s.hits.slice(before).filter(h => h.includes("/api/"))).toEqual([]);
  for (const text of [all, found, own]) expect(text).not.toContain("SECRET-");
  expect(found).toContain("place seen sid2=[hidden]"); // a copy of the cookie in the page's data
  expect(await page.title()).toBe("Order form"); // no getter of the page ran
  await page.evaluate(() => performance.clearResourceTimings());
  expect(await inspect({})).toContain("cleared Chrome's list"); // as YouTube does
});

test("inspect_page starts from the button: its own function, its form, or the nearest code when neither says", async ({ ext, s }) => {
  const { panel, tabId } = await setup(ext, `${s.a}/buttons.html`);
  const inspect = async (find: string) => (await panel.askTimed(`look #mcp:inspect_page:${JSON.stringify({ tabId, find })}`)).text;
  const save = await inspect("save order"), join = await inspect("join team"), odd = await inspect("archive order");
  for (const text of [save, join, odd]) expect.soft(text).not.toContain("SECRET-");
  for (const f of ['On click of button "Save order"', "SAVE-FACT-93", "sends POST /api/save"]) expect.soft(save, f).toContain(f);
  for (const f of ['button "Join team"', "sends its form by POST to /join", "Team code"]) expect.soft(join, f).toContain(f);
  for (const f of ['What button "Archive order" does couldn\'t be worked out. The nearest code:', "ODD-FACT-94"]) expect.soft(odd, f).toContain(f);
  const remove = await inspect("remove order|order options|read the terms"), pay = await inspect("pay now"); // handed down by the part around it; from the HTML alone; in an embedded page
  for (const f of ['calls onRemove("r2")', "onRemove, in the part of the page around it:", "GIVEN-FACT-95", "sends DELETE /api/remove", "opens or closes a menu (now closed)", 'jumps to the part of this page with the id "terms" (Terms)']) expect.soft(remove, f).toContain(f);
  for (const f of [`embedded in it: ${s.b}/buttons-frame.html`, 'On click of button "Pay now" (embedded, 127.0.0.1', "FRAME-FACT-96", 'goes to "/done"', "FRAME-DATA-97"]) expect.soft(pay, f).toContain(f);
  expect(pay).not.toContain("SECRET-"); expect(pay.match(/On click of button "Pay now"/g)).toHaveLength(1); // the unseen frame is left out
});

test("content hidden behind tabs and accordions", async ({ ext, s }) => {
  const { panel, tabId } = await setup(ext, `${s.a}/hidden.html`);
  const t = await ask(ext, panel, "hidden", "What does every tab and FAQ say?");
  await facts(ext, panel, "hidden", t, ["HIDDEN-TAB1-VISIBLE-FACT"], [], tabId);
  // Collapsed-but-present content a user could open: Gemini in Chrome reads it; list each so the report shows which are lost.
  await facts(ext, panel, "hidden-collapsed", t, ["HIDDEN-TAB2-HIDDENATTR-FACT", "HIDDEN-TAB3-DISPLAYNONE-FACT", "HIDDEN-DETAILS-CLOSED-FACT", "HIDDEN-ACCORDION-COLLAPSED-FACT"], [], tabId);
});

test("content outside <main>/<article> (header, aside, comments, footer)", async ({ ext, s }) => {
  const { panel, tabId } = await setup(ext, `${s.a}/scope.html`);
  const t = await ask(ext, panel, "scope", "What does the whole page say, including comments and sidebar?");
  await facts(ext, panel, "scope", t, ["SCOPE-ARTICLE-FACT"], [], tabId);
  await facts(ext, panel, "scope-outside", t, ["SCOPE-COMMENTS-OUTSIDE-ARTICLE-FACT", "SCOPE-ASIDE-FACT", "SCOPE-HEADER-FACT", "SCOPE-FOOTER-FACT"], [], tabId);
});

test("tables: cell values and row/column structure", async ({ ext, s }) => {
  const { panel, tabId } = await setup(ext, `${s.a}/table.html`);
  const t = await ask(ext, panel, "table", "Which region sold 9,903 units?");
  await facts(ext, panel, "table", t, ["TABLE-CAPTION-FACT", "Zorbland", "4,217", "Quxia", "9,903"], [], tabId);
  const text = t.pages[0] ?? "";
  // Structure: a reader (model) must be able to tell rows from cells. Whitespace collapsing turns the table into one flat run of words.
  expect.soft(/Zorbland\s*[|\t,:]\s*4,217/.test(text) || /4,217\s*\n\s*Quxia/.test(text), `table: row/cell structure preserved (got ${JSON.stringify(text.slice(text.indexOf("<page") >= 0 ? text.indexOf("\n") : 0, 200))})`).toBe(true);
});

test("code blocks: line breaks and indentation", async ({ ext, s }) => {
  const { panel, tabId } = await setup(ext, `${s.a}/code.html`);
  const t = await ask(ext, panel, "code", "What does secret_fn return?");
  await facts(ext, panel, "code", t, ["CODE-INTRO-FACT", "def secret_fn():", "return 4217"], [], tabId);
  expect.soft(t.all.includes("def secret_fn():\n    if ready:\n        return 4217"), `code: newlines/indentation preserved (got ${JSON.stringify((t.pages[0] ?? "").slice(-160))})`).toBe(true);
});

test("math: TeX from Wikipedia, KaTeX, MathJax 2/3 and plain MathML, not flattened duplicate glyphs", async ({ ext, s }) => {
  const { panel, tabId } = await setup(ext, `${s.a}/math.html`);
  const t = await ask(ext, panel, "math", "Explain the formulas on this page.");
  await facts(ext, panel, "math", t, [
    "the theorem says $a^{2}+b^{2}=c^{2}$.",
    String.raw`kinetic energy is $\frac{1}{2}mv^2$.`,
    String.raw`$$\int_0^1 x^2\,dx = \frac{1}{3}$$`,
    String.raw`Euler wrote $e^{i\pi}+1=0$.`,
    String.raw`$$\sum_{k=1}^{n} k = \frac{n(n+1)}{2}$$`,
    "the area grows as ${x}^{2}$ for side $x$.",
    String.raw`$$\frac{1}{n} {∑}_{i = 1}^{n} {x}_{i}$$`,
  ], ["a2+b2=c2", "12mv2", "∫01x2dx", "iπ+1=0", "∑k=1n", "x2 for side"], tabId);
});

test("non-UTF8 (windows-1252, Shift_JIS), RTL, CJK, emoji", async ({ ext, s }) => {
  const { page, panel, tabId } = await setup(ext, `${s.a}/intl.html`);
  const t = await ask(ext, panel, "intl-utf8", "Translate this page.");
  await facts(ext, panel, "intl-utf8", t, ["مرحبا بالعالم-ARABIC-FACT-ص٧٧", "שלום עולם-HEBREW-FACT", "你好世界-北京大学-CJK-FACT", "こんにちは世界", "안녕하세요 한국어", "👩🏽‍💻 emoji-fact"], [], tabId);
  await page.goto(`${s.a}/latin1.html`);
  await expect(panel.chips).toHaveText([/Latin1 Page/]);
  const l = await ask(ext, panel, "latin1", "What does it say?");
  await facts(ext, panel, "latin1", l, ["LATIN1-FACT café naïve jalapeño €"], [], tabId);
  await page.goto(`${s.a}/sjis.html`);
  await expect(panel.chips).toHaveText([/Sjis Page/]);
  const j = await ask(ext, panel, "shift_jis", "What does it say?");
  await facts(ext, panel, "shift_jis", j, ["SJIS-FACT 東京タワー"], [], tabId);
  expect.soft(j.all.includes("�") || l.all.includes("�"), "no U+FFFD replacement characters in decoded pages").toBe(false);
});

test("page with 5,000 DOM links", async ({ ext, s }) => {
  const { panel, tabId } = await setup(ext, `${s.a}/links.html`);
  const t = await ask(ext, panel, "5k-links", "What is the first fact on this page?");
  expect.soft(t.ms, "5k-links: delivered under 10 s").toBeLessThan(10_000);
  await facts(ext, panel, "5k-links-top", t, ["LINKS-TOP-FACT-7007"], [], tabId);
  // ~45k chars of link text fit the 400k budget: the bottom fact is inline too and nothing is flagged truncated; the tool still reaches it.
  await facts(ext, panel, "5k-links-bottom", t, ["LINKS-BOTTOM-FACT-7008"], [], tabId);
  expect.soft(/\[Truncated|\[Included the first/.test(t.pages[0] ?? ""), "5k-links: no truncation marker when everything fits").toBe(false);
  expect.soft((await panel.askTimed(`read #mcp:get_page_text:{"tabId":${tabId}}`, 30_000)).text, "5k-links: bottom fact via get_page_text").toContain("LINKS-BOTTOM-FACT-7008");
});

test("CSP: strict default-src none, sandbox, trusted-types", async ({ ext, s }) => {
  for (const [name, path] of [["csp-strict", "/csp-strict.html"], ["csp-sandbox", "/csp-sandbox.html"], ["csp-trusted-types", "/csp-trusted.html"]] as const) {
    const { panel, tabId } = await setup(ext, `${s.a}${path}`);
    const t = await ask(ext, panel, name, "Which region sold 9,903 units?");
    await facts(ext, panel, name, t, ["TABLE-CAPTION-FACT", "Quxia", "9,903"], [], tabId);
    await panel.page.close(); // the page stays: closing the only tab can close the browser window
  }
});

test("local file:// page", async ({ ext }) => {
  const url = pathToFileURL(join(DIR, "local.html")).href;
  const { panel } = await setup(ext, url);
  await expect(panel.chips).toHaveText([/Local File/]);
  const t = await ask(ext, panel, "file-url", "What does this local page say?");
  const id = await ext.tabId("local.html");
  await facts(ext, panel, "file-url", t, ["LOCAL-FILE-FACT-6006"], [], id);
  console.log(`[sites30] file-url: hintGiven=${Boolean(t.hint)} helperErrors=${JSON.stringify(t.errors)} banner=${JSON.stringify(t.banner)}`);
});

test("restricted pages: about:blank, chrome://version, chrome-extension:// page, data: URL degrade without hanging", async ({ ext, s }) => {
  const other = await ext.openTab(`${s.a}/nav-b.html`);
  for (const [name, url] of [["about-blank", "about:blank"], ["chrome-version", "chrome://version"], ["data-url", "data:text/html,<title>Data</title><main>DATA-URL-FACT-9009</main>"], ["extension-page", ext.url("options.html")]] as const) {
    const page = await ext.context.newPage();
    await page.goto(url).catch(() => {});
    await page.bringToFront();
    const panel = await ext.openPanel({ over: page });
    await panel.ready();
    const t = await ask(ext, panel, name, "What is on this page?");
    expect.soft(t.ms, `${name}: delivered under 10 s`).toBeLessThan(10_000);
    expect.soft(t.all.includes("NAV-B-FACT-3333"), `${name}: must not inherit another tab's text`).toBe(false);
    if (name === "data-url") console.log(`[sites30] data-url: DATA-URL-FACT-9009 inline=${t.all.includes("DATA-URL-FACT-9009")}`); // data: is not covered by <all_urls>: informational
    console.log(`[sites30] ${name}: chips=${await panel.chips.allInnerTexts()} hint=${Boolean(t.hint)} errors=${JSON.stringify(t.errors)} banner=${JSON.stringify(t.banner)}`);
    await panel.page.close(); await page.close();
  }
  await other.close();
});

test("navigating the attached tab mid-conversation (link click, DOM mutation)", async ({ ext, s }) => {
  const { page, panel, tabId } = await setup(ext, `${s.a}/nav-a.html`);
  const a = await ask(ext, panel, "nav-a", "What does this say?");
  await facts(ext, panel, "nav-a", a, ["NAV-A-FACT-1111"], [], tabId);
  await page.click("#mut");
  const m = await ask(ext, panel, "nav-mutated", "And now, after I clicked?");
  await facts(ext, panel, "nav-mutated", m, ["NAV-A-MUTATED-FACT-2222"], ["NAV-A-FACT-1111"], tabId);
  await page.click("#go");
  await expect(panel.chips).toHaveText([/Nav B/]);
  const b = await ask(ext, panel, "nav-b", "And now, after navigating?");
  await facts(ext, panel, "nav-b", b, ["NAV-B-FACT-3333"], ["NAV-A-FACT-1111", "NAV-A-MUTATED-FACT-2222"], tabId);
  // Cross-origin navigation of the same tab.
  await page.goto(`${s.b}/bg.html?id=XORIGIN`);
  await expect(panel.chips).toHaveText([/Tab XORIGIN/]);
  const x = await ask(ext, panel, "nav-cross-origin", "And on the other site?");
  await facts(ext, panel, "nav-cross-origin", x, ["BG-FACT-XORIGIN"], ["NAV-B-FACT-3333"], tabId);
  // Navigation back (bfcache).
  await page.goBack();
  await expect(panel.chips).toHaveText([/Nav B/]);
  const back = await ask(ext, panel, "nav-back", "And after going back?");
  // Nav B's text (same tab and url, unchanged) was already sent earlier in this chat: a one-line note stands in for it, naming the tab by its current title and url.
  expect(b.all, "nav-b: sent inline when first visited").toContain("NAV-B-FACT-3333");
  await facts(ext, panel, "nav-back", back, [], ["NAV-B-FACT-3333", "BG-FACT-XORIGIN", "NAV-A-FACT-1111"], tabId);
  expect(back.all).toMatch(/The text of tab \d+ \("Nav B", [^)]*nav-b\.html\) was sent earlier in this chat and has not changed\./);
});

test("background tab vs active tab; explicit @mention of a background tab", async ({ ext, s }) => {
  const active = await ext.openTab(`${s.a}/bg.html?id=ACTIVE`);
  await ext.openTab(`${s.a}/bg.html?id=BACKGROUND`);
  await ext.openTab(`${s.b}/bg.html?id=DISCARDED`);
  await active.bringToFront();
  const panel = await ext.openPanel({ over: active });
  await panel.ready();
  const t = await ask(ext, panel, "bg-implicit", "What does the current tab say?");
  await facts(ext, panel, "bg-implicit", t, ["BG-FACT-ACTIVE"], ["BG-FACT-BACKGROUND", "BG-FACT-DISCARDED"], await ext.tabId("id=ACTIVE"));

  await panel.input.fill("@Tab");
  const option = panel.page.locator("#mentions li").filter({ hasText: "Tab BACKGROUND" });
  await expect(option).toHaveCount(1);
  await panel.press(option);
  await panel.input.fill("");
  const t2 = await ask(ext, panel, "bg-mentioned", "Compare the tabs.");
  // The active tab's text went out with the first prompt and is unchanged: a note replaces it; the newly mentioned tab is sent in full.
  await facts(ext, panel, "bg-mentioned", t2, ["BG-FACT-BACKGROUND"], ["BG-FACT-ACTIVE", "BG-FACT-DISCARDED"], await ext.tabId("id=BACKGROUND"));
  expect(t.all, "bg-implicit: active text sent inline first").toContain("BG-FACT-ACTIVE");
  expect(t2.all).toMatch(/The text of tab \d+ \("Tab ACTIVE", [^)]*id=ACTIVE\) was sent earlier in this chat and has not changed\./);

});
