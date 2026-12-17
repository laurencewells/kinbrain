import ical, {
  ICalAlarmType,
  ICalEventRepeatingFreq,
  ICalEventStatus,
  ICalEventTransparency,
  ICalWeekday,
  type ICalDateTimeValue,
  type ICalRepeatingOptions,
} from "ical-generator";
import { parseRRule } from "./recurrence";
import type { CalendarEventWithLinks } from "./types";

const ICAL_WEEKDAYS: readonly ICalWeekday[] = [
  ICalWeekday.SU,
  ICalWeekday.MO,
  ICalWeekday.TU,
  ICalWeekday.WE,
  ICalWeekday.TH,
  ICalWeekday.FR,
  ICalWeekday.SA,
];

const FREQ_MAP: Record<string, ICalEventRepeatingFreq> = {
  DAILY: ICalEventRepeatingFreq.DAILY,
  WEEKLY: ICalEventRepeatingFreq.WEEKLY,
  MONTHLY: ICalEventRepeatingFreq.MONTHLY,
  YEARLY: ICalEventRepeatingFreq.YEARLY,
};

interface WallClockParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function parseYmdParts(ymd: string): { year: number; month: number; day: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(ymd.trim());
  if (!m) return null;
  return {
    year: Number(m[1]),
    month: Number(m[2]),
    day: Number(m[3]),
  };
}

function addOneDayParts(parts: {
  year: number;
  month: number;
  day: number;
}): { year: number; month: number; day: number } {
  const d = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + 1));
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
  };
}

