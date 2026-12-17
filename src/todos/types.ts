import { z } from "zod";
import type { NodeProps, NodeType } from "../graph/types";

export const TODO_STATUSES = ["open", "done", "cancelled"] as const;
export type TodoStatus = (typeof TODO_STATUSES)[number];

export const TODO_PRIORITIES = ["normal", "high"] as const;
export type TodoPriority = (typeof TODO_PRIORITIES)[number];

export const TODO_LINK_RELATIONS = [
  "ABOUT",
  "REQUIRES",
  "PROVES",
  "LOCATED_AT",
  "RELATED_TO",
] as const;
export type TodoLinkRelation = (typeof TODO_LINK_RELATIONS)[number];

/**
 * Canonical TODO IDs (`todo:<slug>`) are capped at 44 ASCII characters so
 * Telegram `callback_data` payloads (`td_done:<id>`, `td_del:<id>`, `td_l:<view>:<id>`)
 * stay safely within Telegram's 64-byte UTF-8 ceiling.
 */
export const TODO_ID_MAX_LEN = 44;

export interface TodoLink {
  todo_id: string;
  node_id: string;
  relation: TodoLinkRelation;
  props: NodeProps;
}

export interface TodoLinkInput {
  node_id: string;
  relation: TodoLinkRelation;
  props?: NodeProps;
}

export interface TodoHydratedLink {
  node_id: string;
  relation: TodoLinkRelation;
  props: NodeProps;
  node_type?: NodeType;
  node_label?: string;
}

export interface TodoItem {
  id: string;
  title: string;
  notes: string | null;
  status: TodoStatus;
  assignee_person_id: string | null;
  created_by_person_id: string | null;
  created_by: string | null;
  priority: TodoPriority;
  due_date: string | null;
  rrule: string | null;
  recurrence_start_date: string | null;
  timezone: string;
  calendar_event_id: string | null;
  last_completed_at: string | null;
  last_completed_by: string | null;
  source_msg_id: string | null;
  created_at: string;
  updated_at: string;
}

export type TodoWithLinks = TodoItem & {
  assignee_label?: string | null;
  calendar_event_title?: string | null;
  links: TodoHydratedLink[];
};

export interface TodoCompletion {
  id: string;
  todo_id: string;
  completed_for_date: string | null;
  completed_at: string;
  completed_by: string | null;
  skipped: boolean;
}

export interface UpsertTodoInput {
  id?: string;
  title: string;
  notes?: string | null;
  status?: TodoStatus;
  assignee_person_id?: string | null;
  created_by_person_id?: string | null;
  created_by?: string | null;
  priority?: TodoPriority;
  due_date?: string | null;
  rrule?: string | null;
  recurrence_start_date?: string | null;
  timezone?: string;
  calendar_event_id?: string | null;
  source_msg_id?: string | null;
  links?: TodoLinkInput[];
  replaceLinks?: boolean;
}

export interface ListTodosInput {
  assigneePersonId?: string | null;
  scope?: "all" | "shared" | "person";
  status?: TodoStatus | "all";
  dueBefore?: string;
  overdueOnly?: boolean;
  todayLocal?: string;
  limit?: number;
}

export interface TodoHeadsUpEvent {
  todoId: string;
  title: string;
  assigneePersonId: string;
  assigneeLabel: string;
  actorName: string;
  dueDate: string | null;
  rrule: string | null;
  notes: string | null;
  action: "created" | "reassigned";
}

export interface TodoMutationResult {
  ok: boolean;
  error?: string;
  todos: TodoWithLinks[];
  skippedDuplicates: Array<{ title: string; existingId: string; reason: string }>;
  headsUps: TodoHeadsUpEvent[];
  completedSummaries: string[];
}

const PropValueSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);

export const TodoLinkInputSchema = z.object({
  node_id: z.string().min(1),
  relation: z.enum(TODO_LINK_RELATIONS),
  props: z.record(z.string(), PropValueSchema).optional(),
});

export const TodoProposalOpSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("upsert"),
    id: z.string().optional(),
    title: z.string().min(1),
    notes: z.string().nullable().optional(),
    status: z.enum(TODO_STATUSES).optional(),
    assignee_person_id: z.string().nullable().optional(),
    priority: z.enum(TODO_PRIORITIES).optional(),
    due_date: z.string().nullable().optional(),
    rrule: z.string().nullable().optional(),
    timezone: z.string().optional(),
    calendar_event_id: z.string().nullable().optional(),
    links: z.array(TodoLinkInputSchema).optional(),
    replaceLinks: z.boolean().optional(),
  }),
  z.object({
    op: z.literal("complete"),
    id: z.string().min(1),
    reason: z.string().optional(),
  }),
  z.object({
    op: z.literal("reopen"),
    id: z.string().min(1),
    due_date: z.string().nullable().optional(),
    reason: z.string().optional(),
  }),
  z.object({
    op: z.literal("skip"),
    id: z.string().min(1),
    reason: z.string().optional(),
  }),
  z.object({
    op: z.literal("cancel"),
    id: z.string().min(1),
    reason: z.string().optional(),
  }),
]);

export type TodoProposalOp = z.infer<typeof TodoProposalOpSchema>;

