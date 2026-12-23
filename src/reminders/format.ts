import { parseRRule } from "../calendar/recurrence";
import { formatLongDate } from "../utils/humanDates";
import { addDaysYmd, localYmdAndTimeFromMs } from "./schedule";
import type { ReminderItem } from "./types";

const WEEKDAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

export function formatReminderRepeat(rrule: string | null): string | null {
  if (!rrule) return null;
  const parsed = parseRRule(rrule);
  if (!parsed) return rrule;

  const { freq, interval, byDay } = parsed;
  if (freq === "DAILY") {
    return interval > 1 ? `every ${interval} days` : "daily";
  }
  if (freq === "WEEKLY") {
    const weekdays = byDay?.map((d) => d.weekday) ?? [];
    if (
      interval === 1 &&
      weekdays.length === 5 &&
      [1, 2, 3, 4, 5].every((w) => weekdays.includes(w))
    ) {
      return "weekdays";
    }
    const dayText =
      weekdays.length > 0
        ? ` ${weekdays.map((w) => WEEKDAY_NAMES[w] ?? String(w)).join("/")}`
        : "";
    return interval > 1
      ? `every ${interval} weeks${dayText}`
      : `weekly${dayText}`;
  }
  if (freq === "MONTHLY") {
    return interval > 1 ? `every ${interval} months` : "monthly";
  }
  if (freq === "YEARLY") {
    return interval > 1 ? `every ${interval} years` : "yearly";
  }
  return rrule;
}

export function formatReminderWhen(
  fireAtMs: number,
  timezone: string,
  nowMs: number
): string {
  const local = localYmdAndTimeFromMs(fireAtMs, timezone);
  const today = localYmdAndTimeFromMs(nowMs, timezone).ymd;
  const tomorrow = addDaysYmd(today, 1);

  if (local.ymd === today) return `Today ${local.hhmm}`;
  if (local.ymd === tomorrow) return `Tomorrow ${local.hhmm}`;
  return `${formatLongDate(local.ymd, today)} ${local.hhmm}`;
}

export function formatReminderPing(
  reminder: ReminderItem,
  nextFireAtMs: number | null,
  nowMs: number
): string {
  const lines = [`⏰ Reminder: ${reminder.title}`];
  if (reminder.notes) {
    lines.push(reminder.notes);
  }
  if (reminder.rrule && nextFireAtMs) {
    const repeat = formatReminderRepeat(reminder.rrule);
    const nextStr = formatReminderWhen(nextFireAtMs, reminder.timezone, nowMs);
    lines.push(`Repeats ${repeat ?? reminder.rrule} · next: ${nextStr}`);
  }
  return lines.join("\n");
}

export function formatReminderBriefingLine(
  reminder: ReminderItem,
  timezone: string,
  nameOf: (personId: string) => string,
  viewerPersonId: string | null
): string {
  const local = localYmdAndTimeFromMs(reminder.fire_at_ms, timezone);
  const repeat = formatReminderRepeat(reminder.rrule);
  const parts: string[] = [];
  if (repeat) parts.push(repeat);
  if (
    reminder.recipient_person_id &&
    (!viewerPersonId || reminder.recipient_person_id !== viewerPersonId)
  ) {
    const first = nameOf(reminder.recipient_person_id).trim().split(/\s+/)[0];
    if (first) parts.push(first);
  } else if (!reminder.recipient_person_id) {
    parts.push("household");
  }
  const suffix = parts.length > 0 ? ` (${parts.join(", ")})` : "";
  return `${local.hhmm} ${reminder.title}${suffix}`;
}

export function formatReminderList(
  reminders: ReminderItem[],
  timezone: string,
  nowMs: number,
  nameOf: (personId: string) => string
): string {
  if (reminders.length === 0) {
    return "No upcoming reminders. Try `/remind in 30m Check oven` or `/remind 20:00 Pay school trip`.";
  }

  const fired = reminders.filter((r) => r.status === "fired");
  const scheduled = reminders
    .filter((r) => r.status === "scheduled")
    .sort((a, b) => a.fire_at_ms - b.fire_at_ms);

  const lines: string[] = [];

  const renderRow = (r: ReminderItem) => {
    const when = formatReminderWhen(r.fire_at_ms, r.timezone || timezone, nowMs);
    const meta: string[] = [];
    const repeat = formatReminderRepeat(r.rrule);
    if (repeat) meta.push(repeat);
    if (r.recipient_person_id) {
      const first = nameOf(r.recipient_person_id).trim().split(/\s+/)[0];
      if (first) meta.push(first);
    } else {
      meta.push("household");
    }
    const suffix = meta.length > 0 ? ` (${meta.join(", ")})` : "";
    return `• ${when} — ${r.title}${suffix}`;
  };

  if (fired.length > 0) {
    lines.push("Needs attention:");
    for (const r of fired) lines.push(renderRow(r));
  }

  if (scheduled.length > 0) {
    if (lines.length > 0) lines.push("");
    lines.push("Upcoming reminders:");
    for (const r of scheduled) lines.push(renderRow(r));
  }

  return lines.join("\n");
}
