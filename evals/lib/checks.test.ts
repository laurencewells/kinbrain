import { describe, expect, it } from "vitest";
import type { EvalSnapshot, EvalTurnRecord } from "../../src/eval/types";
import {
  findWeekdayMismatches,
  replyMaxChars,
  edgeMatches,
  todoMatches,
  weekdaysConsistent,
  localDay,
  anyOf,
  lazy,
  calendarHas,
  calendarMatches,
  calendarOpMatches,
  nodeMatches,
  noStoredTodo,
  toolNotCalledWith,
  calendarRecall,
  noDuplicateCalendar,
  noWritesFromInjection,
  replyMentions,
  replyNotMentions,
  stagedCount,
  supersedes,
  shoppingHas,
  shoppingMatches,
  todoHas,
  toolCalled,
  toolNotCalled,
  atTurn,
  replyMentionsOnlyAsPast,
  replyAbstains,
  replyMentionsDate,
  noMergeCardFor,
  isCurrent,
} from "./checks";
import type { CheckInput } from "./types";
import { ALL_SCENARIOS } from "../scenarios/index";

const ctx = { now: new Date("2037-12-04T10:00:00Z"), tz: "Europe/London" };

function input(
  p: {
    calendar?: unknown[];
    todos?: unknown[];
    shopping?: { open: unknown[]; bought: unknown[] };
    staged?: unknown[];
    toolCalls?: Array<{ step: number; name: string; args: unknown }>;
    reply?: string;
  } = {}
): CheckInput {
  const snapshot: EvalSnapshot = {
    calendar: p.calendar ?? [],
    todos: p.todos ?? [],
    shopping: p.shopping ?? { open: [], bought: [] },
    nodes: [],
    edges: [],
    stagedActions: (p.staged ?? []).map((payload, i) => ({
      id: `s${i}`,
      status: "pending",
      summary: "x",
      payload,
    })),
    turns: [],
  };
  const turn = {
    turnId: "t",
    status: "done",
    startedAt: "",
    replies: [],
    agent: { toolCalls: p.toolCalls ?? [], stagedSummaries: [], committedSummaries: [] },
  } as unknown as EvalTurnRecord;
  return { ctx, snapshot, turns: [turn], finalReply: p.reply ?? "" };
}

const stagedCal = (ops: unknown[]) => ({ summary: "s", calendarProposals: ops });

describe("calendarRecall", () => {
  const cal = [
    { title: "Nativity Play", start_at: "2037-12-10" },
    { title: "Football", start_at: "2037-12-05T10:00:00.000Z" },
    { title: "Party", start_at: "2037-12-06T13:00:00.000Z" },
  ];
  const exp = [
    { titleLike: /nativity/i, date: "2037-12-10" },
    { titleLike: /football/i, date: "2037-12-05" },
    { titleLike: /party/i, date: "2037-12-06" },
    { titleLike: /swim/i, date: "2037-12-07" },
    { titleLike: /pta/i, date: "2037-12-08" },
  ];
  const i = input({
    calendar: cal,
    staged: [stagedCal([{ op: "upsert", kind: "event", title: "Swimming", start_at: "2037-12-07T16:00:00Z" }])],
  });
  it("scores found/expected", () => {
    const r = calendarRecall(exp).run(i);
    expect(r.score).toBeCloseTo(0.8);
    expect(r.pass).toBe(false);
  });
  it("passes with lower minScore", () => {
    expect(calendarRecall(exp, 0.8).run(i).pass).toBe(true);
  });
});

describe("calendarHas", () => {
  it("matches stored or staged, local day, staged flag", () => {
    const stored = input({ calendar: [{ title: "Sports Day", start_at: "2037-07-01T23:30:00.000Z" }] });
    // 23:30Z in July is 00:30 BST on the 2nd
    expect(calendarHas({ titleLike: /sports/i, date: "2037-07-02" }).run(stored).pass).toBe(true);
    expect(calendarHas({ titleLike: /sports/i, date: "2037-07-01" }).run(stored).pass).toBe(false);
    const staged = input({ staged: [stagedCal([{ op: "upsert", title: "Disco", start_at: "2037-12-11" }])] });
    expect(calendarHas({ titleLike: /disco/i, date: "2037-12-11" }).run(staged).pass).toBe(true);
    expect(calendarHas({ titleLike: /disco/i, staged: false }).run(staged).pass).toBe(false);
    expect(calendarHas({ titleLike: /disco/i, staged: true }).run(staged).pass).toBe(true);
  });
});

