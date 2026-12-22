// External MCP server (--external-mcp): read-only access to the active tab for terminal coding agents.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { test, expect, ROOT } from "../fixtures";

type ToolReply = { content: { type: string; text?: string; mimeType?: string }[]; isError?: boolean };

const callTool = async (client: Client, name: string, args: Record<string, unknown> = {}): Promise<ToolReply> =>
  (await client.callTool({ name, arguments: args })) as ToolReply;

test("external MCP reads the active tab, shows a panel notice, and refuses when off or targeting another tab", async ({ ext }) => {
  const alpha = await ext.openTab("/site/alpha.html");
  const beta = await ext.openTab("/site/beta.html");
  await alpha.bringToFront();
  const panel = await ext.openPanel({ over: alpha });
  await panel.ready();

  const alphaId = await ext.tabId("alpha.html");
  const betaId = await ext.tabId("beta.html");
  const localAppData = join(ext.dir, "localappdata");
  const discoveryPath = join(localAppData, "ai-side-panel", "external-mcp.json");
  const helperEntry = join(ROOT, "dist/helper/src/index.js");

  expect(existsSync(discoveryPath)).toBe(false);

  const env = Object.fromEntries(
    Object.entries({ ...process.env, LOCALAPPDATA: localAppData })
      .filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  );
  const client = new Client({ name: "e2e-external-client", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [helperEntry, "--external-mcp"],
    env,
    stderr: "pipe",
  });
  await client.connect(transport);

  try {
    const listed = await client.listTools();
    const names = listed.tools.map(t => t.name);
    expect(names).toEqual([
      "get_current_tab",
      "get_page_text",
      "get_selection",
      "get_accessibility_tree",
      "screenshot",
      "doc_outline",
      "doc_search",
      "doc_read",
    ]);
    expect(names).not.toContain("list_tabs");
    expect(names).not.toContain("navigate");

    // Off by default: calling any tool returns the clear setup message.
    const disabled = await callTool(client, "get_page_text");
    expect(disabled.isError).toBe(true);
    expect(disabled.content[0].text).toMatch(/The AI Side Panel isn't running or external access is off.*Open the side panel in Chrome and turn on/);

    // Turn on from Options and verify the displayed CLI registration commands use the real helper path.
    const options = await ext.context.newPage();
    await options.goto(ext.url("options.html"));
    const toggle = options.locator("#externalMcp");
    await expect(toggle).not.toBeChecked();
    await expect(options.locator("#claude-mcp-cmd")).toContainText(`claude mcp add aisp-browser -- node "${helperEntry}" --external-mcp`);
    await expect(options.locator("#codex-mcp-cmd")).toContainText(`codex mcp add aisp-browser -- node "${helperEntry}" --external-mcp`);
    await toggle.check();

    await expect.poll(() => existsSync(discoveryPath)).toBe(true);
    const discovery = JSON.parse(readFileSync(discoveryPath, "utf8"));
    expect(discovery.pid).toBe(ext.helperPid());
    expect(typeof discovery.token).toBe("string");
    expect(discovery.port).toBeGreaterThan(0);

    await options.close();
    await alpha.bringToFront();
    await expect.poll(() => ext.sw.evaluate(() => chrome.tabs.query({ active: true, lastFocusedWindow: true }).then(ts => ts[0]?.id))).toBe(alphaId);

    const current = await callTool(client, "get_current_tab");
    expect(current.isError).toBeUndefined();
    expect(JSON.parse(current.content[0].text!)).toMatchObject({ tabId: alphaId, title: "Alpha Page" });

    const pageText = await callTool(client, "get_page_text");
    expect(pageText.isError).toBeUndefined();
    expect(pageText.content[0].text).toContain("E2E-MARKER-ALPHA");
    expect(pageText.content[0].text).not.toContain("E2E-MARKER-BETA");

    const notice = panel.page.locator("#external-read");
    await expect(notice).toBeVisible();
    await expect(notice).toContainText("A coding agent read this tab (get_page_text)");

    const nonActive = await callTool(client, "get_page_text", { tabId: betaId });
    expect(nonActive.isError).toBe(true);
    expect(nonActive.content[0].text).toMatch(/not the active tab/i);
    expect(nonActive.content[0].text).not.toContain("E2E-MARKER-BETA");

    // The same one-line-per-element tree the chat's agents get.
    const tree = await callTool(client, "get_accessibility_tree");
    expect(tree.isError).toBeUndefined();
    expect(tree.content[0].text).toMatch(/^Page elements, one per line.*\n\d+ heading\(1\) "Alpha"$/);

    // Open a PDF tab and search it through the external MCP server.
    const pdf = await ext.openPdf(ext.site.url + "/sample.pdf");
    await pdf.bringToFront();
    const pdfId = await ext.tabId("sample.pdf");
    await expect.poll(() => ext.sw.evaluate(() => chrome.tabs.query({ active: true, lastFocusedWindow: true }).then(ts => ts[0]?.id))).toBe(pdfId);

    const pdfHits = await callTool(client, "doc_search", { query: "convex" });
    expect(pdfHits.isError).toBeUndefined();
    expect(pdfHits.content[0].text).toContain("Convex sets");
    await expect(notice).toContainText("A coding agent read this tab (doc_search)");

    // Close the panel: the helper stays up for the "keep ready" time, but nothing could show a notice, so reads are refused.
    await panel.page.close();
    await expect.poll(async () => (await callTool(client, "get_page_text")).content[0].text).toMatch(/open the side panel/i);
    expect(existsSync(discoveryPath)).toBe(true);
    const reopened = await ext.openPanel({ over: pdf });
    await reopened.ready();
    await pdf.bringToFront();
    await expect.poll(async () => (await callTool(client, "doc_search", { query: "convex" })).isError).toBeUndefined();

    // Turn setting off: discovery file is deleted and subsequent calls fail cleanly.
    await ext.sw.evaluate(() => chrome.storage.sync.set({ externalMcp: false }));
    await expect.poll(() => existsSync(discoveryPath)).toBe(false);

    const afterOff = await callTool(client, "get_page_text");
    expect(afterOff.isError).toBe(true);
    expect(afterOff.content[0].text).toMatch(/The AI Side Panel isn't running or external access is off/);
    expect(panel.errors).toEqual([]);
  } finally {
    await client.close();
  }
});
