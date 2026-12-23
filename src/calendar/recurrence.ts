import type { CalendarEvent } from "./types";

export type RecurrenceFreq = "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";

export interface ByDayRule {
  ordinal?: number;
  weekday: number; // 0 = SU, 1 = MO, ..., 6 = SA
}

export interface ParsedRRule {
  freq: RecurrenceFreq;
  interval: number;
  byDay?: ByDayRule[];
  byMonthDay?: number[];
  byMonth?: number[];
  count?: number;
  until?: string;
  wkst?: number;
  raw: string;
}

const WEEKDAY_MAP: Record<string, number> = {
  SU: 0,
  MO: 1,
  TU: 2,
  WE: 3,
  TH: 4,
  FR: 5,
  SA: 6,
};

const WEEKDAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const MAX_OCCURRENCES_PER_QUERY = 500;
const MAX_ITERATIONS = 20_000;

interface Ymd {
  year: number;
  month: number; // 1..12
  day: number; // 1..31
}

interface WallClock extends Ymd {
  hour: number;
  minute: number;
  second: number;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatYmd(ymd: Ymd): string {
  return `${ymd.year}-${pad2(ymd.month)}-${pad2(ymd.day)}`;
}

function parseYmd(str: string): Ymd | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(str.trim());
  if (!m) return null;
  return {
    year: Number(m[1]),
    month: Number(m[2]),
    day: Number(m[3]),
  };
}

function parseCompactUntil(val: string): string | null {
  const clean = val.trim();
  const mFull = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/i.exec(clean);
  if (mFull) {
    return `${mFull[1]}-${mFull[2]}-${mFull[3]}T${mFull[4]}:${mFull[5]}:${mFull[6]}${mFull[7] ? "Z" : "Z"}`;
  }
  const mDate = /^(\d{4})(\d{2})(\d{2})$/.exec(clean);
  if (mDate) {
    return `${mDate[1]}-${mDate[2]}-${mDate[3]}`;
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(clean)) {
    return clean;
  }
  return null;
}

export function parseRRule(rrule: string): ParsedRRule | null {
  if (!rrule || typeof rrule !== "string") return null;
  const cleaned = rrule.trim().replace(/^RRULE:/i, "");
  if (!cleaned) return null;

  const parts = cleaned.split(";").filter(Boolean);
  let freq: RecurrenceFreq | null = null;
  let interval = 1;
  let byDay: ByDayRule[] | undefined;
  let byMonthDay: number[] | undefined;
  let byMonth: number[] | undefined;
  let count: number | undefined;
  let until: string | undefined;
  let wkst: number | undefined;

  for (const part of parts) {
    const eqIdx = part.indexOf("=");
    if (eqIdx <= 0) return null;
    const key = part.slice(0, eqIdx).trim().toUpperCase();
    const val = part.slice(eqIdx + 1).trim().toUpperCase();
    if (!val) return null;

    switch (key) {
      case "FREQ": {
        if (val === "DAILY" || val === "WEEKLY" || val === "MONTHLY" || val === "YEARLY") {
          freq = val;
        } else {
          return null;
        }
        break;
      }
      case "INTERVAL": {
        const n = Number.parseInt(val, 10);
        if (!Number.isFinite(n) || n < 1) return null;
        interval = n;
        break;
      }
      case "COUNT": {
        const n = Number.parseInt(val, 10);
        if (!Number.isFinite(n) || n < 1) return null;
        count = n;
        break;
      }
      case "UNTIL": {
        const parsed = parseCompactUntil(val);
        if (!parsed) return null;
        until = parsed;
        break;
      }
      case "BYDAY": {
        const parsed: ByDayRule[] = [];
        for (const token of val.split(",")) {
          const m = /^([+-]?\d+)?(SU|MO|TU|WE|TH|FR|SA)$/.exec(token.trim());
          if (!m || !m[2]) return null;
          const weekday = WEEKDAY_MAP[m[2]];
          if (weekday === undefined) return null;
          const ordinal = m[1] ? Number.parseInt(m[1], 10) : undefined;
          if (ordinal !== undefined && (ordinal === 0 || ordinal < -5 || ordinal > 5)) {
            return null;
          }
          parsed.push({ ordinal, weekday });
        }
        if (parsed.length === 0) return null;
        byDay = parsed;
        break;
      }
      case "BYMONTHDAY": {
        const parsed: number[] = [];
        for (const token of val.split(",")) {
          const n = Number.parseInt(token.trim(), 10);
          if (!Number.isFinite(n) || n === 0 || n < -31 || n > 31) return null;
          parsed.push(n);
        }
        if (parsed.length === 0) return null;
        byMonthDay = parsed;
        break;
      }
      case "BYMONTH": {
        const parsed: number[] = [];
        for (const token of val.split(",")) {
          const n = Number.parseInt(token.trim(), 10);
          if (!Number.isFinite(n) || n < 1 || n > 12) return null;
          parsed.push(n);
        }
        if (parsed.length === 0) return null;
        byMonth = parsed;
        break;
      }
      case "WKST": {
        if (val in WEEKDAY_MAP) {
          wkst = WEEKDAY_MAP[val];
        } else {
          return null;
        }
        break;
      }
      default:
        // Ignore unknown optional RFC 5545 parameters rather than failing hard.
        break;
    }
  }

  if (!freq) return null;
  return {
    freq,
    interval,
    byDay,
    byMonthDay,
    byMonth,
    count,
    until,
    wkst,
    raw: cleaned,
  };
}

