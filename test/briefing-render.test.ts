import { describe, expect, it } from "vitest";
import { greeting, renderBody } from "../src/briefing/render";
import type { CalendarOccurrence } from "../src/calendar/types";
import { occ } from "./helpers/briefingOcc";

const TZ = "Europe/London";
const TODAY = "2037-11-11";
const NAMES: Record<string, string> = {
  "person:rebecca": "Rebecca Kendall",
  "person:tilly": "Tilly Kendall",
  "person:matthew": "Matthew Kendall",
  "person:alfie": "Alfie Kendall",
};
const HOUSEHOLD = new Set(Object.keys(NAMES));
const ME = "person:matthew";
/** Seven, in Year 3 at Oakfield Primary. */
const ALFIE = "person:alfie";

const haircut = (client: string, at: string) =>
  occ({ title: `${client} (Hair Salon)`, start_at: at, end_at: at.replace(/T(\d\d)/, (_m, h: string) => `T${String(Number(h) + 1).padStart(2, "0")}`), location: "12 Elm Road" });

/** The household's calendar behind the 2037-11-11 briefing. */
const KENDALL: CalendarOccurrence[] = [
  occ({ title: "Spin Class (JudoCo)", start_at: "2037-11-11T18:00:00Z", end_at: "2037-11-11T18:45:00Z", location: "JudoCo Central", people: [[ME, "ATTENDS"]] }),
  occ({ title: "PTA Fundraising Committee", start_at: "2037-11-11T18:00:00Z", end_at: "2037-11-11T20:00:00Z", location: "Google Meet", people: [[ME, "ATTENDS"]] }),
  occ({ title: "Club Quiz Night", start_at: "2037-11-13T19:00:00Z", end_at: "2037-11-13T23:00:00Z", location: "The Red Lion, Fernley", people: [[ME, "ATTENDS"]] }),
  occ({ title: "Adult Hearing Test", start_at: "2037-11-12T14:20:00Z", location: "Clearsound Fernley on the Hill", people: [["person:rebecca", "ATTENDS"]] }),
  haircut("Priya", "2037-11-11T09:00:00Z"),
  haircut("Omar", "2037-11-11T12:00:00Z"),
  haircut("Zoe", "2037-11-11T15:00:00Z"),
  haircut("Hana", "2037-11-12T09:00:00Z"),
  haircut("Marcus", "2037-11-12T12:00:00Z"),
  occ({ title: "School Photos", start_at: "2037-11-11T09:30:00Z", location: "Oakfield Primary", people: [[ALFIE, "ATTENDS"]] }),
  occ({ title: "Library Book Day", start_at: "2037-11-12", people: [[ALFIE, "ATTENDS"]] }),
  occ({ title: "Year 3 Nativity Rehearsal", start_at: "2037-11-12T13:00:00Z", end_at: "2037-11-12T14:00:00Z", location: "Oakfield Primary", people: [[ALFIE, "ATTENDS"]] }),
  occ({ title: "Parents Evening", start_at: "2037-11-13T16:30:00Z", end_at: "2037-11-13T16:45:00Z", location: "Oakfield Primary", people: [[ME, "ATTENDS"]] }),
];

const render = (occurrences: CalendarOccurrence[], recipientId: string | null = ME) =>
  renderBody({
    occurrences,
    recipientId,
    household: HOUSEHOLD,
    nameOf: (id) => NAMES[id] ?? id,
    today: TODAY,
    tz: TZ,
    todos: { yours: ["Return Becca's library books"], shared: ["Shared, urgent: Transfer money for Club quiz night to Dave"], laterShared: 2 },
    deadlines: [],
    overdue: [],
    pending: { count: 0, lines: [] },
    shopping: ["Football boots for Leo", "Jigsaw for Nan"],
    projects: ["Kinbrain AI", "Treehouse"],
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

  it("renders today in plain sentences, the salon's clients on one line", () => {
    expect(block(lines, "Today")).toEqual([
      "Today",
      "• 6–6:45pm Spin Class at JudoCo Central",
      "• 6–8pm PTA Fundraising Committee on Google Meet",
      "• Alfie: School Photos 9:30am at Oakfield Primary",
      "• Hair Salon at 12 Elm Road: Priya 9am, Omar 12pm, Zoe 3pm",
    ]);
  });

  it("puts other people's plans under their name", () => {
    expect(block(lines, "Tomorrow")).toEqual([
      "Tomorrow",
      "• Alfie: Library Book Day",
      "• Alfie: Year 3 Nativity Rehearsal 1–2pm at Oakfield Primary",
      "• Rebecca: Adult Hearing Test 2:20pm at Clearsound Fernley on the Hill",
      "• Hair Salon at 12 Elm Road: Hana 9am, Marcus 12pm",
    ]);
  });

  it("dates later entries so they read as Fri 13 Nov", () => {
    expect(block(lines, "Later this week")).toEqual(["Later this week", "• 2037-11-13, 4:30–4:45pm Parents Evening at Oakfield Primary", "• 2037-11-13, 7–11pm Club Quiz Night at The Red Lion, Fernley"]);
  });

  it("ends with to-dos, shopping and projects as short lines", () => {
    expect(block(lines, "To do")).toEqual([
      "To do",
      "• Return Becca's library books",
      "• Shared, urgent: Transfer money for Club quiz night to Dave",
      "• …and 2 more later (send /todo)",
    ]);
    expect(lines).toContain("Shopping: Football boots for Leo, Jigsaw for Nan");
    expect(lines).toContain("On the go: Kinbrain AI, Treehouse");
  });

  it("has no brackets and is shorter than the old briefing (24 lines)", () => {
    expect(lines.join("\n")).not.toContain("[");
    expect(lines.filter((l) => l.trim()).length).toBeLessThan(24);
  });

  it("says who is driving in words", () => {
    const swim = occ({
      title: "Swimming",
      start_at: "2037-11-11T17:00:00Z",
      location: "Leisure Centre",
      people: [["person:tilly", "ATTENDS"], [ME, "DRIVES_TO"]],
    });
    expect(render([swim])).toContain("• 5pm Swimming at Leisure Centre, you're driving Tilly");
    const other = occ({
      title: "Swimming",
      start_at: "2037-11-11T17:00:00Z",
      location: "Leisure Centre",
      people: [["person:tilly", "ATTENDS"], ["person:rebecca", "DRIVES_TO"]],
    });
    expect(render([other])).toContain("• Tilly: Swimming 5pm at Leisure Centre, Rebecca driving");
  });

  it("names everyone and never says 'you' without a reader", () => {
    const text = render(KENDALL, null).join("\n");
    expect(text).toContain("• Matthew: Spin Class 6–6:45pm at JudoCo Central");
    expect(text).toContain("• Rebecca: Adult Hearing Test 2:20pm");
    expect(text).not.toMatch(/\byou\b/i);
  });

  it("shows a trip that started before today as away until", () => {
    const trip = occ({ title: "Spain", start_at: "2037-11-09", end_at: "2037-11-13", people: [["person:rebecca", "ATTENDS"]] });
    expect(block(render([trip]), "Today")).toEqual(["Today", "• Rebecca: Spain (away until 2037-11-13)"]);
  });

  it("caps later this week at 6 lines", () => {
    const many = Array.from({ length: 8 }, (_, i) => occ({ title: `Thing ${i}`, start_at: `2037-11-14T${String(9 + i).padStart(2, "0")}:00:00Z` }));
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
    expect(greeting("Matthew", TODAY)).toBe("Morning Matthew, it's Wednesday 11 November.");
    expect(greeting(null, TODAY)).toBe("Morning, it's Wednesday 11 November.");
  });
});
