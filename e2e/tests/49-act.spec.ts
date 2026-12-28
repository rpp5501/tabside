// Acting in tabs (after Freefall): modes from look-only to act, a safety gate, Esc twice, and "your input wins".
import { test, expect, type Ext, type Panel } from "../fixtures";

const setup = (agentMode: string, lists: object = {}) => ({ setup: { flags: {}, config: {}, sync: { agentMode, ...lists }, noHost: false, args: [] } });
const lastResult = (ext: Ext, tool: string) => {
  const call = ext.nm("tool_call", "out").filter(r => r.msg.tool === tool).at(-1)!;
  return ext.nm("tool_result", "in").find(r => r.msg.callId === call.msg.callId)!.msg;
};
const counts = (page: import("@playwright/test").Page) => page.evaluate(() =>
  ["clicks", "inputs", "sent"].map(id => document.getElementById(id)!.textContent).concat((document.getElementById("subject") as HTMLInputElement).value, (document.getElementById("pw") as HTMLInputElement).value));

async function setUp(ext: Ext) {
  const page = await ext.openTab("/site/act.html");
  const panel = await ext.openPanel({ over: page });
  await panel.ready();
  await panel.askTimed("look #mcp:get_accessibility_tree:{}");
  const tree = lastResult(ext, "get_accessibility_tree").result as { ref: string; name: string; role: string }[];
  const ref = (name: string) => tree.find(e => e.name === name)!.ref;
  return { page, panel, ref };
}
/** Asks for an action the way a real agent does (permission first), answers the card, returns the reply. */
async function act(panel: Panel, tool: string, args: object, decision: "Allow" | "Deny") {
  await panel.ask(`#act:${tool}:${JSON.stringify(args)}`);
  const button = panel.page.locator(".perm button:not([disabled])", { hasText: decision });
  await expect(button).toHaveCount(1);
  await panel.press(button);
  return panel.answer();
}

test.describe("guide mode (the default)", () => {
  test("action tools are not offered and are refused when called", async ({ ext }) => {
    const { panel, ref } = await setUp(ext);
    expect(ext.agent("mcp/tools").at(-1)!.tools).toContain("highlight_elements");
    for (const t of ["navigate", "click", "type", "scroll"]) expect(ext.agent("mcp/tools").at(-1)!.tools).not.toContain(t);
    expect((await panel.askTimed(`#mcp:click:{"ref":"${ref("Send")}"}`)).text).toMatch(/mcp-error: The tool "click" is not available/);
    expect(ext.nm("tool_call", "out").filter(r => r.msg.tool === "click")).toHaveLength(0);
    await expect(panel.page.locator("#agent-mode")).toHaveText("Guide");
  });
});

test.describe("look-only mode", () => {
  test.use(setup("read"));
  test("read tools only, without highlight_elements", async ({ ext }) => {
    const { panel } = await setUp(ext);
    const tools = ext.agent("mcp/tools").at(-1)!.tools as string[];
    expect(tools).toContain("get_accessibility_tree");
    for (const t of ["highlight_elements", "click", "type", "scroll", "navigate"]) expect(tools).not.toContain(t);
    expect((await panel.askTimed(`#mcp:highlight_elements:{"refs":[]}`)).text).toContain("not available");
    await expect(panel.page.locator("#agent-mode")).toHaveText("Look only");
  });
});

