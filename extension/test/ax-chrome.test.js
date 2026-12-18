import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeChromeAx, chromeAxByRef, enrichWithChromeAx } from "../ax-chrome.js";

const ax = (id, role, name, extra = {}) => ({ backendDOMNodeId: id, role: { value: role }, name: { value: name }, ...extra });

test("Chrome's name and role replace the heuristic ones, other fields stay", () => {
  const tree = [{ ref: "a", role: "focusable", name: "", state: { disabled: true } }, { ref: "b", role: "button", name: "Go" }];
  const byRef = chromeAxByRef([ax(1, "button", "Save draft"), ax(2, "button", "Go now")], { a: 1, b: 2 });
  assert.deepEqual(mergeChromeAx(tree, byRef), [
    { ref: "a", role: "button", name: "Save draft", state: { disabled: true } },
    { ref: "b", role: "button", name: "Go now" },
  ]);
});

test("an empty name, an unmapped role, an ignored or missing node keep the heuristic values", () => {
  const tree = [{ ref: "a", role: "button", name: "Old" }, { ref: "b", role: "link", name: "L" }, { ref: "c", role: "tab", name: "T" }];
  const byRef = chromeAxByRef([ax(1, "generic", "  "), ax(2, "button", "X", { ignored: true })], { a: 1, b: 2, c: 3 });
  assert.deepEqual(mergeChromeAx(tree, byRef), tree);
});

test("without the setting, the permission, or a debugger it returns the same tree", async () => {
  const tree = [{ ref: "a", role: "button", name: "A" }];
  const calls = [];
  globalThis.chrome = {
    storage: { sync: { get: async () => ({ agentMode: "act", chromeAx: false }) } },
    permissions: { contains: async () => true },
    debugger: { attach: async () => calls.push("attach") },
  };
  assert.equal(await enrichWithChromeAx({ id: 1 }, tree), tree);
  globalThis.chrome.storage.sync.get = async () => ({ agentMode: "guide", chromeAx: true });
  assert.equal(await enrichWithChromeAx({ id: 1 }, tree), tree);
  globalThis.chrome.storage.sync.get = async () => ({ agentMode: "act", chromeAx: true });
  globalThis.chrome.permissions.contains = async () => false;
  assert.equal(await enrichWithChromeAx({ id: 1 }, tree), tree);
  assert.deepEqual(calls, []);
});

test("refs map to Chrome's nodes by tag; a ref tagged twice (a copied tag) keeps the heuristic values; tags and debugger are removed", async () => {
  const tree = [{ ref: "a", role: "focusable", name: "" }, { ref: "b", role: "button", name: "Pay" }];
  let nonce = "";
  const scripts = [], log = [];
  globalThis.chrome = {
    storage: { sync: { get: async () => ({ agentMode: "act", chromeAx: true }) } },
    permissions: { contains: async () => true },
    scripting: { executeScript: async ({ args }) => { scripts.push(args); if (args[0]) nonce = args[0]; } },
    debugger: {
      attach: async () => log.push("attach"),
      detach: async () => log.push("detach"),
      sendCommand: async (_t, method, params) => {
        if (method === "DOM.getDocument") return { root: { nodeId: 1 } };
        if (method === "DOM.querySelectorAll") return { nodeIds: [10, 11, 12] };
        if (method === "DOM.describeNode") return { node: {
          10: { backendNodeId: 100, attributes: ["data-aisp-tmp", `${nonce}:a`] },
          11: { backendNodeId: 101, attributes: ["data-aisp-tmp", `${nonce}:b`] },
          12: { backendNodeId: 102, attributes: ["data-aisp-tmp", `${nonce}:b`] }, // the page's decoy
        }[params.nodeId] };
        if (method === "Accessibility.getFullAXTree") return { nodes: [ax(100, "menuitem", "Settings"), ax(101, "button", "Pay now"), ax(102, "button", "Cancel")] };
      },
    },
  };
  assert.deepEqual(await enrichWithChromeAx({ id: 1 }, tree), [{ ref: "a", role: "menuitem", name: "Settings" }, tree[1]]);
  assert.deepEqual(scripts.at(-1), ["", []]);
  assert.deepEqual(log, ["attach", "detach"]);
});

test("an attach that fails returns the tree and cleans up nothing", async () => {
  const tree = [{ ref: "a", role: "button", name: "A" }];
  globalThis.chrome = {
    storage: { sync: { get: async () => ({ agentMode: "dryrun", chromeAx: true }) } },
    permissions: { contains: async () => true },
    debugger: { attach: async () => { throw new Error("Another debugger is already attached"); }, detach: async () => assert.fail("detach") },
    scripting: { executeScript: async () => assert.fail("script") },
  };
  assert.equal(await enrichWithChromeAx({ id: 1 }, tree), tree);
});
