import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { BrowserBridge } from "../browser-mcp.js";
import type { LoadedDoc } from "./engine.js";

const tabs = new Map<string, Promise<LoadedDoc | undefined>>();

// Use the existing authenticated bridge API so prompt preparation does not own browser transport state.
export function prepareDocumentTab(bridge: BrowserBridge, sessionId: string, tabId: number): Promise<LoadedDoc | undefined> {
  const env = Object.fromEntries(bridge.env(sessionId).map(e => [e.name, e.value]));
  const url = `http://127.0.0.1:${env.AI_SIDE_PANEL_PORT}/call`;
  const key = `${url}/${sessionId}/${tabId}`;
  const existing = tabs.get(key);
  if (existing) return existing;
  const pending = (async () => {
    const response = await fetch(url, {
      method: "POST", headers: { Authorization: `Bearer ${env.AI_SIDE_PANEL_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId, tool: "fetch_document", args: { tabId } }),
    });
    if (!response.ok) throw new Error(`Document fetch failed (${response.status})`);
    const reply = await response.json() as { ok: boolean; error?: string; result?: { contentType?: string; title?: string; url?: string; filePath?: string; data?: string } };
    if (!reply.ok) {
      if (/not a PDF/i.test(reply.error ?? "")) return undefined;
      throw new Error(reply.error || "Document fetch failed");
    }
    const source = reply.result;
    if (!source || (source.contentType && !/^application\/pdf(?:;|$)/i.test(source.contentType))) return undefined;
    const bytes = typeof source.filePath === "string" ? await readFile(source.filePath.startsWith("file://") ? fileURLToPath(source.filePath) : source.filePath) :
      typeof source.data === "string" ? Buffer.from(source.data, "base64") : undefined;
    if (!bytes) return undefined;
    if (bytes.length > 100 * 1024 * 1024) throw new Error("PDF exceeds 100 MB; attach a smaller file.");
    return bridge.getDocEngine().getOrConvert(bytes, source.title || source.url);
  })();
  tabs.set(key, pending);
  void pending.then(() => tabs.delete(key), () => tabs.delete(key));
  return pending;
}
