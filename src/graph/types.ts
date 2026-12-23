import { z } from "zod";
import type { PublicAiConfig } from "../ai/provider";
import type {
  CalendarEventWithLinks,
  CalendarProposalOp,
} from "../calendar/types";
import type { TodoProposalOp, TodoWithLinks } from "../todos/types";
import type { ShoppingOp, ShoppingUndoSnapshot } from "../shopping/types";
import type { ReminderOp, ReminderUndoSnapshot } from "../reminders/types";

export type { ShoppingUndoSnapshot, ReminderUndoSnapshot };

export const NODE_TYPES = [
  "Person",
  "Event",
  "Routine",
  "Task",
  "Asset",
  "Vehicle",
  "Place",
  "Pet",
  "Project",
  "Account",
  "Document",
  "Organization",
  "Item",
] as const;

export type NodeType = (typeof NODE_TYPES)[number];

export const EDGE_RELATIONS = [
  // Family & social
  "PARENT_OF",
  "PARTNER_OF",
  "SIBLING_OF",
  "CARES_FOR",
  "LIVES_AT",
  // Work & school
  "WORKS_AT",
  "ENROLLED_AT",
  // Ownership, services & billing
  "OWNS",
  "INSURED_BY",
  "SERVICED_BY",
  "BILLED_BY",
  "LOCATED_AT",
  // Scheduling, time & tasks
  "ATTENDS",
  "DRIVES_TO",
  "REQUIRES",
  "ASSIGNED_TO",
  "INSTANCE_OF",
  "SCHEDULED_FOR",
  "DEPENDS_ON",
  "SUPERSEDES",
  // Projects & evidence
  "PART_OF",
  "PROVES",
  "MENTIONS",
  "RELATED_TO",
] as const;

export type EdgeRelation = (typeof EDGE_RELATIONS)[number];

export const STAGED_ACTION_STATUSES = [
  "pending",
  "confirmed",
  "ignored",
] as const;

export type StagedActionStatus = (typeof STAGED_ACTION_STATUSES)[number];

export type PropValue = string | number | boolean | null;
export type NodeProps = Record<string, PropValue>;

export interface GraphNode {
  id: string;
  type: NodeType;
  label: string;
  props: NodeProps;
  source_msg_id: string | null;
  updated_at: string;
}

export interface GraphEdge {
  source_id: string;
  target_id: string;
  relation: EdgeRelation;
  props: NodeProps;
}

export type StagedActionSourceChannel =
  | "app"
  | "telegram"
  | "email"
  | "tidy"
  | "wrap_up";

export interface StagedActionPayload {
  summary: string;
  stakes: "low" | "high";
  reason: string;
  nodes: Array<{
    id: string;
    type: NodeType;
    label: string;
    props: NodeProps;
    source_msg_id?: string | null;
  }>;
  edges: Array<{
    source_id: string;
    target_id: string;
    relation: EdgeRelation;
    props: NodeProps;
  }>;
  sourceMessageId?: string;
  sourceChannel?: StagedActionSourceChannel;
  senderId?: string;
  senderName?: string;
  /** Optional Hermes-style procedural playbook staged for human approval before activation. */
  playbookProposal?: {
    slug: string;
    title: string;
    triggers: string[];
    content: string;
  };
  /** Optional first-class Calendar operations staged for human approval. */
  calendarProposals?: CalendarProposalOp[];
  /** Optional first-class TODO operations staged for human approval. */
  todoProposals?: TodoProposalOp[];
  /** TODOs this card moves onto the calendar: cancelled on Confirm if still open, kept otherwise. */
  closesTodoIds?: string[];
  /** Optional first-class Shopping list operations staged for human approval. */
  shoppingProposals?: ShoppingOp[];
  /** Optional first-class Timed & Recurring Reminder operations staged for human approval. */
  reminderProposals?: ReminderOp[];
  /** Optional graph hygiene duplicate-node merges staged for human approval. */
  mergeProposals?: Array<{
    duplicateId: string;
    duplicateLabel: string;
    canonicalId: string;
    canonicalLabel: string;
    reason: string;
  }>;
  /** Optional graph hygiene duplicate calendar event merges staged for human approval. */
  calendarMergeProposals?: Array<{
    duplicateEventId: string;
    duplicateTitle: string;
    duplicateStartAt: string;
    canonicalEventId: string;
    canonicalTitle: string;
    canonicalStartAt: string;
    reason: string;
  }>;
  /** Optional legacy node IDs to mark archived (`props.archived = true`) on confirmation. */
  archiveNodeIds?: string[];
}

