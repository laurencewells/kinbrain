import { describe, expect, it } from "vitest";
import {
  formatBriefingDay,
  formatBriefingWhen,
  formatClock,
  formatLongDate,
  humaniseDates,
} from "../src/utils/humanDates";

const TZ = "Europe/London";
const TODAY = "2037-11-07"; // Saturday

describe("briefing dates", () => {
  it("labels today, tomorrow and other days", () => {
    expect(formatBriefingDay("2037-11-07", TODAY)).toBe("Today");
    expect(formatBriefingDay("2037-11-08", TODAY)).toBe("Tomorrow");
    expect(formatBriefingDay("2037-11-06", TODAY)).toBe("Yesterday");
    expect(formatBriefingDay("2037-11-11", TODAY)).toBe("Wed 11 Nov");
    expect(formatBriefingDay("2038-01-04", TODAY)).toBe("Mon 4 Jan 2038");
  });

  it("formats clocks", () => {
    expect(formatClock(9, 30)).toBe("9:30am");
    expect(formatClock(18, 0)).toBe("6pm");
    expect(formatClock(12, 0)).toBe("12pm");
    expect(formatClock(0, 5)).toBe("12:05am");
  });

  it("formats the greeting date", () => {
    expect(formatLongDate(TODAY)).toBe("Saturday 7 November");
    expect(formatLongDate("2038-01-02", TODAY)).toBe("Saturday 2 January 2038");
  });

  it("shows timed events in local time", () => {
    const at = (start_at: string, end_at: string | null = null) =>
      formatBriefingWhen({ start_at, end_at, all_day: false }, TZ, TODAY);
    expect(at("2037-11-08T09:30:00.000Z")).toBe("Tomorrow 9:30am");
    expect(at("2037-11-11T18:00:00.000Z", "2037-11-11T19:00:00.000Z")).toBe("Wed 11 Nov 6–7pm");
    expect(at("2037-11-14T11:45:00.000Z", "2037-11-14T14:00:00.000Z")).toBe(
      "Sat 14 Nov 11:45am–2pm"
    );
    // BST: 18:00Z is 7pm local in July.
    expect(
      formatBriefingWhen(
        { start_at: "2038-06-17T18:00:00.000Z", end_at: null, all_day: false },
        TZ,
        TODAY
      )
    ).toBe("Thu 17 Jun 2038 7pm");
    // Late UTC can be the next local day elsewhere.
    expect(
      formatBriefingWhen(
        { start_at: "2037-11-07T23:30:00.000Z", end_at: null, all_day: false },
        "Europe/Berlin",
        TODAY
      )
    ).toBe("Tomorrow 12:30am");
  });

  it("shows all-day events as dates", () => {
    const allDay = (start_at: string, end_at: string | null = null) =>
      formatBriefingWhen({ start_at, end_at, all_day: true }, TZ, TODAY);
    expect(allDay("2037-11-10")).toBe("Tue 10 Nov");
    expect(allDay("2037-11-10", "2037-11-10")).toBe("Tue 10 Nov");
    expect(allDay("2037-11-09", "2037-11-11")).toBe("Mon 9 Nov – Wed 11 Nov");
  });

  it("humanises ISO in outbound text but leaves ids and URLs alone", () => {
    const now = "2037-11-07T07:30:00Z";
    const h = (t: string) => humaniseDates(t, now, TZ);
    expect(h("- 2037-11-08T09:30:00.000Z — Yoga")).toBe("- Tomorrow 9:30am — Yoga");
    expect(h("- 2037-11-11T18:00:00.000Z → 2037-11-11T19:00:00.000Z — Judo")).toBe(
      "- Wed 11 Nov 6–7pm — Judo"
    );
    expect(h("Bill (2037-10-31, 7 days ago)")).toBe("Bill (Sat 31 Oct, 7 days ago)");
    expect(h("Pay it (due 2037-11-07)")).toBe("Pay it (due today)");
    expect(h("Booked for 2037-11-10T09:00 at the office")).toBe(
      "Booked for Tue 10 Nov 9am at the office"
    );
    expect(h("See cal:dentist-2037-11-10 or https://x.uk/2037-11-10/a")).toBe(
      "See cal:dentist-2037-11-10 or https://x.uk/2037-11-10/a"
    );
    expect(h("On 2037-11-08, you are at the Bristol Office.")).toBe(
      "Tomorrow, you are at the Bristol Office."
    );
    expect(h("See you on 2037-11-07!")).toBe("See you today!");
    expect(h("Nothing here 2037-13-45")).toBe("Nothing here 2037-13-45");
  });
});