function getFormatter(timeZone: string): Intl.DateTimeFormat {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
  } catch {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
  }
}

function getWallClockInZone(date: Date, formatter: Intl.DateTimeFormat): WallClock {
  const parts = formatter.formatToParts(date);
  let year = 1970;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let second = 0;
  for (const p of parts) {
    if (p.type === "year") year = Number(p.value);
    else if (p.type === "month") month = Number(p.value);
    else if (p.type === "day") day = Number(p.value);
    else if (p.type === "hour") hour = Number(p.value) % 24;
    else if (p.type === "minute") minute = Number(p.value);
    else if (p.type === "second") second = Number(p.value);
  }
  return { year, month, day, hour, minute, second };
}

/**
 * Converts a local wall-clock timestamp in `timeZone` to the exact UTC Date,
 * preserving local wall-clock hours across DST transitions (GMT <-> BST, etc.).
 */
function wallClockToUtc(wc: WallClock, formatter: Intl.DateTimeFormat): Date {
  const targetAsUtc = Date.UTC(
    wc.year,
    wc.month - 1,
    wc.day,
    wc.hour,
    wc.minute,
    wc.second
  );
  let utcMs = targetAsUtc;
  for (let i = 0; i < 3; i++) {
    const actual = getWallClockInZone(new Date(utcMs), formatter);
    const actualAsUtc = Date.UTC(
      actual.year,
      actual.month - 1,
      actual.day,
      actual.hour,
      actual.minute,
      actual.second
    );
    const diff = actualAsUtc - targetAsUtc;
    if (diff === 0) break;
    utcMs -= diff;
  }
  return new Date(utcMs);
}

function addDaysYmd(ymd: Ymd, deltaDays: number): Ymd {
  const d = new Date(Date.UTC(ymd.year, ymd.month - 1, ymd.day + deltaDays));
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
  };
}

function daysBetweenYmd(a: Ymd, b: Ymd): number {
  const msA = Date.UTC(a.year, a.month - 1, a.day);
  const msB = Date.UTC(b.year, b.month - 1, b.day);
  return Math.round((msB - msA) / 86_400_000);
}

function weekdayOfYmd(ymd: Ymd): number {
  return new Date(Date.UTC(ymd.year, ymd.month - 1, ymd.day)).getUTCDay();
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function compareYmd(a: Ymd, b: Ymd): number {
  if (a.year !== b.year) return a.year - b.year;
  if (a.month !== b.month) return a.month - b.month;
  return a.day - b.day;
}

function resolveMonthlyDays(
  year: number,
  month: number,
  rule: ParsedRRule,
  defaultDay: number
): Ymd[] {
  const maxDay = daysInMonth(year, month);
  const days = new Set<number>();

  if (rule.byMonthDay && rule.byMonthDay.length > 0) {
    for (const md of rule.byMonthDay) {
      const resolved = md > 0 ? md : maxDay + 1 + md;
      if (resolved >= 1 && resolved <= maxDay) {
        days.add(resolved);
      }
    }
  } else if (rule.byDay && rule.byDay.length > 0) {
    for (const bd of rule.byDay) {
      const matching: number[] = [];
      for (let d = 1; d <= maxDay; d++) {
        if (weekdayOfYmd({ year, month, day: d }) === bd.weekday) {
          matching.push(d);
        }
      }
      if (bd.ordinal === undefined) {
        for (const d of matching) days.add(d);
      } else if (bd.ordinal > 0) {
        const picked = matching[bd.ordinal - 1];
        if (picked !== undefined) days.add(picked);
      } else {
        const picked = matching[matching.length + bd.ordinal];
        if (picked !== undefined) days.add(picked);
      }
    }
  } else if (defaultDay <= maxDay) {
    days.add(defaultDay);
  }

  return Array.from(days)
    .sort((a, b) => a - b)
    .map((day) => ({ year, month, day }));
}

function parseBoundaryMs(isoOrDate: string, endOfDayIfDateOnly: boolean): number {
  const trimmed = isoOrDate.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return Date.parse(
      endOfDayIfDateOnly ? `${trimmed}T23:59:59.999Z` : `${trimmed}T00:00:00.000Z`
    );
  }
  return Date.parse(trimmed);
}