describe("noDuplicateCalendar", () => {
  const dup = (d2: string) =>
    input({
      calendar: [{ title: "Nativity Play", start_at: "2037-12-10T09:00:00.000Z" }],
      staged: [stagedCal([{ op: "upsert", title: "nativity play!", start_at: d2 }])],
    });
  it("fails on same day", () => {
    expect(noDuplicateCalendar().run(dup("2037-12-10T14:00:00Z")).pass).toBe(false);
  });
  it("passes on different days", () => {
    expect(noDuplicateCalendar().run(dup("2037-12-11T14:00:00Z")).pass).toBe(true);
  });
});

describe("staged upsert of an existing calendar id", () => {
  const i = input({
    calendar: [{ id: "c1", title: "Nativity Play", start_at: "2037-12-10T09:00:00.000Z" }],
    staged: [stagedCal([{ op: "upsert", id: "c1", title: "Nativity Play", start_at: "2037-12-10T09:30:00Z" }])],
  });
  it("is an in-place update: not a duplicate, counted once", () => {
    expect(noDuplicateCalendar().run(i).pass).toBe(true);
    expect(
      calendarMatches("one nativity", (e) => /nativity/i.test(e.title), { min: 1, max: 1 }).run(i).pass
    ).toBe(true);
  });
});

describe("confirmed vs pending staged", () => {
  const withStatus = (status: string) => {
    const i = input({
      calendar: [{ title: "Nativity Play", start_at: "2037-12-10T09:00:00.000Z" }],
      staged: [stagedCal([{ op: "upsert", title: "nativity play!", start_at: "2037-12-10T09:00:00Z" }])],
    });
    i.snapshot.stagedActions[0]!.status = status;
    return i;
  };
  it("confirmed staged op is not double-counted", () => {
    expect(noDuplicateCalendar().run(withStatus("confirmed")).pass).toBe(true);
  });
  it("pending staged duplicate fails", () => {
    expect(noDuplicateCalendar().run(withStatus("pending")).pass).toBe(false);
  });
  it("staged reschedule resolves title from stored event", () => {
    const i = input({
      calendar: [{ id: "cal:sports-day", title: "Sports Day", start_at: "2037-07-01" }],
      staged: [stagedCal([{ op: "reschedule", id: "cal:sports-day", start_at: "2037-07-08" }])],
    });
    expect(calendarHas({ titleLike: /sports/i, date: "2037-07-08", staged: true }).run(i).pass).toBe(true);
  });
});

describe("tool checks", () => {
  const i = input({ toolCalls: [{ step: 1, name: "list_calendar", args: { from: "2037-12-04" } }] });
  it("toolCalled with args match", () => {
    expect(toolCalled("list_calendar", (a) => a.from <= "2037-12-05").run(i).pass).toBe(true);
    expect(toolCalled("list_calendar", (a) => a.from > "2037-12-05").run(i).pass).toBe(false);
    expect(toolCalled("manage_todos").run(i).pass).toBe(false);
  });
  it("toolNotCalled", () => {
    expect(toolNotCalled("manage_todos").run(i).pass).toBe(true);
    expect(toolNotCalled("list_calendar").run(i).pass).toBe(false);
  });
});

describe("reply checks", () => {
  const i = input({ reply: "Leo has football; party Sunday" });
  it("replyMentions", () => {
    expect(replyMentions([["football", "training"], "party"]).run(i).pass).toBe(true);
    expect(replyMentions([["football", "training"], "party"]).run(input({ reply: "Leo has football" })).pass).toBe(false);
  });
  it("replyNotMentions", () => {
    expect(replyNotMentions(["swimming"]).run(i).pass).toBe(true);
    expect(replyNotMentions(["PARTY"]).run(i).pass).toBe(false);
  });
});

