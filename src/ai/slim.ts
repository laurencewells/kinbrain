/**
 * Agent Token Diet: what the read tools hand the model. Times are local
 * wall-clock with the weekday ("Wed 2026-12-09 17:00-18:00"), the same form
 * the write tools take, so the model never converts UTC or works out a
 * weekday. Nulls, defaults, bookkeeping fields and full link props are left
 * out; every id the write tools need stays.
 */
import type { CalendarEventWithLinks, CalendarOccurrence } from "../calendar/types";
import type { BrainSearchHit, GraphEdge, GraphNode, NeighborResult, NodeProps } from "../graph/types";
import type { TodoWithLinks } from "../todos/types";

const NOTE_MAX = 240;
const PROP_MAX = 200;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const BYDAY: Record<string, string> = { MO: "Mon", TU: "Tue", WE: "Wed", TH: "Thu", FR: "Fri", SA: "Sat", SU: "Sun" };

function trim(text: string | null | undefined, max: number): string | undefined {
  const t = text?.trim();
  if (!t) return undefined;
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** Local parts of an instant: "2026-12-09", "17:00", "Wed". */
function localParts(iso: string, tz: string): { ymd: string; hm: string; day: string } | null {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      weekday: "short",
    })
      .formatToParts(new Date(ms))
      .map((p) => [p.type, p.value])
  );
  return { ymd: `${parts.year}-${parts.month}-${parts.day}`, hm: `${parts.hour}:${parts.minute}`, day: parts.weekday! };
}

function dayOf(ymd: string): string {
  const ms = Date.parse(`${ymd.slice(0, 10)}T12:00:00Z`);
  return Number.isNaN(ms) ? "" : `${WEEKDAYS[new Date(ms).getUTCDay()]} `;
}

/** "Wed 2026-12-09 17:00-18:00", "Fri 2026-12-11 all day", "Thu 2026-12-24 to Sat 2026-12-26 all day". */
export function localWhen(start: string, end: string | null, allDay: boolean, tz: string): string {
  if (allDay || /^\d{4}-\d{2}-\d{2}$/.test(start.trim())) {
    const s = start.slice(0, 10);
    const e = end?.slice(0, 10);
    return e && e !== s ? `${dayOf(s)}${s} to ${dayOf(e)}${e} all day` : `${dayOf(s)}${s} all day`;
  }
  const a = localParts(start, tz);
  if (!a) return start;
  const b = end ? localParts(end, tz) : null;
  if (!b) return `${a.day} ${a.ymd} ${a.hm}`;
  return b.ymd === a.ymd ? `${a.day} ${a.ymd} ${a.hm}-${b.hm}` : `${a.day} ${a.ymd} ${a.hm} to ${b.day} ${b.ymd} ${b.hm}`;
}

/** "weekly Wed", "every 2 weeks Mon, Thu", "monthly", else the rule itself. */
export function describeRrule(rrule: string | null | undefined): string | undefined {
  if (!rrule) return undefined;
  const parts = Object.fromEntries(
    rrule
      .replace(/^RRULE:/i, "")
      .split(";")
      .map((kv) => kv.split("=") as [string, string])
      .filter(([k, v]) => k && v)
      .map(([k, v]) => [k.toUpperCase(), v.toUpperCase()])
  );
  const known = new Set(["FREQ", "BYDAY", "INTERVAL", "WKST"]);
  if (Object.keys(parts).some((k) => !known.has(k))) return rrule;
  const days = parts.BYDAY?.split(",").map((d) => BYDAY[d]);
  if (days?.some((d) => !d)) return rrule;
  const n = Number(parts.INTERVAL ?? "1");
  const unit = { DAILY: "day", WEEKLY: "week", MONTHLY: "month", YEARLY: "year" }[parts.FREQ ?? ""];
  if (!unit || !Number.isInteger(n) || n < 1) return rrule;
  const base = n === 1 ? { day: "daily", week: "weekly", month: "monthly", year: "yearly" }[unit] : `every ${n} ${unit}s`;
  return days?.length ? `${base} ${days.join(", ")}` : base;
}

function slimLinks(links: ReadonlyArray<{ node_id: string; relation: string; node_label?: string }> | undefined) {
  if (!links || links.length === 0) return undefined;
  return links.map((l) => (l.node_label ? { id: l.node_id, rel: l.relation, label: l.node_label } : { id: l.node_id, rel: l.relation }));
}

