import { z } from "zod";

export const REMINDER_STATUSES = [
  "scheduled",
  "fired",
  "done",
  "cancelled",
] as const;

export type ReminderStatus = (typeof REMINDER_STATUSES)[number];

/**
 * Canonical reminder IDs (`rem:<slug>`) are capped at 40 ASCII characters so
 * Telegram `callback_data` payloads (`rem_snztom:<id>` = 11 + 40 = 51 bytes)
 * stay safely within Telegram's 64-byte UTF-8 ceiling.
 */
export const REMINDER_ID_MAX_LEN = 40;

export const REMINDER_DONE_PREFIX = "rem_done:";
export const REMINDER_SNOOZE_1H_PREFIX = "rem_snz1h:";
export const REMINDER_SNOOZE_TOMORROW_PREFIX = "rem_snztom:";

export interface ReminderItem {
  id: string;
  title: string;
  notes: string | null;
  status: ReminderStatus;
  recipient_person_id: string | null;
  created_by_person_id: string | null;
  created_by: string;
  fire_at: string;
  fire_at_ms: number;
  local_time: string;
  timezone: string;
  rrule: string | null;
  recurrence_start_date: string | null;
  snoozed_until: string | null;
  snooze_count: number;
  last_fired_at: string | null;
  source_msg_id: string | null;
  created_at: string;
  updated_at: string;
}

export const ReminderOpSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("add"),
    title: z.string().min(1),
    fire_at: z.string().min(1).optional(),
    local_date: z.string().min(1).optional(),
    local_time: z.string().min(1).optional(),
    in_minutes: z.number().int().min(1).max(525_600).optional(),
    timezone: z.string().min(1).optional(),
    rrule: z.string().nullable().optional(),
    recipient_person_id: z.string().nullable().optional(),
    notes: z.string().nullable().optional(),
    /** Keep any existing reminder with this title and add another one. */
    separate: z.boolean().optional(),
  }),
  z.object({
    op: z.literal("update"),
    id: z.string().min(1),
    title: z.string().min(1).optional(),
    fire_at: z.string().min(1).optional(),
    local_date: z.string().min(1).optional(),
    local_time: z.string().min(1).optional(),
    in_minutes: z.number().int().min(1).max(525_600).optional(),
    timezone: z.string().min(1).optional(),
    rrule: z.string().nullable().optional(),
    recipient_person_id: z.string().nullable().optional(),
    notes: z.string().nullable().optional(),
  }),
  z.object({
    op: z.literal("done"),
    id: z.string().min(1).optional(),
    title: z.string().min(1).optional(),
  }),
  z.object({
    op: z.literal("snooze"),
    id: z.string().min(1).optional(),
    title: z.string().min(1).optional(),
    minutes: z.number().int().min(1).max(43_200).optional(),
    until_tomorrow: z.boolean().optional(),
  }),
  z.object({
    op: z.literal("cancel"),
    id: z.string().min(1).optional(),
    title: z.string().min(1).optional(),
  }),
]);

export type ReminderOp = z.infer<typeof ReminderOpSchema>;

/**
 * Gemini-safe reminder operation schema (no `z.literal` / `const`, which Google
 * Gemini's function-calling & structured-output validators reject with HTTP 400).
 */
export const GeminiReminderOpSchema = z.object({
  op: z.enum(["add", "update", "done", "snooze", "cancel"]),
  id: z
    .string()
    .optional()
    .describe("Existing reminder ID (e.g. 'rem:pack-pe-kit') for update/done/snooze/cancel"),
  title: z
    .string()
    .optional()
    .describe(
      "Reminder text (required for add; optional match target for done/snooze/cancel; new title for update)"
    ),
  in_minutes: z
    .number()
    .int()
    .min(1)
    .max(525_600)
    .optional()
    .describe("Relative offset from now in minutes (e.g. 30 for 'in 30 minutes', 120 for 'in 2 hours')"),
  local_date: z
    .string()
    .optional()
    .describe("Local calendar date in YYYY-MM-DD (e.g. '2026-12-11'); omit for today/next occurrence"),
  local_time: z
    .string()
    .optional()
    .describe("Local wall-clock time in 24h HH:MM (e.g. '20:00' or '07:45')"),
  fire_at: z
    .string()
    .optional()
    .describe("Explicit ISO datetime (prefer local_date + local_time or in_minutes when possible)"),
  rrule: z
    .string()
    .nullable()
    .optional()
    .describe("Optional RFC 5545 recurrence rule (e.g. 'FREQ=WEEKLY;BYDAY=WE', 'FREQ=DAILY')"),
  recipient_person_id: z
    .string()
    .nullable()
    .optional()
    .describe(
      "Target person:* ID, or 'household' / null for everyone in the household. Omit on add to remind the asking user."
    ),
  notes: z.string().nullable().optional().describe("Optional extra note"),
  separate: z
    .boolean()
    .optional()
    .describe(
      "For op='add': adding a reminder that is already set moves it to the new time. Set true only when the user wants another one as well as the existing one"
    ),
  minutes: z
    .number()
    .int()
    .min(1)
    .max(43_200)
    .optional()
    .describe("Minutes to snooze for op='snooze' (default 60)"),
  until_tomorrow: z
    .boolean()
    .optional()
    .describe("For op='snooze': snooze until tomorrow 09:00 local time"),
});

export type GeminiReminderOp = z.infer<typeof GeminiReminderOpSchema>;

