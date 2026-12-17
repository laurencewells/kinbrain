import { z } from "zod";
import type { NodeProps, NodeType } from "../graph/types";

export const CALENDAR_KINDS = ["event", "routine", "deadline"] as const;
export type CalendarKind = (typeof CALENDAR_KINDS)[number];

export const CALENDAR_STATUSES = [
  "confirmed",
  "tentative",
  "cancelled",
] as const;
export type CalendarStatus = (typeof CALENDAR_STATUSES)[number];

export const CALENDAR_LINK_RELATIONS = [
  "ATTENDS",
  "DRIVES_TO",
  "REQUIRES",
  "PROVES",
  "ABOUT",
  "LOCATED_AT",
  "ASSIGNED_TO",
] as const;
export type CalendarLinkRelation = (typeof CALENDAR_LINK_RELATIONS)[number];

export interface CalendarLink {
  event_id: string;
  node_id: string;
  relation: CalendarLinkRelation;
  props: NodeProps;
}

export interface CalendarLinkInput {
  node_id: string;
  relation: CalendarLinkRelation;
  props?: NodeProps;
}

export interface CalendarHydratedLink {
  node_id: string;
  relation: CalendarLinkRelation;
  props: NodeProps;
  node_type?: NodeType;
  node_label?: string;
}

export interface CalendarEvent {
  id: string;
  uid: string;
  kind: CalendarKind;
  title: string;
  start_at: string;
  end_at: string | null;
  all_day: boolean;
  timezone: string;
  rrule: string | null;
  exdates: string[];
  recurrence_parent_id: string | null;
  recurrence_instance_date: string | null;
  status: CalendarStatus;
  location: string | null;
  notes: string | null;
  reminder_minutes: number | null;
  sequence: number;
  supersedes_id: string | null;
  source_msg_id: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export type CalendarEventWithLinks = CalendarEvent & {
  links: CalendarHydratedLink[];
};

export interface CalendarOccurrence {
  event_id: string;
  uid: string;
  kind: CalendarKind;
  title: string;
  start_at: string;
  end_at: string | null;
  all_day: boolean;
  timezone: string;
  status: CalendarStatus;
  location: string | null;
  notes: string | null;
  rrule: string | null;
  isRecurringInstance: boolean;
  instanceDate: string;
  recurrence_parent_id: string | null;
  links: CalendarHydratedLink[];
}

export interface UpsertCalendarEventInput {
  id?: string;
  kind: CalendarKind;
  title: string;
  start_at: string;
  end_at?: string | null;
  all_day?: boolean;
  timezone?: string;
  rrule?: string | null;
  exdates?: string[];
  recurrence_parent_id?: string | null;
  recurrence_instance_date?: string | null;
  status?: CalendarStatus;
  location?: string | null;
  notes?: string | null;
  reminder_minutes?: number | null;
  supersedes_id?: string | null;
  source_msg_id?: string | null;
  links?: CalendarLinkInput[];
  replaceLinks?: boolean;
}

export interface CalendarFeedTokenRecord {
  token: string;
  familyId: string;
  label: string;
  personId?: string;
  kinds?: CalendarKind[];
  createdBy: string;
  createdAt: string;
  revoked?: boolean;
  revokedAt?: string;
}

const PropValueSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);

export const CalendarLinkInputSchema = z.object({
  node_id: z.string().min(1),
  relation: z.enum(CALENDAR_LINK_RELATIONS),
  props: z.record(z.string(), PropValueSchema).optional(),
});

