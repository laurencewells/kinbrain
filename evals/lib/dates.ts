import type { Ctx } from "./types";

export type Day = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";
const DAYS: Day[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/** YYYY-MM-DD of an instant in the given timezone. */
export function localDate(d: Date, tz: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

function parseYmd(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return Date.UTC(y!, m! - 1, d!);
}

function addDays(date: string, n: number): string {
  return new Date(parseYmd(date) + n * 86_400_000).toISOString().slice(0, 10);
}

function weekdayOf(date: string): number {
  return new Date(parseYmd(date)).getUTCDay();
}

export function daysFromNow(ctx: Ctx, n: number): string {
  return addDays(localDate(ctx.now, ctx.tz), n);
}

export function nextWeekday(ctx: Ctx, day: Day): string {
  const target = DAYS.indexOf(day);
  const today = localDate(ctx.now, ctx.tz);
  for (let i = 1; i <= 7; i++) {
    const d = addDays(today, i);
    if (weekdayOf(d) === target) return d;
  }
  throw new Error("unreachable");
}

/**
 * Dates a bare weekday ("Sat", "Saturday") can fairly mean. On that same day
 * it is ambiguous (today or next week), so both are accepted; otherwise only
 * the next occurrence.
 */
export function bareWeekdayDates(ctx: Ctx, day: Day): string[] {
  const today = localDate(ctx.now, ctx.tz);
  const next = nextWeekday(ctx, day);
  return weekdayOf(today) === DAYS.indexOf(day) ? [today, next] : [next];
}

export function thisWeekend(ctx: Ctx): { sat: string; sun: string } {
  const today = localDate(ctx.now, ctx.tz);
  const wd = weekdayOf(today);
  if (wd === 6) return { sat: today, sun: addDays(today, 1) };
  if (wd === 0) return { sat: addDays(today, -1), sun: today };
  const sat = nextWeekday(ctx, "sat");
  return { sat, sun: addDays(sat, 1) };
}

function tzOffsetMs(utcMs: number, tz: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(utcMs));
  const g = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute"), g("second"));
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

/** Local wall-clock date + HH:mm in tz -> UTC ISO string. */
export function atLocal(date: string, hhmm: string, tz = "Europe/London"): string {
  const [h, m] = hhmm.split(":").map(Number);
  const wall = parseYmd(date) + (h! * 60 + m!) * 60_000;
  let utc = wall - tzOffsetMs(wall, tz);
  utc = wall - tzOffsetMs(utc, tz);
  return new Date(utc).toISOString();
}

/**
 * Dates "<today's weekday> at <hhmm>" can fairly mean when said on that
 * weekday: today while that time is still ahead, and next week's.
 */
export function sameWeekdayDates(ctx: Ctx, hhmm: string): string[] {
  const today = localDate(ctx.now, ctx.tz);
  const next = addDays(today, 7);
  return Date.parse(atLocal(today, hhmm, ctx.tz)) > ctx.now.getTime() ? [today, next] : [next];
}
