import { describe, expect, it } from "vitest";
import {
  canReenqueue,
  describeTidyCard,
  describeTidyQueueForChat,
  orderTidyRows,
  tidyDedupeKey,
  TIDY_BANDS,
  type TidyKind,
  type TidyPayload,
  type TidyRow,
} from "../src/graph/tidyQueue";

const NOW = "2037-12-10T12:00:00.000Z";
const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.parse(NOW) - days * DAY).toISOString();
const ahead = (days: number) => new Date(Date.parse(NOW) + days * DAY).toISOString();

const person = (a: string, b: string): TidyPayload => ({
  kind: "merge_person", duplicateId: a, duplicateLabel: "Mike", canonicalId: b,
  canonicalLabel: "Michael Thornton", canonicalHint: "Tilly's coach", nodeType: "person",
});

function row(kind: TidyKind, over: Partial<TidyRow> = {}): TidyRow {
  return {
    id: `${kind}-${Math.random()}`, kind, dedupe_key: "k",
    payload: { kind: "gap_question", questionId: "q", question: "?" } as TidyPayload,
    priority: TIDY_BANDS[kind], status: "pending", answer: null, answered_by: null,
    created_at: ago(1), updated_at: ago(1), resurface_at: null, sort_key: null, ...over,
  };
}

describe("tidyDedupeKey", () => {
  it("is order independent for people and prefixed", () => {
    expect(tidyDedupeKey(person("a", "b"))).toBe(tidyDedupeKey(person("b", "a")));
    expect(tidyDedupeKey(person("a", "b")).startsWith("merge:")).toBe(true);
  });
  it("covers other kinds", () => {
    expect(tidyDedupeKey({ kind: "merge_event", duplicateEventId: "e2", duplicateTitle: "", duplicateStartAt: "",
      canonicalEventId: "e1", canonicalTitle: "", canonicalStartAt: "" }).startsWith("cal:")).toBe(true);
    expect(tidyDedupeKey({ kind: "merge_todo", firstId: "t2", firstTitle: "", secondId: "t1", secondTitle: "", conflict: null })
      .startsWith("todo:")).toBe(true);
    expect(tidyDedupeKey({ kind: "save_money", summary: "", nodes: [{ id: "n2" }, { id: "n1" }], edges: [] }))
      .toBe(tidyDedupeKey({ kind: "save_money", summary: "", nodes: [{ id: "n1" }, { id: "n2" }], edges: [] }));
    expect(tidyDedupeKey({ kind: "pick_match", label: "Dan", type: "person", sourceId: "s1", candidates: [], mention: null, edges: [] }))
      .toBe("pick:s1:dan");
    expect(tidyDedupeKey({ kind: "gap_question", questionId: "q9", question: "x" })).toBe("gap:q9");
  });
});

describe("save_money dedupe key", () => {
  const money = (nodes: unknown[], edges: unknown[]): TidyPayload => ({ kind: "save_money", summary: "", nodes, edges });
  const tax = (amount: number) => [{ id: "bill:tax", type: "Account", label: "Council tax", props: { amount, note: "x" } }];
  it("gives link-only money a real, distinct key", () => {
    const a = tidyDedupeKey(money([], [{ source_id: "person:robin", target_id: "org:judo", relation: "PAYS", props: { fee: "£30" } }]));
    const b = tidyDedupeKey(money([], [{ source_id: "person:viv", target_id: "org:judo", relation: "PAYS", props: { fee: "£30" } }]));
    expect(a).toMatch(/^money:.+/);
    expect(a).not.toBe(b);
  });
  it("changes when the amount changes, not when order or other fields do", () => {
    expect(tidyDedupeKey(money(tax(182), []))).not.toBe(tidyDedupeKey(money(tax(190), [])));
    const e1 = { source_id: "a", target_id: "b", relation: "PAYS", props: { fee: 1 } };
    const e2 = { source_id: "c", target_id: "d", relation: "PAYS", props: { fee: 2 } };
    expect(tidyDedupeKey(money([], [e1, e2]))).toBe(tidyDedupeKey(money([], [e2, e1])));
    const withNote = [{ id: "bill:tax", type: "Account", label: "Council tax", props: { amount: 182, note: "y" } }];
    expect(tidyDedupeKey(money(tax(182), []))).toBe(tidyDedupeKey(money(withNote, [])));
  });
});

