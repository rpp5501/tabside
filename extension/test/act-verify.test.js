import { test } from "node:test";
import assert from "node:assert/strict";
import { summarizeEffect, formatDoneMessage, isPreDispatchScriptError, isFrameGoneError } from "../act.js";

test("summarizeEffect reports navigation in progress and uncertain outcomes", () => {
  assert.deepEqual(summarizeEffect({ tool: "click", after: { navigating: true } }), {
    verified: false,
    navigating: true,
    changes: [],
  });
  assert.deepEqual(summarizeEffect({ tool: "type", submit: true, after: { uncertain: true } }), {
    verified: false,
    uncertain: true,
    changes: [],
  });
});

test("summarizeEffect diffs click attributes, dialogs, focus, target removal, submit, and path-only URL changes", () => {
  assert.deepEqual(
    summarizeEffect({
      tool: "click",
      before: { expanded: false, pressed: false, checked: false, selected: null },
      after: {
        urlChanged: false,
        expanded: true,
        pressed: false,
        checked: false,
        selected: null,
        openedDialogs: ["Confirm"],
        focusTarget: { role: "button", name: "OK" },
      },
    }),
    {
      verified: true,
      changes: ["expanded (false→true)", "dialog opened: Confirm", 'focus moved to button "OK"'],
      urlChanged: false,
    },
  );

  assert.deepEqual(
    summarizeEffect({
      tool: "click",
      before: { pressed: null, checked: true, selected: false },
      after: { urlChanged: false, pressed: true, checked: false, selected: true },
    }),
    {
      verified: true,
      changes: ["pressed (unset→true)", "unchecked (true→false)", "selected (false→true)"],
      urlChanged: false,
    },
  );

  assert.deepEqual(
    summarizeEffect({
      tool: "click",
      before: { expanded: false },
      after: { urlChanged: true, pathChanged: true, newPath: "/checkout", targetGone: true, submitted: true },
    }),
    {
      verified: true,
      changes: ["navigated to /checkout", "form submitted", "target disappeared"],
      urlChanged: true,
      newPath: "/checkout",
      submitted: true,
    },
  );

  // Query-only URL change reports urlChanged without exposing a query string or bogus newPath.
  assert.deepEqual(
    summarizeEffect({
      tool: "click",
      before: {},
      after: { urlChanged: true, pathChanged: false, newPath: "/search" },
    }),
    {
      verified: true,
      changes: ["URL changed"],
      urlChanged: true,
    },
  );

  assert.deepEqual(
    summarizeEffect({
      tool: "click",
      before: { expanded: false },
      after: { urlChanged: false, expanded: false, openedDialogs: [], focusTarget: null },
    }),
    {
      verified: false,
      changes: [],
      urlChanged: false,
    },
  );
});

test("summarizeEffect verifies type via valueMatches and submit without echoing typed text", () => {
  assert.deepEqual(
    summarizeEffect({
      tool: "type",
      after: { urlChanged: false, valueMatches: true },
    }),
    {
      verified: true,
      valueMatches: true,
      changes: ["value matched"],
      urlChanged: false,
    },
  );

  assert.deepEqual(
    summarizeEffect({
      tool: "type",
      submit: true,
      after: { urlChanged: false, valueMatches: false, submitted: true },
    }),
    {
      verified: false,
      valueMatches: false,
      submitted: true,
      changes: ["form submitted"],
      urlChanged: false,
    },
  );

  assert.deepEqual(
    summarizeEffect({
      tool: "type",
      after: { urlChanged: false, valueMatches: false },
    }),
    {
      verified: false,
      valueMatches: false,
      changes: [],
      urlChanged: false,
    },
  );
});

