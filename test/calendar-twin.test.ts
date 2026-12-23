import { describe, expect, it } from "vitest";
import { calendarTwinOf } from "../src/todos/calendarTwin";

// Check-in openings saved both as TODOs and as calendar entries.
const EVENTS = [
  { id: "cal:a", title: "Ticket sale opens for summer festival (Main Stage)", start_at: "2037-12-17" },
  { id: "cal:b", title: "print parking permits for festival weekend", start_at: "2038-02-06" },
  { id: "cal:c", title: "Judo", start_at: "2037-11-23T07:00:00" },
];

describe("calendarTwinOf", () => {
  it("finds the same title on the same day", () => {
    expect(calendarTwinOf("Ticket sale opens for summer festival (Main Stage)", "2037-12-17", EVENTS)?.id).toBe("cal:a");
  });
  it("finds a calendar title contained in the TODO title", () => {
    expect(calendarTwinOf("Log in and print parking permits for festival weekend", "2038-02-06", EVENTS)?.id).toBe("cal:b");
  });
  it("ignores another day", () => {
    expect(calendarTwinOf("Ticket sale opens for summer festival (Main Stage)", "2037-12-18", EVENTS)).toBeUndefined();
  });
  it("ignores a short shared word", () => {
    expect(calendarTwinOf("Pack judo bag", "2037-11-23", EVENTS)).toBeUndefined();
  });
});
