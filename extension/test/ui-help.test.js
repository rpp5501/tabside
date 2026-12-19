import { test } from "node:test";
import assert from "node:assert/strict";
import { isUiHelpQuestion } from "../ui-help.js";

test("asks where a control is, or how to change one, in a product's interface", () => {
  for (const text of [
    "Where is the API key setting in this console?",
    "How do I turn on dark mode in Gmail settings?",
    "I can't find the billing page in the AWS console",
    "Which menu has the export option?",
    "what does this toggle do?",
    "How do I enable two-factor authentication in my account settings?",
    "where do I change the default branch on GitHub",
    "How do I get to the admin panel?",
    "Where do I find the logout button?",
    "How can I change my password in account settings?",
    "Where is the notifications option in preferences?",
    "I cannot find the export menu.",
    "Which tab has the billing settings?",
    "Where do I set the API key in the dashboard?",
    "How do I open the settings panel?",
    "What does this switch do in the admin panel?",
    "Where is the dropdown for language?",
    "How do I disable two-factor in the security settings?",
    "Can't find the delete button in this dashboard",
    "How would I change the theme in the console preferences?",
    "Where are the account settings?",
    "How do I access the billing page?",
  ]) assert.equal(isUiHelpQuestion(text), true, text);
});

test("everything else is not a UI-help question", () => {
  for (const text of [
    "How do I call the chat completions API in Python?",
    "How do I call the settings API from Python?",
    "Where is Paris?",
    "Summarize this page.",
    "What is the setting of this novel?",
    "Explain what the setting means in chapter 3.",
    "Solve x^2 = 4",
    "Explain section 7.1",
    "Click the save button for me",
    "Write an email to my landlord",
    "What does this error mean: TypeError: x is undefined",
    "What does this function return?",
    "Where is the main character's house in the story?",
    "How do I import a module in Node.js?",
    "Translate this paragraph into French.",
    "What's the weather in Berlin?",
    "Add a dark mode toggle to my website's CSS",
    "Draft a menu for the wedding dinner.",
    "Calculate the area of a field 20m by 30m.",
  ]) assert.equal(isUiHelpQuestion(text), false, text);
});

test("only the opening of a long message is classified", () => {
  const padding = "Here is some background about my project and what I have tried so far. ".repeat(12);
  assert.ok(padding.length > 500);
  assert.equal(isUiHelpQuestion(padding + "Where is the billing page?"), false);
  assert.equal(isUiHelpQuestion("Where is the billing page? " + padding), true);
});

test("empty and missing input does not throw and is not a UI-help question", () => {
  for (const value of [undefined, null, "", "   ", 0, {}, []])
    assert.equal(isUiHelpQuestion(value), false, String(value));
});