test.describe("dry-run mode", () => {
  test.use(setup("dryrun"));
  test("marks the target, says what it would do, changes nothing and asks nothing", async ({ ext }) => {
    const { page, panel, ref } = await setUp(ext);
    expect(ext.agent("mcp/tools").at(-1)!.tools).toEqual(expect.arrayContaining(["click", "type", "scroll", "navigate"]));
    const before = await counts(page);
    expect((await panel.askTimed(`#mcp:click:{"ref":"${ref("Send")}"}`)).text).toContain('mcp-result: Dry run: not performed (would click "Send")');
    await expect(page.locator("html > div[popover]")).toHaveCount(1); // the guide overlay, labelled "Would click: Send"
    expect((await panel.askTimed(`#mcp:type:{"ref":"${ref("Subject")}","text":"Hello"}`)).text).toContain('Dry run: not performed (would type "Hello" into "Subject")');
    // The agent asks permission like a real one: dry run answers without a card.
    expect((await panel.askTimed(`#act:click:{"ref":"${ref("Next")}"}`)).text).toContain("Dry run: not performed");
    expect(ext.nm("permission_request")).toHaveLength(0);
    expect(await counts(page)).toEqual(before);
    // Refusals apply to a dry run too.
    expect((await panel.askTimed(`#mcp:type:{"ref":"${ref("Password")}","text":"hunter2"}`)).text).toContain("mcp-error: That is a password, card or code field");
    await expect(panel.page.locator("#agent-mode")).toHaveText("Dry run");
  });

  test("a changed page is refused by role and name, not clicked", async ({ ext }) => {
    const { page, panel, ref } = await setUp(ext);
    await page.evaluate(() => { document.getElementById("next")!.textContent = "Delete everything"; });
    expect((await panel.askTimed(`#mcp:click:{"ref":"${ref("Next")}"}`)).text).toMatch(/mcp-error: Element \d+ changed: it was "Next", now it is "Delete everything"/);
    await page.evaluate(() => { document.getElementById("next")!.remove(); });
    expect((await panel.askTimed(`#mcp:click:{"ref":"${ref("Next")}"}`)).text).toMatch(/no longer on the page/);
    await page.evaluate(() => { document.getElementById("send")!.style.display = "none"; });
    expect((await panel.askTimed(`#mcp:click:{"ref":"${ref("Send")}"}`)).text).toContain("not visible");
    await page.evaluate(() => { const b = document.getElementById("send") as HTMLButtonElement; b.style.display = ""; b.disabled = true; });
    expect((await panel.askTimed(`#mcp:click:{"ref":"${ref("Send")}"}`)).text).toContain("disabled");
    // A framework that redraws the form puts a new <label> there: the name is read from the page as it is now.
    await page.evaluate(() => { const l = document.querySelector('label[for="subject"]')!, n = l.cloneNode() as HTMLElement; n.textContent = "Recipient"; l.replaceWith(n); });
    expect((await panel.askTimed(`#mcp:type:{"ref":"${ref("Subject")}","text":"x"}`)).text).toContain('into "Recipient"');
    expect((await counts(page))[0]).toBe("0");
  });

  test("Esc twice in a tab the AI drives stops the turn and clears the marks", async ({ ext }) => {
    const { page, panel, ref } = await setUp(ext);
    await panel.askTimed(`#mcp:click:{"ref":"${ref("Send")}"}`);
    const overlay = page.locator("html > div[popover]");
    await expect(overlay).toHaveCount(1);
    await panel.ask("#slow");
    await expect(panel.stop).toBeVisible();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(panel.stop).toBeHidden(); // the turn was cancelled, as by the Stop button
    expect(ext.nm("cancel", "in")).toHaveLength(1);
    await expect(overlay).toHaveCount(0);
  });
});

