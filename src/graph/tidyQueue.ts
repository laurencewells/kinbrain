import { splitFinancialProps } from "../ai/remember";
import { mergePairKey } from "./hygiene";

export type TidyKind =
  | "merge_person" | "merge_other" | "merge_event" | "merge_todo" | "save_money"
  | "pick_match" | "gap_question" | "link_guess" | "link_kind";
export type TidyStatus = "pending" | "later" | "yes" | "no" | "answered" | "stale";
export type TidyAnswer = "yes" | "no" | "later";

/** What answering a card did, in words the app can show as they are. */
export type TidyAnswerResult =
  | { ok: true; applied: string }
  | { ok: false; status: 404 }
  | { ok: false; status: 409; alreadyAnsweredBy?: string; stale?: boolean }
  | { ok: false; status: 400; error: string }
  | { ok: false; status: 502; error: string };

export interface TodoSnapshot { title: string; assignee_person_id: string | null; due_date: string | null }

export type TidyPayload =
  | { kind: "merge_person" | "merge_other"; duplicateId: string; duplicateLabel: string; duplicateHint?: string;
      canonicalId: string; canonicalLabel: string; canonicalHint?: string; nodeType: string }
  | { kind: "merge_event"; duplicateEventId: string; duplicateTitle: string; duplicateStartAt: string;
      canonicalEventId: string; canonicalTitle: string; canonicalStartAt: string }
  | { kind: "merge_todo"; firstId: string; firstTitle: string; secondId: string; secondTitle: string;
      /** The raw fields each side had when queued; a card goes stale if either to-do has changed since. */
      snapshot?: { first: TodoSnapshot; second: TodoSnapshot };
      conflict: null | { first: { assignee: string | null; due: string | null }; second: { assignee: string | null; due: string | null } } }
  | { kind: "save_money"; summary: string; nodes: unknown[]; edges: unknown[] }
  | { kind: "pick_match"; label: string; type: string; sourceId: string;
      candidates: { id: string; label: string; hint?: string }[]; mention: unknown; edges: unknown[];
      /** Where the mention came from, in plain words ("From a chat: Dan · coaches · Ella"). */
      context?: string }
  | { kind: "gap_question"; questionId: string; question: string };

export interface TidyRow {
  id: string; kind: TidyKind; dedupe_key: string; payload: TidyPayload;
  priority: number; status: TidyStatus; answer: unknown | null; answered_by: string | null;
  created_at: string; updated_at: string; resurface_at: string | null; sort_key: string | null;
}

export interface TidyCardView {
  id: string; kind: TidyKind; prompt: string; detail?: string;
  input: "yes_no" | "pick" | "text";
  options?: { id: string; label: string; hint?: string }[];
}

export const TIDY_BANDS: Record<TidyKind, number> = {
  merge_person: 100, save_money: 100, merge_event: 90,
  merge_other: 70, merge_todo: 70, pick_match: 60,
  link_guess: 50, link_kind: 50, gap_question: 40,
};
export const TIDY_SESSION_SIZE = 10;
export const LATER_RESURFACE_MS = 3 * 86_400_000;
export const GAP_NO_REASK_MS = 90 * 86_400_000;
export const PICK_MATCH_STALE_MS = 30 * 86_400_000;
/** Money cards nobody answered in a month are out of date: the amount may well have moved on. */
export const SAVE_MONEY_STALE_MS = 30 * 86_400_000;

export function tidyDedupeKey(p: TidyPayload): string {
  switch (p.kind) {
    case "merge_person":
    case "merge_other":
      return `merge:${mergePairKey(p.duplicateId, p.canonicalId)}`;
    case "merge_event":
      return `cal:${mergePairKey(p.duplicateEventId, p.canonicalEventId)}`;
    case "merge_todo":
      return `todo:${mergePairKey(p.firstId, p.secondId)}`;
    case "save_money":
      return `money:${moneyFingerprint(p)}`;
    case "pick_match":
      return `pick:${p.sourceId}:${p.label.toLowerCase()}`;
    case "gap_question":
      return `gap:${p.questionId}`;
  }
}

type MoneyNode = { id: string; props: Record<string, unknown> };
type MoneyEdge = { source_id: string; target_id: string; relation: string; props: Record<string, unknown> };

function moneyParts(p: Extract<TidyPayload, { kind: "save_money" }>): { nodes: MoneyNode[]; edges: MoneyEdge[] } {
  const rec = (v: unknown): Record<string, unknown> =>
    v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  return {
    nodes: p.nodes.map(rec).filter((n) => str(n.id)).map((n) => ({ id: str(n.id), props: rec(n.props) })),
    edges: p.edges
      .map(rec)
      .filter((e) => str(e.source_id) && str(e.target_id))
      .map((e) => ({ source_id: str(e.source_id), target_id: str(e.target_id), relation: str(e.relation), props: rec(e.props) })),
  };
}

