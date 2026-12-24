// Short check with the real AIs, signed in as the user: a page, a follow-up, History, a PDF and Act mode. Skipped unless E2E_REAL=1.
//   E2E_REAL=1 REAL_PROVIDERS=claude,codex node e2e/run.mjs 91-real-ai --trace off
// About 5 short questions per AI. Everything happens on the test site, in a browser of its own.
import { test, expect, REAL, type Panel, type ProviderId } from "../fixtures";

test.skip(!REAL, "real AIs: set E2E_REAL=1 to run with your own accounts");
test.use({ setup: { flags: {}, config: {}, sync: { agentMode: "act" }, noHost: false, args: [] } });
const TOOLLESS = ["nvidia", "openrouter"];
const TURN = 150_000;

/** Asks, allows every card that comes up, and returns the answer (or the panel's error). */
async function ask(panel: Panel, id: string, text: string) {
  const t0 = Date.now();
  await panel.ask(text);
  const cards: string[] = [];
  let done = false;
  const allow = (async () => {
    while (!done) {
      const button = panel.page.locator(".perm button:not([disabled])", { hasText: /^Allow/ }).first();
      if (await button.isVisible().catch(() => false)) {
        cards.push((await panel.page.locator(".perm strong").last().innerText().catch(() => "")).trim());
        await panel.press(button).catch(() => {});
      }
      await new Promise((r) => setTimeout(r, 300));
    }
  })();
  let answer = "";
  try { answer = await panel.answer(TURN); } catch (e) { answer = `NO ANSWER: ${(e as Error).message.split("\n")[0]}`; }
  done = true;
  await allow;
  const banner = await panel.banner.isVisible() ? (await panel.banner.innerText()).trim() : "";
  console.log("[real]", JSON.stringify({ id, text, seconds: Math.round((Date.now() - t0) / 100) / 10, cards, banner, answer: answer.slice(0, 600) }));
  return answer;
}

for (const id of (process.env.REAL_PROVIDERS ?? "claude,codex,gemini,nvidia,openrouter").split(",") as ProviderId[]) {
  test(`${id}: page, follow-up, History, PDF and Act mode`, async ({ ext }) => {
    test.setTimeout(900_000);
    const panel = await ext.openPanel();
    if (id !== "claude") await panel.press(panel.provider(id));
    await panel.ready(120_000);

    expect.soft(await ask(panel, id, "Which animal jumps on this page, and over which animal? One sentence.")).toMatch(/fox[\s\S]*dog/i);
    expect.soft(await ask(panel, id, "Repeat only the second animal you just named, in capitals.")).toMatch(/DOG/);

    await panel.press(panel.page.locator("#new-chat"));
    await panel.ready(120_000);
    await panel.press(panel.page.locator("#history-btn"));
    await panel.press(panel.page.locator("#history-list .history-item-main").first());
    await panel.ready(120_000);
    expect.soft(await ask(panel, id, "Which animal did the jumping, according to this chat? One word.")).toMatch(/fox/i);

    const pdf = await ext.openPdf(`${ext.site.url}/sample.pdf`);
    await pdf.bringToFront();
    const reader = await ext.openPanel({ over: pdf });
    if (id !== "claude") await reader.press(reader.provider(id));
    await reader.ready(120_000);
    const about = await ask(reader, id, "Quote one short sentence or heading from this PDF and cite its page.");
    expect.soft(about).not.toMatch(/^NO ANSWER|^$/);

    if (TOOLLESS.includes(id)) return;
    const form = await ext.openTab("/site/act.html");
    const actor = await ext.openPanel({ over: form });
    if (id !== "claude") await actor.press(actor.provider(id));
    await actor.ready(120_000);
    await ask(actor, id, 'Type "Hello from the test" in the Subject field on this page, then click the Next button once. Do not press Send.');
    expect.soft(await form.locator("#subject").inputValue()).toBe("Hello from the test");
    await expect.soft(form.locator("#clicks")).toHaveText("1");
    await expect.soft(form.locator("#sent")).toHaveText("0");
  });
}
