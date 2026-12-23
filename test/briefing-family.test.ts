import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import type { KinbrainEnv } from "../src/env";
import { familyLines } from "../src/briefing/family";
import type { CalendarOccurrence } from "../src/calendar/types";
import type { TodoWithLinks } from "../src/todos/types";

const TODAY = "2037-11-09";
const TOMORROW = "2037-11-10";
const NAMES: Record<string, string> = {
  "person:robin": "Robin Hartley",
  "person:viv": "Viv Hartley",
  "person:ella": "Ella Hartley",
};
const nameOf = (id: string) => NAMES[id] ?? id;

const occ = (o: Partial<CalendarOccurrence> & { title: string; start_at: string; people?: string[] }): CalendarOccurrence => ({
  event_id: `cal:${o.title.toLowerCase()}`,
  uid: o.title,
  kind: "event",
  end_at: null,
  all_day: !o.start_at.includes("T"),
  timezone: "Europe/London",
  status: "confirmed" as CalendarOccurrence["status"],
  location: null,
  notes: null,
  rrule: null,
  isRecurringInstance: false,
  instanceDate: o.start_at.slice(0, 10),
  recurrence_parent_id: null,
  links: (o.people ?? []).map((id) => ({ node_id: id, relation: "ATTENDS" as const, props: {}, node_type: "Person" as const, node_label: nameOf(id) })),
  ...o,
});

const todo = (title: string, assignee: string, due: string): TodoWithLinks =>
  ({
    id: `todo:${title}`,
    title,
    notes: null,
    status: "open",
    assignee_person_id: assignee,
    created_by_person_id: null,
    created_by: null,
    priority: "normal",
    due_date: due,
    rrule: null,
    recurrence_start_date: null,
    timezone: "Europe/London",
    calendar_event_id: null,
    last_completed_at: null,
    last_completed_by: null,
    source_msg_id: null,
    created_at: "2037-11-03T00:00:00Z",
    updated_at: "2037-11-03T00:00:00Z",
    links: [],
  }) as TodoWithLinks;

const HOUSEHOLD = new Set(["person:robin", "person:viv", "person:ella"]);
const run = (occurrences: CalendarOccurrence[], todos: TodoWithLinks[] = []) =>
  familyLines({ occurrences, todos, recipientId: "person:robin", today: TODAY, tomorrow: TOMORROW, nameOf, household: HOUSEHOLD });

describe("familyLines", () => {
  it("groups other members' events and due to-dos per person", () => {
    const lines = run(
      [
        occ({ title: "London", start_at: TOMORROW, people: ["person:viv"] }),
        occ({ title: "Swimming", start_at: `${TODAY}T16:00:00Z`, people: ["person:ella"] }),
      ],
      [todo("Sign school trip form", "person:ella", TODAY)]
    );
    expect(lines.slice(0, 2)).toEqual(["", "Family today & tomorrow:"]);
    expect(lines).toContain("- Viv: London (all day, tomorrow)");
    const ella = lines.filter((l) => l.startsWith("- Ella:"));
    expect(ella).toHaveLength(1);
    expect(ella[0]).toContain("Swimming");
    expect(ella[0]).toContain("due today: Sign school trip form");
    // Ella's 4pm today comes before Viv's tomorrow.
    expect(lines.indexOf(ella[0]!)).toBeLessThan(lines.indexOf("- Viv: London (all day, tomorrow)"));
  });

  it("leaves out events the recipient attends", () => {
    expect(run([occ({ title: "Parents evening", start_at: `${TODAY}T18:00:00Z`, people: ["person:robin", "person:ella"] })])).toEqual([]);
  });

  it("leaves out shared events and the recipient's own to-dos", () => {
    expect(run([occ({ title: "Zoo", start_at: TODAY })], [todo("Bottles", "person:robin", TODAY)])).toEqual([]);
  });

  it("leaves out anything after tomorrow", () => {
    expect(run([occ({ title: "Conference", start_at: "2037-11-12", people: ["person:viv"] })], [todo("Book", "person:viv", "2037-11-12")])).toEqual([]);
  });

  it("ignores people outside the household", () => {
    expect(run([occ({ title: "Dinner with Nadia", start_at: `${TODAY}T19:00:00Z`, people: ["person:nadia"] })])).toEqual([]);
  });

  it("shows a multi-day trip that started before today", () => {
    const lines = run([occ({ title: "Spain", start_at: "2037-11-07", end_at: "2037-11-12", people: ["person:viv"] })]);
    expect(lines).toContain("- Viv: Spain (away until 2037-11-12)");
  });

  it("returns nothing when others have nothing", () => {
    expect(run([])).toEqual([]);
  });
});