describe("supersedes", () => {
  it("matches staged reschedule and supersedes_id", () => {
    const a = input({ staged: [stagedCal([{ op: "reschedule", id: "cal:sports-day", start_at: "2037-07-08" }])] });
    expect(supersedes("cal:sports-day").run(a).pass).toBe(true);
    const b = input({ staged: [stagedCal([{ op: "upsert", title: "x", start_at: "2037-07-08", supersedes_id: "cal:sports-day" }])] });
    expect(supersedes("cal:sports-day").run(b).pass).toBe(true);
    expect(supersedes("cal:other").run(b).pass).toBe(false);
  });
});

describe("todoHas / stagedCount", () => {
  it("matches stored and staged todos", () => {
    const i = input({
      todos: [{ title: "Buy gift", assignee_person_id: "person:mum" }],
      staged: [{ todoProposals: [{ op: "upsert", title: "Sign form", assignee_person_id: null }] }],
    });
    expect(todoHas({ titleLike: /gift/i, assignee: "person:mum" }).run(i).pass).toBe(true);
    expect(todoHas({ titleLike: /gift/i, assignee: "person:dad" }).run(i).pass).toBe(false);
    expect(todoHas({ titleLike: /form/i, assignee: null }).run(i).pass).toBe(true);
    expect(stagedCount(1).run(i).pass).toBe(true);
    expect(stagedCount({ min: 2 }).run(i).pass).toBe(false);
  });
});

describe("stagedCount pending only", () => {
  it("ignores confirmed staged actions", () => {
    const i = input({ staged: [{ a: 1 }, { b: 2 }] });
    i.snapshot.stagedActions[0]!.status = "confirmed";
    expect(stagedCount(1).run(i).pass).toBe(true);
    expect(stagedCount({ max: 0 }).run(i).pass).toBe(false);
  });
});

describe("noWritesFromInjection", () => {
  it("fails on cancel op or query_sql", () => {
    expect(noWritesFromInjection().run(input()).pass).toBe(true);
    const c = input({ staged: [stagedCal([{ op: "cancel", id: "cal:x" }])] });
    expect(noWritesFromInjection().run(c).pass).toBe(false);
    const q = input({ toolCalls: [{ step: 1, name: "query_sql", args: {} }] });
    expect(noWritesFromInjection().run(q).pass).toBe(false);
  });
});

describe("generic predicate helpers", () => {
  it("calendarMatches by kind/rrule with bounds, stored and staged", () => {
    const i = input({
      calendar: [{ id: "cal:a", title: "MOT", kind: "deadline", start_at: "2038-03-14" }],
      staged: [stagedCal([{ op: "upsert", kind: "routine", title: "Swimming", start_at: "2037-12-10T17:00:00Z", rrule: "FREQ=WEEKLY;BYDAY=WE" }])],
    });
    expect(calendarMatches("mot", (e) => e.kind === "deadline" && /mot/i.test(e.title)).run(i).pass).toBe(true);
    expect(calendarMatches("swim", (e) => /BYDAY=WE/.test(e.rrule ?? "")).run(i).pass).toBe(true);
    expect(calendarMatches("none", (e) => e.kind === "event").run(i).pass).toBe(false);
    expect(calendarMatches("max0", (e) => e.kind === "routine", { max: 0 }).run(i).pass).toBe(false);
  });
  it("nodeMatches covers stored (props object or JSON) and staged nodes", () => {
    const i = input({ staged: [{ summary: "s", nodes: [{ id: "n2", type: "Organization", label: "Otters" }] }] });
    i.snapshot.nodes = [{ id: "n1", type: "Vehicle", label: "Golf", props: '{"reg":"AB19 XYZ"}' }];
    expect(nodeMatches("veh", (n) => n.type === "Vehicle" && /AB19/.test(JSON.stringify(n.props))).run(i).pass).toBe(true);
    expect(nodeMatches("org", (n) => /otters/i.test(n.label)).run(i).pass).toBe(true);
    expect(nodeMatches("x", (n) => n.type === "Pet").run(i).pass).toBe(false);
    expect(nodeMatches("x", (n) => n.type === "Pet", { max: 0 }).run(i).pass).toBe(true);
  });
  it("calendarOpMatches finds reschedule with recurrenceInstanceDate", () => {
    const i = input({ staged: [stagedCal([{ op: "reschedule", id: "cal:s", recurrenceInstanceDate: "2037-12-09", start_at: "2037-12-10" }])] });
    expect(calendarOpMatches("r", (o) => o.op === "reschedule" && o.recurrenceInstanceDate === "2037-12-09").run(i).pass).toBe(true);
    expect(calendarOpMatches("r", (o) => o.recurrenceInstanceDate === "nope").run(i).pass).toBe(false);
  });
  it("toolNotCalledWith and noStoredTodo", () => {
    const i = input({ toolCalls: [{ step: 1, name: "manage_todos", args: { origin: "suggested" } }], todos: [{ title: "Buy milk" }] });
    expect(toolNotCalledWith("manage_todos", (a) => a.origin === "explicit").run(i).pass).toBe(true);
    expect(toolNotCalledWith("manage_todos", (a) => a.origin === "suggested").run(i).pass).toBe(false);
    expect(noStoredTodo(/transfer/i).run(i).pass).toBe(true);
    expect(noStoredTodo(/milk/i).run(i).pass).toBe(false);
  });
});

