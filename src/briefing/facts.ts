import type { CalendarOccurrence } from "../calendar/types";
import type { TodoWithLinks } from "../todos/types";
import { localDateTime, toLocalYmd } from "../utils/humanDates";
import type { BriefingFlag } from "./insights";

/**
 * The numbered facts a briefing is built from. The model writes from this
 * table and cites it; the checkers hold every sentence to it. Dates and times
 * are local to the household, never UTC.
 */
export interface BriefingFact {
  id: string;
  kind: "entry" | "todo" | "flag";
  title: string;
  /** YYYY-MM-DD, local. */
  date: string;
  /** Inclusive last day of a multi-day all-day entry. */
  endDate?: string;
  /** "HH:MM", local. */
  start?: string;
  end?: string;
  place?: string | null;
  people: Array<{ id: string; name: string; role: "attending" | "driving" | "assigned" | "about" }>;
  /** Flag wording. */
  text?: string;
}

const ROLE: Record<string, BriefingFact["people"][number]["role"]> = {
  ATTENDS: "attending",
  DRIVES_TO: "driving",
  ASSIGNED_TO: "assigned",
  ABOUT: "about",
};

const firstName = (label: string) => label.trim().split(/\s+/)[0] ?? label;
const hhmm = (h: number, m: number) => `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;

export function buildFacts(input: {
  occurrences: CalendarOccurrence[];
  todos: TodoWithLinks[];
  flags: BriefingFlag[];
  household: ReadonlySet<string>;
  nameOf: (id: string) => string;
  tz: string;
}): BriefingFact[] {
  const facts: BriefingFact[] = [];
  const entries = [...input.occurrences].sort((a, b) =>
    `${a.instanceDate}|${a.all_day ? "" : a.start_at}`.localeCompare(`${b.instanceDate}|${b.all_day ? "" : b.start_at}`)
  );
  for (const [i, o] of entries.entries()) {
    const people: BriefingFact["people"] = [];
    for (const l of o.links) {
      const role = ROLE[l.relation];
      if (!role || !l.node_id.startsWith("person:") || people.some((p) => p.id === l.node_id)) continue;
      people.push({ id: l.node_id, name: firstName(l.node_label ?? input.nameOf(l.node_id)), role });
    }
    const fact: BriefingFact = { id: `F${i + 1}`, kind: "entry", title: o.title, date: o.instanceDate, place: o.location, people };
    if (o.all_day) {
      const last = o.end_at ? toLocalYmd(o.end_at, input.tz) : null;
      if (last && last > o.instanceDate) fact.endDate = last;
    } else {
      const s = localDateTime(o.start_at, input.tz);
      if (s) {
        fact.date = s.ymd;
        fact.start = hhmm(s.hour, s.minute);
      }
      const e = o.end_at ? localDateTime(o.end_at, input.tz) : null;
      if (e && Date.parse(o.end_at!) > Date.parse(o.start_at)) {
        fact.end = hhmm(e.hour, e.minute);
        if (s && e.ymd !== s.ymd) fact.endDate = e.ymd;
      }
    }
    facts.push(fact);
  }
  for (const [i, t] of input.todos.entries()) {
    facts.push({
      id: `T${i + 1}`,
      kind: "todo",
      title: t.title,
      date: t.due_date ?? "",
      people: t.assignee_person_id
        ? [{ id: t.assignee_person_id, name: firstName(input.nameOf(t.assignee_person_id)), role: "assigned" }]
        : [],
    });
  }
  for (const [i, f] of input.flags.entries()) {
    facts.push({ id: `X${i + 1}`, kind: "flag", title: f.kind, date: "", people: [], text: f.text });
  }
  return facts;
}

export function renderFactTable(facts: BriefingFact[]): string {
  return facts
    .map((f) => {
      if (f.kind === "flag") return `${f.id} | flag | ${f.text ?? ""}`;
      const when = f.endDate ? `${f.date}..${f.endDate}` : f.date || "no date";
      const time = f.start ? (f.end ? `${f.start}–${f.end}` : f.start) : f.kind === "todo" ? "to-do" : "all day";
      const who = f.people.length ? f.people.map((p) => `${p.name} (${p.role})`).join(", ") : "household";
      return `${f.id} | ${when} | ${time} | ${f.title} | ${f.place || "-"} | ${who}`;
    })
    .join("\n");
}

/** What the writer may see: only what the household's briefing settings show. */
export function factSourcesFor<O, T>(
  prefs: { includeCalendar: boolean; includeTodos: boolean },
  occurrences: O[],
  todos: T[]
): { occurrences: O[]; todos: T[] } {
  return { occurrences: prefs.includeCalendar ? occurrences : [], todos: prefs.includeTodos ? todos : [] };
}
