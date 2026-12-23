import { describe, expect, it } from "vitest";
import { atLocal, bareWeekdayDates, daysFromNow, nextWeekday, sameWeekdayDates, thisWeekend } from "./dates";

const fri = { now: new Date("2037-12-04T10:00:00Z"), tz: "Europe/London" };
const sat = { now: new Date("2037-12-05T10:00:00Z"), tz: "Europe/London" };
const sun = { now: new Date("2037-12-06T10:00:00Z"), tz: "Europe/London" };

describe("dates", () => {
  it("nextWeekday is strictly after today", () => {
    expect(nextWeekday(fri, "sat")).toBe("2037-12-05");
    expect(nextWeekday(fri, "fri")).toBe("2037-12-11");
    expect(nextWeekday(fri, "mon")).toBe("2037-12-07");
  });
  it("bareWeekdayDates: a bare weekday on that same day may mean today or next week", () => {
    expect(bareWeekdayDates(fri, "sat")).toEqual(["2037-12-05"]);
    expect(bareWeekdayDates(sat, "sat")).toEqual(["2037-12-05", "2037-12-12"]);
  });
  it("thisWeekend", () => {
    expect(thisWeekend(fri)).toEqual({ sat: "2037-12-05", sun: "2037-12-06" });
    expect(thisWeekend(sat).sat).toBe("2037-12-05");
    expect(thisWeekend(sun)).toEqual({ sat: "2037-12-05", sun: "2037-12-06" });
  });
  it("daysFromNow", () => {
    expect(daysFromNow(fri, 3)).toBe("2037-12-07");
  });
  it("atLocal converts BST and GMT to UTC", () => {
    expect(atLocal("2037-07-01", "15:00")).toBe("2037-07-01T14:00:00.000Z");
    expect(atLocal("2037-12-01", "15:00")).toBe("2037-12-01T15:00:00.000Z");
  });
  it("uses tz for local today near midnight", () => {
    const late = { now: new Date("2037-07-01T23:30:00Z"), tz: "Europe/London" };
    expect(daysFromNow(late, 0)).toBe("2037-07-02");
  });
});

describe("sameWeekdayDates", () => {
  const at = (iso: string) => ({ now: new Date(iso), tz: "Europe/London" });
  it("today counts while the time is still ahead; next week always does", () => {
    expect(sameWeekdayDates(at("2037-12-06T00:35:00Z"), "17:00")).toEqual(["2037-12-06", "2037-12-13"]);
    expect(sameWeekdayDates(at("2037-12-06T18:00:00Z"), "17:00")).toEqual(["2037-12-13"]);
  });
});