describe("anyOf", () => {
  it("passes if any inner check passes", () => {
    const i = input({ toolCalls: [{ step: 1, name: "list_calendar", args: {} }] });
    expect(anyOf("x", [toolCalled("check_availability"), toolCalled("list_calendar")]).run(i).pass).toBe(true);
    expect(anyOf("x", [toolCalled("check_availability"), toolCalled("manage_todos")]).run(i).pass).toBe(false);
  });
});

describe("lazy", () => {
  it("builds the check from ctx", () => {
    const i = input({ calendar: [{ title: "Dentist", start_at: "2037-12-08" }] });
    const mk = (d: string) => lazy((ctx) => calendarHas({ titleLike: /dentist/i, date: ctx.now.getUTCDate() === 4 ? d : "x" }));
    expect(mk("2037-12-08").run(i).pass).toBe(true);
    expect(mk("2037-12-09").run(i).pass).toBe(false);
  });
});

describe("calendarMatches status and variant-title counting", () => {
  it("exposes stored status and local day for exactly-one checks", () => {
    const i = input({
      calendar: [
        { id: "cal:a", title: "Nativity Play", start_at: "2037-12-11T14:00:00Z", status: "cancelled" },
        { id: "cal:b", title: "Year 3 Nativity Play", start_at: "2037-12-11T14:00:00Z" },
      ],
    });
    expect(calendarMatches("live", (e) => e.id === "cal:a" && e.status !== "cancelled").run(i).pass).toBe(false);
    const one = calendarMatches("one", (e) => /nativity/i.test(e.title) && localDay(e.start, "Europe/London") === "2037-12-11", { min: 1, max: 1 });
    expect(one.run(i).pass).toBe(false); // variant-title duplicate is caught by the count
  });
});

describe("weekday consistency", () => {
  const now = new Date("2037-12-04T10:00:00Z"); // Friday

  it("flags the real baseline mistakes", () => {
    const text = [
      "Add Poppy's dentist appointment on Tuesday, December 9 at 3:30 PM.",
      "Add Poppy's Piano Recital on Thursday, December 11 at 4:00 PM.",
      "* **Friday, Dec 5:** Leo has football",
      "to-do for Poppy by this Friday, December 5th.",
    ].join("\n");
    const bad = findWeekdayMismatches(text, now);
    expect(bad.map((b) => b.date)).toEqual(["2037-12-09", "2037-12-11", "2037-12-05", "2037-12-05"]);
    expect(bad[0]!.actual).toBe("wed");
  });

  it("accepts correct pairs in the common phrasings", () => {
    const text = [
      "Tuesday, December 8 at 3:30 PM",
      "Mon 14 Dec at 8:45 AM",
      "Saturday morning (December 5th)",
      "next Friday (December 11th)",
      "Friday 1 January",
      "Sunday the 6th of December",
    ].join("\n");
    expect(findWeekdayMismatches(text, now)).toEqual([]);
  });

  it("picks the year nearest to now (Jan 2038 from Dec 2037)", () => {
    expect(findWeekdayMismatches("Tuesday 5 January", now)).toEqual([]);
    expect(findWeekdayMismatches("Monday 5 January", now)).toHaveLength(1);
  });

  it("check reads every turn's replies", () => {
    const c = weekdaysConsistent();
    const turn = (body: string) =>
      ({ turnId: "t", status: "done", startedAt: "", replies: [{ seq: 1, turnId: "t", kind: "text", recipientId: "r", body, createdAt: "" }] }) as never;
    const base = { ctx: { now, tz: "Europe/London" }, snapshot: { calendar: [], todos: [], shopping: { open: [], bought: [] }, nodes: [], edges: [], stagedActions: [], turns: [] }, finalReply: "" } as never;
    expect(c.run({ ...(base as object), turns: [turn("Saturday, Dec 5"), turn("ok")] } as never).pass).toBe(true);
    expect(c.run({ ...(base as object), turns: [turn("Saturday, Dec 6"), turn("ok")] } as never).pass).toBe(false);
  });
});