export interface StagedAction {
  id: string;
  proposed_by: string;
  payload: StagedActionPayload;
  status: StagedActionStatus;
  created_at: string;
}

export type EpisodeStatus = "open" | "closed";

export interface Episode {
  id: string;
  channel: string;
  thread_key: string;
  status: EpisodeStatus;
  title: string | null;
  summary: string | null;
  topics: string[];
  message_count: number;
  started_at: string;
  last_activity_at: string;
  closed_at: string | null;
}

export interface ConversationMessage {
  id: string;
  channel: string;
  sender_id: string;
  sender_name: string;
  role: "user" | "assistant";
  text: string;
  created_at: string;
  summarized: boolean;
  episode_id?: string | null;
  reply_to_msg_id?: string | null;
  /** Set while the message offers an Undo for a change that hasn't been undone yet. */
  undo_mutation_id?: string | null;
  undo_summary?: string | null;
  /** Set once a reminder message has been answered. */
  reminder_status?: "done" | "snoozed";
  reminder_snoozed_until?: string | null;
}

export interface MemorySummary {
  id: string;
  summary: string;
  message_count: number;
  from_ts: string;
  to_ts: string;
  created_at: string;
}

export type ApprovalMode = "strict" | "smart" | "relaxed";

export interface LivingProfile {
  key: string;
  content: string;
  version: number;
  updated_at: string;
  updated_by: string | null;
}

export interface HouseholdPlaybook {
  id: string;
  slug: string;
  title: string;
  triggers: string[];
  content: string;
  version: number;
  use_count: number;
  updated_at: string;
  updated_by: string | null;
}

export interface AuditLogEntry {
  id: string;
  actor: string;
  action: string;
  target: string | null;
  details: string | null;
  created_at: string;
}

export interface UndoMutationResult {
  status: "undone" | "not_found" | "already_undone";
  summary?: string;
}

export interface GraphSnapshot {
  nodes: GraphNode[];
  edges: GraphEdge[];
  staged_actions: StagedAction[];
  recent_messages?: ConversationMessage[];
  memory_summaries?: MemorySummary[];
  episodes?: Episode[];
  profiles?: LivingProfile[];
  playbooks?: HouseholdPlaybook[];
  audit_log?: AuditLogEntry[];
  approval_mode?: ApprovalMode;
  ai_config?: PublicAiConfig;
  calendar_events?: CalendarEventWithLinks[];
  todos?: TodoWithLinks[];
}

export interface WorkingMemoryContext {
  people: GraphNode[];
  activeEpisode: Episode;
  activeEpisodeMessages: ConversationMessage[];
  lastClosedEpisode: Episode | null;
  repliedMessage: ConversationMessage | null;
  householdProfile?: LivingProfile | null;
  memberProfile?: LivingProfile | null;
  approvalMode?: ApprovalMode;
  playbookTitles?: Array<{ slug: string; title: string; triggers: string[] }>;
  /** Recently asked gentle gap-filling questions (last 7 days, status='asked'). */
  openQuestions?: Array<{ id: string; question: string; asked_at: string | null }>;
}

export interface BrainSearchHit {
  scope: "node" | "episode" | "message" | "calendar" | "todo";
  id: string;
  title: string;
  snippet: string;
  type?: string;
  props?: NodeProps;
  timestamp?: string;
}

