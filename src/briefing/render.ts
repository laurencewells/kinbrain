import type { CalendarOccurrence } from "../calendar/types";
import { formatLongDate, formatTimeRange, toLocalYmd } from "../utils/humanDates";
import { attendeesOf } from "./family";

/**
 * The briefing body in plain sentences, day by day (Today, Tomorrow, Later
 * this week), from the data alone: no model touches these lines. Dates stay
 * ISO where they are dates ("2037-12-11, ..."); humaniseDates() makes them
 * "Fri 11 Dec" at the end, like the rest of Kinbrain's text.
 */

export interface BodyInput {
  occurrences: CalendarOccurrence[];
  /** The reader's Person id; null = a household briefing (names on everything, no "you"). */
  recipientId: string | null;
  household: ReadonlySet<string>;
  nameOf: (personId: string) => string;
  today: string;
  tz: string;
  /** Already-worded to-do lines (without bullets). */
  todos: { yours: string[]; shared: string[]; laterShared: number };
  /** Today's timed reminders relevant to the reader. */
  reminders?: string[];
  deadlines: string[];
  overdue: string[];
  pending: { count: number; lines: string[] };
  shopping: string[];
  projects: string[];
  includeCalendar: boolean;
  /** The document an entry came from ("club-flyer.pdf"), if worth naming. */
  sourceOf?: (occ: CalendarOccurrence) => string | null;
}

const MAX_LATER = 6;
const ONLINE = /\b(teams|zoom|google meet|meet|online|webex|skype|facetime|phone|call)\b/i;

const firstName = (label: string) => label.trim().split(/\s+/)[0] || label;

function addDays(ymd: string, n: number): string {
  return new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

export function greeting(firstNameOrNull: string | null, today: string): string {
  return `Morning${firstNameOrNull ? ` ${firstNameOrNull}` : ""}, it's ${formatLongDate(today, today)}.`;
}

function joinNames(names: string[]): string {
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} & ${names[names.length - 1]}`;
}

function squash(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

/** "Spin Class (JudoCo)" at "JudoCo Central" -> "Spin Class". */
function cleanTitle(title: string, place: string | null): string {
  if (!place) return title;
  return title.replace(/\s*\(([^)]+)\)\s*/g, (m, inner: string) => (squash(place).includes(squash(inner)) ? " " : m)).trim();
}

function placePart(place: string | null): string {
  if (!place) return "";
  return `${ONLINE.test(place) ? " on" : " at"} ${place}`;
}

interface Row {
  day: string;
  sortKey: string;
  /** 0 own, 1 another member's, 2 shared. */
  group: number;
  text: string;
  /** For grouping shared visits: "Hair Salon|12 Elm Road". */
  groupKey?: string;
  groupItem?: string;
}

function rowFor(o: CalendarOccurrence, input: BodyInput): Row | null {
  const lastDay =
    o.all_day && o.end_at && toLocalYmd(o.end_at, input.tz) > o.instanceDate ? toLocalYmd(o.end_at, input.tz) : o.instanceDate;
  const started = o.instanceDate < input.today;
  if (started && !(o.all_day && lastDay >= input.today)) return null;
  const day = started ? input.today : o.all_day ? o.instanceDate : toLocalYmd(o.start_at, input.tz);
  const time = formatTimeRange(o, input.tz);
  const title = cleanTitle(o.title, o.location);
  const place = placePart(o.location);
  const span = o.all_day && lastDay > o.instanceDate ? ` (${started ? "away " : ""}until ${lastDay})` : "";
  const extras: string[] = [];
  const needs = o.links.filter((l) => l.relation === "REQUIRES").map((l) => l.node_label ?? l.node_id);
  const source = input.sourceOf?.(o) ?? null;
  const withNeeds = () => [
    ...extras,
    ...(needs.length > 0 ? [`bring ${needs.join(", ")}`] : []),
    ...(source ? [`from ${source}`] : []),
  ];

  // The reader is always one of the household, registered or not.
  const members = attendeesOf(o, input.recipientId ? new Set([...input.household, input.recipientId]) : input.household);
  const attending = members.filter((id) => !o.links.some((l) => l.node_id === id && l.relation === "DRIVES_TO"));
  const drivers = o.links.filter((l) => l.relation === "DRIVES_TO").map((l) => l.node_id);
  const name = (id: string) => firstName(input.nameOf(id));
  const me = input.recipientId;
  const mine = !!me && members.includes(me);
  const sortKey = o.all_day ? "" : o.start_at;

  if (mine) {
    if (drivers.includes(me!)) {
      // Anyone riding counts here, members or not (a friend's child on the school run).
      const riders = [
        ...new Set(o.links.filter((l) => l.relation === "ATTENDS" && l.node_id.startsWith("person:") && l.node_id !== me).map((l) => l.node_id)),
      ];
      extras.push(riders.length > 0 ? `you're driving ${joinNames(riders.map(name))}` : "you're driving");
    } else {
      const other = drivers.filter((id) => id !== me);
      if (other.length > 0) extras.push(`${joinNames(other.map(name))} driving`);
    }
    const lead = time ? `${time} ${title}` : title;
    const tail = withNeeds();
    return { day, sortKey, group: 0, text: `${lead}${span}${place}${tail.length ? `, ${tail.join(", ")}` : ""}` };
  }

  if (members.length > 0) {
    const who = attending.length > 0 ? attending : members;
    const driving = drivers.filter((id) => !who.includes(id));
    if (driving.length > 0) extras.push(me && driving.includes(me) ? "you're driving" : `${joinNames(driving.map(name))} driving`);
    const body = `${title}${time ? ` ${time}` : ""}${span}${place}`;
    return {
      day,
      sortKey,
      group: 1,
      text: `${joinNames(who.map(name))}: ${body}${withNeeds().length ? `, ${withNeeds().join(", ")}` : ""}`,
    };
  }

  const tagged = /^(.+?)\s*\(([^)]+)\)$/.exec(o.title.trim());
  const tail = withNeeds();
  const row: Row = { day, sortKey, group: 2, text: `${time ? `${time} ${title}` : title}${span}${place}${tail.length ? `, ${tail.join(", ")}` : ""}` };
  if (tagged && o.location && time && tail.length === 0) {
    row.groupKey = `${tagged[2]!.trim()}|${o.location}`;
    row.groupItem = `${tagged[1]!.trim()} ${startClock(time)}`;
  }
  return row;
}

