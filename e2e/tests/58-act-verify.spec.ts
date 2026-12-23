// Verified browser actions and scoped accessibility lookups: filtering past the 500 cap, obstruction refusal,
// effect evidence, inert clicks, secret-free type verification, and dry-run obstruction reporting.
import { test, expect, type Ext, type Panel, savedChats } from "../fixtures";

type TreeEntry = { ref?: string; role: string; name: string };
const setup = (agentMode: string) => ({ setup: { flags: {}, config: {}, sync: { agentMode }, noHost: false, args: [] } });
const lastResult = (ext: Ext, tool: string) => {
  const call = ext.nm("tool_call", "out").filter(r => r.msg.tool === tool).at(-1)!;
  return ext.nm("tool_result", "in").find(r => r.msg.callId === call.msg.callId)!.msg;
};

async function setUp(ext: Ext) {
  const page = await ext.openTab("/site/act-verify.html");
  const panel = await ext.openPanel({ over: page });
  await panel.ready();
  await panel.askTimed("look #mcp:get_accessibility_tree:{}");
  const tree = lastResult(ext, "get_accessibility_tree").result as TreeEntry[];
  const ref = (name: string) => tree.find(e => e.name === name && e.ref !== undefined)!.ref!;
  return { page, panel, tree, ref };
}

async function act(panel: Panel, tool: string, args: object, decision: "Allow" | "Deny") {
  await panel.ask(`#act:${tool}:${JSON.stringify(args)}`);
  const button = panel.page.locator(".perm button:not([disabled])", { hasText: decision });
  await expect(button).toHaveCount(1);
  await panel.press(button);
  return panel.answer();
}

async function actRefused(panel: Panel, tool: string, args: object) {
  await panel.ask(`#act:${tool}:${JSON.stringify(args)}`);
  return panel.answer();
}

