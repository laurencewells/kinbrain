/**
 * Phrase-level tests for the date guard: the ways families actually write
 * dates in chat, checked against the guard's own helpers (not raw chrono).
 *
 * Phrase shapes adapted from the English tests of chrono-node
 * (github.com/wanasit/chrono, test/en/*.test.ts), MIT licence; the licence
 * text is in THIRD_PARTY_NOTICES.md. Reference dates and expected results
 * are ours.
 */
import { describe, expect, it } from "vitest";
import { bareWeekdayMentions, namesExplicitDay, weekdayMismatch } from "../src/ai/dateGuard";

const TZ = "Europe/London";
/** Saturday 5 December 2026, 10:00 London. */
const SAT = "2026-12-05T10:00:00Z";
/** Wednesday 9 December 2026, 10:00 London. */
const WED = "2026-12-09T10:00:00Z";

const bare = (text: string, now = SAT) => bareWeekdayMentions(text, now, TZ).map((m) => m.date);

describe("bare weekdays resolve to the coming one", () => {
  it.each([
    ["this Friday", ["2026-12-11"]],
    ["Friday at 4pm", ["2026-12-11"]],
    ["on Mon", ["2026-12-07"]],
    ["Tues after school", ["2026-12-08"]],
    ["Weds at 4", ["2026-12-09"]],
    ["Thurs morning", ["2026-12-10"]],
    ["Sunday lunch at Gran's", ["2026-12-06"]],
    ["midday Monday", ["2026-12-07"]],
    ["Dentist Tuesday at 9, swimming Thursday at 5", ["2026-12-08", "2026-12-10"]],
  ])("%s (said on a Saturday)", (text, want) => {
    expect(bare(text)).toEqual(want);
  });

  it("Sat night said on a Wednesday is this Saturday", () => {
    expect(bare("Sat night", WED)).toEqual(["2026-12-12"]);
  });
});

describe("phrases the guard leaves to the model", () => {
  it.each([
    "Sat night", // said on a Saturday: tonight or next week?
    "Saturday at 10", // same
    "next Friday",
    "the following Monday",
    "a week on Tuesday",
    "a fortnight on Friday",
    "every Monday",
    "from Wednesday to Thursday",
    "Friday 18th",
    "Friday the 18th",
    "Fri 18 Dec",
    "the 18th",
    "next week",
    "in two weeks",
    "tomorrow evening",
    "tonight",
    "the weekend",
  ])("%s", (text) => {
    expect(bare(text)).toEqual([]);
  });

  it("a weekday said on that same weekday is skipped on any day of the week", () => {
    expect(bare("Wednesday at 6", WED)).toEqual([]);
  });
});

describe("explicit days of the month", () => {
  it.each(["the 18th", "Friday 18th", "Fri 18 Dec", "12 Jan", "5/1", "on the 1st"])("%s names a day", (text) => {
    expect(namesExplicitDay(text, SAT, TZ)).toBe(true);
  });

  it.each(["this Friday", "tomorrow evening", "tonight", "next week", "Sat night"])("%s names no day", (text) => {
    expect(namesExplicitDay(text, SAT, TZ)).toBe(false);
  });
});

describe("weekday mismatch", () => {
  it("offers the named weekday's next two dates", () => {
    expect(weekdayMismatch("2026-12-10", "dentist Friday at 4pm", SAT, TZ)).toEqual({
      named: ["Friday"],
      options: ["Friday 2026-12-11", "Friday 2026-12-18"],
    });
  });

  it("reads UK abbreviations chrono doesn't know (Tues, Weds)", () => {
    expect(weekdayMismatch("2026-12-10", "tues 9am", SAT, TZ)?.named).toEqual(["Tuesday"]);
    expect(weekdayMismatch("2026-12-10", "Weds at 4", SAT, TZ)?.named).toEqual(["Wednesday"]);
  });

  it("counts both ends of a range", () => {
    expect(weekdayMismatch("2026-12-11", "from Wednesday to Thursday", SAT, TZ)?.named).toEqual(["Wednesday", "Thursday"]);
    expect(weekdayMismatch("2026-12-10", "from Wednesday to Thursday", SAT, TZ)).toBeNull();
  });

  it("counts every weekday in a choice", () => {
    expect(weekdayMismatch("2026-12-09", "Monday or Tuesday", SAT, TZ)?.named).toEqual(["Monday", "Tuesday"]);
  });

  it("today counts as the named weekday", () => {
    expect(weekdayMismatch("2026-12-05", "Saturday at 10", SAT, TZ)).toBeNull();
    expect(weekdayMismatch("2026-12-12", "Saturday at 10", SAT, TZ)).toBeNull();
  });

  it.each(["tomorrow and Friday", "next week", "Friday 18th", "the 18th", "tomorrow evening"])(
    "stays out of the way for %s",
    (text) => {
      expect(weekdayMismatch("2026-12-15", text, SAT, TZ)).toBeNull();
    }
  );
});
