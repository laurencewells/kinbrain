import { parseRRule } from "../calendar/recurrence";
import { computeNextTodoDueDate, seedRecurringDueDate } from "../todos/recurrence";
import {
  getLocalParts,
  validateTimeZone,
  zonedWallTimeToUtcMs,
} from "../utils/time";

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function parseHhMm(raw: string): { hour: number; minute: number; hhmm: string } | null {
  const trimmed = raw.trim();
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(trimmed);
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return { hour, minute, hhmm: `${pad2(hour)}:${pad2(minute)}` };
}

export function parseYmd(raw: string): { year: number; month: number; day: number; ymd: string } | null {
  const trimmed = raw.trim().slice(0, 10);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() + 1 !== month ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day, ymd: `${year}-${pad2(month)}-${pad2(day)}` };
}

export function addDaysYmd(ymd: string, days: number): string {
  const parsed = parseYmd(ymd);
  if (!parsed) return ymd;
  const d = new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day + days));
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

export function localYmdAndTimeFromMs(
  epochMs: number,
  timeZone: string
): { ymd: string; hhmm: string } {
  const safeTz = validateTimeZone(timeZone);
  const parts = getLocalParts(epochMs, safeTz);
  return {
    ymd: `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}`,
    hhmm: `${pad2(parts.hour)}:${pad2(parts.minute)}`,
  };
}

export function localDateTimeToUtcMs(
  ymd: string,
  hhmm: string,
  timeZone: string
): number | null {
  const d = parseYmd(ymd);
  const t = parseHhMm(hhmm);
  if (!d || !t) return null;
  const safeTz = validateTimeZone(timeZone);
  return zonedWallTimeToUtcMs(d.year, d.month, d.day, t.hour, t.minute, safeTz);
}

export interface ResolvedReminderTime {
  fireAtIso: string;
  fireAtMs: number;
  localDate: string;
  localTime: string;
  timezone: string;
}

export type ResolveReminderTimeResult =
  | { ok: true; value: ResolvedReminderTime }
  | { ok: false; error: string };

/**
 * Resolves a reminder's trigger timestamp from `in_minutes`, `local_date` + `local_time`,
 * or `fire_at` ISO string, honouring `timezone` and optional `rrule`.
 */
