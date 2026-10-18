// Test harness: real extension + real helper (as a native messaging host) + stub ACP agent, in Playwright's Chromium.
import { test as base, chromium, expect, type BrowserContext, type Page, type TestInfo, type Worker } from "@playwright/test";
import { createServer, type Server } from "node:http";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
// @ts-expect-error plain JS helper
import { samplePdf } from "./make-pdf.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(HERE, "..");
const EXTENSION = join(ROOT, "extension");
const HELPER_ENTRY = join(ROOT, "dist/helper/src/index.js");
const HOST_NAME = "com.aisidepanel.helper";
export type ProviderId = "claude" | "codex" | "gemini";
export const PROVIDER_LABEL: Record<ProviderId, string> = { claude: "Claude", codex: "ChatGPT", gemini: "Gemini" };

export interface Setup {
  /** Stub agent flags per provider, e.g. { gemini: "no-image" } (see stub-agent.mjs). */
  flags: Partial<Record<ProviderId, string>>;
  /** Merged into %LOCALAPPDATA%/ai-side-panel/config.json (idleSeconds, pcAccess). */
  config: Record<string, unknown>;
  /** Written to chrome.storage.sync before the panel opens (what the Options page would save). */
  sync: Record<string, unknown>;
  /** Do not install the native messaging host manifest. */
  noHost: boolean;
  /** Extra Chromium switches. */
  args: string[];
}
export interface AgentRecord { method: string; params?: any; t: number; pid: number; provider: ProviderId; tools?: string[] }
export interface NmRecord { t: number; dir: "in" | "out" | "launch"; msg: any }