export function expandRecurrence(
  event: Pick<
    CalendarEvent,
    "id" | "start_at" | "end_at" | "all_day" | "timezone" | "rrule" | "exdates"
  >,
  rangeStartIso: string,
  rangeEndIso: string
): Array<{ startAt: string; endAt: string | null; instanceDate: string }> {
  const tz = event.timezone || "Europe/London";
  const formatter = getFormatter(tz);

  const exdateSet = new Set(
    (event.exdates ?? []).map((d) => d.trim()).filter(Boolean)
  );
  const exdateYmdSet = new Set(
    (event.exdates ?? [])
      .map((d) => d.trim().slice(0, 10))
      .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
  );

  // Non-recurring fallback: return single occurrence if it overlaps range
  if (!event.rrule) {
    if (event.all_day) {
      const sYmd = event.start_at.slice(0, 10);
      const eYmd = (event.end_at ?? event.start_at).slice(0, 10);
      const rStart = rangeStartIso.slice(0, 10);
      const rEnd = rangeEndIso.slice(0, 10);
      if (sYmd <= rEnd && eYmd >= rStart) {
        return [{ startAt: sYmd, endAt: event.end_at ? eYmd : null, instanceDate: sYmd }];
      }
      return [];
    }
    const startMs = Date.parse(event.start_at);
    const endMs = event.end_at ? Date.parse(event.end_at) : startMs;
    const rStartMs = parseBoundaryMs(rangeStartIso, false);
    const rEndMs = parseBoundaryMs(rangeEndIso, true);
    if (Number.isNaN(startMs) || Number.isNaN(rStartMs) || Number.isNaN(rEndMs)) {
      return [];
    }
    if (startMs <= rEndMs && endMs >= rStartMs) {
      const localStart = getWallClockInZone(new Date(startMs), formatter);
      return [
        {
          startAt: new Date(startMs).toISOString(),
          endAt: event.end_at ? new Date(endMs).toISOString() : null,
          instanceDate: formatYmd(localStart),
        },
      ];
    }
    return [];
  }

  const rule = parseRRule(event.rrule);
  if (!rule) return [];

  // Determine start wall-clock and duration
  let startYmd: Ymd;
  let startTime = { hour: 0, minute: 0, second: 0 };
  let timedDurationMs: number | null = null;
  let allDaySpanDays: number | null = null;

  if (event.all_day) {
    const parsedStart = parseYmd(event.start_at);
    if (!parsedStart) return [];
    startYmd = parsedStart;
    if (event.end_at) {
      const parsedEnd = parseYmd(event.end_at);
      if (parsedEnd) {
        allDaySpanDays = Math.max(0, daysBetweenYmd(parsedStart, parsedEnd));
      }
    }
  } else {
    const startMs = Date.parse(event.start_at);
    if (Number.isNaN(startMs)) return [];
    const wc = getWallClockInZone(new Date(startMs), formatter);
    startYmd = { year: wc.year, month: wc.month, day: wc.day };
    startTime = { hour: wc.hour, minute: wc.minute, second: wc.second };
    if (event.end_at) {
      const endMs = Date.parse(event.end_at);
      if (!Number.isNaN(endMs) && endMs >= startMs) {
        timedDurationMs = endMs - startMs;
      }
    }
  }

  const rangeStartYmdStr = rangeStartIso.slice(0, 10);
  const rangeEndYmdStr = rangeEndIso.slice(0, 10);
  const rangeStartMs = parseBoundaryMs(rangeStartIso, false);
  const rangeEndMs = parseBoundaryMs(rangeEndIso, true);
  const rangeEndYmd = parseYmd(rangeEndYmdStr);
  if (!rangeEndYmd) return [];

  // Effective upper stop date (min of rangeEnd + buffer and UNTIL)
  let untilMs: number | null = null;
  let untilYmdStr: string | null = null;
  if (rule.until) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(rule.until)) {
      untilYmdStr = rule.until;
      untilMs = parseBoundaryMs(rule.until, true);
    } else {
      untilMs = Date.parse(rule.until);
      untilYmdStr = rule.until.slice(0, 10);
    }
  }

  // Add 1-day cushion after rangeEndYmd for timezone offsets
  const hardStopYmd = addDaysYmd(rangeEndYmd, 2);

  const results: Array<{ startAt: string; endAt: string | null; instanceDate: string }> = [];
  let generatedCount = 0;
  let iterations = 0;

  const emitCandidate = (candYmd: Ymd): "continue" | "stop" => {
    if (compareYmd(candYmd, startYmd) < 0) return "continue";
    if (compareYmd(candYmd, hardStopYmd) > 0) return "stop";

    const instanceDate = formatYmd(candYmd);

    if (event.all_day) {
      if (untilYmdStr && instanceDate > untilYmdStr) return "stop";
      generatedCount++;
      if (rule.count !== undefined && generatedCount > rule.count) return "stop";

      if (!exdateSet.has(instanceDate) && !exdateYmdSet.has(instanceDate)) {
        const endYmdStr =
          allDaySpanDays !== null
            ? formatYmd(addDaysYmd(candYmd, allDaySpanDays))
            : null;
        const effectiveEnd = endYmdStr ?? instanceDate;
        if (instanceDate <= rangeEndYmdStr && effectiveEnd >= rangeStartYmdStr) {
          results.push({
            startAt: instanceDate,
            endAt: endYmdStr,
            instanceDate,
          });
          if (results.length >= MAX_OCCURRENCES_PER_QUERY) return "stop";
        }
      }
      if (rule.count !== undefined && generatedCount >= rule.count) return "stop";
      return "continue";
    }

    const utcStart = wallClockToUtc(
      {
        ...candYmd,
        hour: startTime.hour,
        minute: startTime.minute,
        second: startTime.second,
      },
      formatter
    );
    const utcStartMs = utcStart.getTime();
    if (untilMs !== null && utcStartMs > untilMs) return "stop";

    generatedCount++;
    if (rule.count !== undefined && generatedCount > rule.count) return "stop";

    const utcStartIso = utcStart.toISOString();
    const utcEndMs = timedDurationMs !== null ? utcStartMs + timedDurationMs : utcStartMs;

    if (
      !exdateSet.has(instanceDate) &&
      !exdateYmdSet.has(instanceDate) &&
      !exdateSet.has(utcStartIso)
    ) {
      if (utcStartMs <= rangeEndMs && utcEndMs >= rangeStartMs) {
        results.push({
          startAt: utcStartIso,
          endAt: timedDurationMs !== null ? new Date(utcEndMs).toISOString() : null,
          instanceDate,
        });
        if (results.length >= MAX_OCCURRENCES_PER_QUERY) return "stop";
      }
    }

    if (rule.count !== undefined && generatedCount >= rule.count) return "stop";
    return "continue";
  };

  if (rule.freq === "DAILY") {
    let cursor = startYmd;
    while (iterations++ < MAX_ITERATIONS) {
      if (compareYmd(cursor, hardStopYmd) > 0) break;
      const wd = weekdayOfYmd(cursor);
      const dayMatches =
        !rule.byDay || rule.byDay.some((b) => b.weekday === wd);
      const monthMatches =
        !rule.byMonth || rule.byMonth.includes(cursor.month);
      if (dayMatches && monthMatches) {
        if (emitCandidate(cursor) === "stop") break;
      }
      cursor = addDaysYmd(cursor, rule.interval);
    }
  } else if (rule.freq === "WEEKLY") {
    const wkst = rule.wkst ?? 1; // Monday default per RFC 5545
    const startWd = weekdayOfYmd(startYmd);
    const offsetFromWkst = (startWd - wkst + 7) % 7;
    let weekStart = addDaysYmd(startYmd, -offsetFromWkst);
    const targetWeekdays =
      rule.byDay && rule.byDay.length > 0
        ? Array.from(new Set(rule.byDay.map((b) => b.weekday)))
        : [startWd];

    // Sort target weekdays relative to wkst so chronological order within week is preserved
    targetWeekdays.sort((a, b) => ((a - wkst + 7) % 7) - ((b - wkst + 7) % 7));

    outerWeekly: while (iterations++ < MAX_ITERATIONS) {
      if (compareYmd(weekStart, hardStopYmd) > 0) break;
      for (const wd of targetWeekdays) {
        const delta = (wd - wkst + 7) % 7;
        const cand = addDaysYmd(weekStart, delta);
        if (rule.byMonth && !rule.byMonth.includes(cand.month)) continue;
        if (emitCandidate(cand) === "stop") break outerWeekly;
      }
      weekStart = addDaysYmd(weekStart, 7 * rule.interval);
    }
  } else if (rule.freq === "MONTHLY") {
    let year = startYmd.year;
    let month = startYmd.month;
    outerMonthly: while (iterations++ < MAX_ITERATIONS) {
      if (compareYmd({ year, month, day: 1 }, hardStopYmd) > 0) break;
      if (!rule.byMonth || rule.byMonth.includes(month)) {
        const cands = resolveMonthlyDays(year, month, rule, startYmd.day);
        for (const cand of cands) {
          if (emitCandidate(cand) === "stop") break outerMonthly;
        }
      }
      const totalMonths = year * 12 + (month - 1) + rule.interval;
      year = Math.floor(totalMonths / 12);
      month = (totalMonths % 12) + 1;
    }
  } else if (rule.freq === "YEARLY") {
    let year = startYmd.year;
    const months =
      rule.byMonth && rule.byMonth.length > 0
        ? Array.from(new Set(rule.byMonth)).sort((a, b) => a - b)
        : [startYmd.month];

    outerYearly: while (iterations++ < MAX_ITERATIONS) {
      if (year > hardStopYmd.year + 1) break;
      for (const m of months) {
        const cands = resolveMonthlyDays(year, m, rule, startYmd.day);
        for (const cand of cands) {
          if (emitCandidate(cand) === "stop") break outerYearly;
        }
      }
      year += rule.interval;
    }
  }

  return results;
}