export function resolveReminderFireTime(
  input: {
    in_minutes?: number;
    local_date?: string;
    local_time?: string;
    fire_at?: string;
    rrule?: string | null;
  },
  nowMs: number,
  timezone = "Europe/London"
): ResolveReminderTimeResult {
  const safeTz = validateTimeZone(timezone);
  const nowLocal = localYmdAndTimeFromMs(nowMs, safeTz);

  if (input.rrule && !parseRRule(input.rrule)) {
    return { ok: false, error: `Invalid recurrence rule "${input.rrule}".` };
  }

  // 1. Relative offset (`in_minutes`)
  if (input.in_minutes !== undefined) {
    if (!Number.isFinite(input.in_minutes) || input.in_minutes < 1 || input.in_minutes > 525_600) {
      return { ok: false, error: "in_minutes must be between 1 and 525600." };
    }
    const fireAtMs = nowMs + Math.round(input.in_minutes) * 60_000;
    const local = localYmdAndTimeFromMs(fireAtMs, safeTz);
    return {
      ok: true,
      value: {
        fireAtIso: new Date(fireAtMs).toISOString(),
        fireAtMs,
        localDate: local.ymd,
        localTime: local.hhmm,
        timezone: safeTz,
      },
    };
  }

  // 2. Local wall-clock time (`local_time` with optional `local_date`)
  if (input.local_time) {
    const parsedTime = parseHhMm(input.local_time);
    if (!parsedTime) {
      return {
        ok: false,
        error: `Invalid local_time "${input.local_time}" (expected HH:MM).`,
      };
    }

    let targetYmd: string;
    if (input.local_date) {
      const parsedDate = parseYmd(input.local_date);
      if (!parsedDate) {
        return {
          ok: false,
          error: `Invalid local_date "${input.local_date}" (expected YYYY-MM-DD).`,
        };
      }
      targetYmd = parsedDate.ymd;
    } else if (input.rrule) {
      const seeded = seedRecurringDueDate(input.rrule, nowLocal.ymd, safeTz);
      if (!seeded) {
        return {
          ok: false,
          error: `Recurrence rule "${input.rrule}" produced no upcoming date.`,
        };
      }
      targetYmd = seeded;
    } else {
      targetYmd = nowLocal.ymd;
    }

    let fireAtMs = localDateTimeToUtcMs(targetYmd, parsedTime.hhmm, safeTz)!;

    // If no explicit date was given and today's wall-clock time already passed, advance cleanly.
    if (!input.local_date && fireAtMs <= nowMs) {
      if (input.rrule) {
        const next = computeNextTodoDueDate({
          rrule: input.rrule,
          recurrenceStartDate: targetYmd,
          currentDueDate: targetYmd,
          todayLocal: nowLocal.ymd,
          timezone: safeTz,
        });
        if (next.seriesEnded || !next.nextDueDate) {
          return {
            ok: false,
            error: `Recurrence rule "${input.rrule}" has no future occurrence.`,
          };
        }
        targetYmd = next.nextDueDate;
        fireAtMs = localDateTimeToUtcMs(targetYmd, parsedTime.hhmm, safeTz)!;
      } else {
        targetYmd = addDaysYmd(targetYmd, 1);
        fireAtMs = localDateTimeToUtcMs(targetYmd, parsedTime.hhmm, safeTz)!;
      }
    }

    // If an explicit date+time is in the past: for recurring rules, advance to the next valid occurrence;
    // for one-offs, allow up to 60s clock skew, otherwise reject.
    if (fireAtMs <= nowMs - 60_000) {
      if (input.rrule) {
        const next = computeNextTodoDueDate({
          rrule: input.rrule,
          recurrenceStartDate: targetYmd,
          currentDueDate: nowLocal.ymd,
          todayLocal: nowLocal.ymd,
          timezone: safeTz,
        });
        if (!next.seriesEnded && next.nextDueDate) {
          const candidateMs = localDateTimeToUtcMs(
            next.nextDueDate,
            parsedTime.hhmm,
            safeTz
          )!;
          if (candidateMs > nowMs) {
            targetYmd = next.nextDueDate;
            fireAtMs = candidateMs;
          }
        }
      }
      if (fireAtMs <= nowMs - 60_000) {
        return {
          ok: false,
          error: `Reminder time ${targetYmd} ${parsedTime.hhmm} (${safeTz}) is in the past.`,
        };
      }
    }

    return {
      ok: true,
      value: {
        fireAtIso: new Date(fireAtMs).toISOString(),
        fireAtMs,
        localDate: targetYmd,
        localTime: parsedTime.hhmm,
        timezone: safeTz,
      },
    };
  }

  // 3. Explicit ISO `fire_at`
  if (input.fire_at) {
    const raw = input.fire_at.trim();
    // Local ISO without offset (e.g. "2026-12-11T20:00" or "2026-12-11T20:00:00")
    const localIsoMatch = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::\d{2})?$/.exec(raw);
    if (localIsoMatch) {
      return resolveReminderFireTime(
        {
          local_date: localIsoMatch[1],
          local_time: localIsoMatch[2],
          rrule: input.rrule,
        },
        nowMs,
        safeTz
      );
    }

    const parsedMs = Date.parse(raw);
    if (!Number.isFinite(parsedMs)) {
      return { ok: false, error: `Invalid fire_at datetime "${input.fire_at}".` };
    }
    if (parsedMs <= nowMs - 60_000 && !input.rrule) {
      return { ok: false, error: `Reminder time "${input.fire_at}" is in the past.` };
    }
    const local = localYmdAndTimeFromMs(parsedMs, safeTz);
    if (parsedMs <= nowMs - 60_000 && input.rrule) {
      return resolveReminderFireTime(
        { local_date: local.ymd, local_time: local.hhmm, rrule: input.rrule },
        nowMs,
        safeTz
      );
    }
    return {
      ok: true,
      value: {
        fireAtIso: new Date(parsedMs).toISOString(),
        fireAtMs: parsedMs,
        localDate: local.ymd,
        localTime: local.hhmm,
        timezone: safeTz,
      },
    };
  }

  return {
    ok: false,
    error: "Reminder requires in_minutes, local_time, or fire_at.",
  };
}

/**
 * Advances a recurring reminder to its next DST-safe wall-clock occurrence
 * strictly after `max(currentLocalDate, todayLocal)`.
 */
export function computeNextRecurringReminderFire(
  reminder: {
    rrule: string;
    recurrence_start_date: string | null;
    fire_at_ms: number;
    local_time: string;
    timezone: string;
  },
  nowMs: number
): { nextFireAtIso: string; nextFireAtMs: number; seriesEnded: boolean } {
  const safeTz = validateTimeZone(reminder.timezone);
  const currentLocal = localYmdAndTimeFromMs(reminder.fire_at_ms, safeTz);
  const todayLocal = localYmdAndTimeFromMs(nowMs, safeTz).ymd;
  const anchor = reminder.recurrence_start_date || currentLocal.ymd;

  const { nextDueDate, seriesEnded } = computeNextTodoDueDate({
    rrule: reminder.rrule,
    recurrenceStartDate: anchor,
    currentDueDate: currentLocal.ymd,
    todayLocal,
    timezone: safeTz,
  });

  if (seriesEnded || !nextDueDate) {
    return { nextFireAtIso: "", nextFireAtMs: 0, seriesEnded: true };
  }

  const nextMs = localDateTimeToUtcMs(nextDueDate, reminder.local_time, safeTz);
  if (nextMs === null) {
    return { nextFireAtIso: "", nextFireAtMs: 0, seriesEnded: true };
  }

  return {
    nextFireAtIso: new Date(nextMs).toISOString(),
    nextFireAtMs: nextMs,
    seriesEnded: false,
  };
}