function compact<T extends Record<string, unknown>>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== false)) as Partial<T>;
}

export function slimOccurrence(o: CalendarOccurrence, tz: string) {
  return compact({
    id: o.event_id,
    kind: o.kind,
    title: o.title,
    when: localWhen(o.start_at, o.end_at, o.all_day, o.timezone || tz),
    // Named as the write tools name it, for op "reschedule" / "skip_instance".
    ...(o.isRecurringInstance ? { recurrenceInstanceDate: o.instanceDate } : {}),
    repeats: describeRrule(o.rrule),
    status: o.status === "confirmed" ? undefined : o.status,
    location: o.location ?? undefined,
    notes: trim(o.notes, NOTE_MAX),
    links: slimLinks(o.links),
  });
}

export function slimEvent(e: CalendarEventWithLinks, tz: string) {
  return compact({
    id: e.id,
    kind: e.kind,
    title: e.title,
    when: localWhen(e.start_at, e.end_at, e.all_day, e.timezone || tz),
    repeats: describeRrule(e.rrule),
    skipped: e.exdates?.length ? e.exdates : undefined,
    status: e.status === "confirmed" ? undefined : e.status,
    location: e.location ?? undefined,
    notes: trim(e.notes, NOTE_MAX),
    links: slimLinks(e.links),
  });
}

export function slimTodo(t: TodoWithLinks & { overdue?: boolean; days_overdue?: number }) {
  return compact({
    id: t.id,
    title: t.title,
    status: t.status === "open" ? undefined : t.status,
    due: t.due_date ? `${dayOf(t.due_date)}${t.due_date.slice(0, 10)}` : undefined,
    overdue_days: t.overdue ? t.days_overdue : undefined,
    assignee_person_id: t.assignee_person_id ?? undefined,
    assignee: t.assignee_label ?? undefined,
    repeats: describeRrule(t.rrule),
    priority: t.priority === "normal" ? undefined : t.priority,
    calendar_event_id: t.calendar_event_id ?? undefined,
    notes: trim(t.notes, NOTE_MAX),
    links: slimLinks(t.links),
  });
}

/** Props without empty values, long strings cut. */
function slimProps(props: NodeProps | undefined): NodeProps | undefined {
  if (!props) return undefined;
  const out: NodeProps = {};
  for (const [k, v] of Object.entries(props)) {
    if (v === null || v === undefined || v === "") continue;
    out[k] = typeof v === "string" ? trim(v, PROP_MAX)! : v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function slimNode(n: GraphNode) {
  return compact({ id: n.id, type: n.type, label: n.label, props: slimProps(n.props) });
}

function slimEdge(e: GraphEdge) {
  return compact({ from: e.source_id, to: e.target_id, rel: e.relation, props: slimProps(e.props) });
}

/** UTC instants inside free text ("2026-12-08T15:30:00Z") as local "Tue 2026-12-08 15:30". */
export function localiseInstants(text: string, tz: string): string {
  return text.replace(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z/g, (iso) => {
    const p = localParts(iso, tz);
    return p ? `${p.day} ${p.ymd} ${p.hm}` : iso;
  });
}

export function slimHit(h: BrainSearchHit, tz: string) {
  const props = slimProps(h.props);
  const snippet = props ? undefined : trim(h.snippet, PROP_MAX);
  return compact({
    scope: h.scope,
    id: h.id,
    type: h.type,
    title: h.title,
    props,
    // A node's snippet repeats its props; keep it for everything else.
    snippet: snippet ? localiseInstants(snippet, tz) : undefined,
    at: h.scope === "message" || h.scope === "episode" ? h.timestamp?.slice(0, 16) : undefined,
  });
}

export function slimNeighbors(r: NeighborResult, tz: string) {
  return compact({
    center: r.center ? slimNode(r.center) : null,
    nodes: r.nodes.map(slimNode),
    edges: r.edges.map(slimEdge),
    calendar: r.calendarEvents?.length ? r.calendarEvents.map((e) => slimEvent(e, tz)) : undefined,
    todos: r.todos?.length ? r.todos.map((t) => slimTodo(t)) : undefined,
  });
}
