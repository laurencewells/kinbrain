import { describe, expect, it } from "vitest";
import { capSnapshot, findNearDuplicates } from "../src/feedback/snapshot";
import type { MistakeSnapshot } from "../src/feedback/types";

describe("findNearDuplicates", () => {
  it("finds a reworded entry a day apart, not one far away or unrelated", () => {
    const base = [{ id: "a", title: "Hearing test Tilly", start_at: "2037-12-10T09:00:00Z" }];
    const candidates = [
      ...base,
      { id: "b", title: "Tilly hearing test", start_at: "2037-12-11T09:00:00Z" },
      { id: "c", title: "Hearing test Tilly", start_at: "2037-12-20T09:00:00Z" },
      { id: "d", title: "Swimming", start_at: "2037-12-10T09:00:00Z" },
    ];
    expect(findNearDuplicates(base, candidates)).toEqual(["b"]);
  });

  it("treats one title containing the other as a duplicate", () => {
    const base = [{ id: "a", title: "Dentist", start_at: "2037-12-10" }];
    const candidates = [{ id: "b", title: "Dentist appointment for Viv", start_at: "2037-12-12" }];
    expect(findNearDuplicates(base, candidates)).toEqual(["b"]);
  });
});

describe("capSnapshot", () => {
  it("keeps the snapshot under the byte cap by dropping the oldest messages", () => {
    const messages = Array.from({ length: 500 }, (_, i) => ({
      id: `m${i}`,
      role: "user" as const,
      senderName: "Viv",
      text: "x".repeat(500),
      createdAt: new Date(Date.UTC(2037, 11, 1, 0, i)).toISOString(),
    }));
    const snap: MistakeSnapshot = {
      takenAt: "2037-12-09T10:00:00Z",
      timezone: "Europe/London",
      today: "2037-12-09",
      messages,
      briefing: null,
      events: [],
      todos: [],
    };
    const capped = capSnapshot(snap);
    expect(new TextEncoder().encode(JSON.stringify(capped)).length).toBeLessThanOrEqual(65536);
    expect(capped.messages.at(-1)?.id).toBe("m499");
  });
});