export interface NeighborResult {
  center: GraphNode | null;
  nodes: GraphNode[];
  edges: GraphEdge[];
  calendarEvents?: CalendarEventWithLinks[];
  todos?: TodoWithLinks[];
}

export interface ReadOnlySqlResult {
  ok: boolean;
  rows?: Array<Record<string, PropValue>>;
  rowCount?: number;
  truncated?: boolean;
  error?: string;
}

export interface PreInterceptContext {
  people: GraphNode[];
  upcomingEvents: GraphNode[];
  recentItems?: GraphNode[];
  recentTasks?: GraphNode[];
  recentDocuments?: GraphNode[];
  organizations?: GraphNode[];
  assets?: GraphNode[];
  recentEdges?: GraphEdge[];
  recentMessages?: ConversationMessage[];
  memorySummaries?: MemorySummary[];
}

export interface BriefingPreferences {
  enabled: boolean;
  includeCalendar: boolean;
  includeTodos: boolean;
  includeDeadlines: boolean;
  includeWarranties: boolean;
  includeOverdueTasks: boolean;
}

export const DEFAULT_BRIEFING_PREFERENCES: BriefingPreferences = {
  enabled: true,
  includeCalendar: true,
  includeTodos: true,
  includeDeadlines: true,
  includeWarranties: true,
  includeOverdueTasks: true,
};

export type PrimaryChannelChoice = "app" | "telegram" | "none";

export const THEME_PRESETS = ["ice", "sage", "terracotta", "slate", "plum"] as const;
export type ThemePreset = (typeof THEME_PRESETS)[number];

export interface StoredCustomIcon {
  mimeType: "image/png" | "image/jpeg" | "image/webp";
  dataBase64: string;
  updatedAt: string;
}

export interface HouseholdConfig {
  timezone: string;
  briefingHour: number;
  briefingMinute: number;
  approvalMode?: ApprovalMode;
  rateLimitPerHour?: number;
  briefingPrefs?: BriefingPreferences;
  /** Household visual theme preset (defaults to `"ice"`). */
  theme?: ThemePreset;
  /** Per-member preferred channel for daily briefings & DM heads-ups, keyed by canonical personId. */
  primaryChannels?: Record<string, PrimaryChannelChoice>;
  recipients: Array<{
    channel: string;
    recipientId: string;
    name?: string;
    role?: "admin" | "member" | "child";
    personId?: string;
  }>;
}

/**
 * Gemini-friendly structured output schemas.
 * Uses explicit key/value arrays for `attributes` to avoid open-ended object
 * schemas that strict JSON-schema structured-output backends reject.
 */
export const AttributeSchema = z.object({
  key: z.string().describe("Property name, e.g. date, time, location, amount, quantity, notes"),
  value: z.string().describe("Property value as a concise string (ISO-8601 for dates/times)"),
});

export const ExtractedNodeSchema = z.object({
  id: z
    .string()
    .describe(
      "Reuse an existing node ID from context when referring to a known Person or Event; otherwise generate a stable slug like person:maya, event:soccer-2026-12-05, asset:bike-helmet"
    ),
  type: z.enum(NODE_TYPES),
  label: z.string().describe("Human-readable label for the node"),
  attributes: z
    .array(AttributeSchema)
    .describe("Structured metadata such as start_time, location, quantity, amount, due_date, category"),
});

export const ExtractedEdgeSchema = z.object({
  source_id: z.string().describe("Source node ID"),
  target_id: z.string().describe("Target node ID"),
  relation: z.enum(EDGE_RELATIONS),
  attributes: z
    .array(AttributeSchema)
    .describe("Optional relationship metadata such as role, time, or note"),
});

