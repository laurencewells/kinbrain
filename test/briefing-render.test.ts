import { describe, expect, it } from "vitest";
import { greeting, renderBody } from "../src/briefing/render";
import type { CalendarOccurrence } from "../src/calendar/types";
import { occ } from "./helpers/briefingOcc";

const TZ = "Europe/London";
const TODAY = "2026-12-09";
const NAMES: Record<string, string> = {
  "person:rebecca": "Rebecca Kendall",
  "person:rosie": "Rosie Kendall",
  "person:matthew": "Matthew Kendall",
};
const HOUSEHOLD = new Set(Object.keys(NAMES));
const ME = "person:matthew";

const groom = (dog: string, at: string) =>
  occ({ title: `${dog} (Grooming)`, start_at: at, end_at: at.replace(/T(\d\d)/, (_m, h: string) => `T${String(Number(h) + 1).padStart(2, "0")}`), location: "12 Elm Road" });

/** The household's calendar behind the 2026-12-09 briefing. */
const KENDALL: CalendarOccurrence[] = [
  occ({ title: "Functional Strength (GymCo)", start_at: "2026-12-09T18:00:00Z", end_at: "2026-12-09T18:45:00Z", location: "GymCo Central", people: [[ME, "ATTENDS"]] }),
  occ({ title: "PTA Fundraising Committee", start_at: "2026-12-09T18:00:00Z", end_at: "2026-12-09T20:00:00Z", location: "Microsoft Teams", people: [[ME, "ATTENDS"]] }),
  occ({ title: "JMS Xmas Party", start_at: "2026-12-11T19:00:00Z", end_at: "2026-12-11T23:00:00Z", location: "The Robin Hood, Overseal", people: [[ME, "ATTENDS"]] }),
  occ({ title: "Adult Eye Test", start_at: "2026-12-10T14:20:00Z", location: "Specsavers Ashby de la Zouch", people: [["person:rebecca", "ATTENDS"]] }),
  groom("Biscuit", "2026-12-09T09:00:00Z"),
  groom("Pepper", "2026-12-09T12:00:00Z"),
  groom("Rolo", "2026-12-09T15:00:00Z"),
  groom("Bramble", "2026-12-10T09:00:00Z"),
  groom("Pip", "2026-12-10T12:00:00Z"),
  occ({ title: "Dog Walker (Flo & Holly)", start_at: "2026-12-10T13:00:00Z", end_at: "2026-12-10T13:30:00Z" }),
];

const render = (occurrences: CalendarOccurrence[], recipientId: string | null = ME) =>
  renderBody({
    occurrences,
    recipientId,
    household: HOUSEHOLD,
    nameOf: (id) => NAMES[id] ?? id,
    today: TODAY,
    tz: TZ,
    todos: { yours: ["Help Becca with her tax return"], shared: ["Shared, urgent: Transfer money for JMS Xmas party to Jacob"], laterShared: 2 },
    deadlines: [],
    overdue: [],
    pending: { count: 0, lines: [] },
    shopping: ["Gym item for Jacob", "Knitting kit / yarn for Mum"],
    projects: ["Kinbrain AI", "Rung2"],
    includeCalendar: true,
  });

const block = (lines: string[], heading: string): string[] => {
  const i = lines.indexOf(heading);
  if (i < 0) return [];
  const out = [heading];
  for (const l of lines.slice(i + 1)) {
    if (!l.trim()) break;
    out.push(l);
  }
  return out;
};

