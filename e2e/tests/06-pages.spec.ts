// Feature 6: ordinary web pages - context chips, tab switching, @-mention picker, and the agent reading page text through the browser tools.
import { test, expect, metric } from "../fixtures";

test("the active tab is a chip; switching tabs moves it; removing it stops it coming back until a new chat", async ({ ext }) => {
  const alpha = await ext.openTab("/site/alpha.html");
  const beta = await ext.openTab("/site/beta.html");
  await alpha.bringToFront();
  const panel = await ext.openPanel({ over: alpha });
  await panel.ready();
  await expect(panel.chips).toHaveText([/Alpha Page/]);
  await expect(panel.chips.first().locator("span")).toHaveAttribute("title", /\/site\/alpha\.html$/);

  await beta.bringToFront();
  await expect(panel.chips).toHaveText([/Beta Page/]); // replaced, not accumulated
  await alpha.bringToFront();
  await expect(panel.chips).toHaveText([/Alpha Page/]);

  await panel.press(panel.chips.first().locator("button"));
  await expect(panel.chips).toHaveCount(0);
  await beta.bringToFront();
  await panel.page.waitForTimeout(300);
  await expect(panel.chips).toHaveCount(0); // dismissed
  await panel.askTimed("no page attached");
  expect(ext.nm("prompt", "in").at(-1)!.msg.contextTabIds).toBeUndefined();
  expect(ext.nm("prompt", "in").at(-1)!.msg.text).toBe("no page attached");

  await panel.press(panel.page.locator("#new-chat")); // a new chat starts from the tab the user is on
  await panel.ready();
  await expect(panel.chips).toHaveText([/Beta Page/]);
});

test("the @ picker lists open tabs, filters them, adds chips by click or keyboard and hides tabs already added", async ({ ext }) => {
  const alpha = await ext.openTab("/site/alpha.html");
  await ext.openTab("/site/beta.html");
  await ext.openTab("/fx/article.html");
  await alpha.bringToFront();
  const panel = await ext.openPanel({ over: alpha });
  await panel.ready();
  const list = panel.page.locator("#mentions");

  await panel.input.fill("compare with @");
  await expect(list).toBeVisible();
  await expect(panel.input).toHaveAttribute("aria-expanded", "true");
  await expect(list.locator("li")).toHaveCount(3); // beta, article, and the panel's own tab; alpha is already a chip
  const titles = await list.locator("li").allInnerTexts();
  expect(titles.join("|")).not.toContain("Alpha Page"); // already a chip
  expect(titles.some(t => t.includes("Beta Page"))).toBe(true);

  await panel.input.fill("compare with @bet");
  await expect(list.locator("li")).toHaveCount(1);
  await panel.press(list.locator("li").first());
  await expect(panel.chips).toHaveText([/Alpha Page/, /Beta Page/]);
  await expect(panel.input).toHaveValue("compare with ");
  await expect(list).toBeHidden();

  // Keyboard: ArrowDown/Enter picks without sending the message.
  await panel.input.fill("also @");
  await expect(list).toBeVisible();
  await panel.input.press("Enter");
  await expect(panel.chips).toHaveCount(3);
  expect(ext.nm("prompt", "in")).toHaveLength(0);
  await panel.input.fill("and @zzz-nothing");
  await expect(list).toContainText("No matching tabs");
  await panel.input.press("Escape");
  await expect(list).toBeHidden();

  // All three chips travel with the prompt, in the order added, and the agent is told which tabs they are.
  await panel.input.fill("summarize them");
  await panel.arm();
  await panel.input.press("Enter");
  await panel.turnMarks();
  const ids = ext.nm("prompt", "in").at(-1)!.msg.contextTabIds;
  expect(ids).toEqual([await ext.tabId("alpha.html"), await ext.tabId("beta.html"), await ext.tabId("article.html")]);
  const sent = ext.prompts().at(-1)!;
  expect(sent.text).toContain(`The text of the user's browser tabs (id ${ids.join(", ")}) is included below`);
  expect(sent.blocks.filter((b: any) => b.text?.startsWith("<page tabId=")).map((b: any) => /tabId="(\d+)"/.exec(b.text)![1])).toEqual(ids.map(String));
  expect(panel.errors).toEqual([]);
});

