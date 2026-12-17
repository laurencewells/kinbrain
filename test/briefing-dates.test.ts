import { describe, expect, it } from "vitest";
import {
  formatBriefingDay,
  formatBriefingWhen,
  formatClock,
  formatLongDate,
  humaniseDates,
} from "../src/utils/humanDates";

const TZ = "Europe/London";
const TODAY = "2026-12-05"; // Saturday

describe("briefing dates", () => {
  it("labels today, tomorrow and other days", () => {
    expect(formatBriefingDay("2026-12-05", TODAY)).toBe("Today");
    expect(formatBriefingDay("2026-12-06", TODAY)).toBe("Tomorrow");
    expect(formatBriefingDay("2026-12-04", TODAY)).toBe("Yesterday");
    expect(formatBriefingDay("2026-12-09", TODAY)).toBe("Wed 9 Dec");
    expect(formatBriefingDay("2027-01-04", TODAY)).toBe("Mon 4 Jan 2027");
  });

  it("formats clocks", () => {
    expect(formatClock(9, 30)).toBe("9:30am");
    expect(formatClock(18, 0)).toBe("6pm");
    expect(formatClock(12, 0)).toBe("12pm");
    expect(formatClock(0, 5)).toBe("12:05am");
  });

  it("formats the greeting date", () => {
    expect(formatLongDate(TODAY)).toBe("Saturday 5 December");
    expect(formatLongDate("2027-01-02", TODAY)).toBe("Saturday 2 January 2027");
  });

  it("shows timed events in local time", () => {
    const at = (start_at: string, end_at: string | null = null) =>
      formatBriefingWhen({ start_at, end_at, all_day: false }, TZ, TODAY);
    expect(at("2026-12-06T09:30:00.000Z")).toBe("Tomorrow 9:30am");
    expect(at("2026-12-09T18:00:00.000Z", "2026-12-09T19:00:00.000Z")).toBe("Wed 9 Dec 6–7pm");
    expect(at("2026-12-12T11:45:00.000Z", "2026-12-12T14:00:00.000Z")).toBe(
      "Sat 12 Dec 11:45am–2pm"
    );
    // BST: 18:00Z is 7pm local in July.
    expect(
      formatBriefingWhen(
        { start_at: "2027-07-15T18:00:00.000Z", end_at: null, all_day: false },
        TZ,
        TODAY
      )
    ).toBe("Thu 15 Jul 2027 7pm");
    // Late UTC can be the next local day elsewhere.
    expect(
      formatBriefingWhen(
        { start_at: "2026-12-05T23:30:00.000Z", end_at: null, all_day: false },
        "Europe/Berlin",
        TODAY
      )
    ).toBe("Tomorrow 12:30am");
  });

  it("shows all-day events as dates", () => {
    const allDay = (start_at: string, end_at: string | null = null) =>
      formatBriefingWhen({ start_at, end_at, all_day: true }, TZ, TODAY);
    expect(allDay("2026-12-08")).toBe("Tue 8 Dec");
    expect(allDay("2026-12-08", "2026-12-08")).toBe("Tue 8 Dec");
    expect(allDay("2026-12-07", "2026-12-09")).toBe("Mon 7 Dec – Wed 9 Dec");
  });

  it("humanises ISO in outbound text but leaves ids and URLs alone", () => {
    const now = "2026-12-05T07:30:00Z";
    const h = (t: string) => humaniseDates(t, now, TZ);
    expect(h("- 2026-12-06T09:30:00.000Z — Bootcamp")).toBe("- Tomorrow 9:30am — Bootcamp");
    expect(h("- 2026-12-09T18:00:00.000Z → 2026-12-09T19:00:00.000Z — Gym")).toBe(
      "- Wed 9 Dec 6–7pm — Gym"
    );
    expect(h("Bill (2026-11-28, 7 days ago)")).toBe("Bill (Sat 28 Nov, 7 days ago)");
    expect(h("Pay it (due 2026-12-05)")).toBe("Pay it (due today)");
    expect(h("Booked for 2026-12-08T09:00 at the office")).toBe(
      "Booked for Tue 8 Dec 9am at the office"
    );
    expect(h("See cal:dentist-2026-12-08 or https://x.uk/2026-12-08/a")).toBe(
      "See cal:dentist-2026-12-08 or https://x.uk/2026-12-08/a"
    );
    expect(h("On 2026-12-06, you are at the London Office.")).toBe(
      "Tomorrow, you are at the London Office."
    );
    expect(h("See you on 2026-12-05!")).toBe("See you today!");
    expect(h("Nothing here 2026-13-45")).toBe("Nothing here 2026-13-45");
  });
});
