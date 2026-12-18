import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyAction, refusalReason, describeAction, dryRunLabel, normalizeMode, internalPageReason } from "../act-gate.js";

const risk = (o) => classifyAction({ tool: "click", url: "https://shop.example.com/cart", ...o }).risk;

test("clicks on names that cannot be undone are irreversible", () => {
  for (const name of ["Send", "Submit", "Post comment", "Publish", "Delete account", "Remove item", "Pay now", "Buy now", "Purchase", "Place order", "Checkout", "Confirm", "Transfer funds", "Sign out", "Log out", "Unsubscribe"])
    assert.equal(risk({ role: "button", name }), "irreversible", name);
  assert.equal(risk({ role: "link", name: "Unsubscribe from this list" }), "irreversible");
});

test("ordinary clicks are low risk", () => {
  for (const [role, name] of [["button", "Next page"], ["link", "About us"], ["button", "Search"], ["checkbox", "Confirm my email is right"], ["textbox", "Send to"], ["tab", "Settings"]])
    assert.equal(risk({ role, name }), "low", `${role} ${name}`);
  assert.equal(classifyAction({ tool: "scroll" }).risk, "low");
  assert.equal(classifyAction({ tool: "type", role: "textbox", name: "Subject" }).risk, "low");
});

test("a click that submits a form is irreversible whatever its name", () => {
  assert.equal(risk({ role: "button", name: "Go", submitsForm: true }), "irreversible");
  assert.equal(risk({ role: "button", name: "Go", inputType: "submit" }), "irreversible");
  assert.equal(classifyAction({ tool: "type", submit: true, role: "textbox" }).risk, "irreversible");
});

test("buttons on payment and order pages are irreversible, links are not", () => {
  assert.equal(risk({ role: "button", name: "Continue", url: "https://shop.example.com/checkout/step2" }), "irreversible");
  assert.equal(risk({ role: "link", name: "Help", url: "https://shop.example.com/checkout/step2" }), "low");
});

test("navigate is irreversible only for addresses that act when opened", () => {
  assert.equal(classifyAction({ tool: "navigate", url: "https://example.com/docs" }).risk, "low");
  assert.equal(classifyAction({ tool: "navigate", url: "https://example.com/logout" }).risk, "irreversible");
  assert.equal(classifyAction({ tool: "navigate", url: "https://example.com/account/delete" }).risk, "irreversible");
});

test("refusals: browser pages and secret fields, whatever the tool", () => {
  for (const url of ["chrome://settings", "chrome-extension://abc/panel.html", "edge://flags", "about:blank", "view-source:https://x.test", "https://chromewebstore.google.com/detail/x", "https://chrome.google.com/webstore/detail/x", ""])
    assert.ok(internalPageReason(url), url);
  for (const tool of ["click", "type", "scroll", "navigate"]) assert.ok(refusalReason({ tool, url: "chrome://extensions" }));
  assert.match(refusalReason({ tool: "type", url: "https://a.test", secret: true }), /password, card or code/);
  assert.equal(refusalReason({ tool: "click", url: "https://a.test", secret: true }), null); // pointing at the field is harmless
  assert.equal(refusalReason({ tool: "type", url: "https://a.test", secret: false }), null);
});

test("the Allow card says what happens and where", () => {
  assert.equal(describeAction({ tool: "click", name: "Send", role: "button", url: "https://mail.example.com/inbox" }), 'Click "Send" on mail.example.com');
  assert.equal(describeAction({ tool: "type", name: "Subject", role: "textbox", text: "Hi", url: "https://mail.example.com/x", submit: true }), 'Type "Hi" into "Subject" on mail.example.com and press Enter');
  assert.equal(describeAction({ tool: "click", role: "button", url: "https://a.test" }), "Click the unnamed button on a.test");
  assert.equal(describeAction({ tool: "navigate", destination: "https://a.test/x", newTab: true }), "Open https://a.test/x in a new background tab");
});

test("dry-run wording", () => {
  assert.deepEqual(dryRunLabel({ tool: "click", name: "Send", role: "button" }), { label: "Would click: Send", result: 'Dry run: not performed (would click "Send")' });
  assert.equal(dryRunLabel({ tool: "type", name: "Subject", text: "Hi" }).result, 'Dry run: not performed (would type "Hi" into "Subject")');
  assert.equal(dryRunLabel({ tool: "navigate", destination: "https://a.test/" }).result, "Dry run: not performed (would open https://a.test/)");
});

test("unknown modes fall back to guide", () => {
  assert.equal(normalizeMode("act"), "act");
  for (const bad of [undefined, "", "ACT", "root", 3]) assert.equal(normalizeMode(bad), "guide");
});
