import { describe, expect, it } from "vitest";
import { fixWeekdays } from "../src/ai/weekdays";

const now = new Date("2026-12-04T10:00:00Z"); // Friday

describe("fixWeekdays", () => {
  it("rewrites a wrong weekday keeping the writer's style", () => {
    const { text, fixes } = fixWeekdays("Poppy's dentist on Tuesday, December 9 and Fri 8 Dec.", now);
    expect(text).toBe("Poppy's dentist on Wednesday, December 9 and Tue 8 Dec.");
    expect(fixes).toHaveLength(2);
  });

  it("handles lowercase and parenthesised dates", () => {
    expect(fixWeekdays("see you saturday (6th December)", now).text).toBe("see you sunday (6th December)");
  });

  it("leaves correct and date-less weekdays alone", () => {
    const s = "Tuesday, December 8 at 3:30. Swimming moves to Thursday.";
    expect(fixWeekdays(s, now)).toEqual({ text: s, fixes: [] });
  });
});
