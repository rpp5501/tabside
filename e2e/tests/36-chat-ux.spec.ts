// Chat UX parity probe (Gemini-in-Chrome): markdown edge cases, scrolling, Stop/resend, keys, IME, paste, history, reopen,
// narrow layout, keyboard/aria, theme contrast, copy-code, error recovery. Failures here are findings, not flakiness.
import { test, expect, metric, sleep, type Panel } from "../fixtures";

/** A UX gap vs Gemini: logged and annotated as "[gap] id: reproduced" but does not stop the rest of the test. */
async function gap(id: string, check: () => unknown | Promise<unknown>) {
  try { await check(); console.log(`[gap] ${id}: not reproduced`); }
  catch (e) { test.info().annotations.push({ type: "gap", description: id }); console.log(`[gap] ${id}: REPRODUCED - ${String((e as Error).message).split(String.fromCharCode(10)).find(l => l.trim() && !l.includes("expect(")) ?? ""}`); }
}

/** Renders `src` with the panel's own markdown module, also prefix by prefix (what streaming does), in the panel page. */
async function render(panel: Panel, src: string, prefixes = true) {
  return panel.page.evaluate(async ({ url, src, prefixes }) => {
    const { renderMarkdown, mathReady } = await import(url);
    await mathReady;
    const host = document.createElement("div");
    let threw = "";
    if (prefixes) for (let i = 1; i < src.length; i += Math.max(1, Math.floor(src.length / 60))) {
      try { renderMarkdown(src.slice(0, i), {}, {}); } catch (e) { threw = String(e); }
    }
    const t0 = performance.now();
    host.append(renderMarkdown(src, {}, {}));
    return { html: host.innerHTML, ms: performance.now() - t0, threw, text: host.textContent };
  }, { url: panel.ext.url("markdown.js"), src, prefixes });
}

test("markdown: tables, nested lists, LaTeX, hostile links", async ({ ext }) => {
  const panel = await ext.openPanel();
  const table = await render(panel, "| a | b |\n|---|:-:|\n| 1 | **2** |\n| `x|y` | 4 |\n");
  expect(table.threw).toBe("");
  expect(table.html).toContain("<table");
  expect(table.html).toContain("<strong>2</strong>");
  const nested = await render(panel, "- one\n  - two\n    - three\n1. a\n   1. b\n");
  expect(nested.threw).toBe("");
  expect((nested.html.match(/<ul/g) ?? []).length).toBeGreaterThanOrEqual(3); // nested bullets must nest
  expect(nested.html).toMatch(/<ol[\s\S]*<ol/);
  const tex = await render(panel, "inline $x^2$, \\(y\\), display \\[\\frac{a}{b}\\] and $$\\sum_{i=1}^n i$$; price $5 and $6 stay text");
  expect(tex.html.match(/<math/g)?.length).toBeGreaterThanOrEqual(4);
  expect(tex.text).toContain("price $5 and $6");
  const links = await render(panel, "[a](javascript:alert(1)) [b](JaVaScRiPt:alert(1)) [c](data:text/html,x) [d](  javascript:x) [e](https://ok.example/p_(1)) <a href=\"javascript:1\">h</a> [f](vbscript:x)");
  const hrefs = await panel.page.evaluate((h) => { const d = document.createElement("div"); d.innerHTML = h; return [...d.querySelectorAll("a")].map(a => a.getAttribute("href")); }, links.html);
  expect(hrefs).toEqual(["https://ok.example/p_(1)"]);
  expect(links.html).toContain('href="https://ok.example/p_(1)"');
});

test("markdown: huge single line and unterminated fence stay fast and in the viewport width", async ({ ext }) => {
  const panel = await ext.openPanel();
  const big = await render(panel, "x".repeat(300_000), false);
  metric("chat-ux", "render 300k-char single line", big.ms);
  expect(big.ms).toBeLessThan(1500);
  const pre = await render(panel, "```js\n" + "y".repeat(100_000), false);
  expect(pre.html).toContain("<pre");
  const many = await render(panel, "*a ".repeat(20_000) + "\n`" .repeat(5000), false); // pathological emphasis / backtick runs
  metric("chat-ux", "render 20k unmatched emphasis", many.ms);
  expect(many.ms).toBeLessThan(3000);
});

