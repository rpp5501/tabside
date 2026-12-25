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
*{box-sizing:border-box;margin:0}body{overflow:hidden;background:#3b5bdb;color:#fff;font-family:B}h1{font-weight:700;letter-spacing:-.02em;line-height:1.05}img{display:block}</style>`;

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
}
/** One picture: a headline above a browser window that runs off the bottom edge, the page on the left and the panel on the right. */
async function picture(ext: Ext, name: string, title: string, url: string, page: string, panel: Panel) {
  await panelAt(panel);
  const side = await png(panel.page, PANEL_W, Math.ceil(H / ZOOM), 2);
  await draw(ext, name, 1280, 800, `<style>h1{font-size:58px;padding:44px 40px 0}
.w{position:absolute;left:40px;top:150px;width:1200px;height:660px;border-radius:14px 14px 0 0;overflow:hidden;background:#fff;box-shadow:0 18px 60px #14235c80}
.bar{height:50px;background:#e6eaf4;display:flex;align-items:center;padding:0 18px;gap:9px}.bar i{width:12px;height:12px;border-radius:50%;background:#a9b4d0}.bar b{margin-left:16px;flex:1;height:30px;border-radius:15px;background:#fff;color:#3c465e;font:15px/30px Carlito,Arial,sans-serif;padding:0 16px}
.v{display:flex}.v img:first-child{width:${PAGE_W}px;height:610px}.v img:last-child{width:${Math.round(PANEL_W * ZOOM)}px;border-left:1px solid #cfd6e6}</style>
<h1>${title}</h1><div class="w"><div class="bar"><i></i><i></i><i></i><b>${url}</b></div><div class="v"><img src="${page}"><img src="${side}"></div></div>`);
}
async function site(ext: Ext, host: string, file: string) {
  await ext.context.route(`https://${host}/**`, route => route.fulfill({ contentType: "text/html", body: readFileSync(join(STORE, "pages", file), "utf8") }));
  const page = await ext.openTab(`https://${host}/`);
  return page;
}
const shot = async (page: import("@playwright/test").Page) => { await page.setViewportSize({ width: PAGE_W, height: 610 }); return png(page, PAGE_W, 610, 2); };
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
  reply([["look", "#mcp:get_accessibility_tree:{}"]]);
  await panel.askTimed("look");
  const call = ext.nm("tool_call", "out").at(-1)!;
  const tree = ext.nm("tool_result", "in").find(r => r.msg.callId === call.msg.callId)!.msg.result as { ref: string; name: string }[];
  await panel.press(panel.page.locator("#new-chat"));
  await panel.ready();
  reply([["Is this", "Yes. The form has your name, Thursday at 9:30 am, and the brake and gear problem. Only the booking itself is left."],
    ["Go ahead", `#act:click:{"ref":"${tree.find(e => e.name === "Confirm booking")!.ref}"}`]]);
  await panel.ask("Is this filled in right?");
  await panel.answer();
  await panel.ask("Go ahead and book it");
  await expect(panel.page.locator(".perm button", { hasText: "Allow" })).toBeVisible();
  await picture(ext, "4-you-approve-actions", "It asks before it clicks or types", "spokeandchain.example/book", await shot(page), panel);
});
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
  const features = ["Ask about pages, PDFs and tabs", "Use your own sign-in or an API key", "Switch AI in the middle of a chat", "See the source behind an answer", "Approve each click before it happens", "Run saved prompts on a schedule"];
  await draw(ext, "5-one-panel-your-ai", 1280, 800, `<style>h1{font-size:62px}.l{position:absolute;left:56px;top:74px;width:600px}ul{list-style:none;padding:0;margin-top:44px;font-size:29px;font-weight:500;line-height:1.2}li{padding:15px 0;border-top:1px solid #ffffff55}
.p{position:absolute;left:706px;top:74px;width:520px;height:728px;border-radius:16px 16px 0 0;box-shadow:0 18px 60px #14235c80;background:#fff}</style>
<div class="l"><h1>Claude, ChatGPT and Gemini in one panel</h1><ul>${features.map(f => `<li>${f}</li>`).join("")}</ul></div><img class="p" src="${side}">`);

  // Promo images: the mark alone, since the store shows the name beside them.
  const mark = (x: number, y: number, size: number) => `<svg style="position:absolute;left:${x}px;top:${y}px;width:${size}px;height:${size}px;overflow:visible" viewBox="0 0 96 96">${/<svg[^>]*>([\s\S]*)<\/svg>/.exec(readFileSync(join(STORE, "icon.svg"), "utf8"))![1]}</svg>`;
  await draw(ext, "promo-small", 440, 280, `<style>body{background:#3b5bdb}</style>${mark(100, 20, 240)}`);
  await draw(ext, "promo-marquee", 1400, 560, `<img src="${side}" style="position:absolute;left:800px;top:56px;width:520px;border-radius:16px 16px 0 0;box-shadow:0 18px 60px #14235c80"><h1 style="position:absolute;left:96px;top:310px;font-size:68px;width:640px">Your AI,<br>beside the page</h1>${mark(74, 74, 210)}`);
});