describe("orderTidyRows", () => {
  it("orders by band, then age, events by start", () => {
    const kinds = Object.keys(TIDY_BANDS) as TidyKind[];
    const rows = kinds.map((k) => row(k));
    const out = orderTidyRows(rows, NOW);
    const bands = out.map((r) => TIDY_BANDS[r.kind]);
    expect(bands).toEqual([...bands].sort((a, b) => b - a));
    expect(out).toHaveLength(kinds.length);
  });
  it("sorts events by soonest sort_key and others by oldest created_at", () => {
    const e1 = row("merge_event", { id: "late", sort_key: "2037-12-20T10:00:00Z", created_at: ago(9) });
    const e2 = row("merge_event", { id: "soon", sort_key: "2037-12-12T10:00:00Z", created_at: ago(1) });
    const p1 = row("merge_person", { id: "new", created_at: ago(1) });
    const p2 = row("merge_person", { id: "old", created_at: ago(5) });
    expect(orderTidyRows([e1, e2, p1, p2], NOW).map((r) => r.id)).toEqual(["old", "new", "soon", "late"]);
  });
  it("handles later rows and excluded statuses", () => {
    const rows = [
      row("merge_person", { id: "hidden", status: "later", resurface_at: ahead(1) }),
      row("merge_person", { id: "back", status: "later", resurface_at: ago(1), created_at: ago(9) }),
      row("merge_person", { id: "pend", created_at: ago(1) }),
      row("merge_person", { id: "s", status: "stale" }),
      row("merge_person", { id: "y", status: "yes" }),
      row("merge_person", { id: "n", status: "no" }),
      row("merge_person", { id: "a", status: "answered" }),
    ];
    expect(orderTidyRows(rows, NOW).map((r) => r.id)).toEqual(["pend", "back"]);
  });
  it("defaults to 10", () => {
    const rows = Array.from({ length: 15 }, () => row("merge_person"));
    expect(orderTidyRows(rows, NOW)).toHaveLength(10);
    expect(orderTidyRows(rows, NOW, 3)).toHaveLength(3);
  });
});

describe("canReenqueue", () => {
  it("never re-asks a no, except old gap questions", () => {
    expect(canReenqueue({ kind: "merge_person", status: "no", updated_at: ago(1000) }, NOW)).toBe(false);
    expect(canReenqueue({ kind: "gap_question", status: "no", updated_at: ago(89) }, NOW)).toBe(false);
    expect(canReenqueue({ kind: "gap_question", status: "no", updated_at: ago(91) }, NOW)).toBe(true);
  });
  it("handles queued and stale", () => {
    expect(canReenqueue({ kind: "merge_person", status: "pending", updated_at: ago(1) }, NOW)).toBe(false);
    expect(canReenqueue({ kind: "merge_person", status: "later", updated_at: ago(1) }, NOW)).toBe(false);
    expect(canReenqueue({ kind: "pick_match", status: "stale", updated_at: ago(1) }, NOW)).toBe(true);
  });
});

