import { describe, expect, it } from "vitest";
import {
  describeRecurrence,
  expandRecurrence,
  parseRRule,
} from "../src/calendar/recurrence";
import { normalizeCanonicalCalendarId } from "../src/calendar/types";

describe("Calendar types & DST-safe recurrence", () => {
  it("normalizes canonical cal: IDs", () => {
    expect(normalizeCanonicalCalendarId("Football Practice")).toBe("cal:football-practice");
    expect(normalizeCanonicalCalendarId("event:dentist-checkup")).toBe("cal:dentist-checkup");
    expect(normalizeCanonicalCalendarId("cal:already-ok")).toBe("cal:already-ok");
  });

  it("preserves Europe/London wall-clock time across March BST spring-forward", () => {
    // 2037-03-29 is UK clocks forward (GMT -> BST). Thursdays at 17:00 Europe/London:
    // 2037-03-26 = 17:00Z (GMT), 2037-04-02 = 16:00Z (BST = 17:00 local).
    const occurrences = expandRecurrence(
      {
        id: "cal:football",
        start_at: "2037-03-19T17:00:00Z",
        end_at: "2037-03-19T18:00:00Z",
        all_day: false,
        timezone: "Europe/London",
        rrule: "FREQ=WEEKLY;BYDAY=TH",
        exdates: ["2037-03-26"],
      },
      "2037-03-19T00:00:00Z",
      "2037-04-10T23:59:59Z"
    );

    expect(occurrences.map((o) => o.startAt)).toEqual([
      "2037-03-19T17:00:00.000Z",
      "2037-04-02T16:00:00.000Z",
      "2037-04-09T16:00:00.000Z",
    ]);
    expect(occurrences[1]?.endAt).toBe("2037-04-02T17:00:00.000Z");
  });

  it("preserves Europe/London wall-clock time across October BST->GMT fall-back", () => {
    // 2037-10-25 is UK clocks back (BST -> GMT). Thursdays at 17:00 Europe/London:
    // 2037-10-22 = 16:00Z (BST), 2037-10-29 = 17:00Z (GMT).
    const occurrences = expandRecurrence(
      {
        id: "cal:piano",
        start_at: "2037-10-15T16:00:00Z",
        end_at: "2037-10-15T16:45:00Z",
        all_day: false,
        timezone: "Europe/London",
        rrule: "FREQ=WEEKLY;BYDAY=TH",
        exdates: [],
      },
      "2037-10-15T00:00:00Z",
      "2037-11-01T23:59:59Z"
    );

    expect(occurrences.map((o) => o.startAt)).toEqual([
      "2037-10-15T16:00:00.000Z",
      "2037-10-22T16:00:00.000Z",
      "2037-10-29T17:00:00.000Z",
    ]);
    expect(occurrences[2]?.endAt).toBe("2037-10-29T17:45:00.000Z");
  });

  it("supports MONTHLY, YEARLY, INTERVAL, COUNT, UNTIL, all-day recurrence, and human description", () => {
    expect(parseRRule("FREQ=MONTHLY;BYMONTHDAY=1;COUNT=3")).not.toBeNull();
    expect(describeRecurrence("FREQ=WEEKLY;BYDAY=TH").toLowerCase()).toContain("thu");
    const monthly = expandRecurrence(
      {
        id: "cal:rent",
        start_at: "2037-01-01",
        end_at: null,
        all_day: true,
        timezone: "Europe/London",
        rrule: "FREQ=MONTHLY;BYMONTHDAY=1;COUNT=3",
        exdates: [],
      },
      "2037-01-01",
      "2037-06-01"
    );
    expect(monthly.map((o) => o.startAt)).toEqual(["2037-01-01", "2037-02-01", "2037-03-01"]);

    const yearly = expandRecurrence(
      {
        id: "cal:anniversary",
        start_at: "2037-06-15",
        end_at: "2037-06-16",
        all_day: true,
        timezone: "Europe/London",
        rrule: "FREQ=YEARLY;INTERVAL=1;UNTIL=20390615",
        exdates: [],
      },
      "2037-01-01",
      "2040-12-31"
    );
    expect(yearly.map((o) => o.startAt)).toEqual(["2037-06-15", "2038-06-15", "2039-06-15"]);
    expect(yearly[1]?.endAt).toBe("2038-06-16");
  });
});