export const CalendarProposalOpSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("upsert"),
    id: z.string().optional(),
    kind: z.enum(CALENDAR_KINDS),
    title: z.string().min(1),
    start_at: z.string().min(1),
    end_at: z.string().nullable().optional(),
    all_day: z.boolean().optional(),
    timezone: z.string().optional(),
    rrule: z.string().nullable().optional(),
    exdates: z.array(z.string()).optional(),
    status: z.enum(CALENDAR_STATUSES).optional(),
    location: z.string().nullable().optional(),
    notes: z.string().nullable().optional(),
    reminder_minutes: z.number().int().min(0).nullable().optional(),
    supersedes_id: z.string().nullable().optional(),
    links: z.array(CalendarLinkInputSchema).optional(),
    replaceLinks: z.boolean().optional(),
  }),
  z.object({
    op: z.literal("reschedule"),
    id: z.string().min(1),
    start_at: z.string().min(1),
    end_at: z.string().nullable().optional(),
    all_day: z.boolean().optional(),
    timezone: z.string().optional(),
    title: z.string().optional(),
    location: z.string().nullable().optional(),
    notes: z.string().nullable().optional(),
    recurrenceInstanceDate: z.string().optional(),
    links: z.array(CalendarLinkInputSchema).optional(),
  }),
  z.object({
    op: z.literal("skip_instance"),
    id: z.string().min(1),
    instanceDate: z.string().min(1),
    reason: z.string().optional(),
  }),
  z.object({
    op: z.literal("cancel"),
    id: z.string().min(1),
    reason: z.string().optional(),
  }),
]);

export type CalendarProposalOp = z.infer<typeof CalendarProposalOpSchema>;

/**
 * Gemini-safe LLM schemas (no `z.record` / `propertyNames` and no `z.literal` / `const`,
 * which Google Gemini's function-calling & structured-output validators reject with HTTP 400).
 */
const GeminiCalendarAttributeSchema = z.object({
  key: z.string(),
  value: z.string(),
});

export const GeminiCalendarLinkSchema = z.object({
  node_id: z.string().min(1),
  relation: z.enum(CALENDAR_LINK_RELATIONS),
  attributes: z.array(GeminiCalendarAttributeSchema).optional(),
});

export const GeminiCalendarProposalOpSchema = z.object({
  op: z.enum(["upsert", "reschedule", "skip_instance", "cancel"]),
  id: z.string().optional(),
  kind: z.enum(CALENDAR_KINDS).optional(),
  title: z.string().optional(),
  start_at: z.string().optional(),
  end_at: z.string().nullable().optional(),
  all_day: z.boolean().optional(),
  timezone: z.string().optional(),
  rrule: z.string().nullable().optional(),
  exdates: z.array(z.string()).optional(),
  status: z.enum(CALENDAR_STATUSES).optional(),
  location: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
  reminder_minutes: z.number().int().min(0).nullable().optional(),
  supersedes_id: z.string().nullable().optional(),
  recurrenceInstanceDate: z.string().optional(),
  instanceDate: z.string().optional(),
  reason: z.string().optional(),
  links: z.array(GeminiCalendarLinkSchema).optional(),
  replaceLinks: z.boolean().optional(),
});

export type GeminiCalendarProposalOp = z.infer<
  typeof GeminiCalendarProposalOpSchema
>;

function mapGeminiLinks(
  links?: z.infer<typeof GeminiCalendarLinkSchema>[]
): CalendarLinkInput[] | undefined {
  if (!links) return undefined;
  return links.map((l) => {
    const props: NodeProps = {};
    for (const a of l.attributes ?? []) {
      const k = a.key.trim();
      if (k) props[k] = a.value;
    }
    return {
      node_id: l.node_id,
      relation: l.relation,
      ...(Object.keys(props).length > 0 ? { props } : {}),
    };
  });
}