/**
 * Gemini-safe LLM schemas (no `z.record` / `propertyNames` and no `z.literal` / `const`,
 * which Google Gemini's function-calling & structured-output validators reject with HTTP 400).
 */
const GeminiTodoAttributeSchema = z.object({
  key: z.string(),
  value: z.string(),
});

export const GeminiTodoLinkSchema = z.object({
  node_id: z.string().min(1),
  relation: z.enum(TODO_LINK_RELATIONS),
  attributes: z.array(GeminiTodoAttributeSchema).optional(),
});

export const GeminiTodoProposalOpSchema = z.object({
  op: z.enum(["upsert", "complete", "reopen", "skip", "cancel"]),
  id: z.string().optional(),
  title: z.string().optional(),
  notes: z.string().nullable().optional(),
  status: z.enum(TODO_STATUSES).optional(),
  assignee_person_id: z.string().nullable().optional(),
  priority: z.enum(TODO_PRIORITIES).optional(),
  due_date: z.string().nullable().optional(),
  rrule: z.string().nullable().optional(),
  timezone: z.string().optional(),
  calendar_event_id: z.string().nullable().optional(),
  reason: z.string().optional(),
  links: z.array(GeminiTodoLinkSchema).optional(),
  replaceLinks: z.boolean().optional(),
});

export type GeminiTodoProposalOp = z.infer<typeof GeminiTodoProposalOpSchema>;

function mapGeminiTodoLinks(
  links?: z.infer<typeof GeminiTodoLinkSchema>[]
): TodoLinkInput[] | undefined {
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

/**
 * Converts a flat Gemini-safe TODO operation into the discriminated-union `TodoProposalOp`.
 */
export function geminiOpToTodoProposalOp(
  raw: GeminiTodoProposalOp
): { ok: true; op: TodoProposalOp } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object") {
    return { ok: false, error: "Unsupported TODO operation: invalid object" };
  }
  const links = mapGeminiTodoLinks(raw.links);
  switch (raw.op) {
    case "upsert": {
      if (!raw.title?.trim()) {
        return { ok: false, error: "upsert operation requires a non-empty title" };
      }
      return {
        ok: true,
        op: {
          op: "upsert",
          ...(raw.id?.trim() ? { id: raw.id.trim() } : {}),
          title: raw.title.trim(),
          ...(raw.notes !== undefined ? { notes: raw.notes } : {}),
          ...(raw.status ? { status: raw.status } : {}),
          ...(raw.assignee_person_id !== undefined
            ? { assignee_person_id: raw.assignee_person_id }
            : {}),
          ...(raw.priority ? { priority: raw.priority } : {}),
          ...(raw.due_date !== undefined ? { due_date: raw.due_date } : {}),
          ...(raw.rrule !== undefined ? { rrule: raw.rrule } : {}),
          ...(raw.timezone ? { timezone: raw.timezone } : {}),
          ...(raw.calendar_event_id !== undefined
            ? { calendar_event_id: raw.calendar_event_id }
            : {}),
          ...(links ? { links } : {}),
          ...(raw.replaceLinks !== undefined
            ? { replaceLinks: raw.replaceLinks }
            : {}),
        },
      };
    }
    case "complete": {
      if (!raw.id?.trim()) {
        return { ok: false, error: "complete operation requires id" };
      }
      return {
        ok: true,
        op: {
          op: "complete",
          id: raw.id.trim(),
          ...(raw.reason ? { reason: raw.reason } : {}),
        },
      };
    }
    case "reopen": {
      if (!raw.id?.trim()) {
        return { ok: false, error: "reopen operation requires id" };
      }
      return {
        ok: true,
        op: {
          op: "reopen",
          id: raw.id.trim(),
          ...(raw.due_date !== undefined ? { due_date: raw.due_date } : {}),
          ...(raw.reason ? { reason: raw.reason } : {}),
        },
      };
    }
    case "skip": {
      if (!raw.id?.trim()) {
        return { ok: false, error: "skip operation requires id" };
      }
      return {
        ok: true,
        op: {
          op: "skip",
          id: raw.id.trim(),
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
    default:
      return {
        ok: false,
        error: `Unsupported TODO operation: ${String((raw as { op?: unknown }).op)}`,
      };
  }
}

const TODO_PREFIX = "todo:";
const STRIPPABLE_TODO_PREFIXES = ["todo:", "task:", "chore:"];
const MAX_TODO_SLUG_LEN = TODO_ID_MAX_LEN - TODO_PREFIX.length;

function slugifyTodoBody(input: string, maxLen = MAX_TODO_SLUG_LEN): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLen)
    .replace(/-+$/g, "");
}

/**
 * Normalizes any TODO identifier or title into canonical `todo:<slug>` format,
 * capping total length to `TODO_ID_MAX_LEN` (44 ASCII characters).
 */
export function normalizeCanonicalTodoId(
  rawId: string,
  fallbackTitle?: string
): string {
  let body = rawId.trim();
  const lower = body.toLowerCase();
  for (const prefix of STRIPPABLE_TODO_PREFIXES) {
    if (lower.startsWith(prefix)) {
      body = body.slice(prefix.length);
      break;
    }
  }
  const slug =
    slugifyTodoBody(body) || slugifyTodoBody(fallbackTitle ?? "") || "item";
  return `${TODO_PREFIX}${slug}`;
}