/** The node ids, links ("source|RELATION|target") and link ends a money card would save. */
export function moneyTouches(p: Extract<TidyPayload, { kind: "save_money" }>): {
  nodeIds: string[];
  edgeKeys: string[];
  edgeEnds: string[];
} {
  const { nodes, edges } = moneyParts(p);
  return {
    nodeIds: nodes.map((n) => n.id),
    edgeKeys: edges.map((e) => `${e.source_id}|${e.relation}|${e.target_id}`),
    edgeEnds: edges.flatMap((e) => [e.source_id, e.target_id]),
  };
}

/** JSON with object keys sorted, so equal content always reads the same. */
function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

/** cyrb53: a small, stable, non-cryptographic 53-bit string hash. */
function hash53(str: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** What a money card would save (ids, links and their money fields), as a short stable hash. */
function moneyFingerprint(p: Extract<TidyPayload, { kind: "save_money" }>): string {
  const { nodes, edges } = moneyParts(p);
  const money = (props: Record<string, unknown>) => splitFinancialProps(props).money;
  const items = [
    ...nodes.map((n) => stableJson(["n", n.id, money(n.props)])),
    ...edges.map((e) => stableJson(["e", e.source_id, e.relation, e.target_id, money(e.props)])),
  ].sort();
  return hash53(items.join("\n"));
}

export function orderTidyRows(rows: TidyRow[], nowIso: string, limit: number = TIDY_SESSION_SIZE): TidyRow[] {
  const now = Date.parse(nowIso);
  const live = rows.filter((r) => {
    if (r.status === "pending") return true;
    if (r.status === "later") return r.resurface_at !== null && Date.parse(r.resurface_at) <= now;
    return false;
  });
  const band = (r: TidyRow) => TIDY_BANDS[r.kind] ?? r.priority;
  const time = (r: TidyRow) =>
    Date.parse(r.kind === "merge_event" && r.sort_key ? r.sort_key : r.created_at) || 0;
  return live
    .sort((a, b) =>
      band(b) - band(a) ||
      (a.status === "later" ? 1 : 0) - (b.status === "later" ? 1 : 0) ||
      time(a) - time(b))
    .slice(0, limit);
}

export function canReenqueue(
  existing: Pick<TidyRow, "kind" | "status" | "updated_at">,
  nowIso: string,
): boolean {
  if (existing.status === "stale") return true;
  if (existing.status === "no" && existing.kind === "gap_question") {
    return Date.parse(nowIso) - Date.parse(existing.updated_at) > GAP_NO_REASK_MS;
  }
  return false;
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmtFor(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: tz });
    fmtCache.set(tz, f);
  }
  return f;
}

// Date-only strings ("2026-12-12") are calendar dates: render them as-is, no tz shift.
// Datetimes are instants: render them in the household timezone.
function shortDate(iso: string, tz: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(iso.trim());
  const f = dateOnly
    ? new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })
    : fmtFor(tz);
  const parts = Object.fromEntries(f.formatToParts(d).map((p) => [p.type, p.value]));
  return `${parts.weekday} ${parts.day} ${parts.month}`;
}

const timeFmtCache = new Map<string, Intl.DateTimeFormat>();
function timeFmtFor(tz: string): Intl.DateTimeFormat {
  let f = timeFmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: tz });
    timeFmtCache.set(tz, f);
  }
  return f;
}

const isDateOnly = (iso: string) => /^\d{4}-\d{2}-\d{2}$/.test(iso.trim());

