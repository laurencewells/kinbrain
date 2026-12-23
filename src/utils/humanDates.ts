/**
 * Human-readable dates and times in the household's timezone: "Today 9:30am",
 * "Tomorrow", "Mon 7 Dec 6pm", "Saturday 5 December". Data and agents keep ISO;
 * humaniseDates() rewrites text on its way to people.
 */

import { localDateTimeToUtcIso } from "../calendar/recurrence";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WEEKDAYS_LONG = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;

function splitYmd(ymd: string): { y: number; m: number; d: number; weekday: number } | null {
  const match = YMD.exec(ymd);
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return { y, m, d, weekday: date.getUTCDay() };
}

function addDays(ymd: string, n: number): string {
  const p = splitYmd(ymd);
  if (!p) return ymd;
  return new Date(Date.UTC(p.y, p.m - 1, p.d + n)).toISOString().slice(0, 10);
}

/** Local YYYY-MM-DD and hour/minute of an instant in `tz`. */
function localParts(iso: string, tz: string): { ymd: string; hour: number; minute: number } | null {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).formatToParts(new Date(ms));
  } catch {
    return null;
  }
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return {
    ymd: `${get("year")}-${get("month")}-${get("day")}`,
    hour: Number(get("hour")),
    minute: Number(get("minute")),
  };
}

/** A date-only value stays as is; a timestamp becomes its local date in `tz`. */
export function toLocalYmd(value: string, tz: string): string {
  if (YMD.test(value)) return value;
  return localParts(value, tz)?.ymd ?? value.slice(0, 10);
}

/** "9:30am", "6pm", "12pm", "12am". */
export function formatClock(hour: number, minute: number): string {
  const suffix = hour < 12 ? "am" : "pm";
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  return minute === 0 ? `${h12}${suffix}` : `${h12}:${String(minute).padStart(2, "0")}${suffix}`;
}

/** "Today", "Tomorrow", "Yesterday", else "Mon 7 Dec" (with the year if it differs). */
export function formatBriefingDay(ymd: string, todayYmd: string): string {
  if (ymd === todayYmd) return "Today";
  if (ymd === addDays(todayYmd, 1)) return "Tomorrow";
  if (ymd === addDays(todayYmd, -1)) return "Yesterday";
  const p = splitYmd(ymd);
  if (!p) return ymd;
  const today = splitYmd(todayYmd);
  const year = today && today.y !== p.y ? ` ${p.y}` : "";
  return `${WEEKDAYS[p.weekday]} ${p.d} ${MONTHS[p.m - 1]}${year}`;
}

/** "Saturday 5 December" (with the year only if it is not `todayYmd`'s year). */
export function formatLongDate(ymd: string, todayYmd = ymd): string {
  const p = splitYmd(ymd);
  if (!p) return ymd;
  const today = splitYmd(todayYmd);
  const year = today && today.y !== p.y ? ` ${p.y}` : "";
  return `${WEEKDAYS_LONG[p.weekday]} ${p.d} ${MONTHS_LONG[p.m - 1]}${year}`;
}

/** When an occurrence happens, in local time: "Today 9:30am", "Mon 7 Dec 6–7pm", "Tue 8 Dec". */
export function formatBriefingWhen(
  occ: { start_at: string; end_at: string | null; all_day: boolean },
  tz: string,
  todayYmd: string
): string {
  if (occ.all_day) {
    const start = toLocalYmd(occ.start_at, tz);
    const startLabel = formatBriefingDay(start, todayYmd);
    if (!occ.end_at) return startLabel;
    const end = toLocalYmd(occ.end_at, tz);
    if (end <= start) return startLabel;
    return `${startLabel} – ${formatBriefingDay(end, todayYmd)}`;
  }

  const start = localParts(occ.start_at, tz);
  if (!start) return occ.start_at;
  const day = formatBriefingDay(start.ymd, todayYmd);
  const startClock = formatClock(start.hour, start.minute);
  const end = occ.end_at ? localParts(occ.end_at, tz) : null;
  if (!end || Date.parse(occ.end_at!) <= Date.parse(occ.start_at)) {
    return `${day} ${startClock}`;
  }
  if (end.ymd !== start.ymd) {
    return `${day} ${startClock} – ${formatBriefingDay(end.ymd, todayYmd)} ${formatClock(end.hour, end.minute)}`;
  }
  const endClock = formatClock(end.hour, end.minute);
  // "6–7pm" when both sides share am/pm, else "11am–12:30pm".
  const sameHalf = start.hour < 12 === end.hour < 12;
  const startShort = sameHalf ? startClock.replace(/[ap]m$/, "") : startClock;
  return `${day} ${startShort}–${endClock}`;
}