describe("renderBody", () => {
  const lines = render(KENDALL);

  it("renders today in plain sentences, the groomer's visits on one line", () => {
    expect(block(lines, "Today")).toEqual([
      "Today",
      "• 6–6:45pm Functional Strength at GymCo Central",
      "• 6–8pm PTA Fundraising Committee on Microsoft Teams",
      "• Grooming at 12 Elm Road: Biscuit 9am, Pepper 12pm, Rolo 3pm",
    ]);
  });

  it("puts other people's plans under their name", () => {
    expect(block(lines, "Tomorrow")).toEqual([
      "Tomorrow",
      "• Rebecca: Adult Eye Test 2:20pm at Specsavers Ashby de la Zouch",
      "• Grooming at 12 Elm Road: Bramble 9am, Pip 12pm",
      "• 1–1:30pm Dog Walker (Flo & Holly)",
    ]);
  });

  it("dates later entries so they read as Fri 11 Dec", () => {
    expect(block(lines, "Later this week")).toEqual(["Later this week", "• 2026-12-11, 7–11pm JMS Xmas Party at The Robin Hood, Overseal"]);
  });

  it("ends with to-dos, shopping and projects as short lines", () => {
    expect(block(lines, "To do")).toEqual([
      "To do",
      "• Help Becca with her tax return",
      "• Shared, urgent: Transfer money for JMS Xmas party to Jacob",
      "• …and 2 more later (send /todo)",
    ]);
    expect(lines).toContain("Shopping: Gym item for Jacob, Knitting kit / yarn for Mum");
    expect(lines).toContain("On the go: Kinbrain AI, Rung2");
  });

  it("has no brackets and is shorter than the old briefing (24 lines)", () => {
    expect(lines.join("\n")).not.toContain("[");
    expect(lines.filter((l) => l.trim()).length).toBeLessThan(24);
  });

  it("says who is driving in words", () => {
    const swim = occ({
      title: "Swimming",
      start_at: "2026-12-09T17:00:00Z",
      location: "Leisure Centre",
      people: [["person:rosie", "ATTENDS"], [ME, "DRIVES_TO"]],
    });
    expect(render([swim])).toContain("• 5pm Swimming at Leisure Centre, you're driving Rosie");
    const other = occ({
      title: "Swimming",
      start_at: "2026-12-09T17:00:00Z",
      location: "Leisure Centre",
      people: [["person:rosie", "ATTENDS"], ["person:rebecca", "DRIVES_TO"]],
    });
    expect(render([other])).toContain("• Rosie: Swimming 5pm at Leisure Centre, Rebecca driving");
  });

  it("names everyone and never says 'you' without a reader", () => {
    const text = render(KENDALL, null).join("\n");
    expect(text).toContain("• Matthew: Functional Strength 6–6:45pm at GymCo Central");
    expect(text).toContain("• Rebecca: Adult Eye Test 2:20pm");
    expect(text).not.toMatch(/\byou\b/i);
  });

  it("shows a trip that started before today as away until", () => {
    const trip = occ({ title: "Spain", start_at: "2026-12-07", end_at: "2026-12-11", people: [["person:rebecca", "ATTENDS"]] });
    expect(block(render([trip]), "Today")).toEqual(["Today", "• Rebecca: Spain (away until 2026-12-11)"]);
  });

  it("caps later this week at 6 lines", () => {
    const many = Array.from({ length: 8 }, (_, i) => occ({ title: `Thing ${i}`, start_at: `2026-12-12T${String(9 + i).padStart(2, "0")}:00:00Z` }));
    const later = block(render(many), "Later this week");
    expect(later).toHaveLength(8);
    expect(later[7]).toBe("• …and 2 more");
  });

  it("says so when there is nothing at all", () => {
    expect(
      renderBody({
        occurrences: [],
        recipientId: ME,
        household: HOUSEHOLD,
        nameOf: (id) => id,
        today: TODAY,
        tz: TZ,
        todos: { yours: [], shared: [], laterShared: 0 },
        deadlines: [],
        overdue: [],
        pending: { count: 0, lines: [] },
        shopping: [],
        projects: [],
        includeCalendar: true,
      })
    ).toEqual(["", "Nothing planned for today yet. Have a great day!"]);
  });
});

describe("greeting", () => {
  it("is short and dated", () => {
    expect(greeting("Matthew", TODAY)).toBe("Morning Matthew, it's Wednesday 9 December.");
    expect(greeting(null, TODAY)).toBe("Morning, it's Wednesday 9 December.");
  });
});