test("a submission counts as verified only when the page moved on, never by its own typing, submit event or focus", () => {
  const field = { role: "textbox", name: "Email" };
  // Validation blocked it: the text is in and the browser focused the invalid field, but nothing was submitted.
  const blocked = summarizeEffect({ tool: "type", submit: true, after: { valueMatches: true, submitted: false, focusTarget: field } });
  assert.equal(blocked.verified, false);
  assert.equal(blocked.submitted, false);
  assert.equal(summarizeEffect({ tool: "click", submit: true, after: { focusTarget: field } }).verified, false);
  // The submit event fired, but the page may still reject it (an inline error, an error dialog, a busy button).
  assert.equal(summarizeEffect({ tool: "type", submit: true, after: { valueMatches: true, submitted: true } }).verified, false);
  assert.equal(summarizeEffect({ tool: "click", submit: true, after: { submitted: true, targetGone: true, openedDialogs: ["Payment failed"] } }).verified, false);
  // The page moved on.
  assert.equal(summarizeEffect({ tool: "type", submit: true, after: { valueMatches: true, submitted: true, urlChanged: true } }).verified, true);
  // A default-type button in a form that only opens a menu still verifies by what it changed.
  assert.equal(summarizeEffect({ tool: "click", submit: true, before: { expanded: false }, after: { expanded: true } }).verified, true);
});

test("formatDoneMessage does not present an unconfirmed submission as done", () => {
  const info = { role: "textbox", name: "Email", url: "https://shop.example/cart" };
  assert.match(formatDoneMessage({ tool: "type", info, submit: true, effect: { verified: false, valueMatches: true, submitted: true } }), /form was submitted.*not confirmed.*do not submit again/);
  assert.match(formatDoneMessage({ tool: "click", info, effect: { verified: false, submitted: true } }), /form was submitted.*not confirmed.*do not submit again/);
  assert.match(formatDoneMessage({ tool: "type", info, submit: true, effect: { verified: false, valueMatches: true, submitted: false } }), /no submission was seen/);
});

test("formatDoneMessage explains unverified/navigating/uncertain outcomes and never echoes typed text", () => {
  const clickInfo = { role: "button", name: "Menu", url: "https://shop.example/cart" };
  assert.equal(
    formatDoneMessage({ tool: "click", info: clickInfo, effect: { verified: true } }),
    'Clicked "Menu" on shop.example',
  );
  assert.match(
    formatDoneMessage({ tool: "click", info: clickInfo, effect: { verified: false } }),
    /^Clicked "Menu" on shop\.example — no visible change yet/,
  );
  assert.match(
    formatDoneMessage({ tool: "click", info: clickInfo, effect: { verified: false, navigating: true } }),
    /navigation in progress/,
  );
  assert.match(
    formatDoneMessage({ tool: "click", info: clickInfo, effect: { verified: false, uncertain: true } }),
    /outcome is unknown.*do not repeat/,
  );

  const typeInfo = { role: "textbox", name: "Note", url: "https://shop.example/cart" };
  const doneType = formatDoneMessage({ tool: "type", info: typeInfo, effect: { verified: true, valueMatches: true } });
  assert.equal(doneType, 'Typed into "Note" on shop.example');
  assert.match(
    formatDoneMessage({ tool: "type", info: typeInfo, effect: { verified: false, valueMatches: false } }),
    /value did not match/,
  );
  assert.equal(
    formatDoneMessage({ tool: "scroll", info: { url: "https://shop.example/cart" }, direction: "down" }),
    "Scroll down on shop.example",
  );
});

test("isPreDispatchScriptError and isFrameGoneError classify execution errors", () => {
  assert.equal(isPreDispatchScriptError('Cannot access page at "chrome://settings".'), true);
  assert.equal(isPreDispatchScriptError("Cannot access tab 4: no url"), true);
  assert.equal(isPreDispatchScriptError("This tab is a PDF document. Use doc_outline"), true);
  assert.equal(isPreDispatchScriptError("Cannot access page on tab 4 (https://a.test): Cannot access contents of url"), false);

  assert.equal(isFrameGoneError("Frame with ID 0 was removed."), true);
  assert.equal(isFrameGoneError("Execution context was destroyed"), true);
  assert.equal(isFrameGoneError("Cannot access contents of the page"), true);
  assert.equal(isFrameGoneError("No tab with id: 42"), true);
  assert.equal(isFrameGoneError("Element 3 is disabled"), false);
});