/** Shared visits with the same tag and place on one day collapse: "Hair Salon at 12 Elm Road: Priya 9am, Omar 12pm". */
function collapse(rows: Row[]): string[] {
  const out: string[] = [];
  const done = new Set<number>();
  for (let i = 0; i < rows.length; i++) {
    if (done.has(i)) continue;
    const r = rows[i]!;
    if (r.groupKey) {
      const same = rows.map((x, j) => (x.groupKey === r.groupKey ? j : -1)).filter((j) => j >= 0);
      if (same.length > 1) {
        same.forEach((j) => done.add(j));
        const [tag, place] = r.groupKey.split("|") as [string, string];
        out.push(`${tag}${placePart(place)}: ${same.map((j) => rows[j]!.groupItem).join(", ")}`);
        continue;
      }
    }
    out.push(r.text);
  }
  return out;
}

/** "9–10am" -> "9am", "11am–12:30pm" -> "11am": the start, with its am/pm. */
function startClock(range: string): string {
  const [start, end = ""] = range.split("–") as [string, string?];
  if (/[ap]m$/.test(start)) return start;
  return `${start}${/[ap]m$/.test(end) ? end.slice(-2) : ""}`;
}

export function renderBody(input: BodyInput): string[] {
  const lines: string[] = [];
  const section = (heading: string, items: string[]) => {
    if (items.length === 0) return;
    lines.push("", heading, ...items.map((i) => `• ${i}`));
  };

  if (input.includeCalendar) {
    const rows = input.occurrences
      .map((o) => rowFor(o, input))
      .filter((r): r is Row => !!r);
    const byOrder = (a: Row, b: Row) => a.group - b.group || a.sortKey.localeCompare(b.sortKey);
    const tomorrow = addDays(input.today, 1);
    section("Today", collapse(rows.filter((r) => r.day === input.today).sort(byOrder)));
    section("Tomorrow", collapse(rows.filter((r) => r.day === tomorrow).sort(byOrder)));
    const later = rows
      .filter((r) => r.day > tomorrow)
      .sort((a, b) => a.day.localeCompare(b.day) || byOrder(a, b))
      .map((r) => ({ ...r, text: `${r.day}, ${r.text}` }));
    const laterLines = later.slice(0, MAX_LATER).map((r) => r.text);
    if (later.length > MAX_LATER) laterLines.push(`…and ${later.length - MAX_LATER} more`);
    section("Later this week", laterLines);
  }

  const todo = [...input.todos.yours, ...input.todos.shared];
  if (input.todos.laterShared > 0) todo.push(`…and ${input.todos.laterShared} more later (send /todo)`);
  section("To do", todo);
  section("Reminders", input.reminders ?? []);
  section("Renewals & deadlines", input.deadlines);
  section("Overdue", input.overdue);
  if (input.pending.count > 0) {
    section(`Waiting for your OK (${input.pending.count}), send /pending`, input.pending.lines);
  }
  if (input.shopping.length > 0) lines.push("", `Shopping: ${input.shopping.join(", ")}`);
  if (input.projects.length > 0) {
    // Sits right under Shopping as a pair of one-liners.
    if (input.shopping.length === 0) lines.push("");
    lines.push(`On the go: ${input.projects.join(", ")}`);
  }

  if (lines.length === 0) return ["", "Nothing planned for today yet. Have a great day!"];
  return lines;
}

/** Last line of every free-form briefing: how to flag a mistake. */
export const BRIEFING_FEEDBACK_FOOTER = "Spot a mistake? Reply 👎 and tell me what's wrong.";

export function withFeedbackFooter(text: string): string {
  return `${text.trimEnd()}\n\n${BRIEFING_FEEDBACK_FOOTER}`;
}