/** "Wed 16 Dec, 3pm", "Wed 16 Dec, 4:30pm", or "Wed 16 Dec, all day" for a date-only start. */
function eventWhen(iso: string, tz: string): string {
  const day = shortDate(iso, tz);
  if (!day) return "";
  if (isDateOnly(iso)) return `${day}, all day`;
  const parts = Object.fromEntries(timeFmtFor(tz).formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  const h24 = Number(parts.hour) % 24;
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  const minute = parts.minute === "00" ? "" : `:${parts.minute}`;
  return `${day}, ${h12}${minute}${h24 < 12 ? "am" : "pm"}`;
}

/** Two event starts are the same time: both the same calendar day, or both timed at the same instant. */
export function sameEventStart(a: string, b: string): boolean {
  if (isDateOnly(a) || isDateOnly(b)) return isDateOnly(a) && isDateOnly(b) && a.trim() === b.trim();
  const ma = Date.parse(a);
  const mb = Date.parse(b);
  return Number.isFinite(ma) && Number.isFinite(mb) ? ma === mb : a.trim() === b.trim();
}

function todoHint(side: { assignee: string | null; due: string | null }, tz: string): string | undefined {
  const bits: string[] = [];
  if (side.assignee) bits.push(side.assignee);
  if (side.due) {
    const d = shortDate(side.due, tz);
    if (d) bits.push(`due ${d}`);
  }
  return bits.length ? bits.join(" · ") : undefined;
}

function opt(id: string, label: string, hint?: string) {
  return hint ? { id, label, hint } : { id, label };
}

export function describeTidyCard(row: TidyRow, tz: string = "Europe/London"): TidyCardView {
  const p = row.payload;
  const base = { id: row.id, kind: row.kind };
  switch (p.kind) {
    case "merge_person":
    case "merge_other":
      return {
        ...base,
        prompt: p.kind === "merge_person" ? "Are these the same person?" : "Are these the same?",
        input: "yes_no",
        options: [opt("duplicate", p.duplicateLabel, p.duplicateHint), opt("canonical", p.canonicalLabel, p.canonicalHint)],
      };
    case "merge_event": {
      const options = [
        opt("duplicate", p.duplicateTitle, eventWhen(p.duplicateStartAt, tz) || undefined),
        opt("canonical", p.canonicalTitle, eventWhen(p.canonicalStartAt, tz) || undefined),
      ];
      // Different times: never guess which is right, ask.
      return sameEventStart(p.duplicateStartAt, p.canonicalStartAt)
        ? { ...base, prompt: "Same event?", input: "yes_no", options }
        : { ...base, prompt: "Same event — which time is right?", input: "pick", options };
    }
    case "merge_todo": {
      if (!p.conflict) {
        return { ...base, prompt: "Same to-do?", input: "yes_no",
          options: [opt("first", p.firstTitle), opt("second", p.secondTitle)] };
      }
      return { ...base, prompt: "Same to-do?", input: "pick",
        options: [opt("first", p.firstTitle, todoHint(p.conflict.first, tz)), opt("second", p.secondTitle, todoHint(p.conflict.second, tz))] };
    }
    case "save_money":
      return { ...base, prompt: "Save this?", detail: p.summary, input: "yes_no" };
    case "pick_match":
      return {
        ...base, prompt: `Which ${p.label} did you mean?`, input: "pick",
        ...(p.context ? { detail: p.context } : {}),
        options: [...p.candidates.map((c) => opt(c.id, c.label, c.hint)), { id: "new", label: p.type.toLowerCase() === "person" ? "Someone new" : "Something new" }],
      };
    case "gap_question":
      return { ...base, prompt: p.question, input: "text" };
  }
}

/**
 * Plain words for where a "which one?" mention came from, built from its
 * links: "From a chat: Dan · coaches · Ella". Links to anything without a
 * known name are left out; nothing to say gives undefined.
 */
export function pickMatchContext(
  edges: { source_id: string; target_id: string; relation: string }[],
  labelOf: (id: string) => string | undefined,
  max = 2
): string | undefined {
  const parts: string[] = [];
  for (const e of edges) {
    const from = labelOf(e.source_id)?.trim();
    const to = labelOf(e.target_id)?.trim();
    const rel = e.relation.toLowerCase().replace(/_/g, " ").trim();
    if (!from || !to || !rel || /\b(node|edge|merge|graph)/i.test(rel)) continue;
    parts.push(`${from} · ${rel} · ${to}`);
    if (parts.length >= max) break;
  }
  return parts.length ? `From a chat: ${parts.join("; ")}` : undefined;
}

/** One side of a duplicate to-do pair, as read from the todos table. */
export interface TodoMergeSide {
  id: string;
  title: string;
  assignee_person_id: string | null;
  assignee_label?: string | null;
  due_date: string | null;
}

/**
 * A "Same to-do?" card for two to-dos. When both name an assignee or both
 * name a due date and they differ, the card carries `conflict` so it asks
 * which is right instead of guessing; a missing value is simply copied over.
 */
export function buildMergeTodoPayload(
  first: TodoMergeSide,
  second: TodoMergeSide,
): Extract<TidyPayload, { kind: "merge_todo" }> {
  const differs = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && a !== b;
  const side = (t: TodoMergeSide) => ({ assignee: t.assignee_label ?? null, due: t.due_date ?? null });
  const conflict =
    differs(first.assignee_person_id, second.assignee_person_id) || differs(first.due_date, second.due_date)
      ? { first: side(first), second: side(second) }
      : null;
  const snap = (t: TodoMergeSide): TodoSnapshot => ({ title: t.title, assignee_person_id: t.assignee_person_id ?? null, due_date: t.due_date ?? null });
  return {
    kind: "merge_todo", firstId: first.id, firstTitle: first.title, secondId: second.id, secondTitle: second.title,
    snapshot: { first: snap(first), second: snap(second) }, conflict,
  };
}

/** The one-line chat reply for /tidy: how much is waiting, and where to answer it. */
export function describeTidyQueueForChat(waiting: number, appUrl: string): string {
  if (waiting <= 0) return "All tidy — nothing waiting.";
  return `${waiting} quick ${waiting === 1 ? "thing" : "things"} to tidy up. Open Settings → Tidy up in the app: ${appUrl}`;
}
