import assert from "node:assert/strict";
import { test } from "node:test";
import {
  PRUNED_IMAGE_PLACEHOLDER,
  pruneSupersededAutoImages,
  requestBytes,
  shouldPrune,
  type Message,
  type MessageTags,
} from "../src/image-pruning.js";

const img = (id: string) => ({ type: "image_url" as const, image_url: { url: `data:image/png;base64,${id}` } });
const txt = (text: string) => ({ type: "text" as const, text });

test("pruneSupersededAutoImages removes superseded auto images and keeps newest per key", () => {
  const messages: Message[] = [
    { role: "user", content: [txt("t1"), img("TAB1_OLD"), img("TAB2_OLD")] },
    { role: "assistant", content: "a1" },
    { role: "user", content: [txt("t2"), img("TAB1_MID")] },
    { role: "assistant", content: "a2" },
    { role: "user", content: [txt("t3"), img("TAB1_NEW")] },
    { role: "assistant", content: "a3" },
  ];
  const tags: MessageTags = [
    [undefined, { auto: "tab:1" }, { auto: "tab:2" }],
    undefined,
    [undefined, { auto: "tab:1" }],
    undefined,
    [undefined, { auto: "tab:1" }],
    undefined,
  ];
  const result = pruneSupersededAutoImages(messages, tags);
  assert.equal(result.removed, 2);
  assert.equal(
    result.removedBytes,
    Buffer.byteLength(JSON.stringify(img("TAB1_OLD")), "utf8") + Buffer.byteLength(JSON.stringify(img("TAB1_MID")), "utf8"),
  );
  assert.deepEqual(result.messages[0].content, [txt("t1"), txt(PRUNED_IMAGE_PLACEHOLDER), img("TAB2_OLD")]);
  assert.deepEqual(result.messages[2].content, [txt("t2"), txt(PRUNED_IMAGE_PLACEHOLDER)]);
  assert.deepEqual(result.messages[4].content, [txt("t3"), img("TAB1_NEW")]);
});

test("pruneSupersededAutoImages preserves untagged images, different keys, and empty-string keys", () => {
  const messages: Message[] = [
    { role: "user", content: [img("USER_UPLOAD"), img("EMPTY_KEY"), img("TAB_A_1")] },
    { role: "assistant", content: "a1" },
    { role: "user", content: [img("TAB_B_1"), img("EMPTY_KEY_2")] },
    { role: "assistant", content: "a2" },
  ];
  const tags: MessageTags = [
    [undefined, { auto: "" }, { auto: "tab:a" }],
    undefined,
    [{ auto: "tab:b" }, { auto: "" }],
    undefined,
  ];
  const result = pruneSupersededAutoImages(messages, tags);
  assert.equal(result.removed, 0);
  assert.equal(result.removedBytes, 0);
  assert.deepEqual(result.messages, messages);
  assert.notEqual(result.messages, messages);
});

test("pruneSupersededAutoImages leaves assistant messages and reasoning_details untouched and does not treat them as superseding", () => {
  const details = [{ type: "reasoning.text", text: "step 1" }];
  const messages: Message[] = [
    { role: "user", content: [img("U1")] },
    { role: "assistant", content: [txt("look"), img("A1")], reasoning_details: details },
  ];
  const tags: MessageTags = [
    [{ auto: "tab:1" }],
    [undefined, { auto: "tab:1" }],
  ];
  const result = pruneSupersededAutoImages(messages, tags);
  assert.equal(result.removed, 0);
  assert.deepEqual(result.messages[0].content, [img("U1")]);
  assert.deepEqual(result.messages[1].content, [txt("look"), img("A1")]);
  assert.deepEqual(result.messages[1].reasoning_details, details);
});

test("pruneSupersededAutoImages keeps duplicate keys inside the same user message when no later user message repeats them", () => {
  const messages: Message[] = [
    { role: "user", content: [img("ONE"), img("TWO")] },
    { role: "assistant", content: "ok" },
  ];
  const tags: MessageTags = [
    [{ auto: "tab:1" }, { auto: "tab:1" }],
    undefined,
  ];
  const result = pruneSupersededAutoImages(messages, tags);
  assert.equal(result.removed, 0);
  assert.deepEqual(result.messages[0].content, [img("ONE"), img("TWO")]);
});

test("pruneSupersededAutoImages does not mutate inputs", () => {
  const messages: Message[] = [
    { role: "user", content: [txt("before"), img("OLD")] },
    { role: "assistant", content: "a1", reasoning_details: [{ type: "x" }] },
    { role: "user", content: [img("NEW")] },
    { role: "assistant", content: "a2" },
  ];
  const tags: MessageTags = [
    [undefined, { auto: "tab:1" }],
    undefined,
    [{ auto: "tab:1" }],
    undefined,
  ];
  const messagesSnapshot = structuredClone(messages);
  const tagsSnapshot = structuredClone(tags);
  const result = pruneSupersededAutoImages(messages, tags);
  assert.equal(result.removed, 1);
  assert.notEqual(result.messages, messages);
  assert.notEqual(result.messages[0], messages[0]);
  assert.notEqual(result.messages[0].content, messages[0].content);
  assert.deepEqual(messages, messagesSnapshot);
  assert.deepEqual(tags, tagsSnapshot);
});

test("shouldPrune checks exact batch boundaries and disables on 0 or invalid intervals", () => {
  const hit15 = [];
  for (let turn = 0; turn <= 50; turn++) {
    if (shouldPrune(turn, 15)) hit15.push(turn);
  }
  assert.deepEqual(hit15, [15, 30, 45]);

  for (let turn = 0; turn <= 50; turn++) {
    assert.equal(shouldPrune(turn, 0), false);
    assert.equal(shouldPrune(turn, -5), false);
    assert.equal(shouldPrune(turn, 2.5), false);
    assert.equal(shouldPrune(turn, Number.NaN), false);
  }
  assert.equal(shouldPrune(0, 1), false);
  assert.equal(shouldPrune(-2, 2), false);
});

test("requestBytes returns UTF-8 byte length of JSON-serialized messages", () => {
  const messages: Message[] = [{ role: "user", content: "héllo 🚀" }];
  assert.equal(requestBytes(messages), Buffer.byteLength(JSON.stringify(messages), "utf8"));
});
