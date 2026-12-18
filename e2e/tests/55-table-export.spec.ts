import { test, expect } from "../fixtures";
import { readFile } from "node:fs/promises";

test("tables in a finished answer download as CSV; only the date table offers a calendar file", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.askTimed("x #table");
  const tables = panel.page.locator(".msg.assistant .table-actions");
  await expect(tables).toHaveCount(2);
  await expect(tables.nth(0).getByRole("button", { name: /calendar/ })).toHaveText("Add to calendar (2)");
  await expect(tables.nth(1).getByRole("button")).toHaveCount(1); // CSV only

  const [csv] = await Promise.all([panel.page.waitForEvent("download"), panel.press(tables.nth(0).getByRole("button", { name: /CSV/ }))]);
  expect(csv.suggestedFilename()).toBe("x #table table 1.csv");
  const text = (await readFile(await csv.path())).toString("utf8");
  expect(text).toBe('\uFEFFTask,Due,Notes\r\n"Essay, part 1","March 5, 2027","5%, ""final"""\r\n\'=Quiz,2027-03-09,x^2\r\n' + "Lab,03/04/2027,skipped\r\n");

  const [ics] = await Promise.all([panel.page.waitForEvent("download"), panel.press(tables.nth(0).getByRole("button", { name: /calendar/ }))]);
  expect(ics.suggestedFilename()).toBe("x #table table 1.ics");
  const cal = (await readFile(await ics.path())).toString("utf8");
  expect(cal).toContain("DTSTART;VALUE=DATE:20270305\r\n");
  expect(cal).toContain("DTSTART;VALUE=DATE:20270309\r\n");
  expect(cal).not.toContain("03/04");
  expect(panel.errors).toEqual([]);
});
