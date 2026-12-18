import { test } from "node:test";
import assert from "node:assert/strict";
import { toCsv, toIcs } from "../export.js";

const NOW = new Date("2027-01-02T03:04:05Z");
const lines = (s) => s.text.split("\r\n");

test("CSV: BOM, CRLF, quoting and doubled quotes", () => {
  const csv = toCsv([["A", "B"], ["x,y", 'say "hi"'], ["two\nlines", "é"]]);
  assert.equal(csv, '\uFEFFA,B\r\n"x,y","say ""hi"""\r\n"two\nlines",é\r\n');
});

test("CSV: formula-looking cells get a leading apostrophe", () => {
  const csv = toCsv([["h"], ["=1+1"], ["+1"], ["-1"], ["@x"], ["\tx"], ["\rx"], ["a=b"]]);
  assert.deepEqual(csv.split("\r\n").slice(1, 5), ["'=1+1", "'+1", "'-1", "'@x"]);
  assert.ok(csv.includes("\"'\rx\""));
  assert.ok(csv.includes("a=b"));
});

test("ICS: all-day, timed, end time, Time column and skipped rows", () => {
  const ics = toIcs([
    ["Date", "Time", "Item", "Details"],
    ["2027-03-05", "", "Essay", "5%; bring, notes"],
    ["2027-03-09", "14:30", "Quiz", ""],
    ["2027-12-31 23:30", "", "Party", ""],
    ["03/04/2027", "", "Ambiguous", ""],
    ["soon", "", "Vague", ""],
  ], NOW);
  assert.equal(ics.count, 3);
  const l = lines(ics);
  assert.equal(l[0], "BEGIN:VCALENDAR");
  assert.ok(l.includes("PRODID:-//AI Side Panel//Table//EN"));
  assert.ok(l.includes("DTSTART;VALUE=DATE:20270305") && l.includes("DTEND;VALUE=DATE:20270306"));
  assert.ok(l.includes("DTSTART:20270309T143000") && l.includes("DTEND:20270309T153000"));
  assert.ok(l.includes("DTSTART:20271231T233000") && l.includes("DTEND:20280101T003000"));
  assert.ok(l.includes("DTSTAMP:20270102T030405Z"));
  assert.ok(l.includes("DESCRIPTION:Details: 5%\\; bring\\, notes"));
  assert.ok(!ics.text.includes("Ambiguous") && !ics.text.includes("Vague"));
  assert.ok(l.some((x) => /^UID:[0-9a-f-]{36}@ai-side-panel$/.test(x)));
  assert.ok(ics.text.endsWith("END:VCALENDAR\r\n"));
});

test("ICS: Start/End pair, English dates, month ends, summary choice", () => {
  const ics = toIcs([
    ["When", "Start", "End", "Where", "What"],
    ["5 March 2027", "09:00", "10:30", "Room 1", "Lecture"],
    ["Feb 28 2028", "", "", "", "Leap"],
    ["Mar 5th, 2027", "", "", "", "Ordinal"],
    ["2027-02-30", "", "", "", "Bad day"],
  ], NOW);
  assert.equal(ics.count, 3);
  const l = lines(ics);
  assert.ok(l.includes("DTSTART:20270305T090000") && l.includes("DTEND:20270305T103000"));
  assert.ok(l.includes("SUMMARY:Lecture") && l.includes("DESCRIPTION:Where: Room 1"));
  assert.ok(l.includes("DTEND;VALUE=DATE:20280229")); // 2028 is a leap year
  assert.ok(!ics.text.includes("Bad day"));
});

test("ICS: no date column or no parseable row means no calendar", () => {
  assert.equal(toIcs([["Name", "Score"], ["Ana", "2027-01-01"]]), null);
  assert.equal(toIcs([["Item", "Updated"], ["Ana", "2027-01-01"]]), null);
  assert.equal(toIcs([["Due date", "Item"], ["2027-01-01", "x"]]).count, 1);
  assert.equal(toIcs([["Date", "Item"], ["03/04/2027", "x"]]), null);
});

test("ICS: lines fold at 75 octets without splitting a character, and unfold back", () => {
  const long = "é".repeat(100) + "日本語".repeat(30);
  const ics = toIcs([["Date", "Item"], ["2027-03-05", long]], NOW);
  const raw = ics.text.split("\r\n");
  for (const x of raw) assert.ok(new TextEncoder().encode(x).length <= 75, x);
  assert.ok(raw.some((x) => x.startsWith(" ")));
  const unfolded = ics.text.replace(/\r\n /g, "");
  assert.ok(unfolded.includes(`SUMMARY:${long}`));
});
