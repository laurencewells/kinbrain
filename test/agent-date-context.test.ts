import { describe, expect, it } from "vitest";
import { buildDateContext } from "../src/ai/agent";
import { geminiOpToCalendarProposalOp } from "../src/calendar/types";

describe("buildDateContext", () => {
  it("states today's local weekday, date and year", () => {
    const text = buildDateContext("2037-12-04T10:00:00Z", "Europe/London");
    expect(text).toContain("Today is Friday 4 December 2037");
    expect(text).toContain("Europe/London");
    expect(text).toContain("UTC+00:00");
  });

  it("lists the next 14 days with correct weekdays", () => {
    const text = buildDateContext("2037-12-04T10:00:00Z", "Europe/London");
    expect(text).toContain("Sat 2037-12-05");
    expect(text).toContain("Sun 2037-12-06");
    expect(text).toContain("Tue 2037-12-08");
    expect(text).toContain("Thu 2037-12-10");
    expect(text).toContain("Fri 2037-12-18");
    expect(text).not.toContain("2037-12-19");
  });

  it("uses the local date, not the UTC date, near midnight", () => {
    // 23:30 UTC on 30 June is 00:30 on 1 July in London (BST).
    const text = buildDateContext("2037-06-30T23:30:00Z", "Europe/London");
    expect(text).toContain("Today is Wednesday 1 July 2037");
    expect(text).toContain("UTC+01:00");
  });

  it("crosses the year boundary", () => {
    const text = buildDateContext("2037-12-28T09:00:00Z", "Europe/London");
    expect(text).toContain("Fri 2038-01-01");
  });

  it("states the no-year rule", () => {
    const text = buildDateContext("2037-12-04T10:00:00Z", "Europe/London");
    expect(text).toMatch(/no year.*next occurrence/i);
  });

  it("falls back to Europe/London for an invalid timezone", () => {
    const text = buildDateContext("2037-12-04T10:00:00Z", "Not/AZone");
    expect(text).toContain("Today is Friday 4 December 2037");
  });
});

describe("geminiOpToCalendarProposalOp reschedule", () => {
  it("treats instanceDate as recurrenceInstanceDate so only one occurrence moves", () => {
    const res = geminiOpToCalendarProposalOp({
      op: "reschedule",
      id: "cal:swimming",
      start_at: "2037-12-10T17:00:00Z",
      instanceDate: "2037-12-09",
    });
    expect(res.ok).toBe(true);
    if (res.ok && res.op.op === "reschedule") {
      expect(res.op.recurrenceInstanceDate).toBe("2037-12-09");
    }
  });

  it("prefers recurrenceInstanceDate when both are given", () => {
    const res = geminiOpToCalendarProposalOp({
      op: "reschedule",
      id: "cal:swimming",
      start_at: "2037-12-10T17:00:00Z",
      recurrenceInstanceDate: "2037-12-09",
      instanceDate: "2037-12-16",
    });
    expect(res.ok && res.op.op === "reschedule" && res.op.recurrenceInstanceDate).toBe("2037-12-09");
  });
});