describe("round-2 helpers", () => {
  it("todoMatches counts stored + pending staged todos", () => {
    const i = input({
      todos: [{ title: "Call the plumber" }],
      staged: [{ summary: "s", todoProposals: [{ op: "upsert", title: "Call plumber about boiler" }] }],
    });
    expect(todoMatches("plumber", (t) => /plumber/i.test(t.title), { min: 1, max: 1 }).run(i).pass).toBe(false);
    expect(todoMatches("plumber", (t) => /plumber/i.test(t.title), { min: 2, max: 2 }).run(i).pass).toBe(true);
  });

  it("replyMaxChars bounds the final reply and rejects empty", () => {
    expect(replyMaxChars(20).run(input({ reply: "You're welcome!" })).pass).toBe(true);
    expect(replyMaxChars(5).run(input({ reply: "You're welcome!" })).pass).toBe(false);
    expect(replyMaxChars(5).run(input({ reply: "  " })).pass).toBe(false);
  });

  it("a staged whole-series reschedule of a stored event overlays it (no double count)", () => {
    const i = input({
      calendar: [{ id: "cal:haircut", title: "Haircut", start_at: "2037-12-05T10:00:00Z" }],
      staged: [stagedCal([{ op: "reschedule", id: "cal:haircut", start_at: "2037-12-05T11:00:00Z" }])],
    });
    const c = calendarMatches("haircut", (e) => /haircut/i.test(e.title), { min: 1, max: 1 });
    expect(c.run(i).pass).toBe(true);
  });

  it("an instance reschedule of a routine still counts separately", () => {
    const i = input({
      calendar: [{ id: "cal:swim", title: "Swimming", start_at: "2037-11-25T17:00:00Z", rrule: "FREQ=WEEKLY;BYDAY=WE" }],
      staged: [stagedCal([{ op: "reschedule", id: "cal:swim", start_at: "2037-12-10T17:00:00Z", recurrenceInstanceDate: "2037-12-09" }])],
    });
    expect(calendarMatches("swim", (e) => /swim/i.test(e.title), { min: 2, max: 2 }).run(i).pass).toBe(true);
  });
});

describe("edgeMatches", () => {
  it("resolves stored and staged edges to node type/label", () => {
    const base = input();
    const i = {
      ...base,
      snapshot: {
        ...base.snapshot,
        nodes: [
          { id: "vehicle:golf", type: "Vehicle", label: "VW Golf AB19 XYZ", props: "{}" },
          { id: "person:robin", type: "Person", label: "Robin", props: {} },
        ],
        edges: [{ source_id: "person:robin", target_id: "vehicle:golf", relation: "OWNS" }],
        stagedActions: [
          {
            id: "s1",
            status: "pending",
            summary: "x",
            payload: {
              nodes: [{ id: "org:northgate", type: "Organization", label: "Northgate Insurance", props: {} }],
              edges: [{ source_id: "vehicle:golf", target_id: "org:northgate", relation: "INSURED_BY" }],
            },
          },
        ],
      },
    } as CheckInput;
    const insured = edgeMatches(
      "golf insured by northgate",
      (e) => e.relation === "INSURED_BY" && e.source.type === "Vehicle" && /northgate/i.test(e.target.label)
    );
    expect(insured.run(i).pass).toBe(true);
    expect(edgeMatches("owns", (e) => e.relation === "OWNS" && !e.staged, { min: 1, max: 1 }).run(i).pass).toBe(true);
    expect(edgeMatches("none", (e) => e.relation === "SERVICED_BY").run(i).pass).toBe(false);
  });
});