test.describe("act mode", () => {
  test.use(setup("act"));

  test("scroll bottom loads an endless list to its end, and stars drawn by CSS are in the page text", async ({ ext }) => {
    const { page, panel } = await setUp(ext);
    await page.evaluate(() => {
      let batches = 0, busy = false;
      const add = (text: string) => { const p = document.createElement("p"); p.textContent = text; p.style.height = "900px"; document.body.append(p); };
      add("batch 0");
      document.body.insertAdjacentHTML("beforeend", '<p class="star-rating Three"><i class="icon-star"></i></p><span title="4.5 out of 5 stars" class="s"></span><p class="start one"></p><p class="rating">Rated 2 by all</p>');
      addEventListener("scroll", () => {
        if (busy || batches === 4 || scrollY + innerHeight < document.documentElement.scrollHeight - 5) return;
        busy = true;
        setTimeout(() => { busy = false; add(`batch ${++batches}`); }, 300);
      });
    });
    await panel.askTimed('#act:scroll:{"direction":"bottom"}');
    expect(lastResult(ext, "scroll").result).toMatchObject({ loads: 4, atBottom: true });
    await expect(page.getByText("batch 4")).toBeAttached();
    await panel.askTimed("again #mcp:get_page_text:{}");
    const { text } = lastResult(ext, "get_page_text").result as { text: string };
    expect(text).toContain("[star-rating Three]");
    expect(text).toContain("[4.5 out of 5 stars]");
    expect(text).toContain("Rated 2 by all");
    expect(text).not.toMatch(/\[start|\[rating/);
  });

  test("every step asks; Allow types and clicks for real; Send warns that it can't be undone", async ({ ext }) => {
    const { page, panel, ref } = await setUp(ext);
    await expect(panel.page.locator("#agent-mode")).toHaveText("Act");
    expect(ext.agent("mcp/tools").at(-1)!.tools).toEqual(expect.arrayContaining(["click", "type", "scroll", "navigate"]));

    // Typing: a low-risk card, then the value is set and the page's input listener ran.
    expect(await act(panel, "type", { ref: ref("Subject"), text: "Hello" }, "Allow")).toContain("mcp-result:");
    const card = panel.page.locator(".perm", { hasText: 'Type "Hello" into "Subject"' });
    await expect(card).toHaveCount(1);
    await expect(card.locator(".warn")).toHaveCount(0);
    expect(await counts(page)).toEqual(["0", "1", "0", "Hello", ""]);

    expect(await act(panel, "click", { ref: ref("Next") }, "Allow")).toContain("mcp-result:");
    expect((await counts(page))[0]).toBe("1");

    // Send: the card says what and where, and warns. Deny leaves the page alone.
    expect(await act(panel, "click", { ref: ref("Send") }, "Deny")).toContain("perm-outcome: cancelled");
    const send = panel.page.locator(".perm", { hasText: 'Click "Send" on 127.0.0.1' }).last();
    await expect(send.locator(".warn")).toHaveText("Can't be undone");
    expect((await counts(page))[2]).toBe("0");
    expect(await act(panel, "click", { ref: ref("Send") }, "Allow")).toContain("mcp-result:");
    expect((await counts(page))[2]).toBe("1");
    // No "always": the next Send asks again.
    const asked = ext.nm("permission_request").length;
    await act(panel, "click", { ref: ref("Send") }, "Deny");
    expect(ext.nm("permission_request").length).toBe(asked + 1);
    expect(panel.errors).toEqual([]);
  });

  test("refs live only in the extension: a ref the page copies onto a decoy reaches neither a highlight nor a click", async ({ ext }) => {
    const { page, panel, ref } = await setUp(ext);
    await page.emulateMedia({ reducedMotion: "reduce" });
    expect(await page.evaluate(() => document.querySelectorAll("[data-aisp-ref]").length)).toBe(0); // the page can't see the refs
    // A visible decoy with the same role and name, earlier in the page, wearing the ref as the old data-aisp-ref attribute.
    const send = ref("Send");
    await page.evaluate(r => {
      const decoy = Object.assign(document.createElement("button"), { type: "button", id: "decoy", textContent: "Send" });
      decoy.setAttribute("data-aisp-ref", r);
      decoy.addEventListener("click", () => { (window as any).decoyClicks = ((window as any).decoyClicks ?? 0) + 1; });
      document.body.prepend(decoy);
    }, send);
    await panel.askTimed(`#mcp:highlight_elements:{"refs":["${send}"]}`);
    expect(await amberLeftOf(page, "#send")).toBe(true);
    expect(await amberLeftOf(page, "#decoy")).toBe(false);
    expect(await act(panel, "click", { ref: send }, "Allow")).toContain("mcp-result:");
    expect((await counts(page))[2]).toBe("1");
    expect(await page.evaluate(() => (window as any).decoyClicks ?? 0)).toBe(0);
  });

  test("an AI that acts without asking (Claude's auto mode) gets the Allow card from the helper", async ({ ext }) => {
    const { page, panel, ref } = await setUp(ext);
    const unasked = async (name: string, decision: string) => {
      await panel.ask(`#mcp:click:{"ref":"${ref(name)}"}`);
      const button = panel.page.locator(".perm button:not([disabled])", { hasText: decision });
      await expect(button).toHaveCount(1);
      expect((await counts(page))[0]).toBe("0"); // nothing happens before the answer
      await panel.press(button);
      return panel.answer();
    };
    expect(await unasked("Next", "Deny")).toContain("The user has not approved this action");
    expect((await counts(page))[0]).toBe("0");
    expect(await unasked("Next", "Allow")).toContain("mcp-result:");
    expect((await counts(page))[0]).toBe("1");
    // Something the panel refuses whatever the user says gets no card.
    const asked = ext.nm("permission_request").length;
    expect((await panel.askTimed(`#mcp:type:{"ref":"${ref("Password")}","text":"hunter2"}`)).text).toContain("never types into those");
    expect(ext.nm("permission_request").length).toBe(asked);
  });

  test("a click whose result shows after three seconds returns once it is on the page", async ({ ext }) => {
    const page = await ext.openTab("/site/hotels.html");
    const panel = await ext.openPanel({ over: page });
    await panel.ready();
    await panel.askTimed("look #mcp:get_accessibility_tree:{}");
    const tree = lastResult(ext, "get_accessibility_tree").result as { ref: string; name: string }[];
    await act(panel, "click", { ref: tree.find(e => e.name === "Book Harbour Rooms")!.ref }, "Allow");
    expect(await page.locator("#book-count").textContent()).toBe("1");
    await expect(panel.page.locator(".perm .warn")).toHaveText("Can't be undone");
  });

  test("password fields are refused, and no card is shown", async ({ ext }) => {
    const { page, panel, ref } = await setUp(ext);
    expect(await act2(panel, "type", { ref: ref("Password"), text: "hunter2" })).toContain("perm-outcome: deny");
    expect((await counts(page))[4]).toBe("");
    await expect(panel.page.locator(".perm")).toHaveCount(0);
  });

  test("navigate opens a background tab that the AI can then read", async ({ ext }) => {
    const { panel } = await setUp(ext);
    const url = `${ext.site.url}/site/alpha.html`;
    const tabs = () => ext.context.pages().length;
    const before = tabs();
    const reply = await act(panel, "navigate", { url }, "Allow");
    expect(reply).toContain("mcp-result:");
    await expect(panel.page.locator(".perm", { hasText: `Open ${url} in a new background tab` })).toHaveCount(1);
    expect(tabs()).toBe(before + 1);
    const tabId = Number(/"tabId":(\d+)/.exec(reply)![1]);
    expect((await panel.askTimed(`#mcp:get_page_text:{"tabId":${tabId}}`)).text).toContain("E2E-MARKER-ALPHA"); // attached to the chat by opening it
    expect(await act2(panel, "navigate", { url: "javascript:alert(1)" })).toContain("perm-outcome: deny"); // http(s) only
  });

  test("a task goes on in its own tab after the user switches to another one", async ({ ext }) => {
    const { page, panel, ref } = await setUp(ext);
    await panel.ask(`#run:${JSON.stringify([["type", { ref: ref("Subject"), text: "Hello" }], ["click", { ref: ref("Next") }], ["click", { ref: ref("Send") }]])}|All three steps are done`);
    const allow = panel.page.locator(".perm button:not([disabled])", { hasText: "Allow" });
    await expect(allow).toHaveCount(1);
    const other = await ext.openTab("/site/alpha.html");
    await other.bringToFront();
    const id = await ext.tabId("act.html");
    expect(await panel.page.evaluate(async id => (await chrome.tabs.get(id)).active, id)).toBe(false);
    for (let i = 0; i < 3; i++) await panel.press(allow);
    expect(await panel.answer()).toContain("All three steps are done");
    expect(await counts(page)).toEqual(["1", "1", "1", "Hello", ""]);
    await expect(panel.user).toHaveCount(2); // the chat stayed, though the tab changed
    expect(panel.errors).toEqual([]);
  });

  test("a stale ref is refused without a card", async ({ ext }) => {
    const { page, panel, ref } = await setUp(ext);
    await page.evaluate(() => { document.getElementById("next")!.textContent = "Delete everything"; });
    expect(await act2(panel, "click", { ref: ref("Next") })).toContain("perm-outcome: deny");
    await expect(panel.page.locator(".perm")).toHaveCount(0);
    expect((await counts(page))[0]).toBe("0");
  });

  test("a real click by the user pauses acting until their next message", async ({ ext }) => {
    const { page, panel, ref } = await setUp(ext);
    expect(await act(panel, "click", { ref: ref("Next") }, "Allow")).toContain("mcp-result:");
    expect((await counts(page))[0]).toBe("1");
    // The user clicks in the page while the next card is open: pressing Allow no longer does anything.
    await panel.ask(`#act:click:${JSON.stringify({ ref: ref("Next") })}`);
    const allow = panel.page.locator(".perm button:not([disabled])", { hasText: "Allow" });
    await expect(allow).toHaveCount(1);
    await page.click("#subject"); // trusted: Playwright drives real input
    await panel.press(allow);
    expect(await panel.answer()).toContain("The user took over this tab; ask them before continuing.");
    expect((await counts(page))[0]).toBe("1");
    // Their next message ends the pause.
    expect(await act(panel, "click", { ref: ref("Next") }, "Allow")).toContain("mcp-result:");
    expect((await counts(page))[0]).toBe("2");
  });
});

test.describe("site lists", () => {
  test.describe("a Never list", () => {
    test.use(setup("dryrun", { siteDeny: "# my bank\n127.0.0.1" }));
    test("refuses on that site, in a dry run too", async ({ ext }) => {
      const { page, panel, ref } = await setUp(ext);
      expect((await panel.askTimed(`#mcp:click:{"ref":"${ref("Send")}"}`)).text).toContain("mcp-error: The user doesn't allow the AI to act on 127.0.0.1");
      await expect(page.locator("html > div[popover]")).toHaveCount(0);
    });
  });
  test.describe("an Only list", () => {
    test.use(setup("act", { siteAllow: "example.org" }));
    test("refuses other sites without a card and does nothing", async ({ ext }) => {
      const { page, panel, ref } = await setUp(ext);
      expect(await act2(panel, "click", { ref: ref("Next") })).toContain("perm-outcome: deny");
      await expect(panel.page.locator(".perm")).toHaveCount(0);
      expect(await act2(panel, "navigate", { url: "https://example.com/" })).toContain("perm-outcome: deny"); // the destination counts too
      expect((await counts(page))[0]).toBe("0");
    });
  });
});

test.describe("what you are approving", () => {
  test.use(setup("act"));
  const overlay = (page: import("@playwright/test").Page) => page.locator("html > div[popover]");

  test("the Allow card marks the target; Deny clears it; Allow flashes it then clears it", async ({ ext }) => {
    const { page, panel, ref } = await setUp(ext);
    const chip = panel.page.locator("#act-state");
    await expect(chip).toBeHidden();
    await panel.ask(`#act:click:${JSON.stringify({ ref: ref("Next") })}`);
    await expect(overlay(page)).toHaveCount(1); // labelled "Waiting for your Allow" (the label is in a closed shadow root)
    await expect(chip).toHaveText("Waiting for your Allow");
    await panel.press(panel.page.locator(".perm button:not([disabled])", { hasText: "Deny" }));
    await panel.answer();
    await expect(overlay(page)).toHaveCount(0);
    await expect(chip).toBeHidden();

    await act(panel, "click", { ref: ref("Next") }, "Allow");
    expect((await counts(page))[0]).toBe("1");
    const calls = ext.nm("tool_call", "out").filter(r => r.msg.tool === "click");
    const took = ext.nm("tool_result", "in").find(r => r.msg.callId === calls.at(-1)!.msg.callId)!.t - calls.at(-1)!.t;
    console.log(`[act] click answered after ${took} ms`);
    expect(took).toBeLessThan(1300); // the answer does not wait for the flash
    await expect(overlay(page)).toHaveCount(0); // flashed for about a second, then gone
  });

  test("a refused password field is pointed at", async ({ ext }) => {
    const { page, panel, ref } = await setUp(ext);
    expect(await act2(panel, "type", { ref: ref("Password"), text: "hunter2" })).toContain("perm-outcome: deny");
    await expect(overlay(page)).toHaveCount(1); // boxed, labelled "Fill this in yourself" (the label is in a closed shadow root)
  });

  test("the chip says when you took over and when Esc twice stopped it, until your next message", async ({ ext }) => {
    const { page, panel, ref } = await setUp(ext);
    const chip = panel.page.locator("#act-state");
    await act(panel, "click", { ref: ref("Next") }, "Allow");
    await page.click("#subject"); // trusted input
    await expect(chip).toHaveText("Paused: you took over");
    await panel.ask("look #mcp:get_accessibility_tree:{}");
    await expect(chip).toBeHidden();
    await panel.ask("#slow");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(chip).toHaveText("Stopped");
  });
});

/** Like act(), for a request that is refused before any card (the agent just sees the denial). */
async function act2(panel: Panel, tool: string, args: object) {
  const asked = await panel.user.count();
  await panel.ask(`#act:${tool}:${JSON.stringify(args)}`);
  await expect(panel.user).toHaveCount(asked + 1); // until then the last answer still shows
  return panel.answer();
}

/** Whether the guide's amber border is drawn just left of an element. */
async function amberLeftOf(page: import("@playwright/test").Page, selector: string) {
  const box = (await page.locator(selector).boundingBox())!;
  const png = await page.screenshot({ clip: { x: box.x - 3, y: box.y + box.height / 2, width: 1, height: 1 } });
  const [r, g, b] = await page.evaluate(async b64 => {
    const bmp = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), c => c.charCodeAt(0))], { type: "image/png" }));
    const g = new OffscreenCanvas(bmp.width, bmp.height).getContext("2d")!;
    g.drawImage(bmp, 0, 0);
    return [...g.getImageData(0, 0, 1, 1).data].slice(0, 3);
  }, png.toString("base64"));
  return r > 200 && g > 120 && g < 190 && b < 80;
}
