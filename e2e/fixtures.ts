// Test harness: real extension + real helper (as a native messaging host) + stub ACP agent, in Playwright's Chromium.
import { test as base, chromium, expect, type BrowserContext, type Locator, type Page, type TestInfo, type Worker } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { appendFileSync, chmodSync, cpSync, createReadStream, existsSync, mkdirSync, statSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
// @ts-expect-error plain JS helper
import { samplePdf } from "./make-pdf.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(HERE, "..");
const EXTENSION = join(ROOT, "extension");
const HELPER_ENTRY = join(ROOT, "dist/helper/src/index.js");
/** The 550-page book scripts/bench.mjs generates. */
export const BENCH_BOOK = join(tmpdir(), "aisp-bench-book.pdf");
const WINDOWS = process.platform === "win32";
/** E2E_REAL=1: real AI adapters with the user's logins (quality benchmark only; the normal suite always uses stubs). */
export const REAL = process.env.E2E_REAL === "1";
const registryValue = (output: string) => output.match(/\sREG_SZ\s+([^\r\n]+)\r?$/m)?.[1];
function removeTestDirectory(dir: string) {
  if (dirname(resolve(dir)) !== resolve(tmpdir()) || !basename(dir).startsWith("aisp-e2e-")) throw new Error(`Refusing to remove unexpected test directory: ${dir}`);
  // Real mode links the user's Gemini adapter and cache in: unlink those first (rmdir without /s removes only the link).
  for (const d of ["agy-acp", "pyi-cache"]) {
    const link = join(dir, "localappdata", "ai-side-panel", d);
    if (existsSync(link)) spawnSync("cmd", ["/c", "rmdir", link], { windowsHide: true });
    if (existsSync(link)) throw new Error(`Refusing to remove ${dir}: could not unlink ${link}`);
  }
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
export type ProviderId = "claude" | "codex" | "gemini" | "nvidia" | "openrouter";
export const PROVIDER_LABEL: Record<ProviderId, string> = { claude: "Claude", codex: "ChatGPT", gemini: "Gemini", nvidia: "Step 5 (NIM)", openrouter: "DeepSeek V4.1 Flash" };

export interface Setup {
  /** Stub agent flags per provider, e.g. { gemini: "no-image" } (see stub-agent.mjs). */
  flags: Partial<Record<ProviderId, string>>;
  /** Merged into %LOCALAPPDATA%/ai-side-panel/config.json (idleSeconds, pcAccess). */
  config: Record<string, unknown>;
  /** Written to chrome.storage.sync before the panel opens (what the Options page would save). */
  sync: Record<string, unknown>;
  /** false: the user has not agreed on the welcome page yet. */
  consent?: boolean;
  /** Do not install the native messaging host manifest. */
  noHost: boolean;
  /** Extra Chromium switches. */
  args: string[];
}
export interface AgentRecord { method: string; params?: any; t: number; pid: number; provider: ProviderId; tools?: string[] }
export interface NmRecord { t: number; dir: "in" | "out" | "launch"; msg: any }

/** Numbers for the final timing/resource report (see metrics-reporter.mjs). */
export const METRICS_FILE = process.env.AISP_E2E_METRICS_FILE ?? join(HERE, `.tmp/metrics-${process.pid}.jsonl`);
export function metric(group: string, name: string, value: number, unit = "ms") {
  mkdirSync(dirname(METRICS_FILE), { recursive: true });
  appendFileSync(METRICS_FILE, JSON.stringify({ group, name, value: Math.round(value * 10) / 10, unit }) + "\n");
  console.log(`[${group}] ${name}: ${Math.round(value)} ${unit}`);
}
/**
 * Preserve historical regression names while keeping failed assertions fatal.
 * An annotation identifies a reproduced bug; it must never turn a failure green.
 */
export async function knownBug(id: string, check: () => unknown | Promise<unknown>) {
  try { await check(); console.log(`[known-bug] ${id}: NOT reproduced (fixed?)`); }
  catch (e) { test.info().annotations.push({ type: "known-bug", description: id }); console.log(`[known-bug] ${id}: reproduced - ${String((e as Error).message).split("\n").find(l => l.trim() && !l.includes("expect(")) ?? ""}`); throw e; }
}
/** The saved chats, newest first, as the extension stores them; call with the service worker or an extension page. */
export const savedChats = (target: Page | Worker): Promise<any[]> => target.evaluate(async () => {
  const { chatIndex } = await (globalThis as any).chrome.storage.local.get("chatIndex");
  const keys: string[] = (chatIndex?.chats ?? []).map((c: any) => `savedChat:${c.id}`);
  const stored = await (globalThis as any).chrome.storage.local.get(keys);
  return keys.map(key => stored[key]).filter(Boolean);
});
export const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
export function pidAlive(pid: number) { try { process.kill(pid, 0); return WINDOWS || !readFileSync(`/proc/${pid}/status`, "utf8").includes("State:\tZ"); } catch { return false; } }
export function rssMb(pid: number): number | undefined {
  if (!Number.isSafeInteger(pid) || pid <= 0) return undefined;
  if (WINDOWS) {
    const result = spawnSync("tasklist.exe", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { encoding: "utf8", windowsHide: true });
    const row = result.stdout?.trim().split(/\r?\n/).find(line => line.startsWith('"'));
    const columns = row?.slice(1, -1).split('","');
    return columns?.[1] === String(pid) && columns[4] ? Number(columns[4].replace(/[^0-9]/g, "")) / 1024 : undefined;
  }
  try { return Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1]) / 1024; } catch { return undefined; }
}

