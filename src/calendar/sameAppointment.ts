/**
 * "Is this the same appointment?" across days and people: the check that
 * stops one booking being saved twice (Tessa's hearing test on Thursday and a
 * second copy as "Ella's Hearing Test" on Monday, same audiologist, from a second
 * Confirm card). Exact matching (same title, same time) lives in
 * graph/hygiene.ts; this one is deliberately looser and is only used to
 * ask or hold back, never to delete.
 */

export interface AppointmentLike {
  title: string;
  start_at: string;
  location?: string | null;
  rrule?: string | null;
  /** First names (any case) of the people it is for; stripped from titles before comparing. */
  people?: readonly string[];
}

const GENERIC = new Set([
  "the", "and", "for", "with", "appointment", "appt", "booking", "booked", "adult", "child", "kids",
]);

function core(text: string): string {
  return text
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function titleWords(title: string, names: ReadonlySet<string>): Set<string> {
  return new Set(
    core(title)
      .split(" ")
      .filter((w) => w.length >= 3 && !GENERIC.has(w) && !names.has(w) && !/^\d+$/.test(w))
  );
}

export function samePlace(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const x = core(a);
  const y = core(b);
  return !!x && !!y && (x === y || x.includes(y) || y.includes(x));
}

function ymd(iso: string): string {
  return iso.trim().slice(0, 10);
}

/** Whole days from a to b (b later = positive); null if either date is unreadable. */
export function dayGap(a: string, b: string): number | null {
  const x = Date.parse(`${ymd(a)}T00:00:00Z`);
  const y = Date.parse(`${ymd(b)}T00:00:00Z`);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return Math.round((y - x) / 86_400_000);
}

/**
 * True when a and b look like one booking: within `withinDays` of each other,
 * neither repeating, and the same thing once people's names and words like
 * "adult" are taken out of the titles. With a place on both, the places must
 * match and one title's words may be a subset of the other's ("Hearing Test" /
 * "Adult Hearing Test"); without, the titles' words must be identical.
 */
export function looksLikeSameAppointment(
  a: AppointmentLike,
  b: AppointmentLike,
  withinDays = 7
): boolean {
  if (a.rrule || b.rrule) return false;
  const gap = dayGap(a.start_at, b.start_at);
  if (gap === null || Math.abs(gap) > withinDays) return false;
  const names = new Set([...(a.people ?? []), ...(b.people ?? [])].map((n) => n.toLowerCase()));
  const wa = titleWords(a.title, names);
  const wb = titleWords(b.title, names);
  if (wa.size === 0 || wb.size === 0) return false;
  const bothPlaced = !!a.location && !!b.location;
  if (bothPlaced) {
    if (!samePlace(a.location, b.location)) return false;
    const [small, big] = wa.size <= wb.size ? [wa, wb] : [wb, wa];
    return [...small].every((w) => big.has(w));
  }
  return wa.size === wb.size && [...wa].every((w) => wb.has(w));
}

/** First names from link labels ("Tessa Hartley" -> "tessa") or person ids ("person:ella" -> "ella"). */
export function firstNamesOf(
  links: ReadonlyArray<{ node_id: string; relation?: string; node_label?: string | null }> | undefined
): string[] {
  const out = new Set<string>();
  for (const l of links ?? []) {
    if (!l.node_id.startsWith("person:")) continue;
    const name = (l.node_label ?? l.node_id.slice(7).replace(/[-_]/g, " ")).trim().split(/\s+/)[0];
    if (name) out.add(name.toLowerCase());
  }
  return [...out];
}

function peopleOf(a: AppointmentLike): Set<string> {
  return new Set((a.people ?? []).map((p) => p.toLowerCase()));
}

/** Both name people and at least one is on both. */
export function sharePeople(a: AppointmentLike, b: AppointmentLike): boolean {
  const pa = peopleOf(a);
  const pb = peopleOf(b);
  return pa.size > 0 && pb.size > 0 && [...pa].some((p) => pb.has(p));
}

/**
 * For a look-alike pair, what kind of pair it is:
 * - "same": one booking (same day, same or unknown people, or the very same start time)
 * - "mixup": another person (or nobody named) on another day: a hearing-test copy
 * - "distinct": siblings back to back the same day, or the same person's second session on another day
 */
export function lookAlikeKind(a: AppointmentLike, b: AppointmentLike): "same" | "mixup" | "distinct" {
  const sameDay = a.start_at.slice(0, 10) === b.start_at.slice(0, 10);
  const unknown = peopleOf(a).size === 0 || peopleOf(b).size === 0;
  if (sameDay) return unknown || sharePeople(a, b) || a.start_at === b.start_at ? "same" : "distinct";
  return sharePeople(a, b) ? "distinct" : "mixup";
}
