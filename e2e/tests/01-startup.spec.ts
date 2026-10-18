// Feature 1: panel open -> helper connects -> providers listed -> session starts (with timings).
import { test, expect, type Ext, type Panel } from "../fixtures";

/** Prints where the panel-open-to-ready time goes, from native-messaging frame timestamps. Returns the total in ms. */
async function breakdown(label: string, ext: Ext, panel: Panel): Promise<number> {
  const { start, ready } = await panel.marks();
  const at = (type: string, dir: "in" | "out") => ext.nm(type, dir).at(-1)?.t;
  const steps: [string, number | undefined][] = [
    ["helper process started", ext.nm("helper_launch").at(-1)?.t], ["hello (browser->helper)", at("hello", "in")],
    ["providers listed", at("providers", "out")], ["new_session requested", at("new_session", "in")],
    ["session_started", at("session_started", "out")], ["input usable (DOM)", ready],
  ];
  const rows = steps.map(([name, t]) => `${name}=${t === undefined ? "-" : t - start}`);
  console.log(`[timing] ${label}: panel load -> ready ${ready - start} ms (${rows.join(", ")})`);
  return ready - start;
}

test("cold start: helper connects, providers are listed, a session starts and the input is usable", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();

  await expect(panel.banner).toBeHidden();
  for (const p of ["claude", "codex", "gemini"] as const) await expect(panel.provider(p)).toBeEnabled();
  await expect(panel.provider("claude")).toHaveAttribute("aria-pressed", "true");
  await expect(panel.messages).toContainText("Ask about this page");
  expect(ext.nm("providers", "out")[0].msg.providers.map((p: any) => [p.id, p.installed])).toEqual([["claude", true], ["codex", true], ["gemini", true]]);
  expect(ext.nm("hello_ack", "out")[0].msg.version).toBe(1);
  expect(ext.nm("new_session", "in")).toHaveLength(1); // exactly one session for one panel open
  // The adapter was launched lazily and exactly once; the helper process was started once.
  expect(ext.agent("initialize")).toHaveLength(1);
  expect(ext.nm("helper_launch")).toHaveLength(1);
  const total = await breakdown("cold start", ext, panel);
  expect(total).toBeLessThan(5_000);
  expect(panel.errors).toEqual([]);
});

test.describe("slow adapter", () => {
  test.use({ setup: { flags: { claude: "delay-init=1200,delay-new=800" }, config: {}, sync: {}, noHost: false, args: [] } });
  test("shows 'Starting session...' and gates the composer until session_started", async ({ ext }) => {
    const panel = await ext.openPanel();
    await expect(panel.messages).toContainText("Starting session");
    await expect(panel.attach).toBeDisabled();
    await expect(panel.attach).toHaveAttribute("title", "Starting session…");
    await panel.input.fill("typed while starting");
    await expect(panel.send).toBeDisabled();
    await panel.input.press("Enter"); // must not be sent, nor lose the text
    await expect(panel.input).toHaveValue("typed while starting");
    await panel.ready();
    await expect(panel.send).toBeEnabled();
    const total = await breakdown("slow adapter (init 1200 ms + session/new 800 ms)", ext, panel);
    expect(total).toBeGreaterThan(2_000); // the stub delays are visible end to end, the panel does not hide them
    expect(ext.agent("session/prompt")).toHaveLength(0);
  });
});

test("warm reopen: closing and reopening the panel reuses the running helper and adapter", async ({ ext }) => {
  const first = await ext.openPanel();
  await first.ready();
  await breakdown("cold", ext, first);
  await first.page.close();
  const second = await ext.openPanel();
  await second.ready();
  const warm = await breakdown("warm reopen (helper + adapter kept)", ext, second);
  expect(ext.nm("helper_launch")).toHaveLength(1);
  expect(ext.agent("initialize")).toHaveLength(1);
  expect(ext.agent("session/new")).toHaveLength(2);
  expect(warm).toBeLessThan(2_000);
});