// ---- local web server for fixture pages and the sample PDF ----
export const samplePdfBytes: () => Promise<Buffer> = samplePdf;
/** A file on disk for setInputFiles (Playwright refuses in-memory buffers over 50 MB); the extension sets the MIME type. */
export function bigFile(name: string, bytes: number, fill: number, prefix = Buffer.alloc(0)): string {
  const path = join(mkdtempSync(join(tmpdir(), "aisp-big-")), name);
  writeFileSync(path, Buffer.concat([prefix, Buffer.alloc(bytes - prefix.length, fill)]));
  return path;
}
export interface Site { url: string; hits: string[]; close(): Promise<void> }
/** Generates the 550-page benchmark book once (scripts/bench.mjs does that first thing), if /tmp does not have it yet. */
export function ensureBenchBook(): string | undefined {
  if (!existsSync(BENCH_BOOK)) spawnSync(process.execPath, [join(ROOT, "scripts/bench.mjs"), BENCH_BOOK], { stdio: "ignore", timeout: 240_000 });
  return existsSync(BENCH_BOOK) ? BENCH_BOOK : undefined;
}
async function startSite(): Promise<Site> {
  const pdf = await samplePdf();
  const bigPdf = process.env.E2E_BIG_PDF ?? BENCH_BOOK;
  const files: Record<string, [string, string]> = {};
  const serve = (prefix: string, dir: string, names: string[]) => names.forEach(n => (files[`/${prefix}/${n}`] = [join(dir, n), "text/html; charset=utf-8"]));
  serve("site", join(HERE, "site"), ["alpha.html", "beta.html", "canvas.html", "media.html", "checkout.html", "watch.html", "act.html", "act-verify.html", "hotels.html"]);
  serve("fx", join(EXTENSION, "test/fixtures"), ["article.html", "no-article.html", "form.html", "long-page.html", "selection.html"]);
  const hits: string[] = []; // "GET /sample.pdf" ... for every request the fixture server saw
  const server: Server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    hits.push(`${req.method} ${path}`);
    if (path === "/bench.pdf" && existsSync(bigPdf)) { res.writeHead(200, { "Content-Type": "application/pdf", "Content-Length": statSync(bigPdf).size }); if (req.method === "HEAD") res.end(); else createReadStream(bigPdf).pipe(res); return; }
    if (path === "/sample.pdf" || path === "/viewer/sample") { res.writeHead(200, { "Content-Type": "application/pdf", "Content-Length": pdf.length }); res.end(req.method === "HEAD" ? undefined : pdf); return; }
    const file = files[path];
    if (!file) { res.writeHead(404).end("not found"); return; }
    res.writeHead(200, { "Content-Type": file[1] }).end(readFileSync(file[0]));
  });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}`, hits, close: () => new Promise<void>(r => { server.closeAllConnections(); server.close(() => r()); }) };
}

// ---- a running browser with the extension, its helper and the stub agents ----
export class Ext {
  private registeredKeys = new Set<string>();
  constructor(readonly context: BrowserContext, readonly id: string, readonly dir: string, readonly site: Site, readonly setup: Setup, readonly hostName: string) {}
  /** The extension's current service worker (Chrome may have restarted it since launch). */
  get sw(): Worker {
    const worker = this.context.serviceWorkers().find(w => w.url() === this.url("background.js"));
    if (!worker) throw new Error("The test extension's background worker is not ready");
    return worker;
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

  get timingLog() { return join(this.dir, "localappdata/ai-side-panel/timing.log"); }
  /** Lines the helper appended to timing.log (adapter launch, session/new, wake, first words, turn done). */
  timing(pattern?: RegExp): string[] { return (existsSync(this.timingLog) ? readFileSync(this.timingLog, "utf8").split("\n").filter(Boolean) : []).filter(l => !pattern || pattern.test(l)); }
  /** The ms figure of the last timing.log line matching `pattern` (e.g. /claude first words (\d+)ms/). */
  timingMs(pattern: RegExp): number | undefined { const m = this.timing().reverse().map(l => pattern.exec(l)).find(Boolean); return m ? Number(m[1]) : undefined; }
  /** Live process ids: the helper and the stub agents (adapters), by provider. */
  helperPid(): number | undefined { const pid = this.nm("helper_launch").at(-1)?.msg.pid; return pid && pidAlive(pid) ? pid : undefined; }
  adapterPids(provider?: ProviderId): number[] { return [...new Set(this.agent("launch").filter(r => !provider || r.provider === provider).map(r => r.pid))].filter(pidAlive); }
  /** Polls until `fn` returns truthy. */
  async until<T>(what: string, fn: () => T | Promise<T>, timeout = 10_000): Promise<NonNullable<T>> {
    const end = Date.now() + timeout;
    for (;;) { const v = await fn(); if (v) return v as NonNullable<T>; if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await sleep(25); }
  }

  async openTab(path: string, { wait = "load" as const } = {}): Promise<Page> {
    const page = await this.context.newPage();
    for (const blank of this.context.pages()) if (blank !== page && blank.url() === "about:blank") await blank.close(); // Chromium's initial tab would pollute tab lists
    await page.goto(/^[a-z]+:/.test(path) ? path : this.site.url + path, { waitUntil: wait });
    return page;
  }

  /**
   * Opens panel.html as a tab. It loads in the background so `over` stays the active tab (default: the alpha fixture page),
   * exactly like the real side panel sits next to the active tab instead of being one.
   */
  async openPanel({ over, query = "" }: { over?: Page | null; query?: string } = {}): Promise<Panel> {
    if (over === undefined) over = await this.openTab("/site/alpha.html");
    await over?.bringToFront();
    const created = this.context.waitForEvent("page");
    await this.sw.evaluate((url) => chrome.tabs.create({ url, active: false }), this.url("panel.html" + query));
    const page = await created;
    await page.waitForURL(/panel\.html/); // the new tab can still be at about:blank, whose load state is already reached
    await page.waitForLoadState("domcontentloaded"); // panel.js (a module) has run: the attach button is no longer in its pre-script enabled state
    return new Panel(page, this, over ?? undefined);
  }

  /** The file: address behind a local PDF that the extension reopened at its own address (extension/local-pdf.js); any other address unchanged. */
  shownUrl(url = "") {
    if (!url.startsWith(this.url("local/"))) return url;
    const u = new URL(url);
    return u.searchParams.get("f") + u.hash;
  }

  /** Opens a PDF in Chrome's viewer (navigation "fails" from Playwright's side, the viewer takes over) and waits until the tab has its url. */
  async openPdf(url: string): Promise<Page> {
    const canonicalUrl = new URL(url).href;
    const page = await this.context.newPage();
    for (const blank of this.context.pages()) if (blank !== page && blank.url() === "about:blank") await blank.close();
    await page.goto(canonicalUrl, { waitUntil: "commit" }).catch(() => {});
    await this.until("pdf tab url", async () => (await this.sw.evaluate(() => chrome.tabs.query({}))).some((t: any) => this.shownUrl(t.url) === canonicalUrl));
    return page;
  }
  /** Registers the native messaging host (the wrapper script that starts the helper) for this extension id. */
  installHost() {
    const nmDir = join(this.dir, "profile/NativeMessagingHosts");
    mkdirSync(nmDir, { recursive: true });
    const manifest = join(nmDir, `${this.hostName}.json`);
    writeFileSync(manifest, JSON.stringify({ name: this.hostName, description: "e2e", path: join(this.dir, WINDOWS ? "host.cmd" : "host.sh"), type: "stdio", allowed_origins: [`chrome-extension://${this.id}/`] }));
    if (WINDOWS) {
      for (const browser of ["Google\\Chrome", "Chromium"]) {
        const key = `HKCU\\Software\\${browser}\\NativeMessagingHosts\\${this.hostName}`;
        const existing = spawnSync("reg.exe", ["query", key, "/ve"], { encoding: "utf8", windowsHide: true });
        if (existing.status === 0 && (!this.registeredKeys.has(key) || registryValue(existing.stdout) !== manifest)) throw new Error(`Refusing to replace native host registry key ${key}`);
        const added = spawnSync("reg.exe", ["add", key, "/ve", "/t", "REG_SZ", "/d", manifest, "/f"], { encoding: "utf8", windowsHide: true });
        if (added.status !== 0) throw new Error(`Registering test native host failed: ${added.stderr || added.error?.message}`);
        this.registeredKeys.add(key);
      }
    }
  }
  removeHost() {
    const manifest = join(this.dir, "profile/NativeMessagingHosts", `${this.hostName}.json`);
    for (const key of this.registeredKeys) {
      const existing = spawnSync("reg.exe", ["query", key, "/ve"], { encoding: "utf8", windowsHide: true });
      if (existing.status !== 0) continue;
      if (registryValue(existing.stdout) !== manifest) throw new Error(`Refusing to remove native host registry key changed by another process: ${key}`);
      const removed = spawnSync("reg.exe", ["delete", key, "/f"], { encoding: "utf8", windowsHide: true });
      if (removed.status !== 0) throw new Error(`Removing test native host failed: ${removed.stderr || removed.error?.message}`);
    }
    this.registeredKeys.clear();
  }
  stopOwnedProcesses() {
    const pids = [...new Set([...this.nm("helper_launch").map(r => r.msg.pid), ...this.agent("launch").map(r => r.pid)])];
    for (const pid of pids) if (Number.isSafeInteger(pid) && pid > 0 && pidAlive(pid)) {
      if (WINDOWS) {
        // A recorded PID may have been reused after an earlier adapter exited.
        const owner = spawnSync("powershell.exe", ["-NoProfile", "-Command", `(Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}').CommandLine`], { encoding: "utf8", windowsHide: true });
        if (!owner.stdout?.includes(this.dir)) continue;
        spawnSync("taskkill.exe", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      }
      else {
        try { if (readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(this.dir)) process.kill(pid, "SIGKILL"); } catch { /* already exited */ }
      }
    }
  }
  /** Chrome tab id of the first tab whose url contains `part`. */
  async tabId(part: string): Promise<number> {
    const id = await this.sw.evaluate((p) => chrome.tabs.query({}).then(ts => ts.find(t => t.url?.includes(p))?.id), part);
    if (id === undefined) throw new Error(`no tab with url containing ${part}`);
    return id;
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
  readonly selectArea = this.page.locator("#select-area-btn");
  async stopShare() { await this.press(this.page.locator("#stop-share-btn")); }
  constructor(readonly page: Page, readonly ext: Ext, readonly over?: Page) {
    page.on("pageerror", e => this.errors.push(`pageerror: ${e.message}`));
    page.on("console", m => { if (m.type() === "error") this.errors.push(`console.error: ${m.text()}`); });
  }
  provider(id: ProviderId) { return this.page.locator("#providers button", { hasText: PROVIDER_LABEL[id] }); }
  /** Session is usable once the attach button (disabled while "Starting session...") is enabled. */
  async ready(timeout = 15_000) { await expect(this.attach).toBeEnabled({ timeout }); }
  async ask(text: string) {
    await this.input.fill(text);
    await this.page.evaluate(() => { (window as any).__beforeAsk = [...document.querySelectorAll("#messages > .msg")].at(-1); });
    await this.input.press("Enter");
  }
  /** Waits until the turn started by the last ask() has ended (Send button is back) and returns the last assistant message text. */
  async answer(timeout = 15_000) {
    await this.page.waitForFunction(() => { const a = [...document.querySelectorAll("#messages > .msg")].at(-1); return a?.classList.contains("assistant") && a !== (window as any).__beforeAsk && !a.hasAttribute("aria-busy") && !(document.getElementById("send") as HTMLElement).hidden; }, undefined, { polling: 10, timeout });
    return (await this.assistant.last().innerText()).trim();
  }
  /** Types `text`, presses Enter and returns ms until the first reply text appeared and until the turn ended (in-page stamps). */
  async askTimed(text: string, timeout = 20_000): Promise<{ first: number; done: number; text: string }> {
    await this.input.fill(text);
    await this.arm();
    const t0 = Date.now();
    await this.input.press("Enter");
    const m = await this.turnMarks(timeout);
    return { first: m.firstText - t0, done: m.done - t0, text: (await this.assistant.last().innerText()).trim() };
  }
  /** Dispatches the click event directly: Playwright's click() waits for animation frames, which a background tab barely gets (~1.2 s). */
  press(locator: Locator) { return locator.dispatchEvent("click"); }
  /** Epoch ms of panel navigation start and of the first moment a session was usable. */
  async marks(): Promise<{ start: number; ready: number }> { return this.page.evaluate(() => (window as any).__aisp); }
  /** Forget earlier replies: afterwards `turnMarks()` only sees the next assistant message. Returns the arming time. */
  async arm(): Promise<number> {
    await this.page.evaluate(() => { const t = (window as any).__aisp; t.firstText = t.done = 0; t.running = false; document.querySelectorAll("#messages .msg.assistant").forEach(e => t.old.add(e)); });
    return Date.now();
  }
  /** Waits for the turn armed with arm() to end; returns the in-page epoch ms of the first reply text and of the turn end. */
  async turnMarks(timeout = 20_000): Promise<{ firstText: number; done: number }> {
    await this.page.waitForFunction(() => (window as any).__aisp.done > 0, undefined, { polling: 10, timeout });
    return this.page.evaluate(() => (window as any).__aisp);
  }
  async history(): Promise<string[]> {
    await this.page.locator("#history-btn").click();
    await expect(this.page.locator("#history-view")).toBeVisible();
    await expect(this.page.locator("#history-list li").first()).toBeVisible(); // the list is filled after the view shows
    return this.page.locator("#history-list .history-item-title").allInnerTexts();
  }
}

/** Where the time between opening the panel and a usable session went, from native-messaging frame timestamps (ms after panel start). */
export async function startBreakdown(label: string, ext: Ext, panel: Panel): Promise<number> {
  const { start, ready } = await panel.marks();
  const at = (type: string, dir: "in" | "out") => ext.nm(type, dir).filter(r => r.t >= start).at(0)?.t;
  const steps: [string, number | undefined][] = [
    ["helper process started", ext.nm("helper_launch").filter(r => r.t >= start - 50).at(0)?.t], ["hello", at("hello", "in")],
    ["providers", at("providers", "out")], ["new_session", at("new_session", "in")],
    ["session_started", at("session_started", "out")], ["input usable", ready],
  ];
  console.log(`[breakdown] ${label}: ${steps.map(([n, t]) => `${n}=${t === undefined ? "-" : Math.round(t - start)}`).join(", ")}`);
  return ready - start;
}

async function launch(site: Site, setup: Setup, testInfo: TestInfo): Promise<Ext> {
  const dir = mkdtempSync(join(tmpdir(), "aisp-e2e-"));
  const hostName = `com.aisidepanel.e2e.${randomUUID().replaceAll("-", "")}`;
  const extension = join(dir, "extension");
  cpSync(EXTENSION, extension, { recursive: true });
  const background = join(extension, "background.js");
  const backgroundSource = readFileSync(background, "utf8");
  if (!backgroundSource.includes('"com.aisidepanel.helper"')) throw new Error("Could not isolate the extension's native host name");
  // The welcome tab after an install is tested in 64-first-run only.
  writeFileSync(background, backgroundSource.replace('"com.aisidepanel.helper"', JSON.stringify(hostName)).replace('details?.reason === "install"', (found) => setup.consent === false ? found : "false"));
  const localAppData = join(dir, "localappdata");
  mkdirSync(join(localAppData, "ai-side-panel"), { recursive: true });
  const log = join(dir, "agent.jsonl"), trace = join(dir, "nm-trace.jsonl");
  const stub = join(HERE, "stub-agent.mjs");
  const providers = Object.fromEntries((["claude", "codex", "gemini", "nvidia", "openrouter"] as const).map(p => [p, { command: process.execPath, args: [stub, p, log, setup.flags[p] ?? ""] }]));
  if (REAL) {
    // Real AIs (the quality benchmark): the real adapters, the user's Gemini adapter, and its unpack cache shared by junction.
    // The adapter keeps its real path: it unpacks 319 MB again for every path it is started from.
    // The user's own config.json is never written; API keys come from the user's registry environment (providers.ts).
    const realApp = join(process.env.LOCALAPPDATA ?? "", "ai-side-panel");
    if (existsSync(join(realApp, "pyi-cache"))) spawnSync("cmd", ["/c", "mklink", "/J", join(localAppData, "ai-side-panel", "pyi-cache"), join(realApp, "pyi-cache")], { windowsHide: true });
    const gemini = join(realApp, "agy-acp", "agy_acp_server.exe");
    writeFileSync(join(localAppData, "ai-side-panel/config.json"), JSON.stringify({ idleSeconds: 0, pcAccess: false, ...(existsSync(gemini) ? { geminiAcpPath: gemini } : {}), ...setup.config }));
  } else writeFileSync(join(localAppData, "ai-side-panel/config.json"), JSON.stringify({ idleSeconds: 0, ...setup.config, providers: { ...providers, ...(setup.config.providers as object | undefined) } }));

  const host = join(dir, WINDOWS ? "host.cmd" : "host.sh");
  if (WINDOWS) {
    const literal = (value: string) => value.replaceAll("%", "%%");
    writeFileSync(host, `@echo off\r\nsetlocal\r\nset "LOCALAPPDATA=${literal(localAppData)}"\r\nset "AISP_TRACE=${literal(trace)}"\r\n"${literal(process.execPath)}" --import "${literal(pathToFileURL(join(HERE, "nm-tap.mjs")).href)}" "${literal(HELPER_ENTRY)}" --e2e-owner "${literal(dir)}" 2>>"${literal(join(dir, "helper.stderr.log"))}"\r\n`);
  } else {
    const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
    writeFileSync(host, `#!/bin/sh\nexport LOCALAPPDATA=${quote(localAppData)} AISP_TRACE=${quote(trace)}\nexec ${quote(process.execPath)} --import ${quote(pathToFileURL(join(HERE, "nm-tap.mjs")).href)} ${quote(HELPER_ENTRY)} --e2e-owner ${quote(dir)} 2>>${quote(join(dir, "helper.stderr.log"))}\n`);
    chmodSync(host, 0o755);
  }

  // A sanitized environment: nothing from the caller's shell (tokens, API keys) reaches the browser or the helper.
  const env: Record<string, string> = { PATH: process.env.PATH ?? "", HOME: join(dir, "home"), DISPLAY: process.env.DISPLAY ?? "", XAUTHORITY: process.env.XAUTHORITY ?? "", LANG: "C.UTF-8", TMPDIR: dir, XDG_RUNTIME_DIR: dir, TMP: dir, TEMP: dir, LOCALAPPDATA: localAppData };
  if (WINDOWS) Object.assign(env, { SystemRoot: process.env.SystemRoot ?? "C:\\Windows", WINDIR: process.env.WINDIR ?? "C:\\Windows", ComSpec: process.env.ComSpec ?? "C:\\Windows\\System32\\cmd.exe", USERPROFILE: env.HOME, APPDATA: join(dir, "appdata") });
  // Real AIs sign in with the user's own CLI logins (~/.claude, ~/.codex, ~/.gemini), so their home folders are real.
  if (REAL) Object.assign(env, { HOME: process.env.USERPROFILE ?? process.env.HOME ?? env.HOME, USERPROFILE: process.env.USERPROFILE ?? env.HOME, APPDATA: process.env.APPDATA ?? join(dir, "appdata"),
    ...(process.env.HOMEDRIVE ? { HOMEDRIVE: process.env.HOMEDRIVE, HOMEPATH: process.env.HOMEPATH ?? "" } : {}) });
  mkdirSync(env.HOME, { recursive: true });
  const headless = (!WINDOWS && !process.env.DISPLAY) || process.env.E2E_HEADLESS === "1";
  const isExtensionWorker = (worker: Worker) => worker.url().startsWith("chrome-extension://") && new URL(worker.url()).pathname === "/background.js";
  // Now and then a fresh Chrome never starts the unpacked extension's worker (seen on Windows, in bursts, so a relaunch
  // can fail too). Nothing in a page wakes it (a selection message didn't), so each retry relaunches with a wiped profile
  // (same path: installHost writes into it).
  const profile = join(dir, "profile");
  let context!: BrowserContext, sw: Worker | undefined;
  for (let attempt = 1; !sw; attempt++) {
    if (attempt > 1) rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    context = await chromium.launchPersistentContext(profile, {
      // No viewport emulation when the test forces a device scale factor: emulation would override it.
      headless: false, env, viewport: setup.args.some(a => a.startsWith("--force-device-scale-factor")) ? null : { width: 1000, height: 700 },
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, "--no-first-run", "--no-default-browser-check", "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows",
        ...(headless ? ["--headless=new"] : []), ...setup.args],
    }).catch(error => {
      if (!process.env.E2E_KEEP) removeTestDirectory(dir);
      throw error;
    });
    sw = context.serviceWorkers().find(isExtensionWorker) ?? await context.waitForEvent("serviceworker", { predicate: isExtensionWorker, timeout: 20_000 }).catch(() => undefined);
    if (sw) break;
    await context.close().catch(() => {});
    if (attempt < 3) { console.warn("[e2e] the extension's service worker did not start; relaunching Chrome"); continue; }
    if (!process.env.E2E_KEEP) removeTestDirectory(dir);
    throw new Error("The extension's service worker did not start in 3 launches of Chrome");
  }
  const id = new URL(sw.url()).host;
  const ext = new Ext(context, id, dir, site, setup, hostName);
  try {
  // The worker target can appear before Chrome has exposed extension APIs.
  await expect.poll(() => ext.sw.evaluate(() => Boolean(globalThis.chrome?.runtime?.id && globalThis.chrome?.tabs?.create)).catch(() => false), { timeout: 15_000 }).toBe(true);
  if (!setup.noHost) ext.installHost();
  // Tests drive the provider pills and setting selects directly: start with the controls expanded (users get them collapsed).
  await ext.until("expanded controls", () => ext.sw.evaluate(() => chrome.storage.local.set({ controlsCollapsed: false }).then(() => true)).catch(() => false));
  if (REAL) { // Step 5 and DeepSeek have a tab only with a key saved in Options
    const { apiKey } = await import(pathToFileURL(join(ROOT, "dist/helper/src/providers.js")).href);
    await ext.sw.evaluate((keys) => chrome.storage.local.set(keys), { nvidiaKey: apiKey("NVIDIA_API_KEY") ?? "", openrouterKey: apiKey("OPENROUTER_API_KEY") ?? "" });
  }
  if (Object.keys(setup.sync).length) await ext.until("extension storage", () => ext.sw.evaluate((s) => chrome.storage.sync.set(s).then(() => true), setup.sync).catch(() => false));
  // Fixture-site tabs only: block anything else so a test can never reach the real internet.
  await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, route => route.fulfill({ status: 200, contentType: "text/html", body: "<title>external stub</title>external" }));
  // Every test but 64-first-run starts after the user has agreed on the welcome page.
  if (setup.consent !== false) await context.addInitScript(() => { if (location.protocol === "chrome-extension:") localStorage.setItem("dataConsent", "yes"); });
  // In-page stamps (epoch ms, same clock as the test): panel start, session usable, and per armed turn the first reply text and turn end.
  // Taken inside the page so the numbers do not include Playwright's own polling/actionability delays.
  await context.addInitScript(() => {
    if (!location.pathname.endsWith("/panel.html")) return;
    const t = ((window as any).__aisp = { start: performance.timeOrigin, ready: 0, firstText: 0, done: 0, running: false, old: new WeakSet<Element>() });
    document.addEventListener("DOMContentLoaded", () => {
      const btn = document.getElementById("attach-btn") as HTMLButtonElement;
      const mark = () => { if (!btn.disabled && !t.ready) t.ready = Date.now(); };
      new MutationObserver(mark).observe(btn, { attributes: true }); mark();
      new MutationObserver(muts => {
        for (const m of muts) if (m.type === "attributes" && m.attributeName === "aria-busy" && !(m.target as Element).hasAttribute("aria-busy") && !t.old.has(m.target as Element)) t.done = Date.now();
        if (!t.firstText) for (const e of document.querySelectorAll("#messages .msg.assistant")) if (!t.old.has(e) && e.querySelector(".md")?.textContent) t.firstText = Date.now();
      }).observe(document.getElementById("messages")!, { subtree: true, childList: true, attributes: true, characterData: true });
      // The turn is over when Send comes back; this also covers turns that end in an error without any assistant text.
      const sendBtn = document.getElementById("send")!;
      new MutationObserver(() => { if (sendBtn.hidden) t.running = true; else if (t.running) { t.running = false; if (!t.done) t.done = Date.now(); } }).observe(sendBtn, { attributes: true, attributeFilter: ["hidden"] });
    });
  });
  void testInfo;
  return ext;
  } catch (error) {
    await context.close().catch(() => {});
    ext.stopOwnedProcesses();
    ext.removeHost();
    if (!process.env.E2E_KEEP) removeTestDirectory(dir);
    throw error;
  }
}