function getWallClockInZone(date: Date, timeZone: string): WallClockParts {
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-GB", {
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
    formatter = new Intl.DateTimeFormat("en-GB", {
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
 * Host-TZ-independent Temporal.PlainDate-compatible stub for `ical-generator`
 * all-day values (`DTSTART;VALUE=DATE`, `DTEND;VALUE=DATE`, `EXDATE;VALUE=DATE`).
 */
function makePlainDateStub(
  year: number,
  month: number,
  day: number
): ICalDateTimeValue {
  const iso = `${String(year).padStart(4, "0")}-${pad2(month)}-${pad2(day)}`;
  return {
    year,
    month,
    day,
    toPlainDateTime: () => makePlainDateTimeStub(year, month, day, 0, 0, 0),
    toJSON: () => iso,
    toString: () => iso,
  } as unknown as ICalDateTimeValue;
}

function makePlainDateTimeStub(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number
): ICalDateTimeValue {
  const iso = `${String(year).padStart(4, "0")}-${pad2(month)}-${pad2(day)}T${pad2(hour)}:${pad2(minute)}:${pad2(second)}`;
  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    toPlainDate: () => makePlainDateStub(year, month, day),
    toZonedDateTime: (tz: string) =>
      makeZonedDateTimeStub({ year, month, day, hour, minute, second }, tz),
    toJSON: () => iso,
    toString: () => iso,
  } as unknown as ICalDateTimeValue;
}

/**
 * Host-TZ-independent Temporal.ZonedDateTime-compatible stub for `ical-generator`,
 * guaranteeing `DTSTART;TZID=<zone>:YYYYMMDDTHHMMSS` matches exact wall-clock
 * hours in `<zone>` even when running on Cloudflare Workers (`TZ=UTC`).
 */
function makeZonedDateTimeStub(
  wc: WallClockParts,
  timeZoneId: string,
  epochMs?: number
): ICalDateTimeValue {
  const computedEpoch =
    epochMs ??
    Date.UTC(wc.year, wc.month - 1, wc.day, wc.hour, wc.minute, wc.second);
  const iso = `${String(wc.year).padStart(4, "0")}-${pad2(wc.month)}-${pad2(wc.day)}T${pad2(wc.hour)}:${pad2(wc.minute)}:${pad2(wc.second)}`;
  const stub = {
    year: wc.year,
    month: wc.month,
    day: wc.day,
    hour: wc.hour,
    minute: wc.minute,
    second: wc.second,
    timeZoneId,
    epochMilliseconds: computedEpoch,
    toInstant: () => ({
      epochMilliseconds: computedEpoch,
      toZonedDateTimeISO: (tz: string) => {
        const converted = getWallClockInZone(new Date(computedEpoch), tz);
        return makeZonedDateTimeStub(converted, tz, computedEpoch);
      },
      toJSON: () => new Date(computedEpoch).toISOString(),
    }),
    toPlainDateTime: () =>
      makePlainDateTimeStub(
        wc.year,
        wc.month,
        wc.day,
        wc.hour,
        wc.minute,
        wc.second
      ),
    withTimeZone: (targetTz: string) => {
      if (targetTz === timeZoneId) return stub;
      const converted = getWallClockInZone(new Date(computedEpoch), targetTz);
      return makeZonedDateTimeStub(converted, targetTz, computedEpoch);
    },
    toJSON: () => iso,
    toString: () => iso,
  };
  return stub as unknown as ICalDateTimeValue;
}

function formatExdateStub(
  exdate: string,
  allDay: boolean,
  startWc: WallClockParts | null,
  timeZone: string
): { stub: ICalDateTimeValue; icsLine: string } | null {
  const clean = exdate.trim();
  if (allDay) {
    const parts = parseYmdParts(clean);
    if (!parts) return null;
    const compact = `${String(parts.year).padStart(4, "0")}${pad2(parts.month)}${pad2(parts.day)}`;
    return {
      stub: makePlainDateStub(parts.year, parts.month, parts.day),
      icsLine: `EXDATE;VALUE=DATE:${compact}`,
    };
  }

  // Date-only exdate (e.g. "2026-06-25") on a timed routine inherits the routine's wall-clock HH:MM:SS in `timeZone`.
  if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
    const parts = parseYmdParts(clean);
    if (!parts || !startWc) return null;
    const wc: WallClockParts = {
      ...parts,
      hour: startWc.hour,
      minute: startWc.minute,
      second: startWc.second,
    };
    const compact = `${String(wc.year).padStart(4, "0")}${pad2(wc.month)}${pad2(wc.day)}T${pad2(wc.hour)}${pad2(wc.minute)}${pad2(wc.second)}`;
    return {
      stub: makeZonedDateTimeStub(wc, timeZone),
      icsLine: `EXDATE;TZID=${timeZone}:${compact}`,
    };
  }

  const parsed = new Date(clean);
  if (Number.isNaN(parsed.getTime())) return null;
  const wc = getWallClockInZone(parsed, timeZone);
  const compact = `${String(wc.year).padStart(4, "0")}${pad2(wc.month)}${pad2(wc.day)}T${pad2(wc.hour)}${pad2(wc.minute)}${pad2(wc.second)}`;
  return {
    stub: makeZonedDateTimeStub(wc, timeZone, parsed.getTime()),
    icsLine: `EXDATE;TZID=${timeZone}:${compact}`,
  };
}

function buildDescription(ev: CalendarEventWithLinks): string | undefined {
  const lines: string[] = [];
  if (ev.notes?.trim()) {
    lines.push(ev.notes.trim());
  }

  const byRel = new Map<string, string[]>();
  for (const link of ev.links) {
    const label = link.node_label ?? link.node_id;
    const arr = byRel.get(link.relation) ?? [];
    arr.push(label);
    byRel.set(link.relation, arr);
  }

  const drivers = byRel.get("DRIVES_TO");
  if (drivers?.length) lines.push(`Driver: ${drivers.join(", ")}`);
  const attendees = byRel.get("ATTENDS");
  if (attendees?.length) lines.push(`Attending: ${attendees.join(", ")}`);
  const assigned = byRel.get("ASSIGNED_TO");
  if (assigned?.length) lines.push(`Assigned: ${assigned.join(", ")}`);
  const requires = byRel.get("REQUIRES");
  if (requires?.length) lines.push(`Needs: ${requires.join(", ")}`);
  const about = byRel.get("ABOUT");
  if (about?.length) lines.push(`About: ${about.join(", ")}`);
  const proves = byRel.get("PROVES");
  if (proves?.length) lines.push(`Source: ${proves.join(", ")}`);

  return lines.length > 0 ? lines.join("\n") : undefined;
}

function buildRepeatingOption(
  ev: CalendarEventWithLinks,
  allDay: boolean,
  startWc: WallClockParts | null,
  evTz: string
): { repeating?: ICalRepeatingOptions | string; manualExdateLines: string[] } {
  if (!ev.rrule) return { manualExdateLines: [] };

  const exdateEntries = ev.exdates
    .map((d) => formatExdateStub(d, allDay, startWc, evTz))
    .filter(
      (e): e is { stub: ICalDateTimeValue; icsLine: string } => Boolean(e)
    );

  const parsed = parseRRule(ev.rrule);
  if (!parsed) {
    return {
      repeating: ev.rrule,
      manualExdateLines: exdateEntries.map((e) => e.icsLine),
    };
  }

  const freq = FREQ_MAP[parsed.freq];
  if (!freq) {
    return {
      repeating: ev.rrule,
      manualExdateLines: exdateEntries.map((e) => e.icsLine),
    };
  }

  // ical-generator's object API does not accept ordinal BYDAY (e.g. 1MO); emit raw RRULE + manual EXDATE lines.
  if (parsed.byDay?.some((b) => b.ordinal !== undefined)) {
    return {
      repeating: ev.rrule,
      manualExdateLines: exdateEntries.map((e) => e.icsLine),
    };
  }

  const untilParts = parsed.until ? parseYmdParts(parsed.until) : null;
  const opts: ICalRepeatingOptions = {
    freq,
    ...(parsed.interval > 1 ? { interval: parsed.interval } : {}),
    ...(parsed.count !== undefined ? { count: parsed.count } : {}),
    ...(untilParts
      ? {
          until: makePlainDateStub(
            untilParts.year,
            untilParts.month,
            untilParts.day
          ),
        }
      : {}),
  };

  if (parsed.byDay && parsed.byDay.length > 0) {
    opts.byDay = parsed.byDay
      .map((b) => ICAL_WEEKDAYS[b.weekday])
      .filter((w): w is ICalWeekday => Boolean(w));
  }
  if (parsed.byMonthDay && parsed.byMonthDay.length > 0) {
    opts.byMonthDay = parsed.byMonthDay;
  }
  if (parsed.byMonth && parsed.byMonth.length > 0) {
    opts.byMonth = parsed.byMonth;
  }
  if (exdateEntries.length > 0) {
    opts.exclude = exdateEntries.map((e) => e.stub);
  }

  return { repeating: opts, manualExdateLines: [] };
}

/**
 * Renders a valid RFC 5545 `.ics` subscription feed compatible with Apple Calendar
 * and Google Calendar, completely independent of the host OS timezone (`TZ=UTC` in Workers).
 * - Keeps `DTSTAMP` in UTC (`Z`) per RFC 5545 §3.8.7.2.
 * - Emits timed events with explicit `TZID=<zone>` wall-clock timestamps.
 * - Converts inclusive all-day `end_at` into RFC 5545 exclusive `DTEND` (+1 day).
 * - Renders `deadline` entries as transparent all-day events with `CATEGORIES:Deadline`.
 */
export function buildIcsFeed(opts: {
  calendarName: string;
  timezone: string;
  events: CalendarEventWithLinks[];
}): string {
  const defaultTz = opts.timezone || "Europe/London";
  const safeName = opts.calendarName.replace(/[\r\n]+/g, " ").trim();

  // Do NOT pass `timezone` at the calendar level so `ical-generator` keeps DTSTAMP in UTC `Z`
  // and does not format native JS Dates in the host OS timezone. Set X-WR-TIMEZONE explicitly.
  const cal = ical({
    name: safeName,
    ttl: 900, // 15 min REFRESH-INTERVAL / X-PUBLISHED-TTL
  });
  cal.x("X-WR-TIMEZONE", defaultTz);

  const manualExdatesByUid = new Map<string, string[]>();

  for (const ev of opts.events) {
    const isDeadline = ev.kind === "deadline";
    const allDay =
      ev.all_day || isDeadline || /^\d{4}-\d{2}-\d{2}$/.test(ev.start_at.trim());
    const evTz = ev.timezone || defaultTz;

    let start: ICalDateTimeValue;
    let end: ICalDateTimeValue | undefined;
    let startWc: WallClockParts | null = null;

    if (allDay) {
      const sParts = parseYmdParts(ev.start_at);
      if (!sParts) continue;
      start = makePlainDateStub(sParts.year, sParts.month, sParts.day);
      if (ev.end_at) {
        // Spec §5.2: all-day end_at is stored inclusive; RFC 5545 DTEND is exclusive (+1 day).
        const eParts = parseYmdParts(ev.end_at);
        if (eParts) {
          const excl = addOneDayParts(eParts);
          end = makePlainDateStub(excl.year, excl.month, excl.day);
        }
      }
    } else {
      const parsedStart = new Date(ev.start_at);
      if (Number.isNaN(parsedStart.getTime())) continue;
      startWc = getWallClockInZone(parsedStart, evTz);
      start = makeZonedDateTimeStub(startWc, evTz, parsedStart.getTime());
      if (ev.end_at) {
        const parsedEnd = new Date(ev.end_at);
        if (!Number.isNaN(parsedEnd.getTime())) {
          const endWc = getWallClockInZone(parsedEnd, evTz);
          end = makeZonedDateTimeStub(endWc, evTz, parsedEnd.getTime());
        }
      }
    }

    const status =
      ev.status === "cancelled"
        ? ICalEventStatus.CANCELLED
        : ev.status === "tentative"
          ? ICalEventStatus.TENTATIVE
          : ICalEventStatus.CONFIRMED;

    const description = buildDescription(ev);
    const { repeating, manualExdateLines } = buildRepeatingOption(
      ev,
      allDay,
      startWc,
      evTz
    );
    if (manualExdateLines.length > 0) {
      manualExdatesByUid.set(ev.uid, manualExdateLines);
    }

    const created = cal.createEvent({
      id: ev.uid,
      start,
      ...(end ? { end } : {}),
      allDay,
      ...(!allDay ? { timezone: evTz } : {}),
      summary: ev.title,
      ...(description ? { description } : {}),
      ...(ev.location ? { location: ev.location } : {}),
      status,
      sequence: ev.sequence,
      ...(isDeadline
        ? {
            transparency: ICalEventTransparency.TRANSPARENT,
            categories: [{ name: "Deadline" }],
          }
        : ev.kind === "routine"
          ? { categories: [{ name: "Routine" }] }
          : {}),
      ...(repeating ? { repeating } : {}),
    });

    if (
      typeof ev.reminder_minutes === "number" &&
      Number.isFinite(ev.reminder_minutes) &&
      ev.reminder_minutes >= 0
    ) {
      created.createAlarm({
        type: ICalAlarmType.display,
        trigger: ev.reminder_minutes * 60,
      });
    }
  }

  let output = cal.toString();

  // Inject manual EXDATE lines for raw-RRULE events (e.g. ordinal BYDAY=1MO)
  if (manualExdatesByUid.size > 0) {
    for (const [uid, exLines] of manualExdatesByUid.entries()) {
      const escapedUid = uid.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const blockRegex = new RegExp(
        `(BEGIN:VEVENT\\r?\\nUID:${escapedUid}[\\s\\S]*?RRULE:[^\\r\\n]+\\r?\\n)`,
        "m"
      );
      output = output.replace(blockRegex, `$1${exLines.join("\r\n")}\r\n`);
    }
  }

  return output;
}

/**
 * Deterministic ETag for conditional `.ics` polling (`If-None-Match` -> `304`).
 */
export function computeCalendarEtag(version: string, scopeKey: string): string {
  const input = `${version}|${scopeKey}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5 ^ 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + i;
    h2 = Math.imul(h2, 0x01000193);
  }
  const hex = `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0)
    .toString(16)
    .padStart(8, "0")}`;
  return `"kinbrain-cal-${hex}"`;
}