test("the agent reads the right page: get_page_text by tab id and for the active tab, with timing per question", async ({ ext }) => {
  const alpha = await ext.openTab("/site/alpha.html");
  const beta = await ext.openTab("/site/beta.html");
  await alpha.bringToFront();
  const panel = await ext.openPanel({ over: alpha });
  await panel.ready();
  const betaId = await ext.tabId("beta.html"), alphaId = await ext.tabId("alpha.html");

  // A tab the user has not attached is refused, whether asked for by id or through list_tabs.
  const refused = await panel.askTimed(`read #mcp:get_page_text:{"tabId":${betaId}}`);
  expect(refused.text).toMatch(/mcp-error: .*not attached to this chat.*@/s);
  expect(refused.text).not.toContain("E2E-MARKER-BETA");
  expect((await panel.askTimed("list #mcp:list_tabs:{}")).text).not.toContain("Beta Page");
  await panel.input.fill("also @bet"); await panel.press(panel.page.locator("#mentions li").first()); // attach beta as a chip
  await expect(panel.chips).toHaveText([/Alpha Page/, /Beta Page/]);

  const byId = await panel.askTimed(`read #mcp:get_page_text:{"tabId":${betaId}}`);
  expect(byId.text).toContain("mcp-result:");
  expect(byId.text).toContain("E2E-MARKER-BETA");
  expect(byId.text).not.toContain("E2E-MARKER-ALPHA");
  metric("pages", "question with get_page_text(tabId): ask -> answer", byId.done);

  const active = await panel.askTimed("read #mcp:get_page_text:{}");
  expect(active.text).toContain("E2E-MARKER-ALPHA"); // the active tab is alpha, the panel itself is not a page
  metric("pages", "question with get_page_text(active tab): ask -> answer", active.done);
  await beta.bringToFront(); // another tab: its own new chat (as Gemini in Chrome), with beta as the current tab
  await panel.ready();
  expect((await panel.askTimed("read again #mcp:get_page_text:{}")).text).toContain("E2E-MARKER-BETA");
  await panel.input.fill("also @alph"); await panel.press(panel.page.locator("#mentions li").first());

  const fixture = await ext.openTab("/fx/article.html");
  await beta.bringToFront(); await panel.ready(); // back to beta's chat
  await expect(panel.chips).toHaveText([/Beta Page/, /Alpha Page/]);
  await panel.input.fill("and @arti"); await panel.press(panel.page.locator("#mentions li").first());
  const article = await panel.askTimed(`read #mcp:get_page_text:{"tabId":${await ext.tabId("article.html")}}`);
  expect(article.text).toContain("The library opened on 12 March 1931.");
  await fixture.close();
  await beta.bringToFront(); await panel.ready();

  const tabs = await panel.askTimed("list #mcp:list_tabs:{}");
  expect(tabs.text).toContain("Alpha Page");
  expect(tabs.text).toContain("Beta Page");
  expect(tabs.text).toContain(`${alphaId}`);

  // Failure modes come back as tool errors the agent can read, not as a hang.
  const panelTabId = await ext.tabId("panel.html");
  expect((await panel.askTimed(`read #mcp:get_page_text:{"tabId":${panelTabId}}`)).text).toMatch(/mcp-error: .*(extension page|not attached)/);
  expect((await panel.askTimed(`read #mcp:get_page_text:{"tabId":999999}`)).text).toMatch(/mcp-error: .*not attached/);
  expect(ext.agent("mcp/tools").at(-1)!.tools).toEqual(expect.arrayContaining(["get_page_text", "list_tabs", "doc_read"]));
  expect(panel.errors).toEqual([]);
});

test("page text is read by the helper and sent with the prompt: the agent needs no tool call", async ({ ext }) => {
  const alpha = await ext.openTab("/site/alpha.html");
  await ext.openTab("/site/beta.html");
  await alpha.bringToFront();
  const panel = await ext.openPanel({ over: alpha });
  await panel.ready();
  const alphaId = await ext.tabId("alpha.html");

  const a = await panel.askTimed("what does this page say?");
  metric("pages", "question about the active page (text inlined by the helper): ask -> answer", a.done);
  const prompt = ext.prompts().at(-1)!;
  expect(prompt.blocks[0].text).toContain(`The text of the user's browser tab (id ${alphaId}) is included below; answer from it.`);
  expect(prompt.blocks[0].text).not.toContain("get_page_text"); // no instruction to go and fetch it
  const page = prompt.blocks.find((b: any) => b.text?.startsWith("<page tabId="));
  expect(page.text).toMatch(new RegExp(`^<page tabId="${alphaId}" title="Alpha Page" url="http://127\\.0\\.0\\.1:\\d+/site/alpha\\.html">\\n`));
  expect(page.text).toContain("E2E-MARKER-ALPHA");
  expect(page.text).not.toContain("E2E-MARKER-BETA");
  expect(ext.agent("mcp/tools")).toHaveLength(0); // the agent never connected to the browser tools

  // The helper asked the extension for the page text and for the PDF check at the same moment (parallel, not one after the other).
  const calls = ext.nm("tool_call", "out").filter(r => r.msg.args.tabId === alphaId && r.t >= ext.nm("prompt", "in").at(-1)!.t - 5_000);
  const text = calls.find(r => r.msg.tool === "get_page_text")!, fetch = calls.find(r => r.msg.tool === "fetch_document")!;
  expect(text && fetch).toBeTruthy();
  // Typing may already have started the PDF check, so measure from the prompt, not between the two.
  expect(Math.max(text.t, fetch.t) - ext.nm("prompt", "in").at(-1)!.t).toBeLessThan(100);
  expect(panel.errors).toEqual([]);
});

test("long pages are sent whole when they fit the context budget, and only noted as unchanged on a follow-up; pages the extension cannot read keep the tab-id hint", async ({ ext }) => {
  const long = await ext.openTab("/fx/long-page.html");
  await long.bringToFront();
  const panel = await ext.openPanel({ over: long });
  await panel.ready();
  await panel.askTimed("summarize");
  const blocks = ext.prompts().at(-1)!.blocks.filter((b: any) => b.text?.startsWith("<page tabId="));
  expect(blocks).toHaveLength(1);
  expect(blocks[0].text.length).toBeGreaterThan(20_000);
  expect(blocks[0].text).not.toContain("get_page_text has the rest");
  await panel.askTimed("and again?");
  const again = ext.prompts().at(-1)!;
  expect(again.blocks.filter((b: any) => b.text?.startsWith("<page tabId="))).toHaveLength(0);
  expect(again.text).toMatch(/Long .*was sent earlier in this chat and has not changed\./s);

  const internal = await ext.context.newPage();
  await internal.goto("chrome://version");
  await internal.bringToFront();
  await panel.press(panel.page.locator("#new-chat"));
  await panel.ready();
  await expect(panel.chips).toHaveCount(1);
  await panel.askTimed("what is this?");
  const sent = ext.prompts().at(-1)!;
  expect(sent.blocks.filter((b: any) => b.text?.startsWith("<page tabId="))).toHaveLength(0);
  expect(sent.text).toContain("The user attached browser tab ids:"); // falls back to asking the agent to use get_page_text
});
