// Draws the Chrome Web Store pictures into store/images: the real panel with canned answers, beside fictional pages (store/pages).
//   STORE_PICTURES=1 node e2e/run.mjs 93-store --trace off
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, expect, ROOT, type Ext, type Panel } from "../fixtures";

test.skip(process.env.STORE_PICTURES !== "1", "draws the store pictures: set STORE_PICTURES=1");
const STORE = join(ROOT, "store"), replies = join(mkdtempSync(join(tmpdir(), "aisp-pictures-")), "replies.json");
const reply = (list: [string, string][]) => writeFileSync(replies, JSON.stringify(list));
const flags = { claude: `replies=${replies},model=Default`, codex: `replies=${replies},model=Default`, gemini: `replies=${replies},model=Default` };
const setup = (agentMode: string) => ({ setup: { flags, config: {}, sync: { agentMode }, noHost: false, args: [] } });
test.use(setup("guide"));

const png = async (page: import("@playwright/test").Page, width: number, height: number, scale: number) => {
  await page.addStyleTag({ content: "::-webkit-scrollbar{display:none}" });
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const cdp = await page.context().newCDPSession(page);
  const { data } = await cdp.send("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width, height, scale } });
  return `data:image/png;base64,${data}`;
};
const base64 = (path: string) => readFileSync(join(STORE, path)).toString("base64");
const BASE = `<style>@font-face{font-family:B;src:url(data:font/woff2;base64,${base64("fonts/bricolage-grotesque-latin-wght-normal.woff2")});font-weight:200 800}
*{box-sizing:border-box;margin:0}body{overflow:hidden;background:#0d1333;color:#fff;font-family:B}h1{font-weight:700;letter-spacing:-.02em;line-height:1.05}img{display:block}</style>`;

async function draw(ext: Ext, name: string, width: number, height: number, html: string) {
  const page = await ext.context.newPage();
  await page.setViewportSize({ width, height });
  await page.setContent(BASE + html);
  await page.evaluate(() => document.fonts.ready.then(() => Promise.all([...document.images].map(i => i.decode()))));
  await page.screenshot({ path: join(STORE, "images", `${name}.png`) });
  await page.close();
}

const PAGE_W = 748, PANEL_W = 400, ZOOM = 1.13, H = 580; // the panel is drawn larger so it can be read at half size
async function panelAt(panel: Panel, height = Math.ceil(H / ZOOM)) {
  await panel.page.setViewportSize({ width: PANEL_W, height });
  await panel.page.waitForTimeout(400);
  const latest = panel.page.locator("#jump-latest");
  if (await latest.isVisible()) { await panel.press(latest); await expect(latest).toBeHidden(); }
}
/** One picture: a headline above a browser window that runs off the bottom edge, the page on the left and the panel on the right. */
async function picture(ext: Ext, name: string, title: string, url: string, page: string, panel: Panel, note = "") {
  await panelAt(panel);
  const side = await png(panel.page, PANEL_W, Math.ceil(H / ZOOM), 2);
  await draw(ext, name, 1280, 800, `<style>h1{font-size:58px;padding:${note ? 30 : 44}px 40px 0}p{font-size:20px;font-weight:500;padding:10px 42px 0}
.w{position:absolute;left:40px;top:150px;width:1200px;height:660px;border-radius:14px 14px 0 0;overflow:hidden;background:#fff;box-shadow:0 18px 60px #00000080}
.bar{height:50px;background:#e6eaf4;display:flex;align-items:center;padding:0 18px;gap:9px}.bar i{width:12px;height:12px;border-radius:50%;background:#a9b4d0}.bar b{margin-left:16px;flex:1;height:30px;border-radius:15px;background:#fff;color:#3c465e;font:15px/30px Carlito,Arial,sans-serif;padding:0 16px}
.v{display:flex}.v img:first-child{width:${PAGE_W}px;height:610px}.v img:last-child{width:${Math.round(PANEL_W * ZOOM)}px;border-left:1px solid #cfd6e6}</style>
<h1>${title}</h1>${note && `<p>${note}</p>`}<div class="w"><div class="bar"><i></i><i></i><i></i><b>${url}</b></div><div class="v"><img src="${page}"><img src="${side}"></div></div>`);
}
async function site(ext: Ext, host: string, file: string) {
  await ext.context.route(`https://${host}/**`, route => route.fulfill({ contentType: "text/html", body: readFileSync(join(STORE, "pages", file), "utf8") }));
  const page = await ext.openTab(`https://${host}/`);
  return page;
}
/** One card of the Settings page, enlarged. */
async function settingsPicture(ext: Ext, name: string, title: string, note: string, options: import("@playwright/test").Page, inside: string) {
  await options.setViewportSize({ width: 800, height: 700 });
  await options.locator(inside).evaluate(e => { const card = e.closest<HTMLElement>("section.card") ?? e.closest("section")!; document.body.replaceChildren(card); document.body.style.cssText = "display:block;padding:0;margin:0"; card.style.cssText = "margin:0;border:0;box-shadow:none;border-radius:0;max-width:none"; scrollTo(0, 0); });
  await draw(ext, name, 1280, 800, `<style>h1{font-size:58px;padding:30px 40px 0}p{font-size:20px;font-weight:500;padding:10px 42px 0}img{position:absolute;left:40px;top:150px;width:1200px;border-radius:14px 14px 0 0;box-shadow:0 18px 60px #00000080}</style>
<h1>${title}</h1><p>${note}</p><img src="${await png(options, 800, 700, 3)}">`);
}
/** The refs the panel gave the page's fields and buttons, by name. */
async function refs(ext: Ext, panel: Panel) {
  reply([["look", "#mcp:get_accessibility_tree:{}"]]);
  await panel.askTimed("look");
  const call = ext.nm("tool_call", "out").at(-1)!;
  const tree = ext.nm("tool_result", "in").find(r => r.msg.callId === call.msg.callId)!.msg.result as { ref: string; name: string }[];
  await panel.press(panel.page.locator("#new-chat"));
  await panel.ready();
  return (name: string) => tree.find(e => e.name === name)!.ref;
}
/** Asks, and presses Allow on every card until the answer is there. */
async function allowAll(panel: Panel, question: string, cards: number) {
  await panel.ask(question);
  for (let i = 0; i < cards; i++) await panel.press(panel.page.locator(".perm button:not([disabled])", { hasText: "Allow" }));
  await panel.answer();
}
const shot = async (page: import("@playwright/test").Page, width = PAGE_W, height = 610) => { await page.setViewportSize({ width, height }); return png(page, width, height, 2); };
async function choose(panel: Panel, id: "claude" | "codex" | "gemini") {
  await panel.ready();
  if (id !== "claude") { await panel.press(panel.provider(id)); await panel.ready(); }
}

test("1 page", async ({ ext }) => {
  reply([["worth it", "Mostly yes, going by this article.\n\n- **Flooding:** the square has stayed dry for two autumns.\n- **Shops:** 11% more visitors on foot.\n- **Cost:** $1.4 million, about $300,000 over plan, because of an old fuel tank.\n\nThe open problem is parking. The council still owes 40 spaces near the clinic."]]);
  const page = await site(ext, "harrowbayweekly.example", "article.html");
  const panel = await ext.openPanel({ over: page });
  await choose(panel, "claude");
  await panel.ask("Was the new garden worth it?");
  await panel.answer();
  await picture(ext, "1-ask-about-a-page", "Ask about the page you're reading", "harrowbayweekly.example/car-park", await shot(page), panel);
});

test("2 pdf", async ({ ext }) => {
  reply([["Did visits", "Visits rose from 3,150 to 4,060 a week [p. 3].\n\nThe study can't credit all of that to the longer hours. A new bus line opened nearby in month five, and only one branch took part [p. 4].\n\nThe longer hours cost $186,000 [p. 4]."]]);
  const print = await ext.context.newPage();
  await print.setContent(readFileSync(join(STORE, "pages/report.html"), "utf8"));
  const { data } = await (await ext.context.newCDPSession(print)).send("Page.printToPDF", { preferCSSPageSize: true, printBackground: true });
  writeFileSync(join(ext.dir, "library-hours.pdf"), Buffer.from(data, "base64"));
  await print.addStyleTag({ content: "html{background:#59616e}body{width:700px;margin:18px auto!important}section{background:#fff;margin-bottom:16px;height:900px!important;padding:.55in .7in!important}section:nth-of-type(-n+2){display:none}" });
  const picturePage = await shot(print);
  await print.close();
  const pdf = await ext.openPdf(`file://${ext.dir}/library-hours.pdf`);
  const panel = await ext.openPanel({ over: pdf });
  await choose(panel, "codex");
  await panel.ask("Did visits go up, and how sure are they?");
  await panel.answer();
  await expect(panel.assistant.last().locator("a.citation-link")).toHaveCount(3);
  if (await panel.banner.isVisible()) await panel.press(panel.page.locator("#banner-close"));
  await picture(ext, "2-pdf-page-numbers", "Get answers with PDF page numbers", "library-hours.pdf", picturePage, panel);
});

test("3 compare", async ({ ext }) => {
  const pine = await site(ext, "pinelakecamp.example", "pine.html");
  await site(ext, "heroncove.example", "cove.html");
  await site(ext, "ridgefarm.example", "ridge.html");
  const [a, b, c] = [await ext.tabId("pinelake"), await ext.tabId("heroncove"), await ext.tabId("ridgefarm")];
  reply([["with a dog", `**Pine Lake** fits best: dogs stay free, and you can cancel up to 7 days before.\n\n| | Two nights | Dog | Cancel |\n|---|---|---|---|\n| Pine Lake | $68 | [w-${a}: Dogs stay free] | 7 days before |\n| Heron Cove | $82 | [w-${b}: Dogs cost $6 a night] | 48 hours before |\n| Ridge Farm | $56 | [w-${c}: No dogs] | No refunds |`]]);
  const panel = await ext.openPanel({ over: pine });
  await choose(panel, "gemini");
  for (const [query, label] of [["heron", "Heron Cove"], ["ridge", "Ridge Farm"]]) {
    await panel.input.fill(`@${query}`);
    await panel.press(panel.page.locator("#mentions li[role='option']", { hasText: label }));
    await expect(panel.chips.filter({ hasText: label })).toHaveCount(1);
  }
  await panel.ask("Which is best for two nights with a dog?");
  await panel.answer();
  await picture(ext, "3-compare-tabs", "Compare your open tabs side by side", "pinelakecamp.example", await shot(pine), panel);
});

test.describe("act mode", () => {
test.use(setup("act"));
test("4 act", async ({ ext }) => {
  const page = await site(ext, "spokeandchain.example", "form.html");
  const panel = await ext.openPanel({ over: page });
  await choose(panel, "codex");
  const ref = await refs(ext, panel);
  reply([["Is this", "Yes. The form has your name, Thursday at 9:30 am, and the brake and gear problem. Only the booking itself is left."],
    ["Go ahead", `#act:click:{"ref":"${ref("Confirm booking")}"}`]]);
  await panel.ask("Is this filled in right?");
  await panel.answer();
  await panel.ask("Go ahead and book it");
  await expect(panel.page.locator(".perm button", { hasText: "Allow" })).toBeVisible();
  await picture(ext, "4-you-approve-actions", "It asks before it clicks or types", "spokeandchain.example/book", await shot(page), panel);
});

// "Under a minute" in 7 and 8: Claude and ChatGPT in docs/validation/real-accounts-2026-12-24.md. The pages in the pictures are not the ones measured.
const MEASURED = "under a minute in test runs with Claude and ChatGPT. Page already open, Allow pressed by a script.";
test("7 form", async ({ ext }) => {
  const page = await site(ext, "cornerovenpizza.example", "order.html");
  const panel = await ext.openPanel({ over: page });
  await choose(panel, "claude");
  const ref = await refs(ext, panel);
  const steps = [["type", { ref: ref("Name"), text: "Sam Rivera" }], ["type", { ref: ref("Telephone"), text: "555-0100" }], ["type", { ref: ref("Email"), text: "sam@example.com" }],
    ["type", { ref: ref("Delivery time"), text: "18:30" }], ["click", { ref: ref("Medium") }], ["click", { ref: ref("Bacon") }], ["click", { ref: ref("Mushroom") }],
    ["type", { ref: ref("Delivery instructions"), text: "Leave at the door" }], ["click", { ref: ref("Place order") }]];
  reply([["Order a", `#run:${JSON.stringify(steps)}|Your order is in:\n\n- **Size:** medium\n- **Toppings:** bacon and mushroom\n- **Delivery:** 18:30, left at the door\n\nThe page says "Order received."`]]);
  await allowAll(panel, "Order a medium pizza with bacon and mushroom for 18:30. Leave it at the door.", steps.length);
  await expect(page.locator("output")).toHaveText(/Order received/);
  await panelAt(panel, 650);
  const side = await png(panel.page, PANEL_W, 650, 2);
  const list = ["Name", "Telephone", "Email", "Delivery time", "Medium size", "Bacon", "Mushroom", "Delivery note", "Place the order"];
  await draw(ext, "7-fill-in-a-form", 1280, 800, `<style>h1{font-size:58px;padding:36px 40px 0}ol{position:absolute;left:40px;top:150px;width:280px;list-style:none;padding:0;font-size:27px;font-weight:600}li{height:62px;display:flex;align-items:center;gap:14px;border-top:1px solid #ffffff55}li b{font-weight:500;width:26px;opacity:.8}
.w{position:absolute;left:346px;top:150px;width:894px;height:700px;border-radius:14px 14px 0 0;overflow:hidden;background:#fff;box-shadow:0 18px 60px #00000080}.v{display:flex}.v img:first-child{width:494px;height:650px}.v img:last-child{width:400px;border-left:1px solid #cfd6e6}
p{position:absolute;left:40px;top:724px;width:290px;font-size:15px;line-height:1.3;font-weight:500}</style>
<h1>Nine steps in a form, done in seconds</h1><ol>${list.map((t, i) => `<li><b>${i + 1}</b>${t}</li>`).join("")}</ol><p>A form like this took ${MEASURED}</p>
<div class="w"><div class="v"><img src="${await shot(page, 600, 789)}"><img src="${side}"></div></div>`);
});

test("8 pages", async ({ ext }) => {
  const page = await site(ext, "lanternbooks.example", "books.html");
  const panel = await ext.openPanel({ over: page });
  await choose(panel, "claude");
  reply([["five stars", `#run:${JSON.stringify([["get_page_text", {}], ["navigate", { url: "https://lanternbooks.example/mystery?page=2" }]])}|Three mysteries have five stars and cost less than $30:\n\n| Book | Page | Price |\n|---|---|---|\n| The Salt Ledger | 1 | $12.40 |\n| Seven Brass Keys | 1 | $24.15 |\n| Low Water | 2 | $16.45 |\n\nTogether they cost **$53.00**.`]]);
  await allowAll(panel, "Which mysteries have five stars and cost less than $30? Check every page and add up the total.", 1);
  await picture(ext, "8-work-across-pages", "It checks every page and adds it up", "lanternbooks.example/mystery", await shot(page), panel, `A task like this took ${MEASURED}`);
});
});

test("9 ten tasks, and the speed charts for the test report", async ({ ext }) => {
  const runs = readFileSync(join(ROOT, "bench/results/official-2026-12-24.jsonl"), "utf8").trim().split("\n").map(l => JSON.parse(l));
  const names: Record<string, string> = { "long-page": "Find a rule in a very long standard", "two-tabs": "Compare documents in two tabs", "pdf-table": "Compare two scores in a PDF table", "book-cover": "Read an author off a book cover", "find-release": "Find a software release and its date",
    cheapest: "Find a shop's cheapest travel book", "filter-pages": "Filter books across pages and add up", "endless-scroll": "Count 100 quotes on an endless page", "fill-form": "Fill in and send an order form", "fill-cart": "Put two products in a cart" };
  const CARD = `.c{position:absolute;left:40px;right:40px;top:150px;bottom:0;border-radius:14px 14px 0 0;background:#fff;color:#1b2440;box-shadow:0 18px 60px #00000080;padding:16px 36px}.r{display:grid;align-items:center;height:54px;font-size:24px;font-weight:500}p{font-size:17px;line-height:1.35;font-weight:500;color:#4a5470;margin-top:10px}`;
  const ais = ["claude", "chatgpt", "gemini"];
  for (const ai of ais) for (const task in names) expect(runs.findLast(r => r.product === "ai-side-panel" && r.ai === ai && r.task === task && !r.note?.startsWith("before")).pass).toBe(true);
  await draw(ext, "9-ten-tasks", 1280, 800, `<style>h1{font-size:58px;padding:44px 40px 0}${CARD}.r{height:51px;grid-template-columns:1fr 150px 150px 150px;border-top:1px solid #dfe4f2}.r:first-child{border:0;font-weight:700;font-size:22px}.r span+span{text-align:center}svg{vertical-align:middle}</style><h1>Ten web tasks, all right with each AI</h1>
<div class="c"><div class="r"><span></span><span>Claude</span><span>ChatGPT</span><span>Gemini</span></div>${Object.values(names).map(n => `<div class="r"><span>${n}</span>${'<span><svg width="26" height="26" viewBox="0 0 26 26" fill="none" stroke="#1a7f37" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 14l5 5L21 7"/></svg></span>'.repeat(3)}</div>`).join("")}<p>Final test results, December 24, 2026, checked against answers read from each site beforehand.</p></div>`);

  /** How many times as fast the panel was, task by task, on the same model. */
  async function versus(name: string, product: string, ai: string, other: string, leaveOut: string[], note: string) {
    const rows = Object.entries(names).filter(([task]) => !leaveOut.includes(task)).map(([task, label]) => {
      const them = runs.find(r => r.product === product && r.task === task), us = runs.findLast(r => r.product === "ai-side-panel" && r.ai === ai && r.task === task && (ai === "claude" || r.model === them.model));
      return { label, us: us.ms, them: them.ms, times: them.ms / us.ms };
    }).sort((a, b) => b.times - a.times);
    await chart(name, `${x(rows.reduce((n, r) => n + r.them, 0) / rows.reduce((n, r) => n + r.us, 0))} as fast as ${other}, on ${rows.length} tasks`, rows, note);
  }
  const x = (n: number) => `${n < 9.95 ? n.toFixed(1) : Math.round(n)}x`;
  async function chart(name: string, title: string, rows: { label: string; times: number }[], note: string) {
    const unit = 600 / rows[0].times, few = rows.length < 6, tall = Math.min(96, Math.floor(540 / rows.length));
    await draw(ext, name, 1280, 800, `<style>h1{font-size:46px;padding:36px 40px 0}${CARD}.c{top:122px}.k{font-size:19px;font-weight:600;margin:4px 0 10px;color:#4a5470}.r{grid-template-columns:450px 1fr}.b{display:flex;align-items:center;gap:12px;font-weight:700;white-space:nowrap;height:100%;border-left:1px solid #b9c2d8;position:relative}.b i{height:22px;border-radius:0 4px 4px 0;background:#3b5bdb}.b b{position:relative;background:#fff}.b u{position:absolute;left:${unit}px;top:0;bottom:0;border-left:2px dashed #1b2440}.r{height:${tall}px}.b i{height:${Math.round(tall * 0.42)}px}${few ? ".c{top:166px;padding-top:22px}.r{font-size:26px}h1{font-size:43px}p{font-size:21px;margin-top:18px}" : ""}</style>
<h1>${title}</h1><div class="c"><div class="k">Speed of Tabside with the same AI model. Dashed line: the same speed. Headline: total time.</div>${rows.map(r => `<div class="r"><span>${r.label}</span><span class="b"><i style="width:${r.times * unit}px"></i><u></u><b>${x(r.times)}</b></span></div>`).join("")}<p>${note}</p></div>`);
  }
  await versus("speed-claude-in-chrome", "claude-in-chrome", "claude", "Claude in Chrome", [], "One run each on one PC, December 24, 2026. All answers were right. Tabside started with the page open and a script pressed Allow. Claude in Chrome was started from Claude Code and also had to open the page.");
  await versus("speed-chatgpt-extension", "chatgpt-extension", "chatgpt", "the ChatGPT extension", ["pdf-table", "fill-form"], "One run each on one PC, December 24, 2026. All answers were right. Tabside started with the page open and a script pressed Allow. The extension was started from ChatGPT's app and also had to open the page. Its steps often took 10 to 30 seconds, and we did not find out why. Two more tasks are left out because its time included waiting for a person.");
  // Both sessions and Gemini in Chrome, from docs/validation/real-accounts-2026-12-24.md. Each time is the middle of 3 runs.
  const reading = [["Find a rule in a very long standard", 2.9, 3.9, 8.7], ["Compare two scores in a PDF table", 6.8, 9.4, 8.9], ["Compare documents in two tabs", 6.9, 8.3, 7.3], ["Read an author off a book cover", 3.8, 3.2, 3.1]] as const;
  await chart("speed-gemini-in-chrome", "About 1.2x as fast as Gemini in Chrome on average,<br>up to 1.37x, on 4 reading tasks", reading.map(([label, a, b, them]) => ({ label, times: them / ((a + b) / 2) })).sort((a, b) => b.times - a.times), "Average of two Tabside sessions, December 26, 2026: 20.4 s and 24.8 s for all four, against 28.0 s for Gemini in Chrome, timed once, hours apart. The bars show the average for each task. Both used Gemini Helium, and all answers were right. One PC. Clicking and filling in forms were not compared.");
});

test("6 your own account", async ({ ext }) => {
  const page = await site(ext, "harrowbayweekly.example", "article.html");
  const panel = await ext.openPanel({ over: page });
  await panel.ready();
  for (const id of ["codex", "gemini", "claude"] as const) { await panel.press(panel.provider(id)); await panel.ready(); }
  const options = await ext.context.newPage();
  await options.goto(ext.url("options.html"));
  await expect(options.locator(".provider-status").nth(2)).toHaveText("Ready");
  await options.setViewportSize({ width: 800, height: 700 });
  await options.locator("#provider-claude").evaluate(e => { const card = e.closest<HTMLElement>("section.card") ?? e.closest("section")!; document.body.replaceChildren(card); document.body.style.cssText = "display:block;padding:0;margin:0"; card.style.cssText = "margin:0;border:0;box-shadow:none;border-radius:0;max-width:none"; scrollTo(0, 0); });
  // US prices by the month, from each company's page: docs/store/README.md says where to check them.
  const plans = [["Claude Pro", "$20"], ["ChatGPT Plus", "$20"], ["Google AI Pro", "$19.99"]];
  await draw(ext, "6-your-own-account", 1280, 800, `<style>h1{font-size:58px;padding:34px 40px 0}p{font-size:26px;font-weight:500;padding:12px 42px 0}.g{display:grid;grid-template-columns:repeat(3,1fr);gap:20px;margin:28px 40px 0}.g div{background:#fff;color:#0d1333;border-radius:14px;padding:20px 26px;font-size:27px;font-weight:600}.g b{display:block;font-size:52px;line-height:1.1;letter-spacing:-.02em}.g span{font-size:22px;font-weight:500;letter-spacing:0}small{display:block;font-size:18px;font-weight:500;padding:14px 42px 0}.i{position:absolute;left:40px;top:366px;width:1200px;height:450px;border-radius:14px 14px 0 0;overflow:hidden;background:#fff}</style>
<h1>Use the $20 subscription you already own</h1><p>Supercharge your productivity. No new AI plan to buy.</p><div class="g">${plans.map(([n, c]) => `<div>${n}<b>${c}<span> a month</span></b></div>`).join("")}</div><small>Or use an API key. US prices, December 2026. Each company's own terms and limits apply.</small><div class="i"><img src="${await png(options, 800, 700, 3)}" style="width:1200px"></div>`);
});

test("12 schedules", async ({ ext }) => {
  const options = await ext.context.newPage();
  await options.goto(ext.url("options.html"));
  const box = options.locator("#schedules");
  for (const [name, prompt, url, ai, time] of [["Morning headlines", "List the five main stories, one line each.", "https://harrowbayweekly.example/", "claude", "07:30"], ["Campsite openings", "Which weekends in June still have a free pitch?", "https://pinelakecamp.example/", "gemini", "18:00"]]) {
    await box.getByLabel("Name").fill(name);
    await box.getByLabel("Prompt").fill(prompt);
    await box.getByLabel("Page address").fill(url);
    await box.getByLabel("AI provider").selectOption(ai);
    await box.getByLabel("Local time").fill(time);
    await box.getByRole("button", { name: "Add schedule" }).click();
    await expect(box.locator("article", { hasText: name })).toHaveCount(1);
  }
  await settingsPicture(ext, "12-scheduled-prompts", "Run a prompt every morning", "Pick a page, a question and a time. It runs while Chrome is open, and the answer waits in your history.", options, "#schedules-root");
});

test("10 watch", async ({ ext }) => {
  reply([]);
  const page = await site(ext, "fernhill.example", "grades.html");
  const panel = await ext.openPanel({ over: page });
  await choose(panel, "claude");
  await panel.page.evaluate(() => chrome.storage.local.set({ watchTestIntervalMs: 600 }));
  await panel.press(panel.page.locator("#watch-btn"));
  await panel.page.locator("#watch-condition").fill("my midterm grade is posted");
  await panel.press(panel.page.getByRole("button", { name: "Start watching" }));
  await expect(panel.messages).toContainText("not met yet");
  reply([["[Watch check]", "MET: your midterm is graded, and you got a B+"]]);
  await page.evaluate(() => { document.getElementById("g")!.textContent = "Grade: B+"; });
  await expect(panel.messages).toContainText("Condition met");
  await picture(ext, "10-watch-a-page", "It watches a page and tells you", "fernhill.example/biology-201/grades", await shot(page), panel);
});

test("11 math", async ({ ext }) => {
  reply([["Why ln 2", "The half-life is when half is left:\n\n$$\\tfrac{1}{2} = e^{-\\lambda t}$$\n\nTake the natural log of both sides:\n\n$$t = \\frac{\\ln 2}{\\lambda}$$\n\nThe **2** comes from halving."]]);
  const page = await site(ext, "openphysics.example", "notes.html");
  const panel = await ext.openPanel({ over: page });
  await choose(panel, "gemini");
  await page.evaluate(() => getSelection()!.selectAllChildren(document.getElementById("q")!));
  await expect(panel.page.locator("#selection li")).toContainText("half-life");
  await panel.ask("Why ln 2?");
  await panel.answer();
  await picture(ext, "11-explain-selected-text", "Select a line and ask why", "openphysics.example/decay", await shot(page), panel);
});

test("5 features and the promo images", async ({ ext }) => {
  reply([["short summary", "Harrow Bay replaced a car park that flooded with a rain garden. It cost $1.4 million and has kept the square dry for two autumns."],
    ["strongest", "The parking. Market days are harder on Mill Street, and the council still owes 40 spaces near the clinic."]]);
  const page = await site(ext, "harrowbayweekly.example", "article.html");
  const panel = await ext.openPanel({ over: page });
  await choose(panel, "claude");
  await panel.ask("Give me a short summary");
  await panel.answer();
  await panel.press(panel.provider("codex"));
  await panel.ready();
  await panel.ask("What is the strongest argument against it?");
  await panel.answer();
  await panelAt(panel, 560);
  const side = await png(panel.page, PANEL_W, 560, 2);
  const features = ["Ask about pages, PDFs and tabs", "Use the $20 plan you already own", "Switch AI in the middle of a chat", "See the source behind an answer", "Approve each click before it happens", "Use other tabs while it works", "Run saved prompts on a schedule"];
  await draw(ext, "5-one-panel-your-ai", 1280, 800, `<style>h1{font-size:62px}.l{position:absolute;left:56px;top:74px;width:600px}ul{list-style:none;padding:0;margin-top:36px;font-size:28px;font-weight:500;line-height:1.2}li{padding:13px 0;border-top:1px solid #ffffff55}
.p{position:absolute;left:706px;top:74px;width:520px;height:728px;border-radius:16px 16px 0 0;box-shadow:0 18px 60px #00000080;background:#fff}</style>
<div class="l"><h1>Claude, ChatGPT and Gemini in one panel</h1><ul>${features.map(f => `<li>${f}</li>`).join("")}</ul></div><img class="p" src="${side}">`);

  // Promo images: the mark alone, since the store shows the name beside them.
  const mark = (x: number, y: number, size: number) => `<svg style="position:absolute;left:${x}px;top:${y}px;width:${size}px;height:${size}px;overflow:visible" viewBox="0 0 96 96">${/<svg[^>]*>([\s\S]*)<\/svg>/.exec(readFileSync(join(STORE, "icon.svg"), "utf8"))![1]}</svg>`;
  await draw(ext, "promo-small", 440, 280, `${mark(100, 20, 240)}`);
  await draw(ext, "promo-marquee", 1400, 560, `<img src="${side}" style="position:absolute;left:800px;top:56px;width:520px;border-radius:16px 16px 0 0;box-shadow:0 18px 60px #00000080"><h1 style="position:absolute;left:96px;top:310px;font-size:68px;width:640px">Your AI,<br>beside the page</h1>${mark(74, 74, 210)}`);
});