describe("describeTidyCard", () => {
  const withPayload = (payload: TidyPayload) => row(payload.kind as TidyKind, { payload });
  const fx = (i: number): TidyPayload => fixtures[i]!;
  const fixtures: TidyPayload[] = [
    person("a", "b"),
    { kind: "merge_other", duplicateId: "a", duplicateLabel: "Tesco", canonicalId: "b", canonicalLabel: "Tesco Express", nodeType: "place" },
    { kind: "merge_event", duplicateEventId: "e2", duplicateTitle: "Swim", duplicateStartAt: "2037-12-12T09:00:00Z",
      canonicalEventId: "e1", canonicalTitle: "Swimming", canonicalStartAt: "2037-12-12T09:00:00Z" },
    { kind: "merge_todo", firstId: "t1", firstTitle: "Buy milk", secondId: "t2", secondTitle: "Get milk", conflict: null },
    { kind: "merge_todo", firstId: "t1", firstTitle: "Buy milk", secondId: "t2", secondTitle: "Get milk",
      conflict: { first: { assignee: "Mum", due: "2037-12-12" }, second: { assignee: "Dad", due: null } } },
    { kind: "save_money", summary: "Judo costs 30 a month", nodes: [], edges: [] },
    { kind: "pick_match", label: "Dan", type: "person", sourceId: "s", candidates: [{ id: "c1", label: "Dan Smith", hint: "Dad's friend" }], mention: null, edges: [] },
    { kind: "gap_question", questionId: "q", question: "Who collects Tilly on Fridays?" },
  ];

  it("describes people", () => {
    const v = describeTidyCard(withPayload(person("a", "b")));
    expect(v.prompt).toBe("Are these the same person?");
    expect(v.input).toBe("yes_no");
    expect(v.options).toEqual([{ id: "duplicate", label: "Mike" }, { id: "canonical", label: "Michael Thornton", hint: "Tilly's coach" }]);
  });
  it("describes other and events", () => {
    expect(describeTidyCard(withPayload(fx(1))).prompt).toBe("Are these the same?");
    const e = describeTidyCard(withPayload(fx(2)));
    expect(e.prompt).toBe("Same event?");
    expect(e.input).toBe("yes_no");
    expect(e.options?.[0]).toEqual({ id: "duplicate", label: "Swim", hint: "Sat 12 Dec, 9am" });
  });
  it("shows event times and asks which is right when they differ", () => {
    const ev = (a: string, b: string): TidyPayload => ({ kind: "merge_event", duplicateEventId: "e2", duplicateTitle: "Swim", duplicateStartAt: a,
      canonicalEventId: "e1", canonicalTitle: "Swimming", canonicalStartAt: b });
    // Same instant written two ways is still the same time.
    const same = describeTidyCard(withPayload(ev("2037-12-16T15:00:00Z", "2037-12-16T15:00:00.000Z")));
    expect(same).toMatchObject({ prompt: "Same event?", input: "yes_no" });
    expect(same.options?.[1]?.hint).toBe("Wed 16 Dec, 3pm");
    const diff = describeTidyCard(withPayload(ev("2037-12-16T15:00:00Z", "2037-12-16T16:30:00Z")));
    expect(diff.prompt).toBe("Same event — which time is right?");
    expect(diff.input).toBe("pick");
    expect(diff.options).toEqual([
      { id: "duplicate", label: "Swim", hint: "Wed 16 Dec, 3pm" },
      { id: "canonical", label: "Swimming", hint: "Wed 16 Dec, 4:30pm" },
    ]);
    const allDay = describeTidyCard(withPayload(ev("2037-12-16", "2037-12-16T09:00:00Z")));
    expect(allDay.input).toBe("pick");
    expect(allDay.options?.map((o) => o.hint)).toEqual(["Wed 16 Dec, all day", "Wed 16 Dec, 9am"]);
    const bothAllDay = describeTidyCard(withPayload(ev("2037-12-16", "2037-12-16")));
    expect(bothAllDay.input).toBe("yes_no");
    expect(bothAllDay.options?.[0]?.hint).toBe("Wed 16 Dec, all day");
  });
  it("describes todos", () => {
    const a = describeTidyCard(withPayload(fx(3)));
    expect(a).toMatchObject({ prompt: "Same to-do?", input: "yes_no" });
    const b = describeTidyCard(withPayload(fx(4)));
    expect(b.input).toBe("pick");
    expect(b.options?.map((o) => o.id)).toEqual(["first", "second"]);
    expect(b.options?.[0]?.hint).toBe("Mum · due Sat 12 Dec");
  });
  it("describes money, pick and gap", () => {
    expect(describeTidyCard(withPayload(fx(5)))).toMatchObject({ prompt: "Save this?", detail: "Judo costs 30 a month", input: "yes_no" });
    const p = describeTidyCard(withPayload(fx(6)));
    expect(p.prompt).toBe("Which Dan did you mean?");
    expect(p.input).toBe("pick");
    expect(p.options).toEqual([{ id: "c1", label: "Dan Smith", hint: "Dad's friend" }, { id: "new", label: "Someone new" }]);
    expect(describeTidyCard(withPayload(fx(7)))).toMatchObject({ prompt: "Who collects Tilly on Fridays?", input: "text" });
  });
  it("renders dates in household time and keeps date-only values fixed", () => {
    const ev = (iso: string): TidyPayload => ({ kind: "merge_event", duplicateEventId: "e2", duplicateTitle: "Party", duplicateStartAt: iso,
      canonicalEventId: "e1", canonicalTitle: "Party", canonicalStartAt: iso });
    const hint = (p: TidyPayload, tz?: string) => describeTidyCard(withPayload(p), tz).options?.[0]?.hint;
    expect(hint(ev("2037-06-12T23:30:00Z"))).toBe("Sat 13 Jun, 12:30am");
    expect(hint(ev("2037-06-12T23:30:00Z"), "America/New_York")).toBe("Fri 12 Jun, 7:30pm");
    const todo = (due: string): TidyPayload => ({ kind: "merge_todo", firstId: "a", firstTitle: "A", secondId: "b", secondTitle: "B",
      conflict: { first: { assignee: "Mum", due }, second: { assignee: null, due: null } } });
    expect(hint(todo("2037-12-12"), "America/New_York")).toBe("Mum · due Sat 12 Dec");
    expect(hint(todo("2037-06-12T23:30:00Z"))).toBe("Mum · due Sat 13 Jun");
  });
  it("shows where a which-one mention came from", () => {
    const pm: TidyPayload = { kind: "pick_match", label: "Dan", type: "Person", sourceId: "s", candidates: [], mention: null, edges: [],
      context: "From a chat: Dan · coaches · Tilly" };
    expect(describeTidyCard(withPayload(pm)).detail).toBe("From a chat: Dan · coaches · Tilly");
  });
  it("words the new option by type", () => {
    const pm = (type: string): TidyPayload => ({ kind: "pick_match", label: "Dan", type, sourceId: "s", candidates: [], mention: null, edges: [] });
    expect(describeTidyCard(withPayload(pm("Person"))).options?.[0]?.label).toBe("Someone new");
    expect(describeTidyCard(withPayload(pm("place"))).options?.[0]?.label).toBe("Something new");
  });
  it("never uses internal words", () => {
    for (const f of fixtures) {
      expect(JSON.stringify(describeTidyCard(withPayload(f)))).not.toMatch(/\b(node|edge|merge|graph)\b/i);
    }
  });
});

describe("describeTidyQueueForChat", () => {
  const url = "https://kinbrain.example/app/";
  it("says all tidy when nothing waits", () => {
    expect(describeTidyQueueForChat(0, url)).toBe("All tidy — nothing waiting.");
  });
  it("points to the app when things wait", () => {
    expect(describeTidyQueueForChat(6, url)).toBe(
      "6 quick things to tidy up. Open Settings → Tidy up in the app: https://kinbrain.example/app/"
    );
    expect(describeTidyQueueForChat(1, url)).toContain("1 quick thing to tidy up.");
  });
});