/** Local date and time of an instant in `tz` ("HH:MM" via hour/minute). */
export function localDateTime(iso: string, tz: string): { ymd: string; hour: number; minute: number } | null {
  return localParts(iso, tz);
}

/** The clock part of an occurrence, local to `tz`: "6–6:45pm", "11am–12:30pm", "2:20pm"; "" all day. */
export function formatTimeRange(
  occ: { start_at: string; end_at: string | null; all_day: boolean },
  tz: string
): string {
  if (occ.all_day) return "";
  const start = localParts(occ.start_at, tz);
  if (!start) return "";
  const startClock = formatClock(start.hour, start.minute);
  const end = occ.end_at ? localParts(occ.end_at, tz) : null;
  if (!end || Date.parse(occ.end_at!) <= Date.parse(occ.start_at) || end.ymd !== start.ymd) return startClock;
  const endClock = formatClock(end.hour, end.minute);
  const sameHalf = start.hour < 12 === end.hour < 12;
  return `${sameHalf ? startClock.replace(/[ap]m$/, "") : startClock}–${endClock}`;
}

/** "1 day", "3 days". */
export function pluralDays(n: number): string {
  return n === 1 ? "1 day" : `${n} days`;
}

// ---------------------------------------------------------------------------
// Outbound humaniser: data and agents keep ISO dates; text for people does not.
// ---------------------------------------------------------------------------

const D = String.raw`\d{4}-\d{2}-\d{2}`;
const DT = String.raw`${D}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:?\d{2})?`;
const TOKEN = String.raw`(?:${DT}|${D})`;
// Not inside ids, URLs or longer tokens (e.g. `cal:dentist-2037-12-08`, `/2037-12-08/`).
const ISO_IN_TEXT = new RegExp(
  String.raw`(?<![\w:/.\-])(${TOKEN})(?:\s*(?:→|–|—|->)\s*(${TOKEN}))?(?![\w/\-]|:\d)`,
  "g"
);
const HAS_OFFSET = /(?:Z|[+-]\d{2}:?\d{2})$/;

/** Turns a timestamp without an offset (local wall clock in `tz`) into an instant. */
function toInstant(value: string, tz: string): string | null {
  if (!value.includes("T")) return null;
  if (HAS_OFFSET.test(value)) return value;
  return localDateTimeToUtcIso(value, tz);
}

function formatToken(start: string, end: string | undefined, tz: string, today: string): string {
  const startIsDate = !start.includes("T");
  const endIsDate = end !== undefined && !end.includes("T");
  if (startIsDate && (end === undefined || endIsDate)) {
    return formatBriefingWhen({ start_at: start, end_at: end ?? null, all_day: true }, tz, today);
  }
  if (!startIsDate && end !== undefined && !endIsDate) {
    const s = toInstant(start, tz);
    const e = toInstant(end, tz);
    if (s && e) return formatBriefingWhen({ start_at: s, end_at: e, all_day: false }, tz, today);
  }
  const one = (v: string) => {
    if (!v.includes("T")) return formatBriefingDay(v, today);
    const instant = toInstant(v, tz);
    return instant
      ? formatBriefingWhen({ start_at: instant, end_at: null, all_day: false }, tz, today)
      : v;
  };
  return end === undefined ? one(start) : `${one(start)} – ${one(end)}`;
}

/**
 * Rewrites ISO dates/timestamps (and "start → end" ranges) in text meant for
 * people into local, readable form: "2037-12-06T09:30:00.000Z" -> "Tomorrow
 * 9:30am" (or "tomorrow 9:30am" mid-sentence). Ids and URLs are left alone.
 */
export function humaniseDates(text: string, nowIso: string, tz: string): string {
  const today = toLocalYmd(nowIso, tz);
  const replaced = text.replace(ISO_IN_TEXT, (match, start: string, end: string | undefined, offset: number) => {
    const formatted = formatToken(start, end, tz, today);
    if (formatted === start) return match;
    const lineStart = text.lastIndexOf("\n", offset - 1) + 1;
    const before = text.slice(lineStart, offset);
    const startsLine = /^\s*(?:[-•*]\s*)?$/.test(before);
    return startsLine ? formatted : formatted.replace(/^(Today|Tomorrow|Yesterday)\b/, (w) => w.toLowerCase());
  });
  // Clean up awkward "On tomorrow" / "on today" after ISO -> relative day substitution.
  return replaced.replace(/\b(On|on)\s+(today|tomorrow|yesterday)\b/g, (_m, prep: string, word: string) =>
    prep === "On" ? word[0]!.toUpperCase() + word.slice(1) : word
  );
}