export const test = base.extend<{ setup: Setup; ext: Ext }, { site: Site }>({
  site: [async ({}, use) => { const site = await startSite(); await use(site); await site.close(); }, { scope: "worker" }],
  setup: [{ flags: {}, config: {}, sync: {}, noHost: false, args: [] }, { option: true }],
  ext: async ({ site, setup }, use, testInfo) => {
    const ext = await launch(site, structuredClone(setup), testInfo); // never share the option object between tests
    try {
    await use(ext);
    if (testInfo.status !== testInfo.expectedStatus || process.env.E2E_KEEP) {
      for (const [name, file] of [["agent.jsonl", ext.agentLog], ["nm-trace.jsonl", ext.traceLog], ["helper.stderr.log", ext.helperStderr]] as const)
        if (existsSync(file)) await testInfo.attach(name, { path: file });
    }
    } finally {
    await ext.context.close().catch(() => {});
    ext.stopOwnedProcesses();
    ext.removeHost();
    // The helper may still be appending to timing.log while it exits: retry once it has.
    if (!process.env.E2E_KEEP) for (let i = 0; i < 10; i++) {
      try { removeTestDirectory(ext.dir); break; }
      catch { await new Promise(r => setTimeout(r, 300)); }
    }
    }
  },
});
export { expect };