test.describe("verified actions and scoped lookups (act mode)", () => {
  test.use(setup("act"));

  test("filtered accessibility lookup reaches controls past 500 and exposes duplicates", async ({ ext }) => {
    const { panel, tree } = await setUp(ext);
    // Unfiltered tree is capped at 500 elements plus a trailing note entry (no ref).
    expect(tree).toHaveLength(501);
    const note = tree.at(-1)!;
    expect(note.role).toBe("note");
    expect(note.ref).toBeUndefined();
    expect(note.name).toMatch(/^Showing the first 500 matching elements; there are more\. Call again with role and\/or name to narrow it\.$/);
    expect(tree.filter(e => e.name === "Apply coupon")).toHaveLength(0);
    // What a closed menu hides is not listed, and a container is not named with all the text inside it.
    expect(tree.map(e => e.name)).toContain("Open link");
    expect(tree.map(e => e.name)).not.toContain("Closed menu link");
    expect(tree.find(e => e.role === "region")!.name).toBe("");

    // Case-insensitive role + name filtering runs before the 500 cap and returns both duplicates without a note.
    await panel.askTimed(`#mcp:get_accessibility_tree:${JSON.stringify({ role: "BUTTON", name: "apply coupon" })}`);
    const filtered = lastResult(ext, "get_accessibility_tree").result as TreeEntry[];
    expect(filtered).toHaveLength(2);
    expect(filtered.every(e => e.role === "button" && e.name === "Apply coupon" && typeof e.ref === "string")).toBe(true);
    expect(new Set(filtered.map(e => e.ref)).size).toBe(2);
    expect(filtered.some(e => e.role === "note")).toBe(false);

    // Name-only filtering returns both duplicates as well.
    await panel.askTimed(`#mcp:get_accessibility_tree:${JSON.stringify({ name: "Apply coupon" })}`);
    const byName = lastResult(ext, "get_accessibility_tree").result as TreeEntry[];
    expect(byName).toHaveLength(2);
    expect(byName.map(e => e.ref)).toEqual(filtered.map(e => e.ref));
    expect(panel.errors).toEqual([]);
  });

  test("covered button is refused without changing the page; after closing overlay, click/type/nav report verified effects", async ({ ext }) => {
    const { page, panel, ref } = await setUp(ext);

    // Covered by fixed Cookie consent dialog -> refused without an Allow card, counter unchanged.
    expect(await actRefused(panel, "click", { ref: ref("Covered action") })).toContain("perm-outcome: deny");
    await expect(panel.page.locator(".perm")).toHaveCount(0);
    const refusal = (lastResult(ext, "describe_action").result as { refusal?: string }).refusal ?? "";
    expect(refusal).toMatch(/covered by/i);
    expect(refusal).toContain("Cookie consent");
    expect(await page.locator("#covered-clicks").textContent()).toBe("0");

    // Dismiss the cookie overlay via its own Close button (inside the dialog, so not blocked by it).
    expect(await act(panel, "click", { ref: ref("Close") }, "Allow")).toContain("mcp-result:");
    const closeRes = lastResult(ext, "click").result as { effect: { verified: boolean; changes: string[] } };
    expect(closeRes.effect.verified).toBe(true);
    expect(closeRes.effect.changes).toContain("target disappeared");

    // Menu button toggles aria-expanded -> verified effect reports expansion.
    expect(await act(panel, "click", { ref: ref("Menu") }, "Allow")).toContain("mcp-result:");
    const menuRes = lastResult(ext, "click").result as { done: string; effect: { verified: boolean; changes: string[]; urlChanged: boolean } };
    expect(menuRes.effect.verified).toBe(true);
    expect(menuRes.effect.urlChanged).toBe(false);
    expect(menuRes.effect.changes.some(c => /expanded/i.test(c))).toBe(true);
    expect(await page.locator("#menu-btn").getAttribute("aria-expanded")).toBe("true");

    // Inert button does nothing -> unverified effect and "no visible change yet".
    expect(await act(panel, "click", { ref: ref("Inert button") }, "Allow")).toContain("mcp-result:");
    const inertRes = lastResult(ext, "click").result as { done: string; effect: { verified: boolean; changes: string[]; urlChanged: boolean } };
    expect(inertRes.effect.verified).toBe(false);
    expect(inertRes.effect.changes).toEqual([]);
    expect(inertRes.done).toMatch(/no visible change yet/i);

    // Typing verifies valueMatches without echoing the typed value anywhere in the tool result.
    const sentinel = "sentinel-do-not-echo-9472";
    const typeReply = await act(panel, "type", { ref: ref("Note"), text: sentinel }, "Allow");
    expect(typeReply).toContain("mcp-result:");
    // The Allow card shows the text being approved; only the tool result must not echo it.
    expect(typeReply.slice(typeReply.indexOf("mcp-result:"))).not.toContain(sentinel);
    const typeRes = lastResult(ext, "type").result as { done: string; effect: { verified: boolean; valueMatches: boolean } };
    expect(typeRes.effect.verified).toBe(true);
    expect(typeRes.effect.valueMatches).toBe(true);
    expect(JSON.stringify(typeRes)).not.toContain(sentinel);
    expect(await page.locator("#note").inputValue()).toBe(sentinel);

    // The empty required Email blocks both submissions: the text and the moved focus must not pass for a sent form.
    await act(panel, "type", { ref: ref("Coupon code"), text: "SAVE10", submit: true }, "Allow");
    expect(await page.locator("#coupon").inputValue()).toBe("SAVE10");
    const blocked = lastResult(ext, "type").result as { done: string; effect: { verified: boolean; submitted: boolean } };
    expect(blocked.effect).toMatchObject({ verified: false, submitted: false });
    expect(blocked.done).toMatch(/no submission was seen/);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await act(panel, "click", { ref: ref("Place order") }, "Allow");
    expect(await page.evaluate(() => document.activeElement?.id), "the browser focused the invalid field").toBe("email");
    expect((lastResult(ext, "click").result as { effect: { verified: boolean } }).effect.verified).toBe(false);
    expect(page.url()).toContain("act-verify.html");

    // Navigating link never returns a retry-inviting error and never leaks the query string in effect.
    const navReply = await act(panel, "click", { ref: ref("Go to alpha") }, "Allow");
    expect(navReply).toContain("mcp-result:");
    expect(navReply).not.toContain("secret-query");
    const navRes = lastResult(ext, "click").result as { effect: { verified: boolean; navigating?: boolean; urlChanged?: boolean; newPath?: string } };
    expect(navRes.effect.navigating === true || (navRes.effect.urlChanged === true && navRes.effect.newPath === "/site/alpha.html")).toBe(true);
    expect(JSON.stringify(navRes.effect)).not.toContain("secret-query");
    // Until the page has loaded and been read, the saved task must not call these actions done.
    const steps = (await savedChats(panel.page))[0].task.steps as { kind: string; tool: string; status: string }[];
    expect(steps.filter(s => s.kind === "action").slice(-3).map(s => [s.tool, s.status])).toEqual([["type", "uncertain"], ["click", "uncertain"], ["click", navRes.effect.verified ? "done" : "uncertain"]]);
    expect(panel.errors).toEqual([]);
  });
});

test.describe("dry-run obstruction check", () => {
  test.use(setup("dryrun"));

  test("dry run on a covered button reports the cover and changes nothing", async ({ ext }) => {
    const { page, panel, ref } = await setUp(ext);
    const reply = (await panel.askTimed(`#mcp:click:${JSON.stringify({ ref: ref("Covered action") })}`)).text;
    expect(reply).toMatch(/mcp-error:.*covered by/i);
    expect(reply).toContain("Cookie consent");
    expect(await page.locator("#covered-clicks").textContent()).toBe("0");
    await expect(page.locator("html > div[popover]")).toHaveCount(0);
    expect(panel.errors).toEqual([]);
  });
});