describe("buildDailyBriefing family section", () => {
  afterEach(async () => {
    await reset();
  });

  it("moves other members' plans out of Household Events into a per-person section", async () => {
    const testEnv: KinbrainEnv = env;
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("briefing-family"));
    await stub.commitMutation({
      nodes: [
        { id: "person:robin", type: "Person", label: "Robin Hartley" },
        { id: "person:viv", type: "Person", label: "Viv Hartley" },
        { id: "person:ella", type: "Person", label: "Ella Hartley" },
        { id: "person:nadia", type: "Person", label: "Nadia Rowan" },
      ],
      edges: [
        { source_id: "person:robin", target_id: "person:viv", relation: "PARTNER_OF" },
        { source_id: "person:robin", target_id: "person:ella", relation: "PARENT_OF" },
      ],
    });
    await stub.registerRecipient({ channel: "telegram", recipientId: "u-1", name: "Robin", role: "admin", personId: "person:robin" });
    const ev = (id: string, title: string, start_at: string, people: string[], all_day = false) =>
      stub.upsertCalendarEvent({
        id,
        kind: "event",
        title,
        start_at,
        all_day,
        timezone: "Europe/London",
        links: people.map((node_id) => ({ node_id, relation: "ATTENDS" as const })),
      });
    await ev("cal:bristol", "London trip", "2037-11-10", ["person:viv"], true);
    await ev("cal:swim", "Swimming", "2037-11-09T16:00:00Z", ["person:ella"]);
    await ev("cal:zoo", "Zoo day", "2037-11-10", [], true);
    await ev("cal:conf", "Conference", "2037-11-12", ["person:viv"], true);
    await ev("cal:dentist", "Dentist", "2037-11-09T10:00:00Z", ["person:robin"]);
    await ev("cal:nadia", "Dinner with Nadia", "2037-11-09T19:00:00Z", ["person:nadia"]);
    await stub.upsertCalendarEvent({
      id: "cal:spain",
      kind: "event",
      title: "Spain",
      start_at: "2037-11-07",
      end_at: "2037-11-09",
      all_day: true,
      timezone: "Europe/London",
      links: [{ node_id: "person:ella", relation: "ATTENDS" }],
    });
    await stub.applyTodoOps(
      [{ op: "upsert", id: "todo:form", title: "Sign school trip form", assignee_person_id: "person:ella", due_date: "2037-11-09" }],
      { actorName: "Test", nowIso: "2037-11-08T12:00:00Z" }
    );

    const text = await stub.buildDailyBriefing("2037-11-09T07:00:00Z", { personId: "person:robin" });
    // The new voice: a short dated greeting, plain lines, no [brackets].
    expect(text.split("\n")[0]).toBe("Morning Robin, it's Monday 9 November.");
    expect(text).not.toContain("[");
    const section = (heading: string) => {
      const lines = text.split("\n");
      const i = lines.indexOf(heading);
      if (i < 0) return [];
      const out: string[] = [];
      for (const l of lines.slice(i + 1)) {
        if (!l.trim()) break;
        out.push(l);
      }
      return out;
    };
    // Each day lists your own plans, then each member's under their name, then shared ones.
    const today = section("Today");
    expect(today[0]).toBe("• 10am Dentist");
    expect(today).toContain("• Ella: Swimming 4pm");
    expect(today.some((l) => l.startsWith("• Ella: Spain (away until"))).toBe(true);
    expect(today.at(-1)).toBe("• 7pm Dinner with Nadia");
    expect(section("Tomorrow")).toEqual(["• Viv: London trip", "• Zoo day"]);
    expect(section("Later this week")).toEqual(["• Thu 12 Nov, Viv: Conference"]);
    expect(section("To do")).toContain("• Ella: Sign school trip form (due today)");
  });
});

