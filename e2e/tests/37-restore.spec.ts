// Gemini restores the open conversation when the side panel is closed and reopened; New chat starts clean.
import { test, expect } from "../fixtures";

test("closing the panel mid-chat and reopening restores the transcript and continues the same session", async ({ ext }) => {
  const first = await ext.openPanel();
  await first.ready();
  await first.askTimed("remember apples");
  const [remote] = ext.nm("session_started", "out").map(r => r.msg.remoteSessionId);
  await first.page.close();

  const second = await ext.openPanel({ over: first.over });
  await expect(second.user.first()).toContainText("remember apples");
  await second.ready();
  expect(ext.nm("session_started", "out").at(-1)!.msg.remoteSessionId).toBe(remote);
  expect((await second.askTimed("and pears")).text).toContain("and pears");
  await expect(second.user).toHaveCount(2);
  expect(second.errors).toEqual([]);

  await second.press(second.page.locator("#new-chat"));
  await second.ready();
  await second.page.close();
  const third = await ext.openPanel({ over: first.over });
  await third.ready();
  await expect(third.user).toHaveCount(0);
});