// ---- local web server for fixture pages and the sample PDF ----
export interface Site { url: string; close(): Promise<void> }
async function startSite(): Promise<Site> {
  const pdf = await samplePdf();
  const files: Record<string, [string, string]> = {};
  const serve = (prefix: string, dir: string, names: string[]) => names.forEach(n => (files[`/${prefix}/${n}`] = [join(dir, n), "text/html; charset=utf-8"]));
  serve("site", join(HERE, "site"), ["alpha.html", "beta.html"]);
  serve("fx", join(EXTENSION, "test/fixtures"), ["article.html", "no-article.html", "form.html", "long-page.html", "selection.html"]);
  const server: Server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    if (path === "/sample.pdf" || path === "/viewer/sample") { res.writeHead(200, { "Content-Type": "application/pdf", "Content-Length": pdf.length }); res.end(req.method === "HEAD" ? undefined : pdf); return; }
    const file = files[path];
    if (!file) { res.writeHead(404).end("not found"); return; }
    res.writeHead(200, { "Content-Type": file[1] }).end(readFileSync(file[0]));
  });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}`, close: () => new Promise<void>(r => { server.closeAllConnections(); server.close(() => r()); }) };
}

// ---- a running browser with the extension, its helper and the stub agents ----
export class Ext {
  readonly sw: Worker;
  constructor(readonly context: BrowserContext, readonly id: string, readonly dir: string, readonly site: Site, readonly setup: Setup) {
    this.sw = context.serviceWorkers()[0];
  }
  get agentLog() { return join(this.dir, "agent.jsonl"); }
  get traceLog() { return join(this.dir, "nm-trace.jsonl"); }
  get helperStderr() { return join(this.dir, "helper.stderr.log"); }
  get configPath() { return join(this.dir, "localappdata/ai-side-panel/config.json"); }
  url(path: string) { return `chrome-extension://${this.id}/${path}`; }

  private lines<T>(file: string): T[] {
    return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l)) : [];
  }
  /** Every call the stub agents received (initialize, session/new, session/prompt, ...), oldest first. */
  agent(method?: string): AgentRecord[] { return this.lines<AgentRecord>(this.agentLog).filter(r => !method || r.method === method); }
  /** Native messaging frames seen by the helper: dir "in" is browser -> helper, "out" is helper -> browser. */
  nm(type?: string, dir?: "in" | "out"): NmRecord[] { return this.lines<NmRecord>(this.traceLog).filter(r => (!type || r.msg.type === type) && (!dir || r.dir === dir)); }
  /** Text of the prompt blocks that reached the agent for each session/prompt, e.g. to verify context injection. */
  prompts(): { text: string; blocks: any[] }[] {
    return this.agent("session/prompt").map(r => ({ blocks: r.params.prompt, text: r.params.prompt.filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n") }));
  }

  async openTab(path: string, { wait = "load" as const } = {}): Promise<Page> {
    const page = await this.context.newPage();
    await page.goto(path.startsWith("http") ? path : this.site.url + path, { waitUntil: wait });
    return page;
  }

  /**
   * Opens panel.html as a tab. With `over`, the panel loads in the background so `over` stays the active tab,
   * exactly like the real side panel sits next to the active tab instead of being one.
   */
  async openPanel({ over, query = "" }: { over?: Page; query?: string } = {}): Promise<Panel> {
    let page: Page;
    if (over) {
      const created = this.context.waitForEvent("page");
      await this.sw.evaluate((url) => chrome.tabs.create({ url, active: false }), this.url("panel.html" + query));
      page = await created;
    } else {
      page = await this.context.newPage();
      await page.goto(this.url("panel.html" + query));
    }
    return new Panel(page, this);
  }

  async stopHelper(): Promise<number | undefined> {
    const pid = this.nm("helper_launch").at(-1)?.msg.pid;
    if (pid) process.kill(pid, "SIGKILL");
    return pid;
  }
}

export class Panel {
  readonly errors: string[] = [];
  readonly input = this.page.locator("#input");
  readonly send = this.page.locator("#send");
  readonly stop = this.page.locator("#stop");
  readonly banner = this.page.locator("#banner");
  readonly messages = this.page.locator("#messages");
  readonly assistant = this.page.locator("#messages .msg.assistant");
  readonly user = this.page.locator("#messages .msg.user");
  readonly chips = this.page.locator("#chips li");
  readonly attach = this.page.locator("#attach-btn");
  readonly share = this.page.locator("#share-screen-btn");
  constructor(readonly page: Page, readonly ext: Ext) {
    page.on("pageerror", e => this.errors.push(`pageerror: ${e.message}`));
    page.on("console", m => { if (m.type() === "error") this.errors.push(`console.error: ${m.text()}`); });
  }
  provider(id: ProviderId) { return this.page.locator("#providers button", { hasText: PROVIDER_LABEL[id] }); }
  /** Session is usable once the attach button (disabled while "Starting session...") is enabled. */
  async ready(timeout = 15_000) { await expect(this.attach).toBeEnabled({ timeout }); }
  async ask(text: string) { await this.input.fill(text); await this.input.press("Enter"); }
  /** Waits until the turn has ended (Send button is back) and returns the last assistant message text. */
  async answer(timeout = 15_000) {
    await expect(this.send).toBeVisible({ timeout });
    await expect(this.assistant.last()).not.toHaveAttribute("aria-busy", "true", { timeout });
    return (await this.assistant.last().innerText()).trim();
  }
  /** Epoch ms of panel navigation start and of the first moment a session was usable. */
  async marks(): Promise<{ start: number; ready: number }> { return this.page.evaluate(() => (window as any).__aisp); }
  async history(): Promise<string[]> {
    await this.page.locator("#history-btn").click();
    await expect(this.page.locator("#history-view")).toBeVisible();
    return this.page.locator("#history-list .history-item-title").allInnerTexts();
  }
}

async function launch(site: Site, setup: Setup, testInfo: TestInfo): Promise<Ext> {
  const dir = mkdtempSync(join(tmpdir(), "aisp-e2e-"));
  const localAppData = join(dir, "localappdata");
  mkdirSync(join(localAppData, "ai-side-panel"), { recursive: true });
  const log = join(dir, "agent.jsonl"), trace = join(dir, "nm-trace.jsonl");
  const stub = join(HERE, "stub-agent.mjs");
  const providers = Object.fromEntries((["claude", "codex", "gemini"] as const).map(p => [p, { command: process.execPath, args: [stub, p, log, setup.flags[p] ?? ""] }]));
  writeFileSync(join(localAppData, "ai-side-panel/config.json"), JSON.stringify({ idleSeconds: 0, providers, ...setup.config }));

  const host = join(dir, "host.sh");
  writeFileSync(host, `#!/bin/sh\nexport LOCALAPPDATA='${localAppData}' AISP_TRACE='${trace}'\nexec '${process.execPath}' --import '${join(HERE, "nm-tap.mjs")}' '${HELPER_ENTRY}' 2>>'${join(dir, "helper.stderr.log")}'\n`);
  chmodSync(host, 0o755);

  const profile = join(dir, "profile");
  // A sanitized environment: nothing from the caller's shell (tokens, API keys) reaches the browser or the helper.
  const env = { PATH: process.env.PATH ?? "", HOME: join(dir, "home"), DISPLAY: process.env.DISPLAY ?? "", XAUTHORITY: process.env.XAUTHORITY ?? "", LANG: "C.UTF-8", TMPDIR: dir, XDG_RUNTIME_DIR: dir };
  mkdirSync(env.HOME, { recursive: true });
  const headless = !process.env.DISPLAY || process.env.E2E_HEADLESS === "1";
  const context = await chromium.launchPersistentContext(profile, {
    headless: false, env, viewport: { width: 1000, height: 700 },
    args: [`--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`, "--no-first-run", "--no-default-browser-check",
      ...(headless ? ["--headless=new"] : []), ...setup.args],
  });
  const sw = context.serviceWorkers()[0] ?? await context.waitForEvent("serviceworker");
  const id = new URL(sw.url()).host;
  if (!setup.noHost) {
    const nmDir = join(profile, "NativeMessagingHosts");
    mkdirSync(nmDir, { recursive: true });
    writeFileSync(join(nmDir, `${HOST_NAME}.json`), JSON.stringify({ name: HOST_NAME, description: "e2e", path: host, type: "stdio", allowed_origins: [`chrome-extension://${id}/`] }));
  }
  if (Object.keys(setup.sync).length) await sw.evaluate((s) => chrome.storage.sync.set(s), setup.sync);
  // Fixture-site tabs only: block anything else so a test can never reach the real internet.
  await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, route => route.fulfill({ status: 200, contentType: "text/html", body: "<title>external stub</title>external" }));
  // Marks (epoch ms) when the panel page started and when its attach button became enabled, i.e. a session exists.
  await context.addInitScript(() => {
    if (!location.pathname.endsWith("/panel.html")) return;
    const t = ((window as any).__aisp = { start: performance.timeOrigin, ready: 0 });
    document.addEventListener("DOMContentLoaded", () => {
      const btn = document.getElementById("attach-btn") as HTMLButtonElement;
      const mark = () => { if (!btn.disabled && !t.ready) t.ready = performance.timeOrigin + performance.now(); };
      new MutationObserver(mark).observe(btn, { attributes: true }); mark();
    });
  });
  void testInfo;
  return new Ext(context, id, dir, site, setup);
}

export const test = base.extend<{ setup: Setup; ext: Ext }, { site: Site }>({
  site: [async ({}, use) => { const site = await startSite(); await use(site); await site.close(); }, { scope: "worker" }],
  setup: [{ flags: {}, config: {}, sync: {}, noHost: false, args: [] }, { option: true }],
  ext: async ({ site, setup }, use, testInfo) => {
    const ext = await launch(site, setup, testInfo);
    await use(ext);
    if (testInfo.status !== testInfo.expectedStatus || process.env.E2E_KEEP) {
      for (const [name, file] of [["agent.jsonl", ext.agentLog], ["nm-trace.jsonl", ext.traceLog], ["helper.stderr.log", ext.helperStderr]] as const)
        if (existsSync(file)) await testInfo.attach(name, { path: file });
    }
    await ext.context.close().catch(() => {});
    if (!process.env.E2E_KEEP) rmSync(ext.dir, { recursive: true, force: true });
  },
});
export { expect };