describe("buildDailyBriefing Heads-up: who and when", () => {
  afterEach(async () => {
    await reset();
  });

  it("doesn't treat an adult with recorded parents as a child, names whose event, and asks about a cross-day copy", async () => {
    const testEnv: KinbrainEnv = env;
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("briefing-who-when"));
    await stub.commitMutation({
      nodes: [
        { id: "person:matthew", type: "Person", label: "Matthew Kendall" },
        { id: "person:rebecca", type: "Person", label: "Rebecca Kendall" },
        { id: "person:tilly", type: "Person", label: "Tilly Kendall" },
        { id: "person:pat", type: "Person", label: "Pat Green" },
      ],
      edges: [
        { source_id: "person:matthew", target_id: "person:rebecca", relation: "PARTNER_OF" },
        { source_id: "person:rebecca", target_id: "person:tilly", relation: "PARENT_OF" },
        // Rebecca's mum: makes Rebecca a PARENT_OF target, but she's an adult.
        { source_id: "person:pat", target_id: "person:rebecca", relation: "PARENT_OF" },
      ],
    });
    await stub.registerRecipient({ channel: "telegram", recipientId: "u-1", name: "Matthew", role: "admin", personId: "person:matthew" });
    const ev = (id: string, title: string, start_at: string, who: string, location: string) =>
      stub.upsertCalendarEvent({
        id,
        kind: "event",
        title,
        start_at,
        all_day: false,
        timezone: "Europe/London",
        location,
        links: [{ node_id: who, relation: "ATTENDS" as const }],
      });
    await ev("cal:becca-hearing", "Adult Hearing Test", "2037-11-12T14:20:00Z", "person:rebecca", "Clearsound Fernley");
    await ev("cal:tilly-hearing", "Tilly's Hearing Test", "2037-11-16T14:20:00Z", "person:tilly", "Clearsound Fernley");
    await ev("cal:swim", "Swimming", "2037-11-12T17:00:00Z", "person:tilly", "Leisure Centre");

    const text = await stub.buildDailyBriefing("2037-11-11T07:00:00Z", { personId: "person:matthew" }, { dates: "iso" });
    const lines = text.split("\n");
    const start = lines.indexOf("Heads-up");
    expect(start).toBeGreaterThan(0);
    const headsUp: string[] = [];
    for (const l of lines.slice(start + 1)) {
      if (!l.trim()) break;
      headsUp.push(l);
    }
    const joined = headsUp.join("\n");
    expect(joined).not.toMatch(/Adult Hearing Test" on 2037-11-12 \(Clearsound Fernley\) has no driver/);
    expect(joined).toContain(`Tilly's "Swimming" on 2037-11-12`);
    expect(joined).toMatch(/Possibly saved twice: .*2037-11-12 for Rebecca.*2037-11-16 for Tilly/);
  });
});

describe("briefing member names", () => {
  afterEach(async () => {
    await reset();
  });

  it("reads nicknames the way the rest of Kinbrain stores them", async () => {
    const testEnv: KinbrainEnv = env;
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("briefing-names"));
    await stub.commitMutation({
      nodes: [
        { id: "person:rebecca", type: "Person", label: "Rebecca Kendall", props: { nickname: "Becca, Becky" } },
        { id: "person:tilly", type: "Person", label: "Tilly Kendall", props: { aliases: "Ro; Roro" } },
        { id: "person:viv", type: "Person", label: "Viv Hartley", props: { also_known_as: "Vivvy" } },
      ],
      edges: [],
    });
    const names = await stub.briefingMemberNames(["person:rebecca", "person:tilly", "person:viv"]);
    expect(names).toEqual([
      { id: "person:rebecca", names: ["rebecca", "becca", "becky"] },
      { id: "person:tilly", names: ["tilly", "ro", "roro"] },
      { id: "person:viv", names: ["viv", "vivvy"] },
    ]);
  });
});

describe("briefing check log", () => {
  afterEach(async () => {
    await reset();
  });

  it("keeps the newest 50 rejections", async () => {
    const testEnv: KinbrainEnv = env;
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("briefing-rejections"));
    for (let i = 0; i < 3; i++) {
      await stub.recordBriefingRejections(
        Array.from({ length: 20 }, (_, j) => ({ text: `line ${i * 20 + j}`, by: "code", reason: "test" })),
        `2037-11-11T07:0${i}:00Z`
      );
    }
    const log = await stub.listBriefingRejections();
    expect(log).toHaveLength(50);
    expect(log[0]!.text).toBe("line 59");
    expect(log.at(-1)!.text).toBe("line 10");
  });

  it("an ai briefing with no reachable model still sends the code flags and the body, and logs why", async () => {
    const testEnv: KinbrainEnv = env;
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("briefing-ai-fallback"));
    await stub.commitMutation({ nodes: [{ id: "person:robin", type: "Person", label: "Robin Hartley" }], edges: [] });
    await stub.registerRecipient({ channel: "telegram", recipientId: "u-1", name: "Robin", role: "admin", personId: "person:robin" });
    for (const [id, title] of [["cal:a", "Judo"], ["cal:b", "Call"]] as const) {
      await stub.upsertCalendarEvent({
        id,
        kind: "event",
        title,
        start_at: "2037-11-11T18:00:00Z",
        end_at: "2037-11-11T19:00:00Z",
        timezone: "Europe/London",
        links: [{ node_id: "person:robin", relation: "ATTENDS" }],
      });
    }
    const text = await stub.buildDailyBriefing("2037-11-11T07:00:00Z", { personId: "person:robin" }, { headsUp: "ai" });
    const lines = text.split("\n");
    expect(lines[0]).toBe("Morning Robin, it's Wednesday 11 November.");
    expect(lines[1]).toBe("");
    expect(lines[2]).toBe("Heads-up");
    expect(lines[3]).toMatch(/^• .*Judo.*Call|^• .*Call.*Judo/);
    expect(text).toContain("\nToday\n");
    const log = await stub.listBriefingRejections();
    expect(log.some((r) => r.by === "error")).toBe(true);
  });
});