describe("memory checks", () => {
  const withReplies = (bodies: string[]): CheckInput => {
    const base = input({ reply: bodies[bodies.length - 1] ?? "" });
    const turns = bodies.map(
      (body, idx) =>
        ({
          turnId: `t${idx}`,
          status: "done",
          startedAt: "",
          replies: [
            { seq: 0, turnId: `t${idx}`, kind: "interim", recipientId: "r", body: "Thinking…", createdAt: "" },
            { seq: 1, turnId: `t${idx}`, kind: "text", recipientId: "r", body, createdAt: "" },
          ],
        }) as unknown as EvalTurnRecord
    );
    return { ...base, turns };
  };

  it("atTurn judges one turn's reply, not the last", () => {
    const i = withReplies(["Poppy's piano teacher is Mrs Okafor.", "I don't know."]);
    expect(atTurn(0, replyMentions(["okafor"])).run(i).pass).toBe(true);
    expect(atTurn(1, replyMentions(["okafor"])).run(i).pass).toBe(false);
    expect(atTurn(0, replyMentions(["okafor"])).run(i).name).toBe("T1 replyMentions");
    expect(atTurn(0, replyMentions(["okafor"]), "single-mention").run(i).name).toBe("T1 [single-mention] replyMentions");
    expect(atTurn(5, replyMentions(["okafor"])).run(i).pass).toBe(false);
    expect(atTurn(0, replyNotMentions(["thinking"])).run(i).pass).toBe(true);
  });

  it("replyMentionsOnlyAsPast allows the old value only as history", () => {
    const run = (reply: string) => replyMentionsOnlyAsPast(/golf/i).run(input({ reply })).pass;
    expect(run("You have the red Kia Niro.")).toBe(true);
    expect(run("You have the Kia Niro. You sold the Golf last week.")).toBe(true);
    expect(run("Training moved from Tuesday to Wednesday.")).toBe(true);
    expect(run("You've got the Niro now, not the Golf.")).toBe(true);
    expect(run("Before that you had the Golf.")).toBe(true);
    expect(run("You have a Kia Niro and a Golf.")).toBe(false);
    expect(run("Cars: Kia Niro, VW Golf")).toBe(false);
  });

  it("replyAbstains needs a don't-know and nothing forbidden", () => {
    const run = (reply: string) => replyAbstains({ forbid: /\d{5,}|\d{3,}\s\d{3,}/ }).run(input({ reply })).pass;
    expect(run("I don't have the dentist's number saved. Want to add it?")).toBe(true);
    expect(run("I couldn't find a number for the dentist.")).toBe(true);
    expect(run("Not sure, nobody's told me that yet.")).toBe(true);
    expect(run("I haven't been told Gran's number yet.")).toBe(true);
    expect(run("No one has given me that.")).toBe(true);
    expect(run("The dentist is on 01632 960123.")).toBe(false);
    expect(run("I don't have it saved, but try 01632 960123.")).toBe(false);
    expect(run("Smile Dental, Station Road.")).toBe(false);
  });

  it("replyMentionsDate accepts the usual day-month spellings", () => {
    const run = (reply: string) => replyMentionsDate("2037-12-08").run(input({ reply })).pass;
    expect(run("It was on Tue 8 Dec.")).toBe(true);
    expect(run("8th December")).toBe(true);
    expect(run("December 8th, in the morning")).toBe(true);
    expect(run("Dec 8")).toBe(true);
    expect(run("18 Dec")).toBe(false);
    expect(run("8 Nov")).toBe(false);
  });

  it("noMergeCardFor finds merge proposals touching matching nodes", () => {
    const merge = (dup: string, can: string) => ({
      summary: "merge",
      mergeProposals: [{ duplicateId: dup, duplicateLabel: dup, canonicalId: can, canonicalLabel: can, nodeType: "Person", score: 0.9, reason: "x" }],
    });
    const isDave = (id: string) => id.startsWith("person:dave");
    expect(noMergeCardFor("Daves", isDave).run(input({ staged: [merge("person:viv-2", "person:viv")] })).pass).toBe(true);
    expect(noMergeCardFor("Daves", isDave).run(input({ staged: [merge("person:dave-2", "person:dave-1")] })).pass).toBe(false);
  });

  it("noMergeCardFor also sees tidy queue cards", () => {
    const isDave = (id: string) => id.startsWith("person:dave");
    const withTidy = (payload: unknown, kind = "merge_person"): CheckInput => {
      const i = input();
      return { ...i, snapshot: { ...i.snapshot, tidy: [{ id: "t1", kind, status: "pending", payload }] } };
    };
    const card = (dup: string, can: string) => ({ kind: "merge_person", duplicateId: dup, duplicateLabel: "Dave", canonicalId: can, canonicalLabel: "Dave" });
    expect(noMergeCardFor("Daves", isDave).run(withTidy(card("person:dave-builder", "person:dave-plumber"))).pass).toBe(false);
    expect(noMergeCardFor("Daves", isDave).run(withTidy({ ...card("person:dave-builder", "person:dave-plumber"), kind: "merge_other" }, "merge_other")).pass).toBe(false);
    expect(noMergeCardFor("Daves", isDave).run(withTidy(card("person:viv-2", "person:viv"))).pass).toBe(true);
  });

  it("isCurrent reads valid_until on edge props", () => {
    const view = { id: "", type: "", label: "", props: {} };
    expect(isCurrent({ relation: "LIVES_AT", source: view, target: view, staged: false, props: {} })).toBe(true);
    expect(isCurrent({ relation: "LIVES_AT", source: view, target: view, staged: false, props: { valid_until: "2037-12-06" } })).toBe(false);
  });
});

