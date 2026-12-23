import { describe, expect, it } from "vitest";
import { buildFacts, factSourcesFor, renderFactTable } from "../src/briefing/facts";
import type { CalendarOccurrence } from "../src/calendar/types";
import { occ } from "./helpers/briefingOcc";
import { formatTimeRange } from "../src/utils/humanDates";

const TZ = "Europe/London";
const NAMES: Record<string, string> = {
  "person:rebecca": "Rebecca Kendall",
  "person:tilly": "Tilly Kendall",
  "person:matthew": "Matthew Kendall",
  "person:nadia": "Nadia Rowan",
};
const HOUSEHOLD = new Set(["person:rebecca", "person:tilly", "person:matthew"]);

const EYE = occ({
  title: "Adult Hearing Test",
  start_at: "2037-11-12T14:20:00Z",
  end_at: "2037-11-12T14:50:00Z",
  location: "Clearsound Fernley",
  people: [["person:rebecca", "ATTENDS"]],
});

const build = (occurrences: CalendarOccurrence[]) =>
  buildFacts({
    occurrences,
    todos: [],
    flags: [],
    household: HOUSEHOLD,
    nameOf: (id) => NAMES[id] ?? id,
    tz: TZ,
  });

describe("formatTimeRange", () => {
  it("gives local clock ranges without the day", () => {
    expect(formatTimeRange({ start_at: "2037-11-11T18:00:00Z", end_at: "2037-11-11T18:45:00Z", all_day: false }, TZ)).toBe("6–6:45pm");
    expect(formatTimeRange({ start_at: "2037-11-12T14:20:00Z", end_at: null, all_day: false }, TZ)).toBe("2:20pm");
    expect(formatTimeRange({ start_at: "2037-11-12T11:00:00Z", end_at: "2037-11-12T12:30:00Z", all_day: false }, TZ)).toBe("11am–12:30pm");
    expect(formatTimeRange({ start_at: "2037-11-12", end_at: null, all_day: true }, TZ)).toBe("");
  });
});

describe("buildFacts", () => {
  it("uses local time, not UTC, in summer", () => {
    const [f] = build([occ({ title: "Hearing Test", start_at: "2037-05-13T13:20:00Z", people: [["person:rebecca", "ATTENDS"]] })]);
    expect(f!.date).toBe("2037-05-13");
    expect(f!.start).toBe("14:20");
  });

  it("names the people on an entry with their role, outsiders included", () => {
    const facts = build([
      EYE,
      occ({
        title: "Swimming",
        start_at: "2037-11-12T17:00:00Z",
        people: [
          ["person:tilly", "ATTENDS"],
          ["person:matthew", "DRIVES_TO"],
          ["person:nadia", "ATTENDS"],
        ],
      }),
    ]);
    expect(facts[0]!.id).toBe("F1");
    expect(facts[0]!.people).toEqual([{ id: "person:rebecca", name: "Rebecca", role: "attending" }]);
    expect(facts[1]!.people).toEqual([
      { id: "person:tilly", name: "Tilly", role: "attending" },
      { id: "person:matthew", name: "Matthew", role: "driving" },
      { id: "person:nadia", name: "Nadia", role: "attending" },
    ]);
  });

  it("gives a multi-day all-day trip its inclusive end date", () => {
    const [f] = build([occ({ title: "Spain", start_at: "2037-11-09", end_at: "2037-11-13", people: [["person:rebecca", "ATTENDS"]] })]);
    expect(f!.date).toBe("2037-11-09");
    expect(f!.endDate).toBe("2037-11-13");
    expect(f!.start).toBeUndefined();
  });

  it("numbers to-dos T and flags X after the entries", () => {
    const facts = buildFacts({
      occurrences: [EYE],
      todos: [{ id: "todo:1", title: "Return Becca's library books", due_date: null, assignee_person_id: "person:matthew" } as never],
      flags: [{ kind: "clash", text: "Judo clashes with PTA" }],
      household: HOUSEHOLD,
      nameOf: (id) => NAMES[id] ?? id,
      tz: TZ,
    });
    expect(facts.map((f) => f.id)).toEqual(["F1", "T1", "X1"]);
    expect(facts[1]!.people).toEqual([{ id: "person:matthew", name: "Matthew", role: "assigned" }]);
    expect(facts[2]!.text).toBe("Judo clashes with PTA");
  });
});

describe("renderFactTable", () => {
  it("one line per fact", () => {
    expect(renderFactTable(build([EYE]))).toBe("F1 | 2037-11-12 | 14:20–14:50 | Adult Hearing Test | Clearsound Fernley | Rebecca (attending)");
  });
});

describe("factSourcesFor", () => {
  it("never gives the writer what the briefing settings hide", () => {
    const todos = [{ id: "todo:1" } as never];
    expect(factSourcesFor({ includeCalendar: false, includeTodos: true }, [EYE], todos)).toEqual({ occurrences: [], todos });
    expect(factSourcesFor({ includeCalendar: true, includeTodos: false }, [EYE], todos)).toEqual({ occurrences: [EYE], todos: [] });
  });
});
