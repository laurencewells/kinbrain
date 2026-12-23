import type { CalendarOccurrence } from "../calendar/types";
import type { TodoWithLinks } from "../todos/types";

/** Relations that make an event someone's own. */
export const ATTENDANCE_RELATIONS = new Set(["ATTENDS", "DRIVES_TO", "ASSIGNED_TO"]);

const MAX_PEOPLE = 6;
const MAX_ITEMS = 4;

/**
 * Household members an occurrence belongs to (none = the whole family).
 * Outsiders linked to it ("Dinner with Nadia") don't make it anyone's.
 */
export function attendeesOf(occ: Pick<CalendarOccurrence, "links">, household: ReadonlySet<string>): string[] {
  return [
    ...new Set(
      occ.links
        .filter((l) => ATTENDANCE_RELATIONS.has(l.relation) && household.has(l.node_id))
        .map((l) => l.node_id)
    ),
  ];
}

/**
 * "Family today & tomorrow": the other members' events and their to-dos due
 * today or tomorrow, one line per person. Times stay ISO; humaniseDates()
 * makes them readable at the end, like the rest of the briefing.
 */
export function familyLines(input: {
  occurrences: CalendarOccurrence[];
  todos: TodoWithLinks[];
  recipientId: string;
  today: string;
  tomorrow: string;
  nameOf: (personId: string) => string;
  household: ReadonlySet<string>;
}): string[] {
  const { recipientId, today, tomorrow } = input;
  const inWindow = (ymd: string | null | undefined) => ymd === today || ymd === tomorrow;
  const people = new Map<string, Array<{ key: string; text: string }>>();
  const add = (personId: string, key: string, text: string) => {
    if (personId === recipientId) return;
    const list = people.get(personId) ?? [];
    list.push({ key, text });
    people.set(personId, list);
  };

  for (const occ of input.occurrences) {
    // Multi-day all-day entries (a trip) count while they last; end_at is inclusive.
    const lastDay = occ.all_day && occ.end_at && occ.end_at.slice(0, 10) > occ.instanceDate ? occ.end_at.slice(0, 10) : occ.instanceDate;
    const started = occ.instanceDate < today;
    if (!(inWindow(occ.instanceDate) || (started && lastDay >= today))) continue;
    const who = attendeesOf(occ, input.household);
    // The recipient's own events are in "Your Schedule".
    if (who.length === 0 || who.includes(recipientId)) continue;
    const when = started
      ? `away until ${lastDay}`
      : occ.all_day
        ? `all day${occ.instanceDate === tomorrow ? ", tomorrow" : ""}`
        : occ.start_at;
    const key = started ? `${today}T00` : `${occ.instanceDate}T${occ.all_day ? "00" : occ.start_at.slice(11)}`;
    for (const id of who) add(id, key, `${occ.title} (${when})`);
  }
  for (const t of input.todos) {
    if (!t.assignee_person_id || !inWindow(t.due_date)) continue;
    add(t.assignee_person_id, `${t.due_date}T~`, `due ${t.due_date === today ? "today" : "tomorrow"}: ${t.title}`);
  }
  if (people.size === 0) return [];

  const rows = [...people.entries()]
    .map(([id, items]) => ({ id, items: [...items].sort((a, b) => a.key.localeCompare(b.key)) }))
    .sort((a, b) => a.items[0]!.key.localeCompare(b.items[0]!.key))
    .slice(0, MAX_PEOPLE);
  return [
    "",
    "Family today & tomorrow:",
    ...rows.map(({ id, items }) => {
      const first = input.nameOf(id).trim().split(/\s+/)[0] || id;
      return `- ${first}: ${items.slice(0, MAX_ITEMS).map((i) => i.text).join(" · ")}`;
    }),
  ];
}