export function geminiOpToCalendarProposalOp(
  raw: GeminiCalendarProposalOp
): { ok: true; op: CalendarProposalOp } | { ok: false; error: string } {
  const links = mapGeminiLinks(raw.links);
  switch (raw.op) {
    case "upsert": {
      if (!raw.title?.trim()) {
        return { ok: false, error: "upsert operation requires a non-empty title" };
      }
      if (!raw.start_at?.trim()) {
        return { ok: false, error: "upsert operation requires start_at" };
      }
      return {
        ok: true,
        op: {
          op: "upsert",
          ...(raw.id ? { id: raw.id } : {}),
          kind: raw.kind ?? (raw.rrule ? "routine" : "event"),
          title: raw.title.trim(),
          start_at: raw.start_at.trim(),
          ...(raw.end_at !== undefined ? { end_at: raw.end_at } : {}),
          ...(raw.all_day !== undefined ? { all_day: raw.all_day } : {}),
          ...(raw.timezone ? { timezone: raw.timezone } : {}),
          ...(raw.rrule !== undefined ? { rrule: raw.rrule } : {}),
          ...(raw.exdates ? { exdates: raw.exdates } : {}),
          ...(raw.status ? { status: raw.status } : {}),
          ...(raw.location !== undefined ? { location: raw.location } : {}),
          ...(raw.notes !== undefined ? { notes: raw.notes } : {}),
          ...(raw.reminder_minutes !== undefined
            ? { reminder_minutes: raw.reminder_minutes }
            : {}),
          ...(raw.supersedes_id !== undefined
            ? { supersedes_id: raw.supersedes_id }
            : {}),
          ...(links ? { links } : {}),
          ...(raw.replaceLinks !== undefined
            ? { replaceLinks: raw.replaceLinks }
            : {}),
        },
      };
    }
    case "reschedule": {
      if (!raw.id?.trim()) {
        return { ok: false, error: "reschedule operation requires id" };
      }
      if (!raw.start_at?.trim()) {
        return { ok: false, error: "reschedule operation requires start_at" };
      }
      return {
        ok: true,
        op: {
          op: "reschedule",
          id: raw.id.trim(),
          start_at: raw.start_at.trim(),
          ...(raw.end_at !== undefined ? { end_at: raw.end_at } : {}),
          ...(raw.all_day !== undefined ? { all_day: raw.all_day } : {}),
          ...(raw.timezone ? { timezone: raw.timezone } : {}),
          ...(raw.title ? { title: raw.title } : {}),
          ...(raw.location !== undefined ? { location: raw.location } : {}),
          ...(raw.notes !== undefined ? { notes: raw.notes } : {}),
          // Models often send `instanceDate` (the skip_instance field name) on
          // reschedule; dropping it would silently move the WHOLE series.
          ...((raw.recurrenceInstanceDate?.trim() || raw.instanceDate?.trim())
            ? {
                recurrenceInstanceDate:
                  raw.recurrenceInstanceDate?.trim() || raw.instanceDate!.trim(),
              }
            : {}),
          ...(links ? { links } : {}),
        },
      };
    }
    case "skip_instance": {
      if (!raw.id?.trim()) {
        return { ok: false, error: "skip_instance operation requires id" };
      }
      const inst = raw.instanceDate?.trim() || raw.recurrenceInstanceDate?.trim();
      if (!inst) {
        return {
          ok: false,
          error: "skip_instance operation requires instanceDate (YYYY-MM-DD)",
        };
      }
      return {
        ok: true,
        op: {
          op: "skip_instance",
          id: raw.id.trim(),
          instanceDate: inst,
          ...(raw.reason ? { reason: raw.reason } : {}),
        },
      };
    }
    case "cancel": {
      if (!raw.id?.trim()) {
        return { ok: false, error: "cancel operation requires id" };
      }
      return {
        ok: true,
        op: {
          op: "cancel",
          id: raw.id.trim(),
          ...(raw.reason ? { reason: raw.reason } : {}),
        },
      };
    }
  }
}

const STRIPPABLE_PREFIXES = [
  "cal:",
  "calendar:",
  "event:",
  "routine:",
  "deadline:",
  "schedule:",
];

function slugifyCalendarBody(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

/**
 * Normalizes any calendar identifier or title into canonical `cal:<slug>` format.
 */
export function normalizeCanonicalCalendarId(
  rawId: string,
  fallbackTitle?: string
): string {
  let body = rawId.trim();
  const lower = body.toLowerCase();
  for (const prefix of STRIPPABLE_PREFIXES) {
    if (lower.startsWith(prefix)) {
      body = body.slice(prefix.length);
      break;
    }
  }
  const slug = slugifyCalendarBody(body) || slugifyCalendarBody(fallbackTitle ?? "") || "entry";
  return `cal:${slug}`;
}