test("markdown: a fence split across stream chunks never shows raw backticks once closed, and rendering is incremental", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.input.fill("show #md");
  await panel.arm();
  await panel.input.press("Enter");
  const seen: string[] = [];
  for (let i = 0; i < 200; i++) {
    seen.push(await panel.assistant.last().evaluate(e => e.innerHTML).catch(() => ""));
    if ((await panel.page.evaluate(() => (window as any).__aisp.done)) > 0) break;
    await sleep(10);
  }
  await panel.turnMarks();
  const reply = panel.assistant.last();
  await expect(reply.locator("pre code")).toHaveText("const answer = 42;");
  expect(await reply.innerText()).not.toContain("```");
  // once the opening fence arrived, no intermediate frame shows a literal ``` text node outside <pre>
  const bad = seen.filter(h => /<p[^>]*>[^<]*```/.test(h));
  expect(bad.length, "frames with raw fence text in a paragraph").toBeLessThanOrEqual(2);
});

test("auto-scroll: follows the bottom, but stops following once the user scrolls up", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.page.setViewportSize({ width: 400, height: 420 });
  await panel.ready();
  await panel.askTimed(Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n\n"));
  const m = panel.messages;
  await expect.poll(() => m.evaluate(e => e.scrollHeight - e.clientHeight)).toBeGreaterThan(300);
  await panel.input.fill("count #slow");
  await panel.input.press("Enter");
  await expect(panel.assistant.last()).toContainText("tick2", { timeout: 5000 });
  const gap = () => m.evaluate(e => e.scrollHeight - e.scrollTop - e.clientHeight);
  expect(await gap()).toBeLessThan(45); // was at bottom: follows
  await m.evaluate(e => { e.scrollTop = 0; e.dispatchEvent(new Event("scroll")); });
  const h0 = await m.evaluate(e => e.scrollHeight);
  await expect(panel.assistant.last()).toContainText("tick20", { timeout: 6000 });
  expect(await m.evaluate(e => e.scrollTop), "view must not be yanked down while reading older text").toBeLessThan(5);
  // a new-messages affordance (Gemini shows a jump-to-latest control)
  const jump = await panel.page.locator("button", { hasText: /latest|bottom|new message|scroll down/i }).count()
    + await panel.page.locator("[aria-label*='latest' i], [aria-label*='bottom' i]").count();
  test.info().annotations.push({ type: "ux-gap", description: `jump-to-latest control present: ${jump > 0}` });
  expect(await m.evaluate(e => e.scrollHeight)).toBeGreaterThanOrEqual(h0);
  await panel.press(panel.stop);
});

test("Stop mid-stream then send again immediately: new answer is clean, only one running turn", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.input.fill("count #slow");
  await panel.input.press("Enter");
  await expect(panel.assistant.last()).toContainText("tick1", { timeout: 5000 });
  await panel.press(panel.stop);
  await expect(panel.send).toBeVisible();
  await panel.input.fill("second question");
  await panel.input.press("Enter"); // immediately, without waiting
  await expect(panel.assistant).toHaveCount(2); // the stopped answer must not pass for the new one
  await panel.answer();
  const texts = await panel.assistant.allInnerTexts();
  expect(texts.at(-1)).toContain("second question");
  expect(texts.at(-1)).not.toMatch(/tick\d/); // no late chunks of the cancelled turn bleed in
  expect(texts.at(-2)).toContain("Stopped.");
  // Escape in the composer: Gemini does not cancel on Esc, but a fast "Stop" key is a gap worth recording
  await panel.input.fill("count #slow");
  await panel.input.press("Enter");
  await expect(panel.stop).toBeVisible();
  await panel.input.press("Escape");
  await sleep(300);
  test.info().annotations.push({ type: "ux-gap", description: `Escape cancels running turn: ${await panel.send.isVisible()}` });
  if (await panel.stop.isVisible()) await panel.press(panel.stop);
});

test("Enter sends, Shift+Enter inserts newline, empty/whitespace input sends nothing, input clears and keeps focus", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.input.focus();
  await panel.input.press("Enter");
  await panel.input.fill("   \n ");
  await panel.input.press("Enter");
  await sleep(200);
  expect(ext.agent("session/prompt")).toHaveLength(0);
  await panel.input.fill("l1");
  await panel.input.press("Shift+Enter");
  await panel.input.type("l2");
  await expect(panel.input).toHaveValue("l1\nl2");
  expect(await panel.input.evaluate(e => e.getBoundingClientRect().height)).toBeGreaterThan(40); // grew
  await panel.input.press("Enter");
  await panel.answer();
  await expect(panel.input).toHaveValue("");
  await expect(panel.input).toBeFocused();
  expect(await panel.input.evaluate(e => e.getBoundingClientRect().height)).toBeLessThan(40); // shrank back
  expect(ext.prompts().at(-1)!.text).toContain("l1\nl2");
  // Ctrl/Alt/Meta+Enter should not be swallowed into odd states
  await panel.input.fill("mod");
  await panel.input.press("Control+Enter");
  await expect.poll(() => ext.agent("session/prompt").length).toBeGreaterThanOrEqual(2);
  await panel.answer();
});

test("IME composition: Enter that confirms a composition does not send; next Enter does", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.input.focus();
  await panel.input.fill("にほん");
  const prevented = await panel.input.evaluate((el) => {
    el.dispatchEvent(new CompositionEvent("compositionstart"));
    const e = new KeyboardEvent("keydown", { key: "Enter", isComposing: true, keyCode: 229, bubbles: true, cancelable: true });
    el.dispatchEvent(e);
    return e.defaultPrevented;
  });
  await sleep(300);
  expect(ext.agent("session/prompt"), "Enter during composition must not send").toHaveLength(0);
  expect(prevented).toBe(false);
  await expect(panel.input).toHaveValue("にほん");
  // Safari/WebKit order: compositionend fires BEFORE the confirming keydown (isComposing=false, keyCode 229).
  await gap("ime-keycode-229-after-compositionend-sends", async () => {
    await panel.input.evaluate((el) => { el.dispatchEvent(new CompositionEvent("compositionend")); el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: false, keyCode: 229, bubbles: true, cancelable: true })); });
    await sleep(300);
    expect(ext.agent("session/prompt")).toHaveLength(0);
    await expect(panel.input).toHaveValue("にほん");
  });
});

test("paste of large text: composer stays bounded and usable, long reply does not overflow", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  const big = Array.from({ length: 3000 }, (_, i) => `row ${i} ${"w".repeat(30)}`).join("\n"); // ~130 kB
  const t0 = Date.now();
  await panel.input.evaluate((el: HTMLTextAreaElement, text) => {
    el.focus();
    const dt = new DataTransfer(); dt.setData("text/plain", text);
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    el.value = text; el.dispatchEvent(new Event("input", { bubbles: true }));
  }, big);
  metric("chat-ux", "paste 130 kB into composer", Date.now() - t0);
  expect(await panel.input.evaluate(e => e.getBoundingClientRect().height)).toBeLessThanOrEqual(150);
  await expect(panel.send).toBeEnabled();
  await panel.input.press("Enter");
  const marks = await panel.answer(30_000);
  expect(marks).toContain("row 2999");
  const overflow = await panel.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await expect(panel.input).toHaveValue("");
});

test("history: search, keyboard reachability, Escape, resume and delete", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.askTimed("quokka topic question");
  await panel.press(panel.page.locator("#new-chat"));
  await panel.ready();
  await panel.askTimed("narwhal topic question");
  await panel.press(panel.page.locator("#history-btn"));
  await expect(panel.page.locator("#history-search")).toBeFocused();
  await panel.page.locator("#history-search").fill("quokka");
  await expect(panel.page.locator("#history-list .history-item")).toHaveCount(1);
  // keyboard: can an item be opened without a mouse?
  const main = panel.page.locator("#history-list .history-item-main").first();
  const info = await main.evaluate(e => ({ tab: (e as HTMLElement).tabIndex, tag: e.tagName, role: e.getAttribute("role") }));
  test.info().annotations.push({ type: "ux-gap", description: `history item main element ${JSON.stringify(info)}` });
  await panel.page.locator("#history-search").press("Escape");
  const closedByEsc = await panel.page.locator("#history-view").isHidden();
  test.info().annotations.push({ type: "ux-gap", description: `Escape closes history: ${closedByEsc}` });
  if (closedByEsc) await panel.press(panel.page.locator("#history-btn"));
  await panel.page.locator("#history-search").fill("quokka"); // Escape in a type=search input clears it
  await expect(panel.page.locator("#history-list .history-item")).toHaveCount(1);
  await gap("history-row-not-keyboard-focusable", async () => { expect(info.tab, "history rows must be focusable (button/link)").toBeGreaterThanOrEqual(0); });
  await main.dispatchEvent("click");
  await expect(panel.user.first()).toContainText("quokka topic");
  // delete the open chat from history
  await panel.press(panel.page.locator("#history-btn"));
  panel.page.once("dialog", d => d.accept());
  await panel.page.locator("#history-search").fill("");
  await panel.press(panel.page.locator("#history-list .history-item", { hasText: "quokka" }).locator(".history-delete-btn"));
  await expect(panel.page.locator("#history-list .history-item")).toHaveCount(1);
  // aria: ambiguous repeated "Rename"/"Delete" names
  const label = await panel.page.locator(".history-delete-btn").first().evaluate(e => e.getAttribute("aria-label"));
  test.info().annotations.push({ type: "ux-gap", description: `history Delete aria-label (per-chat context?): ${label}` });
  await gap("history-delete-rename-names-not-per-chat", async () => { expect(label, "Delete/Rename buttons should name their chat").toBeTruthy(); });
});

test("close and reopen the panel mid-stream: no stuck state, helper alive, conversation is in history", async ({ ext }) => {
  const over = await ext.openTab("/site/alpha.html");
  const panel = await ext.openPanel({ over });
  await panel.ready();
  await panel.input.fill("count #slow");
  await panel.input.press("Enter");
  await expect(panel.assistant.last()).toContainText("tick2", { timeout: 5000 });
  const pid = ext.helperPid();
  await panel.page.close();
  await sleep(500);
  const again = await ext.openPanel({ over });
  await again.ready();
  expect(ext.helperPid()).toBe(pid);
  const visible = { users: await again.user.count(), assistants: await again.assistant.count() };
  test.info().annotations.push({ type: "ux-gap", description: `after reopen the transcript shows ${JSON.stringify(visible)} (Gemini restores the open conversation)` });
  const a = await again.askTimed("after reopen");
  expect(a.text).toContain("after reopen");
  const titles = await again.history();
  expect(titles.join("|")).toContain("count #slow"); // interrupted chat is kept
  expect(ext.agent("session/cancel").length + ext.agent("session/close").length).toBeGreaterThan(0); // the orphan turn is cleaned up
  expect(again.errors).toEqual([]);
  await gap("reopen-does-not-restore-conversation", async () => { expect(visible.users, "reopened panel should restore the current conversation").toBeGreaterThan(0); });
});

test.describe("narrow panel", () => {
  test("320px: no horizontal scroll, every control reachable and tappable, wide content scrolls inside itself", async ({ ext }) => {
    const panel = await ext.openPanel();
    await panel.page.setViewportSize({ width: 320, height: 640 });
    await panel.ready();
    await panel.askTimed("table\n\n| aaaaaaaaaaaaaaaa | bbbbbbbbbbbbbbbbbb | cccccccccccccccccc | dddddddddddddddd |\n|---|---|---|---|\n| 1 | 2 | 3 | 4 |\n\n```\n" + "z".repeat(200) + "\n```\n\nhttps://example.com/" + "p".repeat(200));
    const r = await panel.page.evaluate(() => {
      const de = document.documentElement;
      const out = { pageOverflow: de.scrollWidth - de.clientWidth, bodyOverflow: document.body.scrollWidth - document.body.clientWidth, msgOverflow: 0, off: [] as string[], small: [] as string[] };
      const m = document.getElementById("messages")!; out.msgOverflow = m.scrollWidth - m.clientWidth;
      for (const b of document.querySelectorAll<HTMLElement>("button, select, textarea, input:not([hidden]):not([type=file])")) {
        const bb = b.getBoundingClientRect(); if (!bb.width || getComputedStyle(b).visibility === "hidden") continue;
        const id = b.id || b.className || b.tagName;
        if (bb.left < -0.5 || bb.right > innerWidth + 0.5) out.off.push(`${id}:${Math.round(bb.left)}-${Math.round(bb.right)}`);
        if (bb.height < 24 || bb.width < 24) out.small.push(`${id}:${Math.round(bb.width)}x${Math.round(bb.height)}`);
      }
      return out;
    });
    console.log("[320px]", JSON.stringify(r));
    expect(r.pageOverflow).toBeLessThanOrEqual(0);
    expect(r.bodyOverflow).toBeLessThanOrEqual(0);
    expect(r.msgOverflow, "#messages scrolls horizontally").toBeLessThanOrEqual(0);
    expect(r.off).toEqual([]);
    for (const loc of [panel.send, panel.input, panel.attach, panel.page.locator("#new-chat"), panel.page.locator("#history-btn")]) {
      await loc.scrollIntoViewIfNeeded();
      const bb = await loc.boundingBox();
      expect(bb && bb.x >= 0 && bb.x + bb.width <= 320).toBe(true);
    }
    await gap("tap-targets-under-24px", async () => { expect(r.small).toEqual([]); });
    const header = await panel.page.locator("header").evaluate(e => ({ h: e.getBoundingClientRect().height, w: e.scrollWidth - e.clientWidth }));
    expect(header.w).toBeLessThanOrEqual(0);
    // composer reachable while a turn runs: Stop visible inside viewport
    await panel.input.fill("c #slow");
    await panel.input.press("Enter");
    await expect(panel.stop).toBeVisible();
    const sb = (await panel.stop.boundingBox())!;
    expect(sb.x + sb.width).toBeLessThanOrEqual(320);
    await panel.press(panel.stop);
  });
});

test("keyboard-only: tab order reaches every control, no focus trap, focus returns to input after send", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.page.bringToFront();
  await panel.page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const order: string[] = [];
  for (let i = 0; i < 40; i++) {
    await panel.page.keyboard.press("Tab");
    const d = await panel.page.evaluate(() => { const w = window as any; const a = document.activeElement as HTMLElement; const seen = (w.__seen ??= new WeakSet()); const again = seen.has(a); seen.add(a);
      return (again ? "WRAP:" : "") + (a === document.body ? "body" : (a.id || a.getAttribute("aria-label") || a.className || a.tagName) + (a.matches(":focus-visible") ? "" : "(no-ring)")); });
    if (d.startsWith("WRAP:")) break;
    order.push(d);
  }
  console.log("[tab order]", order.join(" > "));
  for (const must of ["history-btn", "new-chat", "messages", "input", "attach-btn", "select-area-btn"]) expect(order.join(">"), must).toContain(must);
  expect(order.some(o => o.includes("no-ring"))).toBe(false);
  expect(order.indexOf("input")).toBeGreaterThan(order.indexOf("new-chat")); // DOM order == visual order
  // Opening the history by keyboard moves focus in; closing returns it somewhere sensible
  await panel.page.locator("#history-btn").focus();
  await panel.page.keyboard.press("Enter");
  await expect(panel.page.locator("#history-search")).toBeFocused();
  await panel.page.locator("#history-close").focus();
  await panel.page.keyboard.press("Enter");
  const afterClose = await panel.page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName);
  test.info().annotations.push({ type: "ux-gap", description: `focus after closing history: ${afterClose} (expected history-btn)` });
  await gap("history-close-loses-focus", async () => { expect(afterClose, "focus is lost when history closes").not.toBe("BODY"); });
});

test("screen-reader names: every button/select/input has an accessible name; live regions are set", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.askTimed("hello #md");
  await panel.input.fill("x"); // makes mention/chip UI settle
  await panel.page.locator("#history-btn").dispatchEvent("click");
  const bad = await panel.page.evaluate(() => {
    const out: string[] = [];
    for (const e of document.querySelectorAll<HTMLElement>("button, select, input, textarea, [role=button]")) {
      if (e.closest("[hidden]") && !e.matches("#stop")) continue;
      const lab = e.getAttribute("aria-label") || e.getAttribute("aria-labelledby") || (e as HTMLInputElement).labels?.[0]?.textContent || e.textContent?.trim() || e.getAttribute("title") || e.getAttribute("placeholder");
      if (!lab) out.push(e.id || e.className || e.tagName);
    }
    return out;
  });
  expect(bad).toEqual([]);
  const tags = await panel.page.evaluate(() => ({
    log: document.getElementById("messages")!.getAttribute("role"), live: document.getElementById("messages")!.getAttribute("aria-live"),
    banner: document.getElementById("banner")!.getAttribute("role"), stopText: document.getElementById("stop")!.textContent,
    sendLabel: document.getElementById("send")!.getAttribute("aria-label"), copyLabel: document.querySelector(".code-copy")?.getAttribute("aria-label"),
    historyBtn: document.getElementById("history-btn")!.getAttribute("aria-expanded"),
    msgRoles: [...document.querySelectorAll(".msg")].some(m => m.getAttribute("aria-label") || m.getAttribute("role")),
    selects: [...document.querySelectorAll("#settings select")].map(s => s.getAttribute("aria-label")),
  }));
  console.log("[aria]", JSON.stringify(tags));
  expect(tags.log).toBe("log");
  expect(tags.banner).toBe("alert");
  test.info().annotations.push({ type: "ux-gap", description: `history-btn aria-expanded=${tags.historyBtn}; messages labelled by speaker=${tags.msgRoles}` });
  await gap("history-btn-no-aria-expanded", async () => { expect(tags.historyBtn).not.toBeNull(); });
  await gap("messages-not-labelled-by-speaker", async () => { expect(tags.msgRoles).toBe(true); });
});

for (const scheme of ["light", "dark", "vscode", "neon", "nord", "cyberpunk"]) {
  test(`${scheme} theme: text/control contrast >= 4.5:1 (3:1 for borders of inputs)`, async ({ ext }) => {
    const panel = await ext.openPanel();
    if (scheme === "light" || scheme === "dark") await panel.page.emulateMedia({ colorScheme: scheme });
    else {
      await ext.sw.evaluate((theme) => chrome.storage.sync.set({ theme }), scheme);
      await expect(panel.page.locator("html")).toHaveAttribute("data-theme", scheme);
    }
    await panel.ready();
    await panel.askTimed("x #md");
    await panel.page.evaluate(() => { document.getElementById("banner-text")!.textContent = "err"; document.getElementById("banner")!.hidden = false; });
    const rows = await panel.page.evaluate(() => {
      const parse = (c: string) => { const m = c.match(/[\d.]+/g)!.map(Number); return { r: m[0], g: m[1], b: m[2], a: m[3] ?? 1 }; };
      const lum = ({ r, g, b }: any) => { const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
      const bg = (el: Element) => { let layers: any[] = []; for (let e: Element | null = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c.a > 0) { layers.push(c); if (c.a >= 1) break; } } let base = { r: 255, g: 255, b: 255 } as any; for (const l of layers.reverse()) base = { r: l.r * l.a + base.r * (1 - l.a), g: l.g * l.a + base.g * (1 - l.a), b: l.b * l.a + base.b * (1 - l.a) }; return base; };
      const ratio = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      const sel: Record<string, string> = { body: "body", user: ".msg.user", assistant: ".msg.assistant .md", link: ".md a", inlineCode: ".md p code", codeBlock: ".md pre code", codeLang: ".code-lang", copy: ".code-copy", hint: ".hint", send: "#send", providerOn: "#providers button[aria-pressed=true]", providerOff: "#providers button[aria-pressed=false]", banner: "#banner-text", newChat: "#new-chat", placeholder: "#input", settingsSel: "#settings select", chip: "#chips li" };
      const out: Record<string, number> = {};
      for (const [k, s] of Object.entries(sel)) { const e = document.querySelector(s); if (!e) continue; const cs = getComputedStyle(e); const fg = parse(cs.color); out[k] = Math.round(ratio(lum(fg), lum(bg(e))) * 100) / 100; }
      return out;
    });
    console.log(`[contrast ${scheme}]`, JSON.stringify(rows));
    const low = Object.entries(rows).filter(([, v]) => v < 4.5);
    test.info().annotations.push({ type: "ux-gap", description: `${scheme} low contrast: ${JSON.stringify(low)}` });
    expect(low).toEqual([]);
  });
}

test("copy-code button copies exactly the code and gives feedback", async ({ ext }) => {
  const panel = await ext.openPanel();
  await ext.context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(ext.url("")).origin }).catch(() => {});
  await panel.ready();
  await panel.askTimed("x #md");
  await panel.page.bringToFront();
  const btn = panel.assistant.last().locator("button.code-copy");
  await btn.click();
  await expect(btn).toHaveText("Copied");
  const clip = await Promise.race([panel.page.evaluate(() => navigator.clipboard.readText()).catch(e => "ERR " + e), sleep(3000).then(() => "TIMEOUT (headless clipboard)")]);
  console.log("[clipboard]", clip);
  if (!/^(ERR|TIMEOUT)/.test(clip)) expect(clip).toBe("const answer = 42;");
  await expect(btn).toHaveText("Copy", { timeout: 3000 });
  await expect(btn).toHaveAttribute("aria-label", "Copy code");
  // no whole-message copy (Gemini has Copy on every answer)
  const whole = await panel.assistant.last().locator("button", { hasText: /^copy$/i }).count();
  test.info().annotations.push({ type: "ux-gap", description: `buttons labelled Copy in one answer: ${whole} (only code blocks => no copy-whole-answer)` });
});

test("error banner: dismissible, announced, cleared by New chat, and the chat recovers", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.askTimed("warm");
  await panel.input.fill("boom #die");
  await panel.input.press("Enter");
  await expect(panel.banner).toBeVisible({ timeout: 10_000 });
  await expect(panel.banner).toHaveAttribute("role", "alert");
  await expect(panel.send).toBeVisible();
  await panel.press(panel.page.locator("#banner-close"));
  await expect(panel.banner).toBeHidden();
  await panel.ready();
  await panel.input.fill("again #die"); // twice in 30 s: not started again, the error stays until New chat
  await panel.input.press("Enter");
  await expect(panel.banner).toBeVisible();
  await panel.press(panel.page.locator("#new-chat"));
  await panel.ready();
  await gap("stale-error-banner-survives-new-chat", async () => { await expect(panel.banner).toBeHidden({ timeout: 1500 }); });
  await panel.press(panel.page.locator("#banner-close"));
  expect((await panel.askTimed("recovered")).text).toContain("recovered");
  await expect(panel.banner).toBeHidden();
  // the failed message is not lost for the user in the composer or transcript
  await expect(panel.user.first()).toBeVisible();
});

test("new chat while streaming cancels the turn; late chunks do not appear in the new chat; model select persists", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.input.fill("count #slow");
  await panel.input.press("Enter");
  await expect(panel.assistant.last()).toContainText("tick1", { timeout: 5000 });
  await panel.press(panel.page.locator("#new-chat"));
  await panel.ready();
  await sleep(600);
  await expect(panel.assistant).toHaveCount(0);
  await expect(panel.send).toBeVisible();
  const model = panel.page.locator("#settings select").first();
  await expect(model).toBeVisible();
  await model.selectOption({ label: "claude large" });
  expect((await panel.askTimed("which model")).text).toContain("claude-large");
  await panel.press(panel.page.locator("#new-chat"));
  await panel.ready();
  await expect(panel.page.locator("#settings select").first()).toHaveValue("claude-large"); // chosen model survives New chat
});

test("zoom: trackpad pinch (ctrl + wheel) and Ctrl +/-/0 scale the conversation only, and the level is remembered", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  const zoom = () => panel.page.evaluate(() => Number(document.getElementById("messages")!.style.zoom || 1));
  const chrome = () => panel.page.evaluate(() => ["header", "#composer"].map(s => document.querySelector(s)!.getBoundingClientRect().height));
  const before = await chrome();
  await panel.page.mouse.move(100, 200);
  await panel.page.keyboard.down("Control");
  await panel.page.mouse.wheel(0, -50); // pinch out
  await panel.page.keyboard.up("Control");
  await expect.poll(zoom).toBeGreaterThan(1.2);
  expect(await chrome()).toEqual(before); // header and composer keep their size
  expect(await panel.page.evaluate(() => document.documentElement.style.zoom)).toBe("");
  await panel.page.evaluate(() => window.scrollTo(0, 0));
  await panel.page.waitForTimeout(500); // saved once the pinch settles
  await panel.page.reload(); await panel.ready();
  expect(await zoom()).toBeGreaterThan(1.2);
  await panel.page.keyboard.press("Control+0");
  expect(await zoom()).toBe(1);
  await panel.page.keyboard.press("Control+-");
  expect(await zoom()).toBeCloseTo(0.91, 2);
  expect(panel.errors).toEqual([]);
});

test("save chat as .md: the whole conversation downloads as Markdown, named after the chat", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  const save = panel.page.locator("#save-chat");
  await expect(save).toBeDisabled(); // nothing to save yet
  await panel.askTimed("x #md");
  await expect(save).toBeEnabled();
  await panel.press(panel.user.first().locator("button", { hasText: "Reply" }));
  await panel.askTimed("say more");
  const [download] = await Promise.all([panel.page.waitForEvent("download"), panel.press(save)]);
  expect(download.suggestedFilename()).toMatch(/^x #md\.md$/);
  const md = (await (await import("node:fs/promises")).readFile(await download.path())).toString();
  expect(md).toMatch(/^# x #md\n/);
  expect(md).toContain("## You\n\nx #md");
  expect(md).toContain("> x #md\n\nsay more"); // a quoted message goes with the question about it
  expect(md).toContain("# Heading One"); // the answer's own Markdown, as written
  expect(panel.errors).toEqual([]);
});

test("opening a form keeps the end of the answer in view, unless the user has scrolled up", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.page.setViewportSize({ width: 400, height: 500 });
  await panel.askTimed("#md");
  await panel.askTimed("#md");
  const gap = () => panel.messages.evaluate(e => e.scrollHeight - e.scrollTop - e.clientHeight);
  await panel.page.bringToFront(); // a hidden tab gets no resize events
  await expect.poll(gap).toBeLessThan(5);
  const height = await panel.messages.evaluate(e => e.clientHeight);
  await panel.press(panel.page.locator("#watch-btn"));
  await expect.poll(() => panel.messages.evaluate(e => e.clientHeight)).toBeLessThan(height);
  await expect.poll(gap).toBeLessThan(5);
  await panel.press(panel.page.locator("#watch-cancel"));
  await panel.messages.evaluate(e => { e.scrollTop = 0; });
  await expect(panel.page.locator("#jump-latest")).toBeVisible();
  await panel.press(panel.page.locator("#watch-btn"));
  await sleep(300);
  expect(await panel.messages.evaluate(e => e.scrollTop)).toBe(0);
});