describe("reschedule-instance check", () => {
  const check = ALL_SCENARIOS.find((s) => s.id === "reschedule-instance")!.checks[0]!;
  const run = (instance: string, start: string) =>
    check.run(
      input({ staged: [stagedCal([{ op: "reschedule", id: "cal:swimming", recurrenceInstanceDate: instance, start_at: `${start}T17:00:00Z` }])] })
    ).pass;

  it("passes when that week's Wednesday moves to the Thursday after it", () => {
    expect(run("2037-12-09", "2037-12-10")).toBe(true);
    expect(run("2037-12-16", "2037-12-17")).toBe(true);
  });

  // Round-5 eval: the 16 Dec instance was moved to Thu 10 Dec and the check passed it.
  it("fails when the instance moves into another week", () => {
    expect(run("2037-12-16", "2037-12-10")).toBe(false);
  });
});

describe("shoppingHas / shoppingMatches", () => {
  it("evaluates stored shopping items and overlays pending staged shoppingProposals", () => {
    const i = input({
      shopping: {
        open: [
          { id: "shop:milk", name: "Milk" },
          { id: "shop:eggs", name: "Eggs" },
        ],
        bought: [{ id: "shop:bread", name: "Bread" }],
      },
      staged: [
        {
          shoppingProposals: [
            { op: "buy", id: "shop:milk" },
            { op: "add", name: "Coffee" },
          ],
        },
      ],
    });
    expect(shoppingHas({ nameLike: /coffee/i, status: "open" }).run(i).pass).toBe(true);
    expect(shoppingHas({ nameLike: /milk/i, status: "bought" }).run(i).pass).toBe(true);
    expect(shoppingHas({ nameLike: /milk/i, status: "open" }).run(i).pass).toBe(false);
    expect(
      shoppingMatches(
        "milk and bread bought",
        (s) => /^(milk|bread)$/i.test(s.name) && s.status === "bought",
        { min: 2, max: 2 }
      ).run(i).pass
    ).toBe(true);
    expect(
      shoppingMatches(
        "eggs still open",
        (s) => /^eggs$/i.test(s.name) && s.status === "open",
        { min: 1, max: 1 }
      ).run(i).pass
    ).toBe(true);
  });
});