export const ExtractionResultSchema = z.object({
  actionable: z
    .boolean()
    .describe("True if the message contains facts, items, tasks, events, or documents to record in the family graph"),
  stakes: z
    .enum(["low", "high"])
    .describe(
      "Use 'low' ONLY for routine shopping list items or trivial household errands. Use 'high' for calendar events, kids/school/childcare, money/bills/payments, schedule changes, travel, or anything superseding an existing event."
    ),
  reason: z.string().describe("Short explanation for why the stakes level was chosen"),
  summary: z
    .string()
    .describe("Concise human-friendly confirmation or proposal message when actionable is true"),
  reply: z
    .string()
    .optional()
    .describe(
      "Direct conversational reply when actionable is false (e.g. answering a question from the household graph/memory, greeting back, or acknowledging chat context)"
    ),
  nodes: z.array(ExtractedNodeSchema),
  edges: z.array(ExtractedEdgeSchema),
});

export type ExtractionResult = z.infer<typeof ExtractionResultSchema>;

export const HIGH_STAKES_NODE_TYPES: ReadonlySet<NodeType> = new Set<NodeType>([
  "Event",
  "Routine",
  "Asset",
  "Vehicle",
  "Place",
  "Pet",
  "Project",
  "Account",
  "Organization",
  "Document",
]);

export const HIGH_STAKES_EDGE_RELATIONS: ReadonlySet<EdgeRelation> =
  new Set<EdgeRelation>([
    "ATTENDS",
    "DRIVES_TO",
    "SUPERSEDES",
    "SERVICED_BY",
    "INSURED_BY",
    "BILLED_BY",
    "OWNS",
    "SCHEDULED_FOR",
    "INSTANCE_OF",
    "DEPENDS_ON",
    "PARENT_OF",
    "PARTNER_OF",
    "SIBLING_OF",
    "CARES_FOR",
    "LIVES_AT",
    "WORKS_AT",
    "ENROLLED_AT",
  ]);

export function attributesToRecord(
  attributes: Array<{ key: string; value: string }>
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const attr of attributes) {
    const trimmedKey = attr.key.trim();
    if (trimmedKey.length > 0) {
      out[trimmedKey] = attr.value;
    }
  }
  return out;
}

const CANONICAL_PREFIX_BY_TYPE: Record<NodeType, string> = {
  Person: "person:",
  Event: "event:",
  Routine: "routine:",
  Task: "task:",
  Asset: "asset:",
  Vehicle: "vehicle:",
  Place: "place:",
  Pet: "pet:",
  Project: "project:",
  Account: "account:",
  Document: "doc:",
  Organization: "org:",
  Item: "item:",
};

const ALIAS_PREFIX_MAP: Record<string, string> = {
  "organization:": "org:",
  "document:": "doc:",
  "car:": "vehicle:",
  "location:": "place:",
  "schedule:": "routine:",
};

/**
 * Normalizes node ID prefixes so LLM prefix drift never creates duplicate nodes:
 * - When `type` is provided, strictly enforces that type's canonical prefix
 *   (e.g., `asset:vw-golf` with type `Vehicle` -> `vehicle:vw-golf`).
 * - When `type` is omitted (e.g., edge endpoints), rewrites known alias prefixes.
 */
export function normalizeCanonicalNodeId(id: string, type?: NodeType): string {
  const trimmed = id.trim();
  const lower = trimmed.toLowerCase();

  if (type) {
    const canonicalPrefix = CANONICAL_PREFIX_BY_TYPE[type];
    const colonIdx = trimmed.indexOf(":");
    if (colonIdx === -1) {
      return `${canonicalPrefix}${trimmed}`;
    }
    const existingPrefix = lower.slice(0, colonIdx + 1);
    const body = trimmed.slice(colonIdx + 1);
    if (existingPrefix !== canonicalPrefix && body.length > 0) {
      return `${canonicalPrefix}${body}`;
    }
    return `${canonicalPrefix}${body}`;
  }

  for (const [alias, canonical] of Object.entries(ALIAS_PREFIX_MAP)) {
    if (lower.startsWith(alias)) {
      return `${canonical}${trimmed.slice(alias.length)}`;
    }
  }
  return trimmed;
}
