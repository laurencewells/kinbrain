import { describe, expect, it } from "vitest";
import { describeRrule, localiseInstants, localWhen } from "../src/ai/slim";

describe("slim read payloads", () => {
  it("shows local wall-clock with the weekday, summer time included", () => {
    expect(localWhen("2027-07-15T18:00:00Z", "2027-07-15T19:30:00Z", false, "Europe/London")).toBe("Thu 2027-07-15 19:00-20:30");
    expect(localWhen("2026-12-09T17:00:00.000Z", null, false, "Europe/London")).toBe("Wed 2026-12-09 17:00");
    expect(localWhen("2026-12-11", null, true, "Europe/London")).toBe("Fri 2026-12-11 all day");
    expect(localWhen("2026-12-24", "2026-12-26", true, "Europe/London")).toBe("Thu 2026-12-24 to Sat 2026-12-26 all day");
    expect(localWhen("2026-12-31T23:00:00Z", "2027-01-01T01:00:00Z", false, "Europe/London")).toBe("Thu 2026-12-31 23:00 to Fri 2027-01-01 01:00");
  });

  it("summarises common rules and keeps unusual ones as written", () => {
    expect(describeRrule("FREQ=WEEKLY;BYDAY=WE")).toBe("weekly Wed");
    expect(describeRrule("FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH")).toBe("every 2 weeks Mon, Thu");
    expect(describeRrule("FREQ=DAILY")).toBe("daily");
    expect(describeRrule("FREQ=MONTHLY;BYMONTHDAY=1")).toBe("FREQ=MONTHLY;BYMONTHDAY=1");
    expect(describeRrule("FREQ=WEEKLY;BYDAY=WE;UNTIL=20270301T000000Z")).toBe("FREQ=WEEKLY;BYDAY=WE;UNTIL=20270301T000000Z");
    expect(describeRrule(null)).toBeUndefined();
  });

  it("localises UTC instants in search snippets", () => {
    expect(localiseInstants("EVENT: Poppy dentist (2026-12-08T15:30:00Z → 2026-12-08T16:00:00Z)", "Europe/London")).toBe(
      "EVENT: Poppy dentist (Tue 2026-12-08 15:30 → Tue 2026-12-08 16:00)"
    );
  });
});
