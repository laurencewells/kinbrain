/**
 * Deterministic date checks against what the user actually wrote.
 *
 * Models are good at reading "Friday at 4pm" but unreliable at turning it into
 * the right calendar date: the usual slip is the right weekday in the wrong
 * week. chrono-node (MIT) parses the user's own words against the household's
 * clock, and these checks catch that one class of error.
 */
import * as chrono from "chrono-node";

const DAY_MS = 86_400_000;
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
/** "18th", "1st": an explicit day of the month. */
const ORDINAL_DAY = /\b\d{1,2}(?:st|nd|rd|th)\b/i;
/** Words that make a bare weekday deliberately later or vaguer: leave those to the model. */
const RELATIVE_QUALIFIER = /\b(next|after|following|week|weeks|fortnight|every|each|from)\b/i;

/** Local calendar date (YYYY-MM-DD) of an ISO string in `tz`; date-only or offset-free strings keep their own date. */
export function localYmd(iso: string, tz: string): string {
  const s = iso.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s) || !/(Z|[+-]\d{2}:?\d{2})$/i.test(s)) return s.slice(0, 10);
  const ms = Date.parse(s);
  if (!Number.isFinite(ms)) return s.slice(0, 10);
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(
    new Date(ms)
  );
}

function tzOffsetMinutes(nowIso: string, tz: string): number {
  const now = new Date(Date.parse(nowIso) || Date.now());
  const part = new Intl.DateTimeFormat("en-GB", { timeZone: tz, timeZoneName: "longOffset" })
    .formatToParts(now)
    .find((p) => p.type === "timeZoneName")?.value;
  const m = part?.match(/GMT([+-])(\d{2}):?(\d{2})?/);
  if (!m) return 0;
  return (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0));
}

/**
 * chrono doesn't know the common UK spellings "Tues" and "Weds". Rewrite them
 * to "Tue " / "Wed " (same length, so result indices still line up with the
 * user's text) before parsing.
 */
function spellOutWeekdays(text: string): string {
  return text.replace(/\b(tue|wed)s\b/gi, "$1 ");
}

export function parseDates(text: string, nowIso: string, tz: string): chrono.ParsedResult[] {
  return chrono.en.GB.parse(
    spellOutWeekdays(text),
    { instant: new Date(Date.parse(nowIso) || Date.now()), timezone: tzOffsetMinutes(nowIso, tz) },
    { forwardDate: true }
  );
}

function weekdayOf(ymd: string): number {
  return new Date(`${ymd}T12:00:00Z`).getUTCDay();
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / DAY_MS);
}

function addDays(ymd: string, n: number): string {
  return new Date(Date.parse(`${ymd}T12:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

export interface WeekdayMention {
  /** The date the words mean, YYYY-MM-DD in the household's timezone. */
  date: string;
  weekday: number;
  text: string;
}

/**
 * Bare weekdays the user named ("Friday", "Sat 10am", "this Tuesday"): no
 * explicit day-of-month, no "next"/"week"/"every". The named weekday equal to
 * today is skipped: "Saturday" said on a Saturday could be today or next week.
 */
export function bareWeekdayMentions(text: string, nowIso: string, tz: string): WeekdayMention[] {
  if (!text.trim()) return [];
  const today = localYmd(nowIso, tz);
  const results = parseDates(text, nowIso, tz);
  const out: WeekdayMention[] = [];
  for (const r of results) {
    if (!r.start.isCertain("weekday") || r.start.isCertain("day") || r.end) continue;
    const before = text.slice(Math.max(0, r.index - 12), r.index);
    const after = text.slice(r.index + r.text.length, r.index + r.text.length + 12);
    if (RELATIVE_QUALIFIER.test(r.text) || RELATIVE_QUALIFIER.test(before)) continue;
    // "Friday 18th" / "Friday the 18th": an explicit day chrono doesn't always tie to the weekday.
    if (/^\s*(?:the\s+)?\d{1,2}(?:st|nd|rd|th)?\b/i.test(after)) continue;
    const ymd = `${r.start.get("year")}-${String(r.start.get("month")).padStart(2, "0")}-${String(r.start.get("day")).padStart(2, "0")}`;
    const weekday = weekdayOf(ymd);
    if (weekday === weekdayOf(today)) continue;
    out.push({ date: ymd, weekday, text: r.text });
  }
  return out;
}

/**
 * Rule B: a proposed date on a weekday the user named, but in a different
 * week from the one their words mean. Returns the date they meant, or null.
 */
export function wrongWeekFor(proposedYmd: string, mentions: readonly WeekdayMention[]): WeekdayMention | null {
  const sameDay = mentions.filter((m) => m.weekday === weekdayOf(proposedYmd));
  if (sameDay.length !== 1) return null;
  const meant = sameDay[0]!;
  const diff = daysBetween(meant.date, proposedYmd);
  return diff !== 0 && diff % 7 === 0 ? meant : null;
}

/**
 * Rule A: moving one occurrence of a weekly routine to another weekday keeps
 * it in that occurrence's week ("swimming is on Thursday instead" for the
 * Wednesday 16th session means Thursday 17th, not Thursday 10th). Returns the
 * corrected date when the proposal is 4+ days away from the occurrence.
 */
export function instanceMoveDate(instanceYmd: string, proposedYmd: string): string | null {
  const diff = daysBetween(instanceYmd, proposedYmd);
  if (Math.abs(diff) <= 3) return null;
  const want = weekdayOf(proposedYmd);
  for (let d = -3; d <= 3; d++) {
    const cand = addDays(instanceYmd, d);
    if (weekdayOf(cand) === want) return cand;
  }
  return null;
}

export function describeYmd(ymd: string): string {
  return `${WEEKDAYS[weekdayOf(ymd)]} ${ymd}`;
}

/** True when the user's words include an explicit day of the month ("24th", "12 Jan", "5/1"). */
export function namesExplicitDay(text: string, nowIso: string, tz: string): boolean {
  if (!text.trim()) return false;
  return parseDates(text, nowIso, tz).some((r) => r.start.isCertain("day") && /\d/.test(r.text)) || ORDINAL_DAY.test(text);
}

/**
 * Rule C: the user named weekdays (and no other kind of day: no "tomorrow",
 * no explicit dates), but the proposed date falls on none of them. Returns the
 * named weekdays with their next two dates (today counts), or null.
 */
export function weekdayMismatch(
  proposedYmd: string,
  text: string,
  nowIso: string,
  tz: string
): { named: string[]; options: string[] } | null {
  if (!text.trim()) return null;
  const results = parseDates(text, nowIso, tz);
  if (results.length === 0) return null;
  if (results.some((r) => !r.start.isCertain("weekday") || (r.start.isCertain("day") && /\d/.test(r.text)))) return null;
  if (ORDINAL_DAY.test(text)) return null;
  // "from Wednesday to Thursday" is one range result: both ends count.
  const weekdays = [
    ...new Set(
      results.flatMap((r) => [r.start.get("weekday")!, ...(r.end?.isCertain("weekday") ? [r.end.get("weekday")!] : [])])
    ),
  ];
  if (weekdays.includes(weekdayOf(proposedYmd))) return null;
  const today = localYmd(nowIso, tz);
  const options: string[] = [];
  for (const wd of weekdays) {
    const first = addDays(today, (wd - weekdayOf(today) + 7) % 7);
    options.push(describeYmd(first), describeYmd(addDays(first, 7)));
  }
  return { named: weekdays.map((wd) => WEEKDAYS[wd]!), options };
}