export function geminiOpToReminderOp(
  raw: GeminiReminderOp
): { ok: true; op: ReminderOp } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object") {
    return { ok: false, error: "Unsupported reminder operation: invalid object" };
  }

  const trimmedId = raw.id?.trim();
  const trimmedTitle = raw.title?.trim();
  let op: ReminderOp;

  switch (raw.op) {
    case "add": {
      if (!trimmedTitle) {
        return { ok: false, error: "add operation requires a non-empty title" };
      }
      if (
        raw.in_minutes === undefined &&
        !raw.local_time?.trim() &&
        !raw.fire_at?.trim()
      ) {
        return {
          ok: false,
          error:
            "add operation requires in_minutes, local_time (with optional local_date), or fire_at",
        };
      }
      op = {
        op: "add",
        title: trimmedTitle,
        ...(raw.in_minutes !== undefined ? { in_minutes: raw.in_minutes } : {}),
        ...(raw.local_date?.trim() ? { local_date: raw.local_date.trim() } : {}),
        ...(raw.local_time?.trim() ? { local_time: raw.local_time.trim() } : {}),
        ...(raw.fire_at?.trim() ? { fire_at: raw.fire_at.trim() } : {}),
        ...(raw.rrule !== undefined ? { rrule: raw.rrule } : {}),
        ...(raw.recipient_person_id !== undefined
          ? { recipient_person_id: raw.recipient_person_id }
          : {}),
        ...(raw.notes !== undefined ? { notes: raw.notes } : {}),
        ...(raw.separate ? { separate: true } : {}),
      };
      break;
    }
    case "update": {
      if (!trimmedId) {
        return { ok: false, error: "update operation requires id" };
      }
      op = {
        op: "update",
        id: trimmedId,
        ...(trimmedTitle ? { title: trimmedTitle } : {}),
        ...(raw.in_minutes !== undefined ? { in_minutes: raw.in_minutes } : {}),
        ...(raw.local_date?.trim() ? { local_date: raw.local_date.trim() } : {}),
        ...(raw.local_time?.trim() ? { local_time: raw.local_time.trim() } : {}),
        ...(raw.fire_at?.trim() ? { fire_at: raw.fire_at.trim() } : {}),
        ...(raw.rrule !== undefined ? { rrule: raw.rrule } : {}),
        ...(raw.recipient_person_id !== undefined
          ? { recipient_person_id: raw.recipient_person_id }
          : {}),
        ...(raw.notes !== undefined ? { notes: raw.notes } : {}),
      };
      break;
    }
    case "done":
    case "cancel": {
      if (!trimmedId && !trimmedTitle) {
        return { ok: false, error: `${raw.op} operation requires id or title` };
      }
      op = {
        op: raw.op,
        ...(trimmedId ? { id: trimmedId } : {}),
        ...(trimmedTitle ? { title: trimmedTitle } : {}),
      };
      break;
    }
    case "snooze": {
      if (!trimmedId && !trimmedTitle) {
        return { ok: false, error: "snooze operation requires id or title" };
      }
      op = {
        op: "snooze",
        ...(trimmedId ? { id: trimmedId } : {}),
        ...(trimmedTitle ? { title: trimmedTitle } : {}),
        ...(raw.minutes !== undefined ? { minutes: raw.minutes } : {}),
        ...(raw.until_tomorrow !== undefined
          ? { until_tomorrow: raw.until_tomorrow }
          : {}),
      };
      break;
    }
    default:
      return {
        ok: false,
        error: `Unsupported reminder operation: ${String((raw as { op?: unknown }).op)}`,
      };
  }

  const parsed = ReminderOpSchema.safeParse(op);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues.map((i) => i.message).join("; "),
    };
  }
  return { ok: true, op: parsed.data };
}

export interface ReminderUndoSnapshot {
  previousReminders?: ReminderItem[];
  addedReminderIds?: string[];
}

export interface ReminderBatchResult {
  added: ReminderItem[];
  updated: ReminderItem[];
  /** Reminders an `add` moved instead of copying, as they were before. Their new state is in `updated`. */
  moved: ReminderItem[];
  completed: ReminderItem[];
  snoozed: ReminderItem[];
  cancelled: ReminderItem[];
  notFound: string[];
  errors: string[];
  undoSnapshot: ReminderUndoSnapshot;
}

export function normalizeReminderTitle(raw: string): string {
  return raw
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const REMINDER_PREFIX = "rem:";
const MAX_REMINDER_SLUG_LEN = REMINDER_ID_MAX_LEN - REMINDER_PREFIX.length;

function slugifyReminderTitle(title: string, maxLen = MAX_REMINDER_SLUG_LEN): string {
  const normalized = normalizeReminderTitle(title);
  const slug = normalized
    .replace(/\s+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLen)
    .replace(/-+$/g, "");
  return slug || "reminder";
}

export function buildReminderId(
  title: string,
  existingIds?: ReadonlySet<string>
): string {
  const baseSlug = slugifyReminderTitle(title);
  const baseId = `${REMINDER_PREFIX}${baseSlug}`;
  if (!existingIds || !existingIds.has(baseId)) {
    return baseId;
  }

  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const maxPrefixSlugLen = MAX_REMINDER_SLUG_LEN - suffix.length;
    const prefixSlug =
      baseSlug.slice(0, maxPrefixSlugLen).replace(/-+$/g, "") || "reminder";
    const candidate = `${REMINDER_PREFIX}${prefixSlug}${suffix}`;
    if (!existingIds.has(candidate)) {
      return candidate;
    }
  }
}