/**
 * Computes a snooze target timestamp: either `minutes` from `nowMs` (default 60)
 * or tomorrow at 09:00 local time (`untilTomorrow: true`).
 */
export function computeSnoozeFireTime(
  nowMs: number,
  timezone = "Europe/London",
  opts: { minutes?: number; untilTomorrow?: boolean } = {}
): { fireAtIso: string; fireAtMs: number; localDate: string; localTime: string } {
  const safeTz = validateTimeZone(timezone);
  if (opts.untilTomorrow) {
    const todayLocal = localYmdAndTimeFromMs(nowMs, safeTz).ymd;
    const tomorrow = addDaysYmd(todayLocal, 1);
    const fireAtMs = localDateTimeToUtcMs(tomorrow, "09:00", safeTz)!;
    return {
      fireAtIso: new Date(fireAtMs).toISOString(),
      fireAtMs,
      localDate: tomorrow,
      localTime: "09:00",
    };
  }

  const mins = Math.max(1, Math.min(43_200, Math.round(opts.minutes ?? 60)));
  const fireAtMs = nowMs + mins * 60_000;
  const local = localYmdAndTimeFromMs(fireAtMs, safeTz);
  return {
    fireAtIso: new Date(fireAtMs).toISOString(),
    fireAtMs,
    localDate: local.ymd,
    localTime: local.hhmm,
  };
}

export interface ParsedQuickRemind {
  title: string;
  in_minutes?: number;
  local_date?: string;
  local_time?: string;
}

function parseClockToken(token: string): string | null {
  const m24 = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(token);
  if (m24) {
    return `${pad2(Number(m24[1]))}:${m24[2]}`;
  }
  const m12 = /^(\d{1,2})(?::([0-5]\d))?\s*(am|pm)$/i.exec(token);
  if (m12) {
    let h = Number(m12[1]);
    const min = m12[2] ? Number(m12[2]) : 0;
    const ampm = m12[3]!.toLowerCase();
    if (h < 1 || h > 12) return null;
    if (ampm === "am") h = h === 12 ? 0 : h;
    else h = h === 12 ? 12 : h + 12;
    return `${pad2(h)}:${pad2(min)}`;
  }
  return null;
}

/**
 * Parses zero-token `/remind` arguments:
 * - `in 30m Take laundry out` / `in 2h Call vet` / `in 1h30m Check oven`
 * - `in 20 mins Check oven` / `in 2 hours Call vet`
 * - `tomorrow 9am Pay school trip` / `tomorrow 08:30 Pack PE kit`
 * - `20:00 Pay school trip` / `8pm Wish Dad happy birthday` / `8:30am Leave`
 */
export function parseQuickRemindArgs(
  raw: string,
  nowMs: number,
  timezone = "Europe/London"
): ParsedQuickRemind | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Pattern 1: "in <duration> <title>"
  const relCompound = /^in\s+(\d+)\s*h(?:ours?|rs?)?\s*(\d+)\s*m(?:ins?|inutes?)?\s+(.+)$/i.exec(
    trimmed
  );
  if (relCompound) {
    const mins = Number(relCompound[1]) * 60 + Number(relCompound[2]);
    const title = relCompound[3]!.trim();
    if (mins >= 1 && title) return { title, in_minutes: mins };
  }

  const relSingle = /^in\s+(\d+)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days)\s+(.+)$/i.exec(
    trimmed
  );
  if (relSingle) {
    const qty = Number(relSingle[1]);
    const unit = relSingle[2]!.toLowerCase();
    const title = relSingle[3]!.trim();
    const mult = unit.startsWith("d") ? 1440 : unit.startsWith("h") ? 60 : 1;
    const mins = qty * mult;
    if (mins >= 1 && mins <= 525_600 && title) {
      return { title, in_minutes: mins };
    }
  }

  // Pattern 2: "tomorrow <clock> <title>"
  const tomorrowMatch = /^tomorrow\s+(\S+)\s+(.+)$/i.exec(trimmed);
  if (tomorrowMatch) {
    const hhmm = parseClockToken(tomorrowMatch[1]!);
    const title = tomorrowMatch[2]!.trim();
    if (hhmm && title) {
      const todayLocal = localYmdAndTimeFromMs(nowMs, timezone).ymd;
      return {
        title,
        local_date: addDaysYmd(todayLocal, 1),
        local_time: hhmm,
      };
    }
  }

  // Pattern 3: "<clock> <title>" (e.g. "20:00 Pay trip", "8pm Call Dad")
  const clockMatch = /^(\S+)\s+(.+)$/.exec(trimmed);
  if (clockMatch) {
    const hhmm = parseClockToken(clockMatch[1]!);
    const title = clockMatch[2]!.trim();
    if (hhmm && title) {
      return { title, local_time: hhmm };
    }
  }

  return null;
}