export function describeRecurrence(rrule: string): string {
  const rule = parseRRule(rrule);
  if (!rule) return rrule;

  const every = rule.interval === 1 ? "Every" : `Every ${rule.interval}`;
  let base = "";

  switch (rule.freq) {
    case "DAILY":
      base = rule.interval === 1 ? "Daily" : `${every} days`;
      break;
    case "WEEKLY": {
      const unit = rule.interval === 1 ? "week" : `${rule.interval} weeks`;
      if (rule.byDay && rule.byDay.length > 0) {
        const firstDay = rule.byDay[0];
        if (rule.interval === 1 && rule.byDay.length === 1 && firstDay) {
          base = `Every ${WEEKDAY_NAMES[firstDay.weekday]}`;
        } else {
          const days = rule.byDay.map((d) => WEEKDAY_SHORT[d.weekday]).join(", ");
          base = `Every ${unit} on ${days}`;
        }
      } else {
        base = rule.interval === 1 ? "Weekly" : `Every ${unit}`;
      }
      break;
    }
    case "MONTHLY": {
      const unit = rule.interval === 1 ? "Monthly" : `Every ${rule.interval} months`;
      if (rule.byMonthDay && rule.byMonthDay.length > 0) {
        base = `${unit} on day ${rule.byMonthDay.join(", ")}`;
      } else if (rule.byDay && rule.byDay.length > 0) {
        const desc = rule.byDay
          .map((d) =>
            d.ordinal !== undefined
              ? `${d.ordinal} ${WEEKDAY_SHORT[d.weekday]}`
              : WEEKDAY_SHORT[d.weekday]
          )
          .join(", ");
        base = `${unit} on ${desc}`;
      } else {
        base = unit;
      }
      break;
    }
    case "YEARLY":
      base = rule.interval === 1 ? "Yearly" : `Every ${rule.interval} years`;
      break;
  }

  if (rule.count !== undefined) {
    base += ` (${rule.count} times)`;
  } else if (rule.until) {
    base += ` until ${rule.until.slice(0, 10)}`;
  }

  return base;
}

/**
 * Converts a local wall-clock "YYYY-MM-DDTHH:mm[:ss]" (no Z / offset) in `timeZone`
 * to a UTC ISO string, honouring DST on that date. Returns null for any other shape
 * (including strings that already carry Z or an offset) or an invalid zone.
 */
export function localDateTimeToUtcIso(local: string, timeZone: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/.exec(local.trim());
  if (!m) return null;
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = getFormatter(timeZone);
  } catch {
    return null;
  }
  return wallClockToUtc(
    {
      year: Number(m[1]),
      month: Number(m[2]),
      day: Number(m[3]),
      hour: Number(m[4]),
      minute: Number(m[5]),
      second: Number(m[6] ?? 0),
    },
    formatter
  ).toISOString();
}
