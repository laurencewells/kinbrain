import { DurableObject } from "cloudflare:workers";
import { isEvalEnabled, isEvalFamilyId } from "./eval/guard";
import type {
  EvalEpisodeMessage,
  EvalOutboxEntry,
  EvalSnapshot,
  EvalTurnRecord,
} from "./eval/types";
import { resolveAppName } from "./brand";
import { telegramAdapter } from "./adapters/telegram";
import { defaultConversationSummarizer } from "./ai/memory";
import { describeHeldMoney, planRemember } from "./ai/remember";
import { edgeTimeNote, planEdgeWrite, type TemporalMode } from "./graph/temporal";
import { neighbourHint, reuseExistingNodes } from "./ai/nodeReuse";
import { linkKnownEntities } from "./ai/capture";
import type { ConversationSummarizer, MemoryConsolidationResult } from "./ai/memory";
import {
  DEFAULT_MODEL_BY_PROVIDER,
  providerAcceptsHeaders,
  validateAiHeaders,
  type AiProviderName,
  type PublicAiConfig,
  type StoredAiConfig,
} from "./ai/provider";
import {
  describeRecurrence,
  expandRecurrence,
  localDateTimeToUtcIso,
  parseRRule,
} from "./calendar/recurrence";
import {
  geminiOpToCalendarProposalOp,
  normalizeCanonicalCalendarId,
  type CalendarEvent,
  type CalendarEventWithLinks,
  type CalendarFeedTokenRecord,
  type CalendarHydratedLink,
  type CalendarKind,
  type CalendarLinkRelation,
  type CalendarOccurrence,
  type CalendarProposalOp,
  type CalendarStatus,
  type UpsertCalendarEventInput,
} from "./calendar/types";
import {
  computeNextTodoDueDate,
  seedRecurringDueDate,
} from "./todos/recurrence";
import {
  TODO_ID_MAX_LEN,
  geminiOpToTodoProposalOp,
  normalizeCanonicalTodoId,
  type ListTodosInput,
  type TodoCompletion,
  type TodoHeadsUpEvent,
  type TodoHydratedLink,
  type TodoItem,
  TODO_LINK_RELATIONS,
  type TodoLinkRelation,
  type TodoMutationResult,
  type TodoPriority,
  type TodoProposalOp,
  type TodoStatus,
  type TodoWithLinks,
} from "./todos/types";
import { inferShoppingCategory } from "./shopping/categories";
import { formatShoppingBriefingItem } from "./shopping/format";
import {
  SHOPPING_CATEGORIES,
  buildShoppingItemId,
  normalizeShoppingName,
  type ShoppingBatchResult,
  type ShoppingCategory,
  type ShoppingHistoryItem,
  type ShoppingItem,
  type ShoppingOp,
  type ShoppingStatus,
  type ShoppingUndoSnapshot,
} from "./shopping/types";
import {
  REMINDER_DONE_PREFIX,
  REMINDER_SNOOZE_1H_PREFIX,
  REMINDER_SNOOZE_TOMORROW_PREFIX,
  buildReminderId,
  normalizeReminderTitle,
  type ReminderBatchResult,
  type ReminderItem,
  type ReminderOp,
  type ReminderStatus,
  type ReminderUndoSnapshot,
} from "./reminders/types";
import {
  computeNextRecurringReminderFire,
  computeSnoozeFireTime,
  localYmdAndTimeFromMs,
  resolveReminderFireTime,
} from "./reminders/schedule";
import {
  formatReminderBriefingLine,
  formatReminderPing,
} from "./reminders/format";
import {
  matchesEmailAllowlist,
  normalizeAllowlistPattern,
  type EmailAllowlistEntry,
  type IngestedEmailLogEntry,
} from "./email/ingest";
import type { McpTokenRecord, McpTokenScope } from "./mcp/tokens";
import { capSnapshot, findNearDuplicates } from "./feedback/snapshot";
import * as backupJobs from "./backup/jobStore";
import type { BackupJob, ZipEntryRow } from "./backup/jobStore";
import type { JsonCell } from "./backup/format";
import * as backupSweep from "./backup/sweep";
import {
  WARN_FRACTION,
  effectiveAllowance,
  localDay,
  parseAllowance,
  type AiUsageSource,
  type GuardCheckResult,
  type GuardSettings,
} from "./guard/allowance";
import type { TokenUsage } from "./ai/usage";
import {
  MISTAKE_COMMENT_MAX,
  MISTAKE_RATE_LIMIT_PER_HOUR,
  type CreateMistakeInput,
  type CreateMistakeResult,
  type MistakeReport,
  type MistakeSnapshot,
  type MistakeStatus,
  type SnapshotEvent,
  type SnapshotMessage,
  type SnapshotTodo,
} from "./feedback/types";
import { resolveSecret, type KinbrainEnv } from "./env";
import {
  DEFAULT_BRIEFING_PREFERENCES,
  THEME_PRESETS,
  attributesToRecord,
  normalizeCanonicalNodeId,
  type ApprovalMode,
  type AuditLogEntry,
  type BrainSearchHit,
  type BriefingPreferences,
  type ConversationMessage,
  type EdgeRelation,
  type Episode,
  type EpisodeStatus,
  type GraphEdge,
  type GraphNode,
  type GraphSnapshot,
  type HouseholdConfig,
  type HouseholdPlaybook,
  type LivingProfile,
  type MemorySummary,
  type NeighborResult,
  type NodeProps,
  type NodeType,
  type PreInterceptContext,
  type PrimaryChannelChoice,
  type PropValue,
  type ReadOnlySqlResult,
  type StagedAction,
  type StagedActionPayload,
  type StagedActionSourceChannel,
  type StoredCustomIcon,
  type ThemePreset,
  type StagedActionStatus,
  type UndoMutationResult,
  type WorkingMemoryContext,
} from "./graph/types";
import {
  decryptSecret,
  encryptSecret,
  maskApiKey,
  resolveByokMasterKey,
} from "./security/cryptoBox";
import { calendarFeedTokenId } from "./calendar/feeds";
import {
  computeKeyFingerprint,
  generateRawDek,
  rawKeyToBase64,
  type HouseholdKeyring,
  type PublicDekEntry,
  type PublicVaultStatus,
  type StoredDekEntry,
} from "./security/r2Vault";
import { scanForPromptInjection } from "./security/injectionGuard";
import { deletePortalUser, getPortalUser, putPortalUser } from "./security/routing";
import {
  isWebPushConfigured,
  sendWebPush,
  validatePushSubscriptionInput,
  type WebPushPayload,
} from "./security/webPush";
import {
  analyzeGraphHygiene,
  todoStandsForEvent,
  calendarTitleWords,
  findMatchingCalendarEvent,
  DONE_TASK_STATUSES,
  isArchivedNode,
  isOnShoppingList,
  isSettledWarrantyNode,
  mergePairKey,
  type CalendarDuplicateCandidate,
  type GraphHygieneReport,
} from "./graph/hygiene";
import {
  LATER_RESURFACE_MS,
  PICK_MATCH_STALE_MS,
  SAVE_MONEY_STALE_MS,
  sameEventStart,
  TIDY_BANDS,
  buildMergeTodoPayload,
  canReenqueue,
  describeTidyCard,
  moneyTouches,
  orderTidyRows,
  pickMatchContext,
  tidyDedupeKey,
  type TidyAnswer,
  type TidyAnswerResult,
  type TidyCardView,
  type TidyPayload,
  type TidyRow,
} from "./graph/tidyQueue";
import { ownThreadSql, validateReadOnlySql } from "./utils/sqlGuard";
import { computeNextLocalTimeMs } from "./utils/time";
import { humaniseDates, pluralDays } from "./utils/humanDates";
import {
  findClashes,
  findCrossDayDuplicates,
  findDuplicates,
  findOverdueStillOpen,
  findProjectSchedulePressure,
  findRenewalWithoutTodo,
  findUnassignedLogistics,
  rankAndCapFlags,
  type BriefingFlag,
} from "./briefing/insights";
import { headsUpFromFlags } from "./briefing/headsUp";
import { buildFacts, factSourcesFor } from "./briefing/facts";
import { composeCheckedVoice, householdVoiceModels } from "./briefing/voice";
import { aliasesOf } from "./graph/matching";
import { greeting as briefingGreeting, renderBody, withFeedbackFooter } from "./briefing/render";
import { firstNamesOf, lookAlikeKind, looksLikeSameAppointment, sharePeople, type AppointmentLike } from "./calendar/sameAppointment";
import { sanitizeEdges } from "./graph/edgeRules";
import {
  describeGardenerAdditions,
  householdGardenerModel,
  planGardenerChanges,
  type GardenerContext,
  type GardenerOutput,
  type GardenerPlan,
} from "./graph/gardener";
import {
  normalizeQuestionKey,
  QUESTION_WINDOW_MS,
  selectQuestionsToAsk,
  type GraphQuestionRecord,
  type GraphQuestionStatus,
} from "./graph/questions";
import {
  buildProjectSeedMutation,
  extractActiveProjects,
  hiddenNodesFor,
  type ActiveProjectSummary,
  type SeedProjectInput,
} from "./graph/projects";

interface NodeRow {
  [key: string]: SqlStorageValue;
  id: string;
  type: string;
  label: string;
  props: string;
  source_msg_id: string | null;
  updated_at: string;
}

interface EdgeRow {
  [key: string]: SqlStorageValue;
  source_id: string;
  target_id: string;
  relation: string;
  props: string;
}

interface StagedActionRow {
  [key: string]: SqlStorageValue;
  id: string;
  proposed_by: string;
  payload: string;
  status: string;
  created_at: string;
}

interface ConversationMessageRow {
  [key: string]: SqlStorageValue;
  id: string;
  channel: string;
  sender_id: string;
  sender_name: string;
  role: string;
  text: string;
  created_at: string;
  summarized: number;
  episode_id: string | null;
  reply_to_msg_id: string | null;
}

/** A chat-thread row, with the Undo still on offer for it (if any). */
interface ThreadMessageRow extends ConversationMessageRow {
  undo_mutation_id: string | null;
  undo_summary: string | null;
  reminder_status: "done" | "snoozed" | null;
  reminder_snoozed_until: string | null;
}

interface EpisodeRow {
  [key: string]: SqlStorageValue;
  id: string;
  channel: string;
  thread_key: string;
  status: string;
  title: string | null;
  summary: string | null;
  topics: string;
  message_count: number;
  started_at: string;
  last_activity_at: string;
  closed_at: string | null;
}

interface MemorySummaryRow {
  [key: string]: SqlStorageValue;
  id: string;
  summary: string;
  message_count: number;
  from_ts: string;
  to_ts: string;
  created_at: string;
}

interface ProfileRow {
  [key: string]: SqlStorageValue;
  key: string;
  content: string;
  version: number;
  updated_at: string;
  updated_by: string | null;
}

interface PlaybookRow {
  [key: string]: SqlStorageValue;
  id: string;
  slug: string;
  title: string;
  triggers: string;
  content: string;
  version: number;
  use_count: number;
  updated_at: string;
  updated_by: string | null;
}

/** An edge's props before a change touched it, kept for Undo. */
interface ChangedEdge {
  source_id: string;
  target_id: string;
  relation: string;
  props: string;
}

interface MutationLogRow {
  [key: string]: SqlStorageValue;
  id: string;
  summary: string;
  previous_nodes: string;
  added_node_ids: string;
  added_edges: string;
  calendar_snapshot: string | null;
  todo_snapshot: string | null;
  shopping_snapshot: string | null;
  reminder_snapshot: string | null;
  changed_edges: string | null;
  undone: number;
  created_at: string;
}

interface ReminderRow {
  [key: string]: SqlStorageValue;
  id: string;
  title: string;
  notes: string | null;
  status: string;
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

interface CalendarEventRow {
  [key: string]: SqlStorageValue;
  id: string;
  uid: string;
  kind: string;
  title: string;
  start_at: string;
  end_at: string | null;
  all_day: number;
  timezone: string;
  rrule: string | null;
  exdates: string;
  recurrence_parent_id: string | null;
  recurrence_instance_date: string | null;
  status: string;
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

interface CalendarLinkRow {
  [key: string]: SqlStorageValue;
  event_id: string;
  node_id: string;
  relation: string;
  props: string;
}

interface CalendarHydratedLinkRow extends CalendarLinkRow {
  node_type: string | null;
  node_label: string | null;
}

interface CalendarFeedTokenRow {
  [key: string]: SqlStorageValue;
  token: string;
  family_id: string;
  label: string;
  person_id: string | null;
  kinds: string | null;
  created_by: string;
  created_at: string;
  revoked: number;
  revoked_at: string | null;
  token_enc: string | null;
}

interface CalendarUndoSnapshot {
  previousEvents?: CalendarEventRow[];
  addedEventIds?: string[];
  previousLinks?: CalendarLinkRow[];
  addedLinks?: Array<{ event_id: string; node_id: string; relation: string }>;
  touchedExistingEventIds?: string[];
}

interface TodoRow {
  [key: string]: SqlStorageValue;
  id: string;
  title: string;
  notes: string | null;
  status: string;
  assignee_person_id: string | null;
  created_by_person_id: string | null;
  created_by: string | null;
  priority: string;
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

interface TodoLinkRow {
  [key: string]: SqlStorageValue;
  todo_id: string;
  node_id: string;
  relation: string;
  props: string;
}

interface TodoHydratedLinkRow extends TodoLinkRow {
  node_type: string | null;
  node_label: string | null;
}

interface TodoCompletionJoinedRow {
  [key: string]: SqlStorageValue;
  id: string;
  todo_id: string;
  completed_for_date: string | null;
  completed_at: string;
  completed_by: string | null;
  skipped: number;
  todo_title: string;
  assignee_label: string | null;
}

interface TodoUndoSnapshot {
  previousTodos?: TodoRow[];
  addedTodoIds?: string[];
  previousLinks?: TodoLinkRow[];
  addedLinks?: Array<{ todo_id: string; node_id: string; relation: string }>;
  touchedExistingTodoIds?: string[];
  addedCompletionIds?: string[];
}

/** Thrown inside a tidy answer's transaction so a failed apply writes nothing. */
class TidyApplyFailed extends Error {}

class TodoValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TodoValidationError";
  }
}

interface ShoppingItemRow {
  [key: string]: SqlStorageValue;
  id: string;
  name: string;
  normalized_name: string;
  quantity: string | null;
  category: string;
  notes: string | null;
  status: string;
  added_by: string | null;
  bought_at: string | null;
  bought_by: string | null;
  source_msg_id: string | null;
  created_at: string;
  updated_at: string;
}

interface ShoppingHistoryRow {
  [key: string]: SqlStorageValue;
  normalized_name: string;
  display_name: string;
  category: string;
  default_quantity: string | null;
  buy_count: number;
  last_bought_at: string;
}

interface AuditLogRow {
  [key: string]: SqlStorageValue;
  id: string;
  actor: string;
  action: string;
  target: string | null;
  details: string | null;
  created_at: string;
}

export interface SavePlaybookInput {
  slug: string;
  title: string;
  triggers: string[];
  content: string;
  updatedBy: string;
}

export interface RecordMessageInput {
  id: string;
  channel: string;
  senderId: string;
  senderName: string;
  role: "user" | "assistant";
  text: string;
  createdAt?: string;
  episodeId?: string | null;
  replyToMsgId?: string | null;
}

export interface ResolveEpisodeInput {
  channel: string;
  senderId: string;
  threadId?: string;
  replyToMessageId?: string;
  timestampIso: string;
  idleGapMs?: number;
  forceNew?: boolean;
}

export interface ResolveEpisodeResult {
  episode: Episode;
  staleEpisodeId: string | null;
  repliedMessage: ConversationMessage | null;
}

export interface CloseEpisodeInput {
  title?: string;
  summary: string;
  topics?: string[];
}

export interface SearchBrainInput {
  query: string;
  scopes?: Array<"node" | "episode" | "message" | "calendar" | "todo">;
  nodeTypes?: NodeType[];
  limit?: number;
  /** When set, only this person's own conversations are searched. */
  ownThread?: string;
}

export interface GetNeighborsInput {
  nodeId: string;
  depth?: number;
  relations?: EdgeRelation[];
}

export interface SaveMemorySummaryInput {
  summary: string;
  messageIds: string[];
  fromTs: string;
  toTs: string;
}

export interface GraphMutationInput {
  nodes: Array<{
    id: string;
    type: NodeType;
    label: string;
    props?: NodeProps;
    source_msg_id?: string | null;
  }>;
  edges: Array<{
    source_id: string;
    target_id: string;
    relation: EdgeRelation;
    props?: NodeProps;
  }>;
  sourceMsgId?: string;
}

export type UpsertNodeInput = GraphMutationInput["nodes"][number];
export type UpsertEdgeInput = GraphMutationInput["edges"][number];

export interface CommitMutationResult {
  nodesUpserted: number;
  edgesUpserted: number;
}

export interface StagedActionResolution {
  status: "confirmed" | "ignored" | "not_found" | "already_resolved";
  action?: StagedAction;
  todoHeadsUps?: TodoHeadsUpEvent[];
}

export type StagedActionResult = StagedActionResolution;

export interface TidyUpOptions {
  nowIso?: string;
  mode: "silent" | "cards" | "queue";
  proposedBy?: string;
  maxCards?: number;
  /** Run the (model) gardener too; false keeps it deterministic and free. */
  gardener?: boolean;
  /** Test seam: the gardener's proposal, used instead of calling the model. */
  gardenerOutput?: GardenerOutput;
}

export interface TidyUpResult {
  linksAdded: number;
  archived: number;
  expired: number;
  learned: { nodes: number; edges: number };
  questions: string[];
  stagedActions: StagedAction[];
  tasksMoved: number;
}

const HOUSEHOLD_CONFIG_KEY = "household_config";
const CUSTOM_ICON_KEY = "custom_icon";
const AI_CONFIG_KEY = "household_ai_config";
const GUARD_SETTINGS_KEY = "guard_settings";
const GUARD_WARNED_DAY_KEY = "guard_warned_day";
const SUPPORT_GRANT_KEY = "support_grant";
/** Longest support access a household admin can grant. */
export const SUPPORT_GRANT_MAX_HOURS = 72;

export interface StaffAccessEntry {
  id: string;
  atMs: number;
  actor: string;
  action: string;
  detail: string;
}

export interface SupportGrant {
  grantedBy: string;
  grantedAtMs: number;
  expiresAtMs: number;
}
const EVAL_FAMILY_KEY = "eval_family_id";
const EVAL_CURRENT_TURN_KEY = "eval_current_turn";
const R2_KEYRING_KEY = "r2_keyring";
const NEXT_BRIEFING_MS_KEY = "alarm_next_briefing_ms";
const NEXT_EPISODE_CLOSE_MS_KEY = "alarm_next_episode_close_ms";
/** Retired weekly hygiene slot: a leftover one is cleared when it fires. */
const NEXT_HYGIENE_MS_KEY = "alarm_next_hygiene_ms";
/** Retired daily-gardener marker: only cleared on household delete. */
const LAST_DAILY_GARDENER_MS_KEY = "last_daily_gardener_ms";
/** Nightly tidy-queue fill (02:00 household time). */
const NEXT_TIDY_QUEUE_MS_KEY = "next_tidy_queue_ms";
const NEXT_BACKUP_SWEEP_MS_KEY = "alarm_next_backup_sweep_ms";
const ROLLBACK_STUCK_NOTICE =
  "Your restore couldn't be undone automatically. New backups and restores stay paused while it is retried once a day; if this doesn't clear, contact support.";
const LAST_TIDY_QUEUE_RUN_MS_KEY = "last_tidy_queue_run_ms";
const TIDY_QUEUE_HOUR = 2;
const TIDY_QUEUE_MINUTE = 0;
const MIGRATED_SHOPPING_ITEMS_KEY = "migrated_shopping_items_v1";
const STALE_CARD_MS = 14 * 24 * 60 * 60 * 1000;
/** A "which one?" / "what time?" Kinbrain asked, waiting for the answer. */
type OpenQuestion = {
  mention: string;
  ids: string[];
  kind: "person" | "time" | "who";
  askedAt: string;
  /** The message that raised it: a retry in the same turn is not an answer. */
  messageId?: string;
  /** Calendar/TODO titles of the write that raised it. */
  titles?: string[];
};
/** How long a question Kinbrain asked stays open for a short answer. */
const OPEN_QUESTION_MS = 30 * 60_000;
const LAST_HYGIENE_REPORT_KEY = "last_hygiene_report";
const DEFAULT_BRIEFING_HOUR = 7;
const DEFAULT_BRIEFING_MINUTE = 30;
export const DEFAULT_EPISODE_IDLE_GAP_MS = 45 * 60 * 1000;
const MAX_SQL_JSON_BYTES = 16_000;

/** A node type as the family would say it, for cards. */
function plainNodeType(type: string): string {
  const t = type.toLowerCase();
  return t === "organization" ? "organisation" : t;
}

function chatClearedKey(channel: string, senderId: string): string {
  return `chatClearedAt:${channel}:${senderId}`;
}

export class KinbrainDO extends DurableObject<KinbrainEnv> {
  /** Reads typed answers into facts. Tests swap it for a stub. */
  summarizer: ConversationSummarizer = defaultConversationSummarizer;

  constructor(ctx: DurableObjectState, env: KinbrainEnv) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => this.initSchema());
  }

  /** Creates tables/indexes/triggers; re-run after evalWipe drops everything. */
  private async initSchema(): Promise<void> {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS nodes (
          id TEXT PRIMARY KEY,
          type TEXT NOT NULL,
          label TEXT NOT NULL,
          props TEXT NOT NULL DEFAULT '{}',
          source_msg_id TEXT,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS edges (
          source_id TEXT NOT NULL,
          target_id TEXT NOT NULL,
          relation TEXT NOT NULL,
          props TEXT NOT NULL DEFAULT '{}',
          PRIMARY KEY (source_id, target_id, relation)
        );

        CREATE TABLE IF NOT EXISTS eval_turns (
          turn_id TEXT PRIMARY KEY,
          status TEXT,
          error TEXT,
          started_at TEXT,
          finished_at TEXT,
          agent TEXT
        );

        CREATE TABLE IF NOT EXISTS eval_outbox (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          turn_id TEXT,
          kind TEXT,
          recipient_id TEXT,
          body TEXT,
          buttons TEXT,
          created_at TEXT
        );

        CREATE TABLE IF NOT EXISTS staged_actions (
          id TEXT PRIMARY KEY,
          proposed_by TEXT NOT NULL,
          payload TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending',
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS episodes (
          id TEXT PRIMARY KEY,
          channel TEXT NOT NULL,
          thread_key TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'open',
          title TEXT,
          summary TEXT,
          topics TEXT NOT NULL DEFAULT '[]',
          message_count INTEGER NOT NULL DEFAULT 0,
          started_at TEXT NOT NULL,
          last_activity_at TEXT NOT NULL,
          closed_at TEXT
        );

        CREATE TABLE IF NOT EXISTS conversation_messages (
          id TEXT PRIMARY KEY,
          channel TEXT NOT NULL,
          sender_id TEXT NOT NULL,
          sender_name TEXT NOT NULL,
          role TEXT NOT NULL,
          text TEXT NOT NULL,
          created_at TEXT NOT NULL,
          summarized INTEGER NOT NULL DEFAULT 0,
          episode_id TEXT,
          reply_to_msg_id TEXT
        );

        -- Undo offered on an assistant message outside a live chat turn (e.g. an
        -- email reply posted into the in-app chat).
        CREATE TABLE IF NOT EXISTS message_undo (
          message_id TEXT PRIMARY KEY,
          mutation_id TEXT NOT NULL
        );

        -- How a reminder's chat message was answered, so its buttons don't come
        -- back when the chat reloads.
        CREATE TABLE IF NOT EXISTS reminder_message_status (
          message_id TEXT PRIMARY KEY,
          status TEXT NOT NULL,
          snoozed_until TEXT,
          answered_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS memory_summaries (
          id TEXT PRIMARY KEY,
          summary TEXT NOT NULL,
          message_count INTEGER NOT NULL,
          from_ts TEXT NOT NULL,
          to_ts TEXT NOT NULL,
          created_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_nodes_type ON nodes(type);
        CREATE INDEX IF NOT EXISTS idx_edges_target ON edges(target_id);
        CREATE INDEX IF NOT EXISTS idx_staged_actions_status ON staged_actions(status);
        CREATE INDEX IF NOT EXISTS idx_conv_messages_created ON conversation_messages(created_at);
        CREATE INDEX IF NOT EXISTS idx_conv_messages_summarized ON conversation_messages(summarized);
        CREATE INDEX IF NOT EXISTS idx_episodes_thread_status ON episodes(channel, thread_key, status);
      `);

      // Safe idempotent migration for pre-existing live DO instances.
      const msgCols = this.ctx.storage.sql
        .exec<{ name: string }>("PRAGMA table_info(conversation_messages)")
        .toArray()
        .map((c) => c.name);
      if (!msgCols.includes("episode_id")) {
        this.ctx.storage.sql.exec(
          "ALTER TABLE conversation_messages ADD COLUMN episode_id TEXT"
        );
      }
      if (!msgCols.includes("reply_to_msg_id")) {
        this.ctx.storage.sql.exec(
          "ALTER TABLE conversation_messages ADD COLUMN reply_to_msg_id TEXT"
        );
      }
      this.ctx.storage.sql.exec(
        "CREATE INDEX IF NOT EXISTS idx_conv_messages_episode ON conversation_messages(episode_id, created_at)"
      );

      // FTS5 full-text search virtual tables & triggers.
      this.ctx.storage.sql.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS nodes_fts USING fts5(
          node_id UNINDEXED,
          type,
          label,
          props_text
        );

        CREATE TRIGGER IF NOT EXISTS nodes_fts_ai AFTER INSERT ON nodes BEGIN
          INSERT INTO nodes_fts(node_id, type, label, props_text)
          VALUES (new.id, new.type, new.label, new.props);
        END;

        CREATE TRIGGER IF NOT EXISTS nodes_fts_ad AFTER DELETE ON nodes BEGIN
          DELETE FROM nodes_fts WHERE node_id = old.id;
        END;

        CREATE TRIGGER IF NOT EXISTS nodes_fts_au AFTER UPDATE ON nodes BEGIN
          DELETE FROM nodes_fts WHERE node_id = old.id;
          INSERT INTO nodes_fts(node_id, type, label, props_text)
          VALUES (new.id, new.type, new.label, new.props);
        END;

        CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
          message_id UNINDEXED,
          sender_name,
          text
        );

        CREATE TRIGGER IF NOT EXISTS messages_fts_ai AFTER INSERT ON conversation_messages BEGIN
          INSERT INTO messages_fts(message_id, sender_name, text)
          VALUES (new.id, new.sender_name, new.text);
        END;

        CREATE TRIGGER IF NOT EXISTS messages_fts_ad AFTER DELETE ON conversation_messages BEGIN
          DELETE FROM messages_fts WHERE message_id = old.id;
        END;

        CREATE VIRTUAL TABLE IF NOT EXISTS episodes_fts USING fts5(
          episode_id UNINDEXED,
          title,
          summary,
          topics
        );

        CREATE TRIGGER IF NOT EXISTS episodes_fts_ai AFTER INSERT ON episodes BEGIN
          INSERT INTO episodes_fts(episode_id, title, summary, topics)
          VALUES (new.id, COALESCE(new.title, ''), COALESCE(new.summary, ''), new.topics);
        END;

        CREATE TRIGGER IF NOT EXISTS episodes_fts_ad AFTER DELETE ON episodes BEGIN
          DELETE FROM episodes_fts WHERE episode_id = old.id;
        END;

        CREATE TRIGGER IF NOT EXISTS episodes_fts_au AFTER UPDATE ON episodes BEGIN
          DELETE FROM episodes_fts WHERE episode_id = old.id;
          INSERT INTO episodes_fts(episode_id, title, summary, topics)
          VALUES (new.id, COALESCE(new.title, ''), COALESCE(new.summary, ''), new.topics);
        END;

        -- Hermes-inspired living memory profiles (HOUSEHOLD_PROFILE & MEMBER_PROFILE)
        CREATE TABLE IF NOT EXISTS profiles (
          key TEXT PRIMARY KEY,
          content TEXT NOT NULL,
          version INTEGER NOT NULL DEFAULT 1,
          updated_at TEXT NOT NULL,
          updated_by TEXT
        );

        -- Hermes-inspired procedural household playbooks (skills)
        CREATE TABLE IF NOT EXISTS playbooks (
          id TEXT PRIMARY KEY,
          slug TEXT UNIQUE NOT NULL,
          title TEXT NOT NULL,
          triggers TEXT NOT NULL DEFAULT '[]',
          content TEXT NOT NULL,
          version INTEGER NOT NULL DEFAULT 1,
          use_count INTEGER NOT NULL DEFAULT 0,
          updated_at TEXT NOT NULL,
          updated_by TEXT
        );

        CREATE VIRTUAL TABLE IF NOT EXISTS playbooks_fts USING fts5(
          playbook_id UNINDEXED,
          slug,
          title,
          triggers,
          content
        );

        CREATE TRIGGER IF NOT EXISTS playbooks_fts_ai AFTER INSERT ON playbooks BEGIN
          INSERT INTO playbooks_fts(playbook_id, slug, title, triggers, content)
          VALUES (new.id, new.slug, new.title, new.triggers, new.content);
        END;

        CREATE TRIGGER IF NOT EXISTS playbooks_fts_ad AFTER DELETE ON playbooks BEGIN
          DELETE FROM playbooks_fts WHERE playbook_id = old.id;
        END;

        CREATE TRIGGER IF NOT EXISTS playbooks_fts_au AFTER UPDATE ON playbooks BEGIN
          DELETE FROM playbooks_fts WHERE playbook_id = old.id;
          INSERT INTO playbooks_fts(playbook_id, slug, title, triggers, content)
          VALUES (new.id, new.slug, new.title, new.triggers, new.content);
        END;

        -- Reversible mutation log for 1-tap [Undo] on low-stakes auto-commits
        CREATE TABLE IF NOT EXISTS mutation_log (
          id TEXT PRIMARY KEY,
          summary TEXT NOT NULL,
          previous_nodes TEXT NOT NULL DEFAULT '[]',
          added_node_ids TEXT NOT NULL DEFAULT '[]',
          added_edges TEXT NOT NULL DEFAULT '[]',
          undone INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );

        -- Household security & mutation audit trail
        CREATE TABLE IF NOT EXISTS audit_log (
          id TEXT PRIMARY KEY,
          actor TEXT NOT NULL,
          action TEXT NOT NULL,
          target TEXT,
          details TEXT,
          created_at TEXT NOT NULL
        );

        -- 👎 mistake reports: household-private, frozen snapshots for review
        CREATE TABLE IF NOT EXISTS mistake_reports (
          id TEXT PRIMARY KEY,
          created_at TEXT NOT NULL,
          reporter_id TEXT NOT NULL,
          reporter_name TEXT NOT NULL,
          source TEXT NOT NULL,
          reason TEXT,
          comment TEXT,
          target_kind TEXT,
          target_id TEXT,
          channel_msg_id TEXT,
          status TEXT NOT NULL DEFAULT 'open',
          snapshot TEXT NOT NULL DEFAULT '{}'
        );
        CREATE INDEX IF NOT EXISTS idx_mistakes_created ON mistake_reports(created_at);

        -- Briefings as sent (last 7 per recipient), so a 👎 can freeze what was read
        CREATE TABLE IF NOT EXISTS sent_briefings (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          recipient_id TEXT NOT NULL,
          sent_at TEXT NOT NULL,
          text TEXT NOT NULL,
          channel_msg_id TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_sent_briefings_recipient ON sent_briefings(recipient_id, sent_at);

        -- Sliding-window rate limiting per household
        CREATE TABLE IF NOT EXISTS rate_limit_hits (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          hit_ms INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log(created_at);
        CREATE INDEX IF NOT EXISTS idx_rl_hit_ms ON rate_limit_hits(hit_ms);

        -- AI tokens per household-local day and source (guardrails: daily allowance & ops view)
        CREATE TABLE IF NOT EXISTS ai_usage_daily (
          day TEXT NOT NULL,
          source TEXT NOT NULL,
          calls INTEGER NOT NULL DEFAULT 0,
          input_tokens INTEGER NOT NULL DEFAULT 0,
          cached_input_tokens INTEGER NOT NULL DEFAULT 0,
          output_tokens INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (day, source)
        );

        -- Staff access to this household, shown to the household in the app
        CREATE TABLE IF NOT EXISTS staff_access_log (
          id TEXT PRIMARY KEY,
          at_ms INTEGER NOT NULL,
          actor TEXT NOT NULL,
          action TEXT NOT NULL,
          detail TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_staff_access_at ON staff_access_log(at_ms);

        -- First-class Household Calendar (single source of truth for event | routine | deadline)
        CREATE TABLE IF NOT EXISTS calendar_events (
          id TEXT PRIMARY KEY,
          uid TEXT NOT NULL UNIQUE,
          kind TEXT NOT NULL CHECK (kind IN ('event', 'routine', 'deadline')),
          title TEXT NOT NULL,
          start_at TEXT NOT NULL,
          end_at TEXT,
          all_day INTEGER NOT NULL DEFAULT 0,
          timezone TEXT NOT NULL DEFAULT 'Europe/London',
          rrule TEXT,
          exdates TEXT NOT NULL DEFAULT '[]',
          recurrence_parent_id TEXT,
          recurrence_instance_date TEXT,
          status TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed', 'tentative', 'cancelled')),
          location TEXT,
          notes TEXT,
          reminder_minutes INTEGER,
          sequence INTEGER NOT NULL DEFAULT 0,
          supersedes_id TEXT,
          source_msg_id TEXT,
          created_by TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_cal_start ON calendar_events(start_at);
        CREATE INDEX IF NOT EXISTS idx_cal_kind_status ON calendar_events(kind, status);
        CREATE INDEX IF NOT EXISTS idx_cal_parent ON calendar_events(recurrence_parent_id);

        CREATE TABLE IF NOT EXISTS calendar_links (
          event_id TEXT NOT NULL,
          node_id TEXT NOT NULL,
          relation TEXT NOT NULL CHECK (
            relation IN ('ATTENDS', 'DRIVES_TO', 'REQUIRES', 'PROVES', 'ABOUT', 'LOCATED_AT', 'ASSIGNED_TO')
          ),
          props TEXT NOT NULL DEFAULT '{}',
          PRIMARY KEY (event_id, node_id, relation),
          FOREIGN KEY (event_id) REFERENCES calendar_events(id) ON DELETE CASCADE,
          FOREIGN KEY (node_id) REFERENCES nodes(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_cal_links_node ON calendar_links(node_id);
        CREATE INDEX IF NOT EXISTS idx_cal_links_event ON calendar_links(event_id);

        CREATE VIRTUAL TABLE IF NOT EXISTS calendar_events_fts USING fts5(
          id UNINDEXED,
          title,
          location,
          notes,
          kind,
          content='calendar_events',
          content_rowid='rowid'
        );

        CREATE TRIGGER IF NOT EXISTS calendar_events_fts_ai AFTER INSERT ON calendar_events BEGIN
          INSERT INTO calendar_events_fts(rowid, id, title, location, notes, kind)
          VALUES (new.rowid, new.id, new.title, COALESCE(new.location, ''), COALESCE(new.notes, ''), new.kind);
        END;

        CREATE TRIGGER IF NOT EXISTS calendar_events_fts_ad AFTER DELETE ON calendar_events BEGIN
          INSERT INTO calendar_events_fts(calendar_events_fts, rowid, id, title, location, notes, kind)
          VALUES ('delete', old.rowid, old.id, old.title, COALESCE(old.location, ''), COALESCE(old.notes, ''), old.kind);
        END;

        CREATE TRIGGER IF NOT EXISTS calendar_events_fts_au AFTER UPDATE ON calendar_events BEGIN
          INSERT INTO calendar_events_fts(calendar_events_fts, rowid, id, title, location, notes, kind)
          VALUES ('delete', old.rowid, old.id, old.title, COALESCE(old.location, ''), COALESCE(old.notes, ''), old.kind);
          INSERT INTO calendar_events_fts(rowid, id, title, location, notes, kind)
          VALUES (new.rowid, new.id, new.title, COALESCE(new.location, ''), COALESCE(new.notes, ''), new.kind);
        END;

        CREATE TABLE IF NOT EXISTS calendar_feed_tokens (
          token TEXT PRIMARY KEY,
          family_id TEXT NOT NULL,
          label TEXT NOT NULL,
          person_id TEXT,
          kinds TEXT,
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL,
          revoked INTEGER NOT NULL DEFAULT 0,
          revoked_at TEXT,
          token_enc TEXT
        );

        -- First-class Household TODOs (personal, shared & recurring tasks)
        CREATE TABLE IF NOT EXISTS todos (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          notes TEXT,
          status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'cancelled')),
          assignee_person_id TEXT,
          created_by_person_id TEXT,
          created_by TEXT,
          priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal', 'high')),
          due_date TEXT,
          rrule TEXT,
          recurrence_start_date TEXT,
          timezone TEXT NOT NULL DEFAULT 'Europe/London',
          calendar_event_id TEXT,
          last_completed_at TEXT,
          last_completed_by TEXT,
          source_msg_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (assignee_person_id) REFERENCES nodes(id) ON DELETE SET NULL,
          FOREIGN KEY (created_by_person_id) REFERENCES nodes(id) ON DELETE SET NULL,
          FOREIGN KEY (calendar_event_id) REFERENCES calendar_events(id) ON DELETE SET NULL
        );

        CREATE INDEX IF NOT EXISTS idx_todos_status_assignee_due
          ON todos(status, assignee_person_id, due_date);
        CREATE INDEX IF NOT EXISTS idx_todos_calendar_event
          ON todos(calendar_event_id);
        CREATE INDEX IF NOT EXISTS idx_todos_updated
          ON todos(updated_at);

        CREATE TABLE IF NOT EXISTS todo_links (
          todo_id TEXT NOT NULL,
          node_id TEXT NOT NULL,
          relation TEXT NOT NULL CHECK (
            relation IN ('ABOUT', 'REQUIRES', 'PROVES', 'LOCATED_AT', 'RELATED_TO')
          ),
          props TEXT NOT NULL DEFAULT '{}',
          PRIMARY KEY (todo_id, node_id, relation),
          FOREIGN KEY (todo_id) REFERENCES todos(id) ON DELETE CASCADE,
          FOREIGN KEY (node_id) REFERENCES nodes(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_todo_links_node ON todo_links(node_id);
        CREATE INDEX IF NOT EXISTS idx_todo_links_todo ON todo_links(todo_id);

        CREATE TABLE IF NOT EXISTS todo_completions (
          id TEXT PRIMARY KEY,
          todo_id TEXT NOT NULL,
          completed_for_date TEXT,
          completed_at TEXT NOT NULL,
          completed_by TEXT,
          skipped INTEGER NOT NULL DEFAULT 0,
          FOREIGN KEY (todo_id) REFERENCES todos(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_todo_completions_todo
          ON todo_completions(todo_id, completed_at DESC);

        CREATE VIRTUAL TABLE IF NOT EXISTS todos_fts USING fts5(
          id UNINDEXED,
          title,
          notes,
          content='todos',
          content_rowid='rowid'
        );

        CREATE TRIGGER IF NOT EXISTS todos_fts_ai AFTER INSERT ON todos BEGIN
          INSERT INTO todos_fts(rowid, id, title, notes)
          VALUES (new.rowid, new.id, new.title, COALESCE(new.notes, ''));
        END;

        CREATE TRIGGER IF NOT EXISTS todos_fts_ad AFTER DELETE ON todos BEGIN
          INSERT INTO todos_fts(todos_fts, rowid, id, title, notes)
          VALUES ('delete', old.rowid, old.id, old.title, COALESCE(old.notes, ''));
        END;

        CREATE TRIGGER IF NOT EXISTS todos_fts_au AFTER UPDATE ON todos BEGIN
          INSERT INTO todos_fts(todos_fts, rowid, id, title, notes)
          VALUES ('delete', old.rowid, old.id, old.title, COALESCE(old.notes, ''));
          INSERT INTO todos_fts(rowid, id, title, notes)
          VALUES (new.rowid, new.id, new.title, COALESCE(new.notes, ''));
        END;

        CREATE TABLE IF NOT EXISTS email_allowlist (
          pattern TEXT PRIMARY KEY,
          label TEXT,
          added_by TEXT NOT NULL,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS email_ingest_log (
          id TEXT PRIMARY KEY,
          message_id TEXT UNIQUE,
          sender TEXT NOT NULL,
          recipient TEXT NOT NULL,
          subject TEXT NOT NULL,
          attachment_count INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'queued',
          received_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_email_ingest_received ON email_ingest_log(received_at);

        CREATE TABLE IF NOT EXISTS mcp_tokens (
          token_hash TEXT PRIMARY KEY,
          token_prefix TEXT NOT NULL,
          family_id TEXT NOT NULL,
          label TEXT NOT NULL,
          scope TEXT NOT NULL,
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL,
          revoked INTEGER NOT NULL DEFAULT 0,
          revoked_at TEXT
        );

        CREATE TABLE IF NOT EXISTS graph_questions (
          id TEXT PRIMARY KEY,
          dedupe_key TEXT NOT NULL UNIQUE,
          question TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending',
          asked_to TEXT,
          asked_at TEXT,
          resolved_at TEXT,
          created_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_graph_questions_status
          ON graph_questions(status, asked_at);

        CREATE TABLE IF NOT EXISTS tidy_queue (
          id TEXT PRIMARY KEY,
          kind TEXT NOT NULL,
          dedupe_key TEXT NOT NULL UNIQUE,
          payload TEXT NOT NULL,
          priority INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending',
          answer TEXT,
          answered_by TEXT,
          sort_key TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          resurface_at TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_tidy_queue_status
          ON tidy_queue(status, priority);

        -- Person records merged into another; chat links and sign-ins follow these.
        CREATE TABLE IF NOT EXISTS person_merges (
          duplicate_id TEXT PRIMARY KEY,
          canonical_id TEXT NOT NULL,
          merged_at TEXT NOT NULL,
          routing_synced_at TEXT
        );

        CREATE TABLE IF NOT EXISTS active_turns (
          turn_key TEXT PRIMARY KEY,
          latest_message_id TEXT NOT NULL,
          updated_at_ms INTEGER NOT NULL
        );

        -- First-class Household Shopping List & Household Grocery Memory
        CREATE TABLE IF NOT EXISTS shopping_items (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          normalized_name TEXT NOT NULL,
          quantity TEXT,
          category TEXT NOT NULL DEFAULT 'other',
          notes TEXT,
          status TEXT NOT NULL DEFAULT 'open',
          added_by TEXT,
          bought_at TEXT,
          bought_by TEXT,
          source_msg_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_shopping_normalized_name
          ON shopping_items(normalized_name);
        CREATE INDEX IF NOT EXISTS idx_shopping_status
          ON shopping_items(status, category, created_at);

        CREATE TABLE IF NOT EXISTS shopping_history (
          normalized_name TEXT PRIMARY KEY,
          display_name TEXT NOT NULL,
          category TEXT NOT NULL DEFAULT 'other',
          default_quantity TEXT,
          buy_count INTEGER NOT NULL DEFAULT 1,
          last_bought_at TEXT NOT NULL
        );

        -- First-class Timed & Recurring Household Reminders
        CREATE TABLE IF NOT EXISTS reminders (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          notes TEXT,
          status TEXT NOT NULL DEFAULT 'scheduled',
          recipient_person_id TEXT,
          created_by_person_id TEXT,
          created_by TEXT NOT NULL,
          fire_at TEXT NOT NULL,
          fire_at_ms INTEGER NOT NULL,
          local_time TEXT NOT NULL,
          timezone TEXT NOT NULL DEFAULT 'Europe/London',
          rrule TEXT,
          recurrence_start_date TEXT,
          snoozed_until TEXT,
          snooze_count INTEGER NOT NULL DEFAULT 0,
          last_fired_at TEXT,
          source_msg_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_reminders_status_fire
          ON reminders(status, fire_at_ms);
        CREATE INDEX IF NOT EXISTS idx_reminders_recipient
          ON reminders(recipient_person_id, status);

        CREATE TABLE IF NOT EXISTS push_subscriptions (
          endpoint TEXT PRIMARY KEY,
          recipient_id TEXT NOT NULL,
          p256dh TEXT NOT NULL,
          auth TEXT NOT NULL,
          user_agent TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          last_success_at TEXT,
          last_error TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_push_subs_recipient
          ON push_subscriptions(recipient_id);
      `);

      // calendar_feed_tokens.token holds `h:<sha256>`; the token itself is kept encrypted.
      const feedCols = this.ctx.storage.sql
        .exec<{ name: string }>("PRAGMA table_info(calendar_feed_tokens)")
        .toArray()
        .map((c) => c.name);
      if (!feedCols.includes("token_enc")) {
        // Links from before tokens were hashed are not carried over: they stop working.
        this.ctx.storage.sql.exec("DELETE FROM calendar_feed_tokens");
        this.ctx.storage.sql.exec("ALTER TABLE calendar_feed_tokens ADD COLUMN token_enc TEXT");
      }

      // Safe idempotent migration for mutation_log.calendar_snapshot, todo_snapshot, shopping_snapshot, reminder_snapshot & changed_edges on pre-existing DOs
      const mutCols = this.ctx.storage.sql
        .exec<{ name: string }>("PRAGMA table_info(mutation_log)")
        .toArray()
        .map((c) => c.name);
      if (!mutCols.includes("calendar_snapshot")) {
        this.ctx.storage.sql.exec(
          "ALTER TABLE mutation_log ADD COLUMN calendar_snapshot TEXT NOT NULL DEFAULT '{}'"
        );
      }
      if (!mutCols.includes("todo_snapshot")) {
        this.ctx.storage.sql.exec(
          "ALTER TABLE mutation_log ADD COLUMN todo_snapshot TEXT NOT NULL DEFAULT '{}'"
        );
      }
      if (!mutCols.includes("changed_edges")) {
        this.ctx.storage.sql.exec(
          "ALTER TABLE mutation_log ADD COLUMN changed_edges TEXT NOT NULL DEFAULT '[]'"
        );
      }
      if (!mutCols.includes("shopping_snapshot")) {
        this.ctx.storage.sql.exec(
          "ALTER TABLE mutation_log ADD COLUMN shopping_snapshot TEXT NOT NULL DEFAULT '{}'"
        );
      }
      if (!mutCols.includes("reminder_snapshot")) {
        this.ctx.storage.sql.exec(
          "ALTER TABLE mutation_log ADD COLUMN reminder_snapshot TEXT NOT NULL DEFAULT '{}'"
        );
      }

      // One-time backfill for rows created prior to FTS5 indexes (households created before FTS5 existed).
      const nodeCount = this.ctx.storage.sql
        .exec<{ c: number }>("SELECT COUNT(*) AS c FROM nodes")
        .one().c;
      const nodeFtsCount = this.ctx.storage.sql
        .exec<{ c: number }>("SELECT COUNT(*) AS c FROM nodes_fts")
        .one().c;
      if (nodeCount > 0 && nodeFtsCount === 0) {
        this.ctx.storage.sql.exec(`
          INSERT INTO nodes_fts(node_id, type, label, props_text)
          SELECT id, type, label, props FROM nodes
        `);
      }

      const msgCount = this.ctx.storage.sql
        .exec<{ c: number }>("SELECT COUNT(*) AS c FROM conversation_messages")
        .one().c;
      const msgFtsCount = this.ctx.storage.sql
        .exec<{ c: number }>("SELECT COUNT(*) AS c FROM messages_fts")
        .one().c;
      if (msgCount > 0 && msgFtsCount === 0) {
        this.ctx.storage.sql.exec(`
          INSERT INTO messages_fts(message_id, sender_name, text)
          SELECT id, sender_name, text FROM conversation_messages
        `);
      }

      await this.ensureLegacyShoppingMigrated();
      backupJobs.ensureBackupSchema(this.ctx.storage.sql);
  }

  // ---- Backup job RPCs: thin wrappers over src/backup/jobStore.ts ----

  backupCreateJob(input: Parameters<typeof backupJobs.createJob>[1], nowMs: number): BackupJob {
    return backupJobs.createJob(this.ctx.storage.sql, input, nowMs);
  }
  /** Like backupCreateJob, but reports a busy household as a value instead of throwing across RPC. */
  async backupStartJob(
    input: Parameters<typeof backupJobs.createJob>[1],
    nowMs: number,
  ): Promise<{ ok: true; job: BackupJob } | { ok: false; busy: true }> {
    try {
      const job = backupJobs.createJob(this.ctx.storage.sql, input, nowMs);
      // Nothing wakes a job whose queue message is lost except this alarm.
      this.ctx.storage.kv.put(NEXT_BACKUP_SWEEP_MS_KEY, this.nextBackupSweepMs(nowMs));
      await this.syncNextAlarm();
      return { ok: true, job };
    } catch (err) {
      if (err instanceof backupJobs.JobBusyError) return { ok: false, busy: true };
      throw err;
    }
  }
  private nextBackupSweepMs(nowMs: number): number {
    const sql = this.ctx.storage.sql;
    return backupSweep.nextSweepMs(backupJobs.listActiveJobs(sql), nowMs, backupJobs.hasRollbackRetryDue(sql));
  }

  /** Alarm work for backups: re-send stalled steps, then clean up leftovers. Each piece is isolated. */
  private async runBackupSweep(nowMs: number): Promise<void> {
    const storage = this.ctx.storage;
    const env = this.env as unknown as backupSweep.SweepEnv;
    const piece = async (name: string, fn: () => unknown) => {
      try {
        await fn();
      } catch (err) {
        backupSweep.logSweepError(name, err);
      }
    };
    await piece("watchdog", () =>
      backupSweep.runWatchdog(storage, env, nowMs, async (job, reason) => {
        // An import is rolled back first; its notice and audit row follow only once that has run.
        if (job.kind === "import") return void (await piece(`rollback ${job.id}`, () => this.backupSettleFailedImport(job.id)));
        const text = `Your backup didn't finish: ${reason.replace(/[.\s]+$/, "")}.`;
        await piece("audit", () => this.recordAudit(job.createdBy, "backup.export.failed", job.id, reason));
        await piece("notice", () => this.backupNotify(job.notifyRecipient, text, job.createdBy));
      }),
    );
    // Failed imports that emptied the household (the watchdog's included) are put back as they were.
    for (const id of backupJobs.listImportsAwaitingRollback(storage.sql)) {
      await piece(`rollback ${id}`, () => this.backupSettleFailedImport(id));
    }
    await piece("snapshots", () => backupSweep.sweepSnapshots(storage));
    await piece("expired backups", () => backupSweep.sweepExpiredBackups(storage, env, nowMs));
    await piece("abandoned uploads", () => backupSweep.sweepAbandonedUploads(storage, env, nowMs));
    await piece("bookkeeping", () => backupJobs.deleteFinishedBookkeeping(storage.sql));
    await piece("reschedule", () => storage.kv.put(NEXT_BACKUP_SWEEP_MS_KEY, this.nextBackupSweepMs(Date.now())));
  }

  private isRestoreWriting(): boolean {
    try {
      return backupJobs.isImportWriting(this.ctx.storage.sql);
    } catch (err) {
      backupSweep.logSweepError("restore check", err);
      return false;
    }
  }

  backupHasActiveJob(): boolean {
    return backupJobs.hasActiveJob(this.ctx.storage.sql);
  }
  backupHasRollbackPending(): boolean {
    return backupJobs.hasRollbackPending(this.ctx.storage.sql);
  }
  backupIsEmptyForRestore(): { empty: boolean; reason?: string } {
    return backupJobs.isHouseholdEmptyForRestore(this.ctx.storage.sql);
  }
  backupRecordUploadPart(id: string, part: backupJobs.UploadPart): boolean {
    return backupJobs.recordUploadPart(this.ctx.storage.sql, id, part);
  }
  backupMarkUploadComplete(id: string, size: number): boolean {
    return backupJobs.markUploadComplete(this.ctx.storage.sql, id, size);
  }
  /** Starts a finished restore upload running, and moves the alarm to the watchdog cadence. */
  async backupBeginImport(id: string, wrappedFileKey: string, kbkHeader: string, nowMs: number): Promise<boolean> {
    if (!backupJobs.beginImport(this.ctx.storage.sql, id, wrappedFileKey, kbkHeader, nowMs)) return false;
    this.ctx.storage.kv.put(NEXT_BACKUP_SWEEP_MS_KEY, this.nextBackupSweepMs(nowMs));
    await this.syncNextAlarm();
    return true;
  }
  backupGetJob(id: string): BackupJob | null {
    return backupJobs.getJob(this.ctx.storage.sql, id);
  }
  backupListRecentJobs(limit: number): BackupJob[] {
    return backupJobs.listRecentJobs(this.ctx.storage.sql, limit);
  }
  backupFinishStep(id: string, step: number, out: Parameters<typeof backupJobs.finishStep>[3], nowMs: number): boolean {
    return backupJobs.finishStep(this.ctx.storage, id, step, out, nowMs);
  }
  backupRecordFailedAttempt(id: string): number {
    return backupJobs.recordFailedAttempt(this.ctx.storage.sql, id);
  }
  backupCancelUpload(id: string): boolean {
    return backupJobs.cancelUpload(this.ctx.storage.sql, id);
  }
  backupMarkFailed(id: string, reason: string): boolean {
    return backupJobs.markFailed(this.ctx.storage.sql, id, reason);
  }
  backupMarkReady(id: string, expiresAt: number): boolean {
    return backupJobs.markReady(this.ctx.storage.sql, id, expiresAt);
  }
  backupMarkExpired(id: string): boolean {
    return backupJobs.markExpired(this.ctx.storage.sql, id);
  }
  backupTakeSnapshot(jobId: string): number {
    return backupJobs.takeSnapshot(this.ctx.storage.sql, this.ctx.storage, jobId);
  }
  backupReadSnapshotPage(
    jobId: string,
    table: string,
    afterRowid: number,
    limit: number,
  ): { columns: string[]; rows: { rowid: number; cells: JsonCell[] }[] } {
    return backupJobs.readSnapshotPage(this.ctx.storage.sql, jobId, table, afterRowid, limit);
  }
  backupDropSnapshot(jobId: string): void {
    backupJobs.dropSnapshot(this.ctx.storage, jobId);
  }
  backupListEntries(jobId: string): ZipEntryRow[] {
    return backupJobs.listEntries(this.ctx.storage.sql, jobId);
  }
  backupAddObject(jobId: string, kind: backupJobs.JobObjectKind, ref: string, detail?: string): void {
    backupJobs.addObject(this.ctx.storage.sql, jobId, kind, ref, detail);
  }
  backupRecordDocOutcome(jobId: string, docRowid: number, outcome: backupJobs.DocOutcome): backupJobs.DocOutcome {
    return backupJobs.recordDocOutcome(this.ctx.storage.sql, jobId, docRowid, outcome);
  }
  backupListObjects(jobId: string): backupJobs.JobObject[] {
    return backupJobs.listObjects(this.ctx.storage.sql, jobId);
  }

  // ---- Restore writes (each checks the job is still on the step that asks) ----

  backupPrepareImport(jobId: string, step: number): { ok: true } | { ok: false; reason: string } | backupJobs.Stale {
    return backupJobs.prepareImport(this.ctx.storage, jobId, step);
  }
  backupInsertRows(
    jobId: string,
    step: number,
    batches: backupJobs.RowBatch[],
    cursor: Record<string, any>,
  ): backupJobs.InsertRowsOutcome {
    return backupJobs.insertRows(this.ctx.storage, jobId, step, batches, cursor);
  }
  backupRecordImportWrite(
    jobId: string,
    step: number,
    kind: "r2" | "portal_created" | "portal_relinked",
    ref: string,
    detail: string | null,
  ): { ok: true; detail: string | null } | { ok: false; conflict: true } | backupJobs.Stale {
    return backupJobs.recordImportWrite(this.ctx.storage.sql, jobId, step, kind, ref, detail);
  }
  /** Which of these ids are Person nodes in the household. */
  backupExistingPersonIds(ids: string[]): string[] {
    const found: string[] = [];
    // In chunks: a statement takes at most 100 bound parameters.
    for (let i = 0; i < ids.length; i += 50) {
      const chunk = ids.slice(i, i + 50);
      for (const r of this.ctx.storage.sql
        .exec<{ id: string }>(`SELECT id FROM nodes WHERE type = 'Person' AND id IN (${chunk.map(() => "?").join(", ")})`, ...chunk)
        .toArray()) {
        found.push(r.id);
      }
    }
    return found;
  }
  backupMarkDocumentShredded(jobId: string, step: number, docId: string, actor: string): "ok" | "missing" | "stale" {
    return backupJobs.markDocumentShredded(this.ctx.storage.sql, jobId, step, docId, actor, new Date().toISOString());
  }
  backupRepointDocument(jobId: string, step: number, docId: string, r2Key: string, dekVersion: number): "ok" | "missing" | "stale" {
    return backupJobs.repointDocument(this.ctx.storage.sql, jobId, step, docId, r2Key, dekVersion);
  }
  backupWriteSettings(
    jobId: string,
    step: number,
    settings: Record<string, unknown>,
    actor: string,
  ): { ok: true; written: string[] } | backupJobs.Stale {
    return backupJobs.writeImportSettings(this.ctx.storage, jobId, step, settings, actor, new Date().toISOString());
  }
  /** After a restore's rows and settings are in: recompute the briefing and tidy timers and the alarm. */
  async backupFinishImport(): Promise<void> {
    await this.scheduleNextBriefing();
    await this.scheduleNextTidyQueue();
    await this.syncNextAlarm();
  }

  /**
   * Undoes a failed import, whatever it got to: deletes the document objects it wrote, removes the
   * sign-ins it created and puts back the Person links it changed, deletes the uploaded file, then
   * (one transaction) restores every included table and setting from the job's snapshot and marks
   * the rollback done, and drops the snapshot. Each part is safe to repeat; once marked done, a
   * second call does nothing. Only a failed import is rolled back. Returns `done` when it ran to the
   * end, `nothing` when there was nothing (more) to undo, and `error` when it failed: the failure is
   * logged and counted here (not thrown across RPC), and the sweep tries again.
   */
  async backupRollbackImport(jobId: string): Promise<backupJobs.RollbackResult> {
    try {
      return await this.rollbackImport(jobId);
    } catch (err) {
      backupSweep.logSweepError(`rollback ${jobId}`, err);
      try {
        backupJobs.recordRollbackFailure(this.ctx.storage.sql, jobId);
      } catch (countErr) {
        backupSweep.logSweepError(`rollback count ${jobId}`, countErr);
      }
      return "error";
    }
  }
  private async rollbackImport(jobId: string): Promise<backupJobs.RollbackResult> {
    const storage = this.ctx.storage;
    const job = backupJobs.getJob(storage.sql, jobId);
    if (!job || job.kind !== "import" || job.status !== "failed") return "nothing";
    if (backupJobs.isRolledBack(storage.sql, jobId)) return "nothing";
    for (const o of backupJobs.listObjects(storage.sql, jobId)) {
      if (o.kind === "r2") {
        if (o.ref.startsWith(`${job.familyId}/`)) await this.env.MEDIA_BUCKET.delete(o.ref);
      } else if (o.kind === "portal_created" || o.kind === "portal_relinked") {
        // Only a sign-in still in this household is touched.
        const current = await getPortalUser(this.env, o.ref);
        if (!current || current.familyId !== job.familyId) continue;
        if (o.kind === "portal_created") {
          await deletePortalUser(this.env, o.ref);
        } else {
          await putPortalUser(this.env, {
            email: current.email,
            familyId: current.familyId,
            role: current.role,
            status: current.status,
            personId: backupJobs.oldPersonId(o.detail),
          });
        }
      }
    }
    await this.env.MEDIA_BUCKET.delete(job.r2Key);
    backupJobs.rollbackImportData(storage, jobId);
    backupJobs.dropSnapshot(storage, jobId);
    return "done";
  }

  /**
   * Rolls a failed import back, then tells the restoring admin, once, that it didn't finish: the
   * notice and audit row are written only once the household is put back, so the rollback can't
   * erase them. A rollback that keeps failing is retried; after MAX_ROLLBACK_FAILURES the admin is
   * told (once) that it couldn't be undone automatically, and the retries drop to the daily sweep.
   * Used by the job hook, the watchdog and the sweep alike.
   */
  async backupSettleFailedImport(jobId: string): Promise<backupJobs.RollbackResult> {
    const result = await this.backupRollbackImport(jobId);
    const sql = this.ctx.storage.sql;
    const job = backupJobs.getJob(sql, jobId);
    if (!job || job.kind !== "import" || job.status !== "failed") return result;
    const log = (name: string) => (err: unknown) => backupSweep.logSweepError(`${name} ${jobId}`, err);
    if (result === "error") {
      if (backupJobs.rollbackFailures(sql, jobId) >= backupJobs.MAX_ROLLBACK_FAILURES && backupJobs.claimNotice(sql, jobId, "stuck")) {
        await this.backupNotify(job.notifyRecipient, ROLLBACK_STUCK_NOTICE, job.createdBy).catch(log("stuck notice"));
        await this.recordAudit(job.createdBy, "backup.import.rollback_stuck", job.id, job.error ?? "").catch(log("stuck audit"));
      }
      return result;
    }
    if (backupJobs.isRolledBack(sql, jobId) && backupJobs.claimNotice(sql, jobId, "failed")) {
      const reason = job.error ?? "Stopped";
      await this.backupNotify(job.notifyRecipient, `Your restore didn't finish: ${reason.replace(/[.\s]+$/, "")}.`, job.createdBy).catch(
        log("notice"),
      );
      await this.recordAudit(job.createdBy, "backup.import.failed", job.id, reason).catch(log("audit"));
    }
    return result;
  }

  /**
   * Tells one household member something about their backup, as a chat message in the app plus
   * a push. `recipient` is the member's Person id, or `portal:<email>` when none is linked;
   * `fallbackEmail` is used when the Person has no app recipient.
   */
  async backupNotify(recipient: string, text: string, fallbackEmail?: string): Promise<void> {
    let recipientId: string | null = null;
    if (recipient.startsWith("portal:")) {
      recipientId = `mobile:${recipient.slice("portal:".length)}`;
    } else {
      const config = await this.getHouseholdConfig();
      const target = normalizeCanonicalNodeId(recipient, "Person");
      recipientId =
        config.recipients.find(
          (r) =>
            r.channel === "app" &&
            r.personId?.trim() &&
            normalizeCanonicalNodeId(r.personId.trim(), "Person") === target
        )?.recipientId ?? null;
    }
    // No app recipient is set up for this person: use the member's own sign-in thread.
    if (!recipientId && fallbackEmail) recipientId = `mobile:${fallbackEmail}`;
    if (!recipientId) {
      console.error(JSON.stringify({ message: "backup notice has no recipient", recipient }));
      return;
    }

    const nowIso = new Date().toISOString();
    const appName = resolveAppName(this.env);
    const { episode } = await this.resolveEpisode({
      channel: "app",
      senderId: recipientId,
      timestampIso: nowIso,
    });
    await this.recordMessage({
      id: `backup:${crypto.randomUUID()}`,
      channel: "app",
      senderId: "kinbrain",
      senderName: appName,
      role: "assistant",
      text,
      createdAt: nowIso,
      episodeId: episode.id,
    });
    await this.sendPushToRecipient(recipientId, {
      title: appName,
      body: text,
      url: "/app/",
      tag: "backup",
    });
  }

  /**
   * Returns existing household `Person` nodes and upcoming `Event` nodes
   * for pre-intercept prompt injection so the LLM reuses canonical IDs.
   */
  async getPreInterceptContext(nowIso?: string): Promise<PreInterceptContext> {
    const peopleRows = this.ctx.storage.sql
      .exec<NodeRow>(
        "SELECT id, type, label, props, source_msg_id, updated_at FROM nodes WHERE type = 'Person' ORDER BY label ASC"
      )
      .toArray();

    const eventRows = this.ctx.storage.sql
      .exec<NodeRow>(
        "SELECT id, type, label, props, source_msg_id, updated_at FROM nodes WHERE type = 'Event' ORDER BY updated_at DESC LIMIT 50"
      )
      .toArray();

    const referenceDate = (nowIso ?? new Date().toISOString()).slice(0, 10);
    const upcomingEvents = eventRows
      .map(parseNodeRow)
      .filter((event) => {
        const rawDate =
          getStringProp(event.props, "start_time") ??
          getStringProp(event.props, "date") ??
          getStringProp(event.props, "when");
        if (!rawDate) {
          return true;
        }
        const datePrefix = rawDate.slice(0, 10);
        if (/^\d{4}-\d{2}-\d{2}$/.test(datePrefix)) {
          return datePrefix >= referenceDate;
        }
        return true;
      });

    const recentItems = this.ctx.storage.sql
      .exec<ShoppingItemRow>(
        "SELECT id, name, normalized_name, quantity, category, notes, status, added_by, bought_at, bought_by, source_msg_id, created_at, updated_at FROM shopping_items WHERE status = 'open' ORDER BY updated_at DESC LIMIT 30"
      )
      .toArray()
      .map((row): GraphNode => ({
        id: row.id,
        type: "Item",
        label: row.name,
        props: {
          category: row.category,
          ...(row.quantity ? { quantity: row.quantity } : {}),
          ...(row.notes ? { notes: row.notes } : {}),
        },
        source_msg_id: row.source_msg_id,
        updated_at: row.updated_at,
      }));

    const recentTasks = this.ctx.storage.sql
      .exec<NodeRow>(
        "SELECT id, type, label, props, source_msg_id, updated_at FROM nodes WHERE type = 'Task' ORDER BY updated_at DESC LIMIT 20"
      )
      .toArray()
      .map(parseNodeRow);

    const recentDocuments = this.ctx.storage.sql
      .exec<NodeRow>(
        "SELECT id, type, label, props, source_msg_id, updated_at FROM nodes WHERE type = 'Document' ORDER BY updated_at DESC LIMIT 15"
      )
      .toArray()
      .map(parseNodeRow);

    const organizations = this.ctx.storage.sql
      .exec<NodeRow>(
        "SELECT id, type, label, props, source_msg_id, updated_at FROM nodes WHERE type = 'Organization' ORDER BY updated_at DESC LIMIT 20"
      )
      .toArray()
      .map(parseNodeRow);

    const assets = this.ctx.storage.sql
      .exec<NodeRow>(
        "SELECT id, type, label, props, source_msg_id, updated_at FROM nodes WHERE type = 'Asset' ORDER BY updated_at DESC LIMIT 20"
      )
      .toArray()
      .map(parseNodeRow);

    const recentEdges = this.ctx.storage.sql
      .exec<EdgeRow>(
        "SELECT source_id, target_id, relation, props FROM edges LIMIT 60"
      )
      .toArray()
      .map(parseEdgeRow);

    const recentMessages = this.ctx.storage.sql
      .exec<ConversationMessageRow>(
        "SELECT id, channel, sender_id, sender_name, role, text, created_at, summarized, episode_id, reply_to_msg_id FROM conversation_messages ORDER BY created_at DESC LIMIT 12"
      )
      .toArray()
      .reverse()
      .map(parseConversationMessageRow);

    const memorySummaries = this.ctx.storage.sql
      .exec<MemorySummaryRow>(
        "SELECT id, summary, message_count, from_ts, to_ts, created_at FROM memory_summaries ORDER BY created_at DESC LIMIT 5"
      )
      .toArray()
      .reverse()
      .map(parseMemorySummaryRow);

    return {
      people: peopleRows.map(parseNodeRow),
      upcomingEvents,
      recentItems,
      recentTasks,
      recentDocuments,
      organizations,
      assets,
      recentEdges,
      recentMessages,
      memorySummaries,
    };
  }

  /**
   * Resolves which conversation episode an incoming message belongs to.
   * Starts a new episode when `forceNew` is set or the current open episode has
   * been idle longer than `idleGapMs` (default 45 minutes), returning the stale
   * episode ID so the caller can consolidate and close it cleanly.
   */
  async resolveEpisode(
    input: ResolveEpisodeInput
  ): Promise<ResolveEpisodeResult> {
    const idleGapMs = input.idleGapMs ?? DEFAULT_EPISODE_IDLE_GAP_MS;
    const threadKey = input.threadId
      ? `${input.senderId}:thread:${input.threadId}`
      : input.senderId;
    const nowMs = Date.parse(input.timestampIso) || Date.now();

    let repliedMessage: ConversationMessage | null = null;
    if (input.replyToMessageId) {
      const refRow = this.ctx.storage.sql
        .exec<ConversationMessageRow>(
          "SELECT id, channel, sender_id, sender_name, role, text, created_at, summarized, episode_id, reply_to_msg_id FROM conversation_messages WHERE id = ?",
          input.replyToMessageId
        )
        .toArray()[0];
      if (refRow) {
        repliedMessage = parseConversationMessageRow(refRow);
        // If replying to a message inside a still-open, non-idle episode, stay in that episode.
        if (repliedMessage.episode_id && !input.forceNew) {
          const epRow = this.ctx.storage.sql
            .exec<EpisodeRow>(
              "SELECT id, channel, thread_key, status, title, summary, topics, message_count, started_at, last_activity_at, closed_at FROM episodes WHERE id = ? AND status = 'open'",
              repliedMessage.episode_id
            )
            .toArray()[0];
          if (epRow) {
            const epLastMs = Date.parse(epRow.last_activity_at) || 0;
            if (nowMs - epLastMs <= idleGapMs) {
              return {
                episode: parseEpisodeRow(epRow),
                staleEpisodeId: null,
                repliedMessage,
              };
            }
          }
        }
      }
    }

    const openRow = this.ctx.storage.sql
      .exec<EpisodeRow>(
        "SELECT id, channel, thread_key, status, title, summary, topics, message_count, started_at, last_activity_at, closed_at FROM episodes WHERE channel = ? AND thread_key = ? AND status = 'open' ORDER BY last_activity_at DESC LIMIT 1",
        input.channel,
        threadKey
      )
      .toArray()[0];

    let staleEpisodeId: string | null = null;
    if (openRow) {
      const lastActivityMs = Date.parse(openRow.last_activity_at) || 0;
      const isIdle = nowMs - lastActivityMs > idleGapMs;
      if (!input.forceNew && !isIdle) {
        return {
          episode: parseEpisodeRow(openRow),
          staleEpisodeId: null,
          repliedMessage,
        };
      }
      staleEpisodeId = openRow.id;
    }

    const newEpisodeId = `ep:${crypto.randomUUID()}`;
    this.ctx.storage.sql.exec(
      `INSERT INTO episodes (id, channel, thread_key, status, title, summary, topics, message_count, started_at, last_activity_at, closed_at)
       VALUES (?, ?, ?, 'open', NULL, NULL, '[]', 0, ?, ?, NULL)`,
      newEpisodeId,
      input.channel,
      threadKey,
      input.timestampIso,
      input.timestampIso
    );

    const created = this.ctx.storage.sql
      .exec<EpisodeRow>(
        "SELECT id, channel, thread_key, status, title, summary, topics, message_count, started_at, last_activity_at, closed_at FROM episodes WHERE id = ?",
        newEpisodeId
      )
      .one();

    return {
      episode: parseEpisodeRow(created),
      staleEpisodeId,
      repliedMessage,
    };
  }

  /**
   * Returns messages belonging to a specific episode in chronological order.
   */
  async getEpisodeMessages(
    episodeId: string,
    limit = 60
  ): Promise<ConversationMessage[]> {
    return this.ctx.storage.sql
      .exec<ConversationMessageRow>(
        "SELECT id, channel, sender_id, sender_name, role, text, created_at, summarized, episode_id, reply_to_msg_id FROM conversation_messages WHERE episode_id = ? ORDER BY created_at ASC LIMIT ?",
        episodeId,
        limit
      )
      .toArray()
      .map(parseConversationMessageRow);
  }

  /**
   * Marks an episode as closed, records its title/summary/topics, marks its
   * messages as summarized, and mirrors the summary into `memory_summaries`.
   */
  async closeEpisode(
    episodeId: string,
    input: CloseEpisodeInput
  ): Promise<Episode | null> {
    const existing = this.ctx.storage.sql
      .exec<EpisodeRow>(
        "SELECT id, channel, thread_key, status, title, summary, topics, message_count, started_at, last_activity_at, closed_at FROM episodes WHERE id = ?",
        episodeId
      )
      .toArray()[0];

    if (!existing) {
      return null;
    }

    const nowIso = new Date().toISOString();
    const topicsJson = JSON.stringify(input.topics ?? []);
    const title = input.title?.trim() || "Family Chat";
    const summary = input.summary.trim();

    this.ctx.storage.transactionSync(() => {
      const msgRows = this.ctx.storage.sql
        .exec<{ id: string; created_at: string }>(
          "SELECT id, created_at FROM conversation_messages WHERE episode_id = ? ORDER BY created_at ASC",
          episodeId
        )
        .toArray();

      this.ctx.storage.sql.exec(
        `UPDATE episodes
         SET status = 'closed',
             title = ?,
             summary = ?,
             topics = ?,
             message_count = ?,
             closed_at = ?
         WHERE id = ?`,
        title,
        summary,
        topicsJson,
        msgRows.length || existing.message_count,
        nowIso,
        episodeId
      );

      this.ctx.storage.sql.exec(
        "UPDATE conversation_messages SET summarized = 1 WHERE episode_id = ?",
        episodeId
      );

      if (summary) {
        const fromTs = msgRows[0]?.created_at ?? existing.started_at;
        const toTs =
          msgRows[msgRows.length - 1]?.created_at ?? existing.last_activity_at;
        this.ctx.storage.sql.exec(
          `INSERT INTO memory_summaries (id, summary, message_count, from_ts, to_ts, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          `mem:${episodeId}`,
          `${title}: ${summary}`,
          msgRows.length || existing.message_count,
          fromTs,
          toTs,
          nowIso
        );
      }
    });

    const updated = this.ctx.storage.sql
      .exec<EpisodeRow>(
        "SELECT id, channel, thread_key, status, title, summary, topics, message_count, started_at, last_activity_at, closed_at FROM episodes WHERE id = ?",
        episodeId
      )
      .one();

    return parseEpisodeRow(updated);
  }

  /**
   * Returns open episodes whose `last_activity_at` is older than `idleGapMs`.
   */
  async getOpenIdleEpisodes(
    nowIso = new Date().toISOString(),
    idleGapMs = DEFAULT_EPISODE_IDLE_GAP_MS
  ): Promise<Episode[]> {
    const cutoffIso = new Date(
      (Date.parse(nowIso) || Date.now()) - idleGapMs
    ).toISOString();
    return this.ctx.storage.sql
      .exec<EpisodeRow>(
        "SELECT id, channel, thread_key, status, title, summary, topics, message_count, started_at, last_activity_at, closed_at FROM episodes WHERE status = 'open' AND last_activity_at <= ? ORDER BY last_activity_at ASC LIMIT 10",
        cutoffIso
      )
      .toArray()
      .map(parseEpisodeRow);
  }

  /**
   * Lean working-memory payload for the agentic Graph Shell prompt:
   * only the household Person roster, the active episode's messages, the most
   * recent closed episode summary, and any directly replied-to message.
   */
  async getWorkingMemoryContext(
    episodeId: string,
    replyToMessageId?: string,
    memberSenderId?: string
  ): Promise<WorkingMemoryContext> {
    const people = this.ctx.storage.sql
      .exec<NodeRow>(
        "SELECT id, type, label, props, source_msg_id, updated_at FROM nodes WHERE type = 'Person' ORDER BY label ASC LIMIT 50"
      )
      .toArray()
      .map(parseNodeRow);

    const epRow = this.ctx.storage.sql
      .exec<EpisodeRow>(
        "SELECT id, channel, thread_key, status, title, summary, topics, message_count, started_at, last_activity_at, closed_at FROM episodes WHERE id = ?",
        episodeId
      )
      .one();

    const activeEpisodeMessages = this.ctx.storage.sql
      .exec<ConversationMessageRow>(
        "SELECT id, channel, sender_id, sender_name, role, text, created_at, summarized, episode_id, reply_to_msg_id FROM conversation_messages WHERE episode_id = ? ORDER BY created_at DESC LIMIT 20",
        episodeId
      )
      .toArray()
      .reverse()
      .map(parseConversationMessageRow);

    const lastClosedRow = this.ctx.storage.sql
      .exec<EpisodeRow>(
        "SELECT id, channel, thread_key, status, title, summary, topics, message_count, started_at, last_activity_at, closed_at FROM episodes WHERE status = 'closed' AND id != ? AND channel = ? AND thread_key = ? ORDER BY closed_at DESC LIMIT 1",
        episodeId,
        epRow.channel,
        epRow.thread_key
      )
      .toArray()[0];

    let repliedMessage: ConversationMessage | null = null;
    if (replyToMessageId) {
      const refRow = this.ctx.storage.sql
        .exec<ConversationMessageRow>(
          "SELECT id, channel, sender_id, sender_name, role, text, created_at, summarized, episode_id, reply_to_msg_id FROM conversation_messages WHERE id = ?",
          replyToMessageId
        )
        .toArray()[0];
      if (refRow) {
        repliedMessage = parseConversationMessageRow(refRow);
      }
    }

    const householdProfile = await this.getProfile("household");
    const memberProfile = memberSenderId
      ? await this.getProfile(`member:${memberSenderId}`)
      : null;
    const config = await this.getHouseholdConfig();
    const playbookRows = this.ctx.storage.sql
      .exec<PlaybookRow>(
        "SELECT id, slug, title, triggers, content, version, use_count, updated_at, updated_by FROM playbooks ORDER BY use_count DESC, updated_at DESC LIMIT 15"
      )
      .toArray();
    const openQuestionCutoff = new Date(Date.now() - QUESTION_WINDOW_MS).toISOString();
    const openQuestionRows = this.ctx.storage.sql
      .exec<{ id: string; question: string; asked_at: string | null }>(
        "SELECT id, question, asked_at FROM graph_questions WHERE status = 'asked' AND (asked_at IS NULL OR asked_at >= ?) ORDER BY asked_at DESC LIMIT 3",
        openQuestionCutoff
      )
      .toArray();

    return {
      people,
      activeEpisode: parseEpisodeRow(epRow),
      activeEpisodeMessages,
      lastClosedEpisode: lastClosedRow ? parseEpisodeRow(lastClosedRow) : null,
      repliedMessage,
      householdProfile,
      memberProfile,
      approvalMode: config.approvalMode ?? "smart",
      playbookTitles: playbookRows.map((p) => ({
        slug: p.slug,
        title: p.title,
        triggers: safeJsonParse<string[]>(p.triggers, []),
      })),
      ...(openQuestionRows.length > 0 ? { openQuestions: openQuestionRows } : {}),
    };
  }

  // ---- Living Memory Profiles (Hermes MEMORY.md / USER.md equivalent) ----

  async getProfile(key: string): Promise<LivingProfile | null> {
    const row = this.ctx.storage.sql
      .exec<ProfileRow>(
        "SELECT key, content, version, updated_at, updated_by FROM profiles WHERE key = ?",
        key
      )
      .toArray()[0];
    return row ? parseProfileRow(row) : null;
  }

  async listProfiles(): Promise<LivingProfile[]> {
    return this.ctx.storage.sql
      .exec<ProfileRow>(
        "SELECT key, content, version, updated_at, updated_by FROM profiles ORDER BY key ASC"
      )
      .toArray()
      .map(parseProfileRow);
  }

  async upsertProfile(
    key: string,
    rawContent: string,
    updatedBy: string
  ): Promise<{ ok: true; profile: LivingProfile } | { ok: false; error: string }> {
    const trimmedKey = key.trim();
    const maxLen = trimmedKey === "household" ? 1800 : 800;
    const content = rawContent.trim().slice(0, maxLen);
    if (!trimmedKey || !content) {
      return { ok: false, error: "Profile key and content must be non-empty." };
    }

    const scan = scanForPromptInjection(content);
    if (!scan.safe) {
      await this.recordAudit(
        updatedBy,
        "blocked_profile_injection",
        trimmedKey,
        scan.reason ?? "prompt injection"
      );
      return { ok: false, error: scan.reason ?? "Blocked unsafe profile update." };
    }

    const nowIso = new Date().toISOString();
    const existing = await this.getProfile(trimmedKey);
    const nextVersion = (existing?.version ?? 0) + 1;

    this.ctx.storage.sql.exec(
      `INSERT INTO profiles (key, content, version, updated_at, updated_by)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET
         content = excluded.content,
         version = excluded.version,
         updated_at = excluded.updated_at,
         updated_by = excluded.updated_by`,
      trimmedKey,
      content,
      nextVersion,
      nowIso,
      updatedBy
    );

    await this.recordAudit(updatedBy, "upsert_profile", trimmedKey, `v${nextVersion}`);
    return {
      ok: true,
      profile: {
        key: trimmedKey,
        content,
        version: nextVersion,
        updated_at: nowIso,
        updated_by: updatedBy,
      },
    };
  }

  // ---- Procedural Household Playbooks (Hermes Skills equivalent) ----

  async savePlaybook(
    input: SavePlaybookInput
  ): Promise<{ ok: true; playbook: HouseholdPlaybook } | { ok: false; error: string }> {
    const slug = input.slug
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60);
    const title = input.title.trim().slice(0, 120);
    const content = input.content.trim().slice(0, 4000);
    const triggers = input.triggers
      .map((t) => t.trim())
      .filter((t) => t.length > 0)
      .slice(0, 10);

    if (!slug || !title || !content) {
      return { ok: false, error: "Playbook slug, title, and content are required." };
    }

    const scan = scanForPromptInjection(`${title}\n${triggers.join(", ")}\n${content}`);
    if (!scan.safe) {
      await this.recordAudit(
        input.updatedBy,
        "blocked_playbook_injection",
        slug,
        scan.reason ?? "prompt injection"
      );
      return { ok: false, error: scan.reason ?? "Blocked unsafe playbook content." };
    }

    const nowIso = new Date().toISOString();
    const existing = this.ctx.storage.sql
      .exec<PlaybookRow>(
        "SELECT id, slug, title, triggers, content, version, use_count, updated_at, updated_by FROM playbooks WHERE slug = ?",
        slug
      )
      .toArray()[0];

    const id = existing?.id ?? `playbook:${slug}`;
    const version = (existing?.version ?? 0) + 1;
    const useCount = existing?.use_count ?? 0;

    this.ctx.storage.sql.exec(
      `INSERT INTO playbooks (id, slug, title, triggers, content, version, use_count, updated_at, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(slug) DO UPDATE SET
         title = excluded.title,
         triggers = excluded.triggers,
         content = excluded.content,
         version = excluded.version,
         updated_at = excluded.updated_at,
         updated_by = excluded.updated_by`,
      id,
      slug,
      title,
      JSON.stringify(triggers),
      content,
      version,
      useCount,
      nowIso,
      input.updatedBy
    );

    await this.recordAudit(input.updatedBy, "save_playbook", slug, `v${version}: ${title}`);

    return {
      ok: true,
      playbook: {
        id,
        slug,
        title,
        triggers,
        content,
        version,
        use_count: useCount,
        updated_at: nowIso,
        updated_by: input.updatedBy,
      },
    };
  }

  async searchPlaybooks(query: string, limit = 5): Promise<HouseholdPlaybook[]> {
    const raw = query.trim();
    const clamped = Math.max(1, Math.min(limit, 15));
    if (!raw) {
      return this.listPlaybooks(clamped);
    }

    const ftsQuery = buildFts5Query(raw);
    let rows: PlaybookRow[] = [];
    if (ftsQuery) {
      try {
        rows = this.ctx.storage.sql
          .exec<PlaybookRow>(
            `SELECT p.id, p.slug, p.title, p.triggers, p.content, p.version, p.use_count, p.updated_at, p.updated_by
             FROM playbooks_fts f
             JOIN playbooks p ON p.id = f.playbook_id
             WHERE playbooks_fts MATCH ?
             ORDER BY bm25(playbooks_fts)
             LIMIT ?`,
            ftsQuery,
            clamped
          )
          .toArray();
      } catch {
        rows = [];
      }
    }

    if (rows.length === 0) {
      const like = `%${raw}%`;
      rows = this.ctx.storage.sql
        .exec<PlaybookRow>(
          `SELECT id, slug, title, triggers, content, version, use_count, updated_at, updated_by
           FROM playbooks
           WHERE slug LIKE ? OR title LIKE ? OR triggers LIKE ? OR content LIKE ?
           ORDER BY use_count DESC, updated_at DESC
           LIMIT ?`,
          like,
          like,
          like,
          like,
          clamped
        )
        .toArray();
    }

    for (const r of rows) {
      this.ctx.storage.sql.exec(
        "UPDATE playbooks SET use_count = use_count + 1 WHERE id = ?",
        r.id
      );
    }

    return rows.map((r) => ({
      ...parsePlaybookRow(r),
      use_count: r.use_count + 1,
    }));
  }

  async listPlaybooks(limit = 30): Promise<HouseholdPlaybook[]> {
    const clamped = Math.max(1, Math.min(limit, 50));
    return this.ctx.storage.sql
      .exec<PlaybookRow>(
        "SELECT id, slug, title, triggers, content, version, use_count, updated_at, updated_by FROM playbooks ORDER BY use_count DESC, updated_at DESC LIMIT ?",
        clamped
      )
      .toArray()
      .map(parsePlaybookRow);
  }

  async deletePlaybook(
    slug: string,
    actor = "admin"
  ): Promise<{ deleted: boolean }> {
    const existing = this.ctx.storage.sql
      .exec<{ id: string }>("SELECT id FROM playbooks WHERE slug = ?", slug)
      .toArray()[0];
    if (!existing) return { deleted: false };
    this.ctx.storage.sql.exec("DELETE FROM playbooks WHERE slug = ?", slug);
    await this.recordAudit(actor, "delete_playbook", slug);
    return { deleted: true };
  }

  // ---- Reversible Low-Stakes Commits (1-Tap [Undo]) ----

  async commitMutationWithUndo(
    rawMutation: GraphMutationInput,
    summary: string,
    actor = resolveAppName(this.env),
    options: {
      /** "keep" for anything re-reading old text (the gardener): it never changes what is current. */
      temporal?: TemporalMode;
    } = {}
  ): Promise<CommitMutationResult & { mutationId: string }> {
    const mutation = this.sanitizeMutationEdges(rawMutation);
    const temporalMode: TemporalMode = options.temporal ?? "supersede";
    const changedEdges: ChangedEdge[] = [];
    const nowIso = new Date().toISOString();
    const mutationId = crypto.randomUUID().slice(0, 12);
    let nodesUpserted = 0;
    let edgesUpserted = 0;

    const previousNodes: NodeRow[] = [];
    const addedNodeIds: string[] = [];
    const addedEdges: Array<{
      source_id: string;
      target_id: string;
      relation: string;
    }> = [];

    this.ctx.storage.transactionSync(() => {
      for (const node of mutation.nodes) {
        const existing = this.ctx.storage.sql
          .exec<NodeRow>(
            "SELECT id, type, label, props, source_msg_id, updated_at FROM nodes WHERE id = ?",
            node.id
          )
          .toArray()[0];

        if (existing) {
          previousNodes.push(existing);
        } else {
          addedNodeIds.push(node.id);
        }

        const mergedProps: NodeProps = {
          ...(existing ? safeJsonParse<NodeProps>(existing.props, {}) : {}),
          ...(node.props ?? {}),
        };

        this.ctx.storage.sql.exec(
          `INSERT INTO nodes (id, type, label, props, source_msg_id, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             type = excluded.type,
             label = excluded.label,
             props = excluded.props,
             source_msg_id = COALESCE(excluded.source_msg_id, nodes.source_msg_id),
             updated_at = excluded.updated_at`,
          node.id,
          node.type,
          node.label,
          JSON.stringify(mergedProps),
          node.source_msg_id ?? mutation.sourceMsgId ?? null,
          nowIso
        );
        nodesUpserted++;
      }

      for (const edge of mutation.edges) {
        const written = this.writeEdgeSync(edge, temporalMode, changedEdges);
        if (written.added) {
          addedEdges.push({ source_id: edge.source_id, target_id: edge.target_id, relation: edge.relation });
        }
        edgesUpserted++;
      }

      this.ctx.storage.sql.exec(
        `INSERT INTO mutation_log (id, summary, previous_nodes, added_node_ids, added_edges, undone, created_at)
         VALUES (?, ?, ?, ?, ?, 0, ?)`,
        mutationId,
        summary,
        JSON.stringify(previousNodes),
        JSON.stringify(addedNodeIds),
        JSON.stringify(addedEdges),
        nowIso
      );
      if (changedEdges.length > 0) {
        this.ctx.storage.sql.exec(
          "UPDATE mutation_log SET changed_edges = ? WHERE id = ?",
          JSON.stringify(changedEdges),
          mutationId
        );
      }
    });

    await this.recordAudit(actor, "auto_commit", mutationId, summary);
    return { nodesUpserted, edgesUpserted, mutationId };
  }

  async undoMutation(
    mutationId: string,
    actor = "user"
  ): Promise<UndoMutationResult> {
    const row = this.ctx.storage.sql
      .exec<MutationLogRow>(
        "SELECT id, summary, previous_nodes, added_node_ids, added_edges, calendar_snapshot, todo_snapshot, shopping_snapshot, reminder_snapshot, changed_edges, undone, created_at FROM mutation_log WHERE id = ?",
        mutationId
      )
      .toArray()[0];

    if (!row) {
      return { status: "not_found" };
    }
    if (row.undone === 1) {
      return { status: "already_undone", summary: row.summary };
    }

    const previousNodes = safeJsonParse<NodeRow[]>(row.previous_nodes, []);
    const addedNodeIds = safeJsonParse<string[]>(row.added_node_ids, []);
    const addedEdges = safeJsonParse<
      Array<{ source_id: string; target_id: string; relation: string }>
    >(row.added_edges, []);
    const calSnap = safeJsonParse<CalendarUndoSnapshot>(
      row.calendar_snapshot ?? "{}",
      {}
    );
    const todoSnap = safeJsonParse<TodoUndoSnapshot>(
      row.todo_snapshot ?? "{}",
      {}
    );
    const shoppingSnap = safeJsonParse<ShoppingUndoSnapshot>(
      row.shopping_snapshot ?? "{}",
      {}
    );
    const reminderSnap = safeJsonParse<ReminderUndoSnapshot>(
      row.reminder_snapshot ?? "{}",
      {}
    );

    this.ctx.storage.transactionSync(() => {
      // 0. Revert added todo completions, todo links, and newly inserted todos
      for (const completionId of todoSnap.addedCompletionIds ?? []) {
        this.ctx.storage.sql.exec(
          "DELETE FROM todo_completions WHERE id = ?",
          completionId
        );
      }

      for (const link of todoSnap.addedLinks ?? []) {
        this.ctx.storage.sql.exec(
          "DELETE FROM todo_links WHERE todo_id = ? AND node_id = ? AND relation = ?",
          link.todo_id,
          link.node_id,
          link.relation
        );
      }

      for (const todoId of todoSnap.addedTodoIds ?? []) {
        this.ctx.storage.sql.exec(
          "DELETE FROM todo_links WHERE todo_id = ?",
          todoId
        );
        this.ctx.storage.sql.exec(
          "DELETE FROM todo_completions WHERE todo_id = ?",
          todoId
        );
        this.ctx.storage.sql.exec("DELETE FROM todos WHERE id = ?", todoId);
      }

      // 1. Revert added calendar links and newly inserted calendar events
      for (const link of calSnap.addedLinks ?? []) {
        this.ctx.storage.sql.exec(
          "DELETE FROM calendar_links WHERE event_id = ? AND node_id = ? AND relation = ?",
          link.event_id,
          link.node_id,
          link.relation
        );
      }

      for (const eventId of calSnap.addedEventIds ?? []) {
        this.ctx.storage.sql.exec(
          "UPDATE todos SET calendar_event_id = NULL WHERE calendar_event_id = ?",
          eventId
        );
        this.ctx.storage.sql.exec(
          "DELETE FROM calendar_links WHERE event_id = ?",
          eventId
        );
        this.ctx.storage.sql.exec(
          "DELETE FROM calendar_events WHERE id = ?",
          eventId
        );
      }

      // 2. Revert graph edges & nodes
      // Edges this change ended, revived or updated go back to how they were.
      for (const prev of safeJsonParse<ChangedEdge[]>(row.changed_edges ?? "[]", [])) {
        this.ctx.storage.sql.exec(
          "UPDATE edges SET props = ? WHERE source_id = ? AND target_id = ? AND relation = ?",
          prev.props,
          prev.source_id,
          prev.target_id,
          prev.relation
        );
      }
      for (const edge of addedEdges) {
        this.ctx.storage.sql.exec(
          "DELETE FROM edges WHERE source_id = ? AND target_id = ? AND relation = ?",
          edge.source_id,
          edge.target_id,
          edge.relation
        );
      }

      for (const nodeId of addedNodeIds) {
        this.ctx.storage.sql.exec(
          "DELETE FROM todo_links WHERE node_id = ?",
          nodeId
        );
        this.ctx.storage.sql.exec(
          "UPDATE todos SET assignee_person_id = NULL WHERE assignee_person_id = ?",
          nodeId
        );
        this.ctx.storage.sql.exec(
          "UPDATE todos SET created_by_person_id = NULL WHERE created_by_person_id = ?",
          nodeId
        );
        this.ctx.storage.sql.exec(
          "DELETE FROM calendar_links WHERE node_id = ?",
          nodeId
        );
        this.ctx.storage.sql.exec(
          "DELETE FROM edges WHERE source_id = ? OR target_id = ?",
          nodeId,
          nodeId
        );
        this.ctx.storage.sql.exec("DELETE FROM nodes WHERE id = ?", nodeId);
      }

      for (const prev of previousNodes) {
        this.ctx.storage.sql.exec(
          `INSERT INTO nodes (id, type, label, props, source_msg_id, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             type = excluded.type,
             label = excluded.label,
             props = excluded.props,
             source_msg_id = excluded.source_msg_id,
             updated_at = excluded.updated_at`,
          prev.id,
          prev.type,
          prev.label,
          prev.props,
          prev.source_msg_id,
          prev.updated_at
        );
      }

      // 3. Restore previously existing calendar events & their original links
      for (const prevEv of calSnap.previousEvents ?? []) {
        this.ctx.storage.sql.exec(
          `INSERT INTO calendar_events (
             id, uid, kind, title, start_at, end_at, all_day, timezone, rrule, exdates,
             recurrence_parent_id, recurrence_instance_date, status, location, notes,
             reminder_minutes, sequence, supersedes_id, source_msg_id, created_by, created_at, updated_at
           )
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             uid = excluded.uid,
             kind = excluded.kind,
             title = excluded.title,
             start_at = excluded.start_at,
             end_at = excluded.end_at,
             all_day = excluded.all_day,
             timezone = excluded.timezone,
             rrule = excluded.rrule,
             exdates = excluded.exdates,
             recurrence_parent_id = excluded.recurrence_parent_id,
             recurrence_instance_date = excluded.recurrence_instance_date,
             status = excluded.status,
             location = excluded.location,
             notes = excluded.notes,
             reminder_minutes = excluded.reminder_minutes,
             sequence = excluded.sequence,
             supersedes_id = excluded.supersedes_id,
             source_msg_id = excluded.source_msg_id,
             created_by = excluded.created_by,
             created_at = excluded.created_at,
             updated_at = excluded.updated_at`,
          prevEv.id,
          prevEv.uid,
          prevEv.kind,
          prevEv.title,
          prevEv.start_at,
          prevEv.end_at,
          prevEv.all_day,
          prevEv.timezone,
          prevEv.rrule,
          prevEv.exdates,
          prevEv.recurrence_parent_id,
          prevEv.recurrence_instance_date,
          prevEv.status,
          prevEv.location,
          prevEv.notes,
          prevEv.reminder_minutes,
          prevEv.sequence,
          prevEv.supersedes_id,
          prevEv.source_msg_id,
          prevEv.created_by,
          prevEv.created_at,
          prevEv.updated_at
        );
      }

      for (const eventId of calSnap.touchedExistingEventIds ?? []) {
        this.ctx.storage.sql.exec(
          "DELETE FROM calendar_links WHERE event_id = ?",
          eventId
        );
      }
      for (const prevLink of calSnap.previousLinks ?? []) {
        this.ctx.storage.sql.exec(
          `INSERT OR REPLACE INTO calendar_links (event_id, node_id, relation, props)
           VALUES (?, ?, ?, ?)`,
          prevLink.event_id,
          prevLink.node_id,
          prevLink.relation,
          prevLink.props
        );
      }

      // 4. Restore previously existing todos & their original links
      for (const prevTodo of todoSnap.previousTodos ?? []) {
        this.ctx.storage.sql.exec(
          `INSERT INTO todos (
             id, title, notes, status, assignee_person_id, created_by_person_id,
             created_by, priority, due_date, rrule, recurrence_start_date, timezone,
             calendar_event_id, last_completed_at, last_completed_by, source_msg_id,
             created_at, updated_at
           )
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             title = excluded.title,
             notes = excluded.notes,
             status = excluded.status,
             assignee_person_id = excluded.assignee_person_id,
             created_by_person_id = excluded.created_by_person_id,
             created_by = excluded.created_by,
             priority = excluded.priority,
             due_date = excluded.due_date,
             rrule = excluded.rrule,
             recurrence_start_date = excluded.recurrence_start_date,
             timezone = excluded.timezone,
             calendar_event_id = excluded.calendar_event_id,
             last_completed_at = excluded.last_completed_at,
             last_completed_by = excluded.last_completed_by,
             source_msg_id = excluded.source_msg_id,
             created_at = excluded.created_at,
             updated_at = excluded.updated_at`,
          prevTodo.id,
          prevTodo.title,
          prevTodo.notes,
          prevTodo.status,
          prevTodo.assignee_person_id,
          prevTodo.created_by_person_id,
          prevTodo.created_by,
          prevTodo.priority,
          prevTodo.due_date,
          prevTodo.rrule,
          prevTodo.recurrence_start_date,
          prevTodo.timezone,
          prevTodo.calendar_event_id,
          prevTodo.last_completed_at,
          prevTodo.last_completed_by,
          prevTodo.source_msg_id,
          prevTodo.created_at,
          prevTodo.updated_at
        );
      }

      for (const todoId of todoSnap.touchedExistingTodoIds ?? []) {
        this.ctx.storage.sql.exec(
          "DELETE FROM todo_links WHERE todo_id = ?",
          todoId
        );
      }
      for (const prevLink of todoSnap.previousLinks ?? []) {
        this.ctx.storage.sql.exec(
          `INSERT OR REPLACE INTO todo_links (todo_id, node_id, relation, props)
           VALUES (?, ?, ?, ?)`,
          prevLink.todo_id,
          prevLink.node_id,
          prevLink.relation,
          prevLink.props
        );
      }

      // 5. Revert shopping items (delete added and about-to-be-restored IDs first to avoid normalized_name collisions)
      for (const itemId of shoppingSnap.addedItemIds ?? []) {
        this.ctx.storage.sql.exec(
          "DELETE FROM shopping_items WHERE id = ?",
          itemId
        );
      }
      for (const prevItem of shoppingSnap.previousItems ?? []) {
        this.ctx.storage.sql.exec(
          "DELETE FROM shopping_items WHERE id = ?",
          prevItem.id
        );
      }
      for (const prevItem of shoppingSnap.previousItems ?? []) {
        this.ctx.storage.sql.exec(
          `INSERT INTO shopping_items (
             id, name, normalized_name, quantity, category, notes, status,
             added_by, bought_at, bought_by, source_msg_id, created_at, updated_at
           )
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             name = excluded.name,
             normalized_name = excluded.normalized_name,
             quantity = excluded.quantity,
             category = excluded.category,
             notes = excluded.notes,
             status = excluded.status,
             added_by = excluded.added_by,
             bought_at = excluded.bought_at,
             bought_by = excluded.bought_by,
             source_msg_id = excluded.source_msg_id,
             created_at = excluded.created_at,
             updated_at = excluded.updated_at`,
          prevItem.id,
          prevItem.name,
          prevItem.normalized_name,
          prevItem.quantity,
          prevItem.category,
          prevItem.notes,
          prevItem.status,
          prevItem.added_by,
          prevItem.bought_at,
          prevItem.bought_by,
          prevItem.source_msg_id,
          prevItem.created_at,
          prevItem.updated_at
        );
      }

      // 6. Revert reminders
      for (const remId of reminderSnap.addedReminderIds ?? []) {
        this.ctx.storage.sql.exec(
          "DELETE FROM reminders WHERE id = ?",
          remId
        );
      }
      for (const prevRem of reminderSnap.previousReminders ?? []) {
        const prefix = `reminder:${prevRem.id}:`;
        this.ctx.storage.sql.exec(
          "DELETE FROM reminder_message_status WHERE message_id >= ? AND message_id < ? AND answered_at >= ?",
          prefix,
          `${prefix}\uffff`,
          new Date(row.created_at).toISOString()
        );
        this.ctx.storage.sql.exec(
          `INSERT INTO reminders (
             id, title, notes, status, recipient_person_id, created_by_person_id,
             created_by, fire_at, fire_at_ms, local_time, timezone, rrule,
             recurrence_start_date, snoozed_until, snooze_count, last_fired_at,
             source_msg_id, created_at, updated_at
           )
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             title = excluded.title,
             notes = excluded.notes,
             status = excluded.status,
             recipient_person_id = excluded.recipient_person_id,
             created_by_person_id = excluded.created_by_person_id,
             created_by = excluded.created_by,
             fire_at = excluded.fire_at,
             fire_at_ms = excluded.fire_at_ms,
             local_time = excluded.local_time,
             timezone = excluded.timezone,
             rrule = excluded.rrule,
             recurrence_start_date = excluded.recurrence_start_date,
             snoozed_until = excluded.snoozed_until,
             snooze_count = excluded.snooze_count,
             last_fired_at = excluded.last_fired_at,
             source_msg_id = excluded.source_msg_id,
             created_at = excluded.created_at,
             updated_at = excluded.updated_at`,
          prevRem.id,
          prevRem.title,
          prevRem.notes,
          prevRem.status,
          prevRem.recipient_person_id,
          prevRem.created_by_person_id,
          prevRem.created_by,
          prevRem.fire_at,
          prevRem.fire_at_ms,
          prevRem.local_time,
          prevRem.timezone,
          prevRem.rrule,
          prevRem.recurrence_start_date,
          prevRem.snoozed_until,
          prevRem.snooze_count,
          prevRem.last_fired_at,
          prevRem.source_msg_id,
          prevRem.created_at,
          prevRem.updated_at
        );
      }

      this.ctx.storage.sql.exec(
        "UPDATE mutation_log SET undone = 1 WHERE id = ?",
        mutationId
      );
    });

    if (
      (reminderSnap.addedReminderIds?.length ?? 0) > 0 ||
      (reminderSnap.previousReminders?.length ?? 0) > 0
    ) {
      await this.syncNextAlarm();
    }

    await this.recordAudit(actor, "undo_mutation", mutationId, row.summary);
    return { status: "undone", summary: row.summary };
  }

  // ---- First-Class Household Calendar ----

  private hydrateCalendarEventsSync(
    rows: CalendarEventRow[]
  ): CalendarEventWithLinks[] {
    if (rows.length === 0) return [];
    const byEventId = new Map<string, CalendarHydratedLink[]>();
    for (const row of rows) {
      const linkRows = this.ctx.storage.sql
        .exec<CalendarHydratedLinkRow>(
          `SELECT l.event_id, l.node_id, l.relation, l.props,
                  n.type AS node_type, n.label AS node_label
           FROM calendar_links l
           LEFT JOIN nodes n ON n.id = l.node_id
           WHERE l.event_id = ?
           ORDER BY l.relation ASC, l.node_id ASC`,
          row.id
        )
        .toArray();
      byEventId.set(
        row.id,
        linkRows.map((l) => ({
          node_id: l.node_id,
          relation: l.relation as CalendarLinkRelation,
          props: safeJsonParse<NodeProps>(l.props, {}),
          ...(l.node_type ? { node_type: l.node_type as NodeType } : {}),
          ...(l.node_label ? { node_label: l.node_label } : {}),
        }))
      );
    }

    return rows.map((r) => ({
      ...parseCalendarEventRow(r),
      links: byEventId.get(r.id) ?? [],
    }));
  }

  private matchesCalendarPersonFilter(
    links: CalendarHydratedLink[],
    personId: string
  ): boolean {
    const personLinks = links.filter(
      (l) =>
        l.node_type === "Person" || l.node_id.toLowerCase().startsWith("person:")
    );
    // Whole-family entry (no Person links) is visible in every member's scoped view.
    if (personLinks.length === 0) return true;
    return personLinks.some(
      (l) =>
        l.node_id === personId &&
        (l.relation === "ATTENDS" ||
          l.relation === "DRIVES_TO" ||
          l.relation === "ASSIGNED_TO")
    );
  }

  private getCalendarEventRowSync(id: string): CalendarEventRow | undefined {
    const direct = this.ctx.storage.sql
      .exec<CalendarEventRow>(
        `SELECT id, uid, kind, title, start_at, end_at, all_day, timezone,
                rrule, exdates, recurrence_parent_id, recurrence_instance_date,
                status, location, notes, reminder_minutes, sequence,
                supersedes_id, source_msg_id, created_by, created_at, updated_at
         FROM calendar_events WHERE id = ?`,
        id
      )
      .toArray()[0];
    if (direct) return direct;
    const normalized = normalizeCanonicalCalendarId(id);
    if (normalized === id) return undefined;
    return this.ctx.storage.sql
      .exec<CalendarEventRow>(
        `SELECT id, uid, kind, title, start_at, end_at, all_day, timezone,
                rrule, exdates, recurrence_parent_id, recurrence_instance_date,
                status, location, notes, reminder_minutes, sequence,
                supersedes_id, source_msg_id, created_by, created_at, updated_at
         FROM calendar_events WHERE id = ?`,
        normalized
      )
      .toArray()[0];
  }

  private upsertCalendarEventSync(
    input: UpsertCalendarEventInput,
    opts: {
      actor?: string;
      defaultTimezone: string;
      nowIso: string;
      undo?: {
        recordEventTouch: (eventId: string) => void;
        recordLinkAdded: (eventId: string, nodeId: string, relation: string) => void;
      };
    }
  ): CalendarEvent {
    const id = normalizeCanonicalCalendarId(
      input.id ?? input.title,
      input.title
    );
    opts.undo?.recordEventTouch(id);

    const existing = this.getCalendarEventRowSync(id);
    const allDay =
      input.all_day !== undefined
        ? input.all_day
        : /^\d{4}-\d{2}-\d{2}$/.test(input.start_at.trim());
    const startAt = allDay
      ? input.start_at.trim().slice(0, 10)
      : input.start_at.trim();
    const endAt =
      input.end_at === undefined
        ? existing?.end_at ?? null
        : input.end_at === null
          ? null
          : allDay
            ? input.end_at.trim().slice(0, 10)
            : input.end_at.trim();

    const timezone =
      input.timezone?.trim() || existing?.timezone || opts.defaultTimezone;
    const rrule =
      input.rrule === undefined
        ? existing?.rrule ?? null
        : input.rrule?.trim() || null;
    const exdates =
      input.exdates !== undefined
        ? Array.from(new Set(input.exdates.map((d) => d.trim()).filter(Boolean)))
        : existing
          ? safeJsonParse<string[]>(existing.exdates, [])
          : [];
    const status: CalendarStatus =
      input.status ?? (existing?.status as CalendarStatus) ?? "confirmed";
    const location =
      input.location === undefined
        ? existing?.location ?? null
        : input.location?.trim() || null;
    const notes =
      input.notes === undefined
        ? existing?.notes ?? null
        : input.notes?.trim() || null;
    const reminderMinutes =
      input.reminder_minutes === undefined
        ? existing?.reminder_minutes ?? null
        : input.reminder_minutes;
    const recurrenceParentId =
      input.recurrence_parent_id === undefined
        ? existing?.recurrence_parent_id ?? null
        : input.recurrence_parent_id;
    const recurrenceInstanceDate =
      input.recurrence_instance_date === undefined
        ? existing?.recurrence_instance_date ?? null
        : input.recurrence_instance_date;
    const supersedesId =
      input.supersedes_id === undefined
        ? existing?.supersedes_id ?? null
        : input.supersedes_id;
    const sourceMsgId =
      input.source_msg_id ?? existing?.source_msg_id ?? null;
    const createdBy = existing?.created_by ?? opts.actor ?? null;
    const createdAt = existing?.created_at ?? opts.nowIso;
    const sequence = existing ? existing.sequence + 1 : 0;
    const uid = existing?.uid ?? `${id}@kinbrain.local`;

    this.ctx.storage.sql.exec(
      `INSERT INTO calendar_events (
         id, uid, kind, title, start_at, end_at, all_day, timezone, rrule, exdates,
         recurrence_parent_id, recurrence_instance_date, status, location, notes,
         reminder_minutes, sequence, supersedes_id, source_msg_id, created_by, created_at, updated_at
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         kind = excluded.kind,
         title = excluded.title,
         start_at = excluded.start_at,
         end_at = excluded.end_at,
         all_day = excluded.all_day,
         timezone = excluded.timezone,
         rrule = excluded.rrule,
         exdates = excluded.exdates,
         recurrence_parent_id = excluded.recurrence_parent_id,
         recurrence_instance_date = excluded.recurrence_instance_date,
         status = excluded.status,
         location = excluded.location,
         notes = excluded.notes,
         reminder_minutes = excluded.reminder_minutes,
         sequence = excluded.sequence,
         supersedes_id = excluded.supersedes_id,
         source_msg_id = COALESCE(excluded.source_msg_id, calendar_events.source_msg_id),
         updated_at = excluded.updated_at`,
      id,
      uid,
      input.kind,
      input.title.trim(),
      startAt,
      endAt,
      allDay ? 1 : 0,
      timezone,
      rrule,
      JSON.stringify(exdates),
      recurrenceParentId,
      recurrenceInstanceDate,
      status,
      location,
      notes,
      reminderMinutes,
      sequence,
      supersedesId,
      sourceMsgId,
      createdBy,
      createdAt,
      opts.nowIso
    );

    if (supersedesId) {
      const prior = this.getCalendarEventRowSync(supersedesId);
      if (prior && prior.status !== "cancelled") {
        opts.undo?.recordEventTouch(prior.id);
        this.ctx.storage.sql.exec(
          "UPDATE calendar_events SET status = 'cancelled', sequence = sequence + 1, updated_at = ? WHERE id = ?",
          opts.nowIso,
          prior.id
        );
      }
    }

    if (input.replaceLinks) {
      this.ctx.storage.sql.exec(
        "DELETE FROM calendar_links WHERE event_id = ?",
        id
      );
    }

    if (input.links && input.links.length > 0) {
      for (const link of input.links) {
        const cleanNodeId = normalizeCanonicalNodeId(link.node_id);
        const existingLink = this.ctx.storage.sql
          .exec<CalendarLinkRow>(
            "SELECT event_id, node_id, relation, props FROM calendar_links WHERE event_id = ? AND node_id = ? AND relation = ?",
            id,
            cleanNodeId,
            link.relation
          )
          .toArray()[0];
        if (!existingLink) {
          opts.undo?.recordLinkAdded(id, cleanNodeId, link.relation);
        }
        this.ctx.storage.sql.exec(
          `INSERT INTO calendar_links (event_id, node_id, relation, props)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(event_id, node_id, relation) DO UPDATE SET
             props = excluded.props`,
          id,
          cleanNodeId,
          link.relation,
          JSON.stringify(link.props ?? {})
        );
      }
    }

    return parseCalendarEventRow(this.getCalendarEventRowSync(id)!);
  }

  private applyCalendarProposalOpsSync(
    ops: CalendarProposalOp[],
    opts: {
      sourceMsgId?: string;
      actor?: string;
      defaultTimezone: string;
      nowIso: string;
      undo?: {
        recordEventTouch: (eventId: string) => void;
        recordLinkAdded: (eventId: string, nodeId: string, relation: string) => void;
      };
    }
  ): { createdOrUpdated: CalendarEvent[]; skippedOrCancelled: string[] } {
    const createdOrUpdated: CalendarEvent[] = [];
    const skippedOrCancelled: string[] = [];

    for (const op of ops) {
      if (op.op === "upsert") {
        const saved = this.upsertCalendarEventSync(
          {
            id: op.id,
            kind: op.kind,
            title: op.title,
            start_at: op.start_at,
            end_at: op.end_at,
            all_day: op.all_day,
            timezone: op.timezone,
            rrule: op.rrule,
            exdates: op.exdates,
            status: op.status,
            location: op.location,
            notes: op.notes,
            reminder_minutes: op.reminder_minutes,
            supersedes_id: op.supersedes_id,
            source_msg_id: opts.sourceMsgId,
            links: op.links,
            replaceLinks: op.replaceLinks,
          },
          opts
        );
        createdOrUpdated.push(saved);
      } else if (op.op === "reschedule") {
        const existing = this.getCalendarEventRowSync(op.id);
        if (!existing) continue;

        if (op.recurrenceInstanceDate) {
          // Single-instance override: add exdate to parent + insert concrete override event
          const instDate = op.recurrenceInstanceDate.trim().slice(0, 10);
          opts.undo?.recordEventTouch(existing.id);
          const prevExdates = safeJsonParse<string[]>(existing.exdates, []);
          const nextExdates = Array.from(new Set([...prevExdates, instDate]));
          this.ctx.storage.sql.exec(
            `UPDATE calendar_events
             SET exdates = ?, sequence = sequence + 1, updated_at = ?
             WHERE id = ?`,
            JSON.stringify(nextExdates),
            opts.nowIso,
            existing.id
          );

          const parentLinks = this.ctx.storage.sql
            .exec<CalendarLinkRow>(
              "SELECT event_id, node_id, relation, props FROM calendar_links WHERE event_id = ?",
              existing.id
            )
            .toArray();

          const overrideId = normalizeCanonicalCalendarId(
            `${existing.id}-override-${instDate}`
          );
          const overrideLinks =
            op.links && op.links.length > 0
              ? op.links
              : parentLinks.map((l) => ({
                  node_id: l.node_id,
                  relation: l.relation as CalendarLinkRelation,
                  props: safeJsonParse<NodeProps>(l.props, {}),
                }));

          const overrideAllDay =
            op.all_day !== undefined
              ? op.all_day
              : /^\d{4}-\d{2}-\d{2}$/.test(op.start_at.trim());
          const overrideEndAt =
            op.end_at !== undefined
              ? op.end_at
              : shiftEndAtPreservingDuration(
                  existing.start_at,
                  existing.end_at,
                  op.start_at,
                  overrideAllDay
                );

          const overrideEvent = this.upsertCalendarEventSync(
            {
              id: overrideId,
              kind: "event",
              title: op.title ?? existing.title,
              start_at: op.start_at,
              end_at: overrideEndAt,
              all_day: overrideAllDay,
              timezone: op.timezone ?? existing.timezone,
              rrule: null,
              exdates: [],
              recurrence_parent_id: existing.id,
              recurrence_instance_date: instDate,
              status: "confirmed",
              location:
                op.location !== undefined ? op.location : existing.location,
              notes: op.notes !== undefined ? op.notes : existing.notes,
              reminder_minutes: existing.reminder_minutes,
              source_msg_id: opts.sourceMsgId,
              links: overrideLinks,
            },
            opts
          );
          createdOrUpdated.push(overrideEvent);
        } else {
          // Reschedule the event itself, preserving original duration when end_at is omitted
          const nextAllDay =
            op.all_day !== undefined
              ? op.all_day
              : /^\d{4}-\d{2}-\d{2}$/.test(op.start_at.trim());
          const nextEndAt =
            op.end_at !== undefined
              ? op.end_at
              : shiftEndAtPreservingDuration(
                  existing.start_at,
                  existing.end_at,
                  op.start_at,
                  nextAllDay
                );
          const saved = this.upsertCalendarEventSync(
            {
              id: existing.id,
              kind: existing.kind as CalendarKind,
              title: op.title ?? existing.title,
              start_at: op.start_at,
              end_at: nextEndAt,
              all_day: nextAllDay,
              timezone: op.timezone ?? existing.timezone,
              rrule: existing.rrule,
              location:
                op.location !== undefined ? op.location : existing.location,
              notes: op.notes !== undefined ? op.notes : existing.notes,
              source_msg_id: opts.sourceMsgId,
              links: op.links,
            },
            opts
          );
          createdOrUpdated.push(saved);
        }
      } else if (op.op === "skip_instance") {
        const existing = this.getCalendarEventRowSync(op.id);
        if (!existing) continue;
        opts.undo?.recordEventTouch(existing.id);
        const instDate = op.instanceDate.trim().slice(0, 10);
        const prevExdates = safeJsonParse<string[]>(existing.exdates, []);
        const nextExdates = Array.from(new Set([...prevExdates, instDate]));
        this.ctx.storage.sql.exec(
          `UPDATE calendar_events
           SET exdates = ?, sequence = sequence + 1, updated_at = ?
           WHERE id = ?`,
          JSON.stringify(nextExdates),
          opts.nowIso,
          existing.id
        );
        skippedOrCancelled.push(`${existing.id}@${instDate}`);
      } else if (op.op === "cancel") {
        const existing = this.getCalendarEventRowSync(op.id);
        if (!existing) continue;
        opts.undo?.recordEventTouch(existing.id);
        const nextNotes = op.reason
          ? [existing.notes, `Cancelled: ${op.reason}`].filter(Boolean).join("\n")
          : existing.notes;
        this.ctx.storage.sql.exec(
          `UPDATE calendar_events
           SET status = 'cancelled', notes = ?, sequence = sequence + 1, updated_at = ?
           WHERE id = ?`,
          nextNotes,
          opts.nowIso,
          existing.id
        );
        skippedOrCancelled.push(existing.id);
      }
    }

    return { createdOrUpdated, skippedOrCancelled };
  }

  async upsertCalendarEvent(
    input: UpsertCalendarEventInput,
    actor = "user"
  ): Promise<CalendarEvent> {
    const config = await this.getHouseholdConfig();
    const defaultTimezone =
      config.timezone || this.env.DEFAULT_TIMEZONE || "Europe/London";
    const nowIso = new Date().toISOString();
    let saved!: CalendarEvent;
    this.ctx.storage.transactionSync(() => {
      saved = this.upsertCalendarEventSync(input, {
        actor,
        defaultTimezone,
        nowIso,
      });
    });
    await this.recordAudit(actor, "upsert_calendar_event", saved.id, saved.title);
    return saved;
  }

  async getCalendarEventById(
    id: string
  ): Promise<CalendarEventWithLinks | null> {
    const row = this.getCalendarEventRowSync(id);
    if (!row) return null;
    return this.hydrateCalendarEventsSync([row])[0] ?? null;
  }

  async listCalendarEvents(input?: {
    kinds?: CalendarKind[];
    personId?: string;
    includeCancelled?: boolean;
  }): Promise<CalendarEventWithLinks[]> {
    const where: string[] = [];
    const params: SqlStorageValue[] = [];
    if (!input?.includeCancelled) {
      where.push("status != 'cancelled'");
    }
    if (input?.kinds && input.kinds.length > 0) {
      const placeholders = input.kinds.map(() => "?").join(", ");
      where.push(`kind IN (${placeholders})`);
      params.push(...input.kinds);
    }
    const sql = `SELECT id, uid, kind, title, start_at, end_at, all_day, timezone,
                        rrule, exdates, recurrence_parent_id, recurrence_instance_date,
                        status, location, notes, reminder_minutes, sequence,
                        supersedes_id, source_msg_id, created_by, created_at, updated_at
                 FROM calendar_events
                 ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""}
                 ORDER BY start_at ASC`;
    const rows = this.ctx.storage.sql
      .exec<CalendarEventRow>(sql, ...params)
      .toArray();
    const hydrated = this.hydrateCalendarEventsSync(rows);
    if (!input?.personId) return hydrated;
    return hydrated.filter((ev) =>
      this.matchesCalendarPersonFilter(ev.links, input.personId!)
    );
  }

  async listCalendarOccurrences(input: {
    from: string;
    to: string;
    kinds?: CalendarKind[];
    personId?: string;
    includeCancelled?: boolean;
  }): Promise<CalendarOccurrence[]> {
    const events = await this.listCalendarEvents({
      kinds: input.kinds,
      personId: input.personId,
      includeCancelled: input.includeCancelled,
    });

    const occurrences: CalendarOccurrence[] = [];
    for (const ev of events) {
      const expanded = expandRecurrence(ev, input.from, input.to);
      for (const inst of expanded) {
        occurrences.push({
          event_id: ev.id,
          uid: ev.uid,
          kind: ev.kind,
          title: ev.title,
          start_at: inst.startAt,
          end_at: inst.endAt,
          all_day: ev.all_day,
          timezone: ev.timezone,
          status: ev.status,
          location: ev.location,
          notes: ev.notes,
          rrule: ev.rrule,
          isRecurringInstance: Boolean(ev.rrule),
          instanceDate: inst.instanceDate,
          recurrence_parent_id: ev.recurrence_parent_id,
          links: ev.links,
        });
      }
    }

    occurrences.sort((a, b) => {
      const keyA = a.all_day ? `${a.start_at.slice(0, 10)}T00:00:00.000Z` : a.start_at;
      const keyB = b.all_day ? `${b.start_at.slice(0, 10)}T00:00:00.000Z` : b.start_at;
      if (keyA !== keyB) return keyA.localeCompare(keyB);
      return a.title.localeCompare(b.title);
    });

    return occurrences;
  }

  async checkCalendarAvailability(input: {
    startAt: string;
    endAt: string;
    personId?: string;
    excludeEventId?: string;
  }): Promise<CalendarOccurrence[]> {
    const queryStartMs = Date.parse(input.startAt);
    const queryEndMs = Date.parse(input.endAt);
    if (Number.isNaN(queryStartMs) || Number.isNaN(queryEndMs)) {
      return [];
    }

    // Pad query window slightly so timed events starting earlier and ending inside [startAt, endAt] are included
    const windowFrom = new Date(queryStartMs - 24 * 60 * 60 * 1000).toISOString();
    const windowTo = new Date(queryEndMs + 24 * 60 * 60 * 1000).toISOString();

    const occs = await this.listCalendarOccurrences({
      from: windowFrom,
      to: windowTo,
      kinds: ["event", "routine"],
      personId: input.personId,
      includeCancelled: false,
    });

    const excludeNormalized = input.excludeEventId
      ? normalizeCanonicalCalendarId(input.excludeEventId)
      : null;

    return occs.filter((occ) => {
      if (occ.all_day) return false;
      if (
        excludeNormalized &&
        (occ.event_id === input.excludeEventId ||
          occ.event_id === excludeNormalized)
      ) {
        return false;
      }
      const occStartMs = Date.parse(occ.start_at);
      if (Number.isNaN(occStartMs)) return false;
      if (occ.end_at) {
        const occEndMs = Date.parse(occ.end_at);
        if (!Number.isNaN(occEndMs) && occEndMs > occStartMs) {
          return occStartMs < queryEndMs && occEndMs > queryStartMs;
        }
      }
      // Point-in-time event without explicit end_at conflicts if it falls inside [queryStart, queryEnd)
      return occStartMs >= queryStartMs && occStartMs < queryEndMs;
    });
  }

  async applyCalendarProposalOps(
    ops: CalendarProposalOp[],
    opts: { sourceMsgId?: string; actor?: string } = {}
  ): Promise<{ createdOrUpdated: CalendarEvent[]; skippedOrCancelled: string[] }> {
    const config = await this.getHouseholdConfig();
    const defaultTimezone =
      config.timezone || this.env.DEFAULT_TIMEZONE || "Europe/London";
    const nowIso = new Date().toISOString();
    let result!: { createdOrUpdated: CalendarEvent[]; skippedOrCancelled: string[] };
    this.ctx.storage.transactionSync(() => {
      result = this.applyCalendarProposalOpsSync(ops, {
        sourceMsgId: opts.sourceMsgId,
        actor: opts.actor,
        defaultTimezone,
        nowIso,
      });
    });
    await this.recordAudit(
      opts.actor ?? resolveAppName(this.env),
      "apply_calendar_ops",
      `${ops.length} ops`,
      result.createdOrUpdated.map((e) => e.id).join(", ") ||
        result.skippedOrCancelled.join(", ")
    );
    return result;
  }

  async commitCalendarWithUndo(
    input: {
      ops: CalendarProposalOp[];
      nodes?: GraphMutationInput["nodes"];
      edges?: GraphMutationInput["edges"];
      sourceMsgId?: string;
    },
    summary: string,
    actor = resolveAppName(this.env)
  ): Promise<{ mutationId: string; eventCount: number; nodeCount: number }> {
    const temporalMode: TemporalMode = "supersede";
    const changedEdges: ChangedEdge[] = [];
    const config = await this.getHouseholdConfig();
    const defaultTimezone =
      config.timezone || this.env.DEFAULT_TIMEZONE || "Europe/London";
    const nowIso = new Date().toISOString();
    const mutationId = crypto.randomUUID().slice(0, 12);

    const previousNodes: NodeRow[] = [];
    const addedNodeIds: string[] = [];
    const addedEdges: Array<{
      source_id: string;
      target_id: string;
      relation: string;
    }> = [];

    const touchedExistingEventIds = new Set<string>();
    const seenEventIds = new Set<string>();
    const previousEvents: CalendarEventRow[] = [];
    const addedEventIds: string[] = [];
    const previousLinks: CalendarLinkRow[] = [];
    const addedLinks: Array<{
      event_id: string;
      node_id: string;
      relation: string;
    }> = [];

    const recordEventTouch = (eventId: string) => {
      if (seenEventIds.has(eventId)) return;
      seenEventIds.add(eventId);
      const existing = this.getCalendarEventRowSync(eventId);
      if (existing) {
        previousEvents.push(existing);
        touchedExistingEventIds.add(existing.id);
        const existingLinks = this.ctx.storage.sql
          .exec<CalendarLinkRow>(
            "SELECT event_id, node_id, relation, props FROM calendar_links WHERE event_id = ?",
            existing.id
          )
          .toArray();
        previousLinks.push(...existingLinks);
      } else {
        addedEventIds.push(eventId);
      }
    };

    const recordLinkAdded = (
      event_id: string,
      node_id: string,
      relation: string
    ) => {
      addedLinks.push({ event_id, node_id, relation });
    };

    let eventCount = 0;
    let nodeCount = 0;

    this.ctx.storage.transactionSync(() => {
      for (const node of input.nodes ?? []) {
        const existing = this.ctx.storage.sql
          .exec<NodeRow>(
            "SELECT id, type, label, props, source_msg_id, updated_at FROM nodes WHERE id = ?",
            node.id
          )
          .toArray()[0];

        if (existing) {
          previousNodes.push(existing);
        } else {
          addedNodeIds.push(node.id);
        }

        const mergedProps: NodeProps = {
          ...(existing ? safeJsonParse<NodeProps>(existing.props, {}) : {}),
          ...(node.props ?? {}),
        };

        this.ctx.storage.sql.exec(
          `INSERT INTO nodes (id, type, label, props, source_msg_id, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             type = excluded.type,
             label = excluded.label,
             props = excluded.props,
             source_msg_id = COALESCE(excluded.source_msg_id, nodes.source_msg_id),
             updated_at = excluded.updated_at`,
          node.id,
          node.type,
          node.label,
          JSON.stringify(mergedProps),
          node.source_msg_id ?? input.sourceMsgId ?? null,
          nowIso
        );
        nodeCount++;
      }

      for (const edge of input.edges ?? []) {
        const written = this.writeEdgeSync(edge, temporalMode, changedEdges);
        if (written.added) {
          addedEdges.push({ source_id: edge.source_id, target_id: edge.target_id, relation: edge.relation });
        }
      }

      const applied = this.applyCalendarProposalOpsSync(input.ops, {
        sourceMsgId: input.sourceMsgId,
        actor,
        defaultTimezone,
        nowIso,
        undo: { recordEventTouch, recordLinkAdded },
      });
      eventCount =
        applied.createdOrUpdated.length + applied.skippedOrCancelled.length;

      const calSnapshot: CalendarUndoSnapshot = {
        previousEvents,
        addedEventIds,
        previousLinks,
        addedLinks,
        touchedExistingEventIds: [...touchedExistingEventIds],
      };

      this.ctx.storage.sql.exec(
        `INSERT INTO mutation_log (id, summary, previous_nodes, added_node_ids, added_edges, calendar_snapshot, undone, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
        mutationId,
        summary,
        JSON.stringify(previousNodes),
        JSON.stringify(addedNodeIds),
        JSON.stringify(addedEdges),
        JSON.stringify(calSnapshot),
        nowIso
      );
      if (changedEdges.length > 0) {
        this.ctx.storage.sql.exec(
          "UPDATE mutation_log SET changed_edges = ? WHERE id = ?",
          JSON.stringify(changedEdges),
          mutationId
        );
      }
    });

    await this.recordAudit(actor, "auto_commit_calendar", mutationId, summary);
    return { mutationId, eventCount, nodeCount };
  }

  async deleteCalendarEvent(id: string, actor = "admin"): Promise<boolean> {
    const existing = this.getCalendarEventRowSync(id);
    if (!existing) return false;

    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec(
        "UPDATE todos SET calendar_event_id = NULL WHERE calendar_event_id = ?",
        existing.id
      );
      this.ctx.storage.sql.exec(
        "DELETE FROM calendar_links WHERE event_id = ?",
        existing.id
      );
      this.ctx.storage.sql.exec(
        "DELETE FROM calendar_events WHERE id = ?",
        existing.id
      );
    });

    await this.recordAudit(
      actor,
      "delete_calendar_event",
      existing.id,
      existing.title
    );
    return true;
  }

  async getCalendarVersion(): Promise<string> {
    const row = this.ctx.storage.sql
      .exec<{ latest: string | null; count: number }>(
        "SELECT MAX(updated_at) AS latest, COUNT(*) AS count FROM calendar_events"
      )
      .one();
    if (!row.latest) return "empty-0";
    return `${row.latest}:${row.count}`;
  }

  // ---- Mirrored Calendar .ics Feed Token Metadata ----

  async saveCalendarFeedToken(
    record: CalendarFeedTokenRecord
  ): Promise<CalendarFeedTokenRecord> {
    const id = await calendarFeedTokenId(record.token);
    const tokenEnc = await this.encryptFeedToken(record.token);
    this.ctx.storage.sql.exec(
      `INSERT INTO calendar_feed_tokens (token, family_id, label, person_id, kinds, created_by, created_at, revoked, revoked_at, token_enc)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(token) DO UPDATE SET
         label = excluded.label,
         person_id = excluded.person_id,
         kinds = excluded.kinds,
         revoked = excluded.revoked,
         revoked_at = excluded.revoked_at,
         token_enc = COALESCE(excluded.token_enc, calendar_feed_tokens.token_enc)`,
      id,
      record.familyId,
      record.label,
      record.personId ?? null,
      record.kinds ? JSON.stringify(record.kinds) : null,
      record.createdBy,
      record.createdAt,
      record.revoked ? 1 : 0,
      record.revokedAt ?? null,
      tokenEnc
    );
    await this.recordAudit(
      record.createdBy,
      "mint_calendar_feed",
      record.label,
      `person=${record.personId ?? "all"} kinds=${record.kinds?.join(",") ?? "all"}`
    );
    return record;
  }

  /** Encrypts a feed token for storage; null when no master key is configured. */
  private async encryptFeedToken(token: string): Promise<string | null> {
    const master = await resolveByokMasterKey(this.env);
    return master ? encryptSecret(token, master) : null;
  }

  async listCalendarFeedTokens(
    includeRevoked = false
  ): Promise<CalendarFeedTokenRecord[]> {
    const sql = includeRevoked
      ? "SELECT token, family_id, label, person_id, kinds, created_by, created_at, revoked, revoked_at, token_enc FROM calendar_feed_tokens ORDER BY created_at DESC"
      : "SELECT token, family_id, label, person_id, kinds, created_by, created_at, revoked, revoked_at, token_enc FROM calendar_feed_tokens WHERE revoked = 0 ORDER BY created_at DESC";
    const rows = this.ctx.storage.sql.exec<CalendarFeedTokenRow>(sql).toArray();
    const master = await resolveByokMasterKey(this.env);
    const out: CalendarFeedTokenRecord[] = [];
    for (const row of rows) {
      let token = row.token;
      if (row.token_enc && master) {
        try {
          token = await decryptSecret(row.token_enc, master);
        } catch {
          // Key rotated or row damaged: the hashed id still lets it be revoked.
        }
      }
      out.push(parseCalendarFeedTokenRow({ ...row, token }));
    }
    return out;
  }

  async markCalendarFeedTokenRevoked(
    token: string,
    actor = "admin"
  ): Promise<boolean> {
    const id = await calendarFeedTokenId(token);
    const existing = this.ctx.storage.sql
      .exec<{ token: string }>(
        "SELECT token FROM calendar_feed_tokens WHERE token = ?",
        id
      )
      .toArray()[0];
    if (!existing) return false;
    const nowIso = new Date().toISOString();
    this.ctx.storage.sql.exec(
      "UPDATE calendar_feed_tokens SET revoked = 1, revoked_at = ? WHERE token = ?",
      nowIso,
      id
    );
    await this.recordAudit(actor, "revoke_calendar_feed", id.slice(0, 10));
    return true;
  }

  // ---- First-Class Household TODOs ----

  private getTodoRowDirectSync(id: string): TodoRow | undefined {
    return this.ctx.storage.sql
      .exec<TodoRow>(
        `SELECT id, title, notes, status, assignee_person_id, created_by_person_id,
                created_by, priority, due_date, rrule, recurrence_start_date, timezone,
                calendar_event_id, last_completed_at, last_completed_by, source_msg_id,
                created_at, updated_at
         FROM todos WHERE id = ?`,
        id
      )
      .toArray()[0];
  }

  private getTodoRowSync(id: string): TodoRow | undefined {
    const trimmed = id.trim();
    if (!trimmed) return undefined;
    const direct = this.getTodoRowDirectSync(trimmed);
    if (direct) return direct;
    const normalized = normalizeCanonicalTodoId(trimmed);
    if (normalized === trimmed) return undefined;
    return this.getTodoRowDirectSync(normalized);
  }

  private allocateUniqueTodoIdSync(baseId: string): string {
    if (!this.getTodoRowDirectSync(baseId)) {
      return baseId;
    }
    for (let n = 2; n < 1000; n++) {
      const suffix = `-${n}`;
      const maxPrefixLen = TODO_ID_MAX_LEN - suffix.length;
      const prefix = baseId.slice(0, maxPrefixLen).replace(/-+$/g, "");
      const candidate = `${prefix}${suffix}`;
      if (!this.getTodoRowDirectSync(candidate)) {
        return candidate;
      }
    }
    const randSuffix = `-${crypto.randomUUID().slice(0, 6)}`;
    const prefix = baseId
      .slice(0, TODO_ID_MAX_LEN - randSuffix.length)
      .replace(/-+$/g, "");
    return `${prefix}${randSuffix}`;
  }

  private hydrateTodosSync(rows: TodoRow[]): TodoWithLinks[] {
    if (rows.length === 0) return [];

    const personLabelCache = new Map<string, string | null>();
    const calTitleCache = new Map<string, string | null>();

    return rows.map((row) => {
      let assigneeLabel: string | null = null;
      if (row.assignee_person_id) {
        if (personLabelCache.has(row.assignee_person_id)) {
          assigneeLabel = personLabelCache.get(row.assignee_person_id) ?? null;
        } else {
          const pRow = this.ctx.storage.sql
            .exec<{ label: string }>(
              "SELECT label FROM nodes WHERE id = ?",
              row.assignee_person_id
            )
            .toArray()[0];
          assigneeLabel = pRow?.label ?? null;
          personLabelCache.set(row.assignee_person_id, assigneeLabel);
        }
      }

      let calendarEventTitle: string | null = null;
      if (row.calendar_event_id) {
        if (calTitleCache.has(row.calendar_event_id)) {
          calendarEventTitle = calTitleCache.get(row.calendar_event_id) ?? null;
        } else {
          const cRow = this.ctx.storage.sql
            .exec<{ title: string }>(
              "SELECT title FROM calendar_events WHERE id = ?",
              row.calendar_event_id
            )
            .toArray()[0];
          calendarEventTitle = cRow?.title ?? null;
          calTitleCache.set(row.calendar_event_id, calendarEventTitle);
        }
      }

      const linkRows = this.ctx.storage.sql
        .exec<TodoHydratedLinkRow>(
          `SELECT l.todo_id, l.node_id, l.relation, l.props,
                  n.type AS node_type, n.label AS node_label
           FROM todo_links l
           LEFT JOIN nodes n ON n.id = l.node_id
           WHERE l.todo_id = ?
           ORDER BY l.relation ASC, l.node_id ASC`,
          row.id
        )
        .toArray();

      const links: TodoHydratedLink[] = linkRows.map((l) => ({
        node_id: l.node_id,
        relation: l.relation as TodoLinkRelation,
        props: safeJsonParse<NodeProps>(l.props, {}),
        ...(l.node_type ? { node_type: l.node_type as NodeType } : {}),
        ...(l.node_label ? { node_label: l.node_label } : {}),
      }));

      return {
        ...parseTodoRow(row),
        assignee_label: assigneeLabel,
        calendar_event_title: calendarEventTitle,
        links,
      };
    });
  }

  private resolvePersonSync(input: {
    personId?: string;
    name?: string;
  }): GraphNode | null {
    if (input.personId?.trim()) {
      const rawId = input.personId.trim();
      const direct = this.ctx.storage.sql
        .exec<NodeRow>(
          "SELECT id, type, label, props, source_msg_id, updated_at FROM nodes WHERE id = ? AND type = 'Person'",
          rawId
        )
        .toArray()[0];
      if (direct) return parseNodeRow(direct);

      const normalized = normalizeCanonicalNodeId(rawId, "Person");
      if (normalized !== rawId) {
        const byNorm = this.ctx.storage.sql
          .exec<NodeRow>(
            "SELECT id, type, label, props, source_msg_id, updated_at FROM nodes WHERE id = ? AND type = 'Person'",
            normalized
          )
          .toArray()[0];
        if (byNorm) return parseNodeRow(byNorm);
      }
    }

    if (input.name?.trim()) {
      const lowerName = input.name.trim().toLowerCase();
      const people = this.ctx.storage.sql
        .exec<NodeRow>(
          "SELECT id, type, label, props, source_msg_id, updated_at FROM nodes WHERE type = 'Person' ORDER BY label ASC"
        )
        .toArray()
        .map(parseNodeRow);

      const exact = people.find((p) => p.label.toLowerCase() === lowerName);
      if (exact) return exact;

      const prefixMatch = people.find(
        (p) =>
          p.label.toLowerCase().startsWith(`${lowerName} `) ||
          lowerName.startsWith(`${p.label.toLowerCase()} `)
      );
      if (prefixMatch) return prefixMatch;

      const slugId = `person:${lowerName.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")}`;
      const bySlug = people.find((p) => p.id.toLowerCase() === slugId);
      if (bySlug) return bySlug;
    }

    return null;
  }

  private validatePersonNodeIdSync(
    rawPersonId: string,
    fieldName: string
  ): { id: string; label: string } {
    const trimmed = rawPersonId.trim();
    const direct = this.ctx.storage.sql
      .exec<{ id: string; type: string; label: string }>(
        "SELECT id, type, label FROM nodes WHERE id = ?",
        trimmed
      )
      .toArray()[0];
    if (direct) {
      if (direct.type !== "Person") {
        throw new TodoValidationError(
          `Invalid ${fieldName} "${rawPersonId}": node exists with type "${direct.type}", expected "Person".`
        );
      }
      return { id: direct.id, label: direct.label };
    }

    const normalized = normalizeCanonicalNodeId(trimmed, "Person");
    if (normalized !== trimmed) {
      const normRow = this.ctx.storage.sql
        .exec<{ id: string; type: string; label: string }>(
          "SELECT id, type, label FROM nodes WHERE id = ?",
          normalized
        )
        .toArray()[0];
      if (normRow && normRow.type === "Person") {
        return { id: normRow.id, label: normRow.label };
      }
    }

    // A person merged into another still resolves, so their chats keep working.
    for (const candidate of [trimmed, normalized]) {
      const mergedInto = this.canonicalPersonId(candidate);
      if (mergedInto === candidate) continue;
      const merged = this.ctx.storage.sql
        .exec<{ id: string; type: string; label: string }>(
          "SELECT id, type, label FROM nodes WHERE id = ?",
          mergedInto
        )
        .toArray()[0];
      if (merged && merged.type === "Person") return { id: merged.id, label: merged.label };
    }

    throw new TodoValidationError(
      `Unknown ${fieldName} "${rawPersonId}": no matching Person node exists in the household graph.`
    );
  }

  private validateCalendarEventIdSync(rawCalId: string): string {
    const existing = this.getCalendarEventRowSync(rawCalId.trim());
    if (!existing) {
      throw new TodoValidationError(
        `Unknown calendar_event_id "${rawCalId}": calendar event does not exist.`
      );
    }
    return existing.id;
  }

  private validateLinkedNodeIdSync(rawNodeId: string): string {
    const trimmed = rawNodeId.trim();
    const direct = this.ctx.storage.sql
      .exec<{ id: string }>("SELECT id FROM nodes WHERE id = ?", trimmed)
      .toArray()[0];
    if (direct) return direct.id;

    const normalized = normalizeCanonicalNodeId(trimmed);
    if (normalized !== trimmed) {
      const normRow = this.ctx.storage.sql
        .exec<{ id: string }>("SELECT id FROM nodes WHERE id = ?", normalized)
        .toArray()[0];
      if (normRow) return normRow.id;
    }

    throw new TodoValidationError(
      `Unknown linked node "${rawNodeId}" in todo_links: node does not exist in the household graph.`
    );
  }

  /**
   * Cross-scope fallback: the same request re-sent can land as personal vs. shared
   * (assignee person vs. null). An identical title where either side is unassigned is
   * the same TODO; two different people's identical chores are not.
   */
  private findCrossScopeTodoSync(
    normCandidate: string,
    targetAssignee: string | null
  ): { todo: TodoWithLinks; score: number; reason: string } | null {
    if (!normCandidate) return null;
    const crossRows = this.ctx.storage.sql
      .exec<TodoRow>(
        `SELECT id, title, notes, status, assignee_person_id, created_by_person_id,
                created_by, priority, due_date, rrule, recurrence_start_date, timezone,
                calendar_event_id, last_completed_at, last_completed_by, source_msg_id,
                created_at, updated_at
         FROM todos
         WHERE status = 'open' AND (assignee_person_id IS NULL OR ? IS NULL)
           AND COALESCE(assignee_person_id, '') <> COALESCE(?, '')`,
        targetAssignee,
        targetAssignee
      )
      .toArray();
    const cross = crossRows.find((r) => normalizeTodoTitle(r.title) === normCandidate);
    if (!cross) return null;
    return {
      todo: this.hydrateTodosSync([cross])[0]!,
      score: 1,
      reason: "Identical open TODO title (personal vs. shared scope)",
    };
  }

  private findDuplicateTodoSync(candidate: {
    id?: string;
    title: string;
    assignee_person_id?: string | null;
  }): { todo: TodoWithLinks; score: number; reason: string } | null {
    const targetAssignee = candidate.assignee_person_id?.trim()
      ? normalizeCanonicalNodeId(candidate.assignee_person_id.trim(), "Person")
      : null;

    const openRows = targetAssignee === null
      ? this.ctx.storage.sql
          .exec<TodoRow>(
            `SELECT id, title, notes, status, assignee_person_id, created_by_person_id,
                    created_by, priority, due_date, rrule, recurrence_start_date, timezone,
                    calendar_event_id, last_completed_at, last_completed_by, source_msg_id,
                    created_at, updated_at
             FROM todos
             WHERE status = 'open' AND assignee_person_id IS NULL`
          )
          .toArray()
      : this.ctx.storage.sql
          .exec<TodoRow>(
            `SELECT id, title, notes, status, assignee_person_id, created_by_person_id,
                    created_by, priority, due_date, rrule, recurrence_start_date, timezone,
                    calendar_event_id, last_completed_at, last_completed_by, source_msg_id,
                    created_at, updated_at
             FROM todos
             WHERE status = 'open' AND assignee_person_id = ?`,
            targetAssignee
          )
          .toArray();

    if (openRows.length === 0) {
      return this.findCrossScopeTodoSync(normalizeTodoTitle(candidate.title), targetAssignee);
    }

    if (candidate.id?.trim()) {
      const normalizedCandId = normalizeCanonicalTodoId(
        candidate.id.trim(),
        candidate.title
      );
      const idMatch = openRows.find(
        (r) => r.id === candidate.id!.trim() || r.id === normalizedCandId
      );
      if (idMatch) {
        return {
          todo: this.hydrateTodosSync([idMatch])[0]!,
          score: 1,
          reason: "Exact TODO ID match in same scope",
        };
      }
    }

    const normCandidate = normalizeTodoTitle(candidate.title);
    if (!normCandidate) return null;
    const candNums = todoExtractNumbers(normCandidate);

    let best: { row: TodoRow; score: number; reason: string } | null = null;
    for (const row of openRows) {
      const normExisting = normalizeTodoTitle(row.title);
      if (!normExisting) continue;

      if (normExisting === normCandidate) {
        best = {
          row,
          score: 1,
          reason: "Identical open TODO title in same scope",
        };
        break;
      }

      const existNums = todoExtractNumbers(normExisting);
      if (
        candNums.length > 0 &&
        existNums.length > 0 &&
        candNums.join(",") !== existNums.join(",")
      ) {
        continue;
      }

      const score = todoDiceSimilarity(normCandidate, normExisting);
      if (score >= 0.85 && (!best || score > best.score)) {
        best = {
          row,
          score,
          reason: `Very similar open TODO title in same scope (${Math.round(score * 100)}%)`,
        };
      }
    }

    if (!best) return this.findCrossScopeTodoSync(normalizeTodoTitle(candidate.title), targetAssignee);
    return {
      todo: this.hydrateTodosSync([best.row])[0]!,
      score: best.score,
      reason: best.reason,
    };
  }

  private applyTodoOpsInTransaction(
    ops: TodoProposalOp[],
    meta: {
      actorName: string;
      actorPersonId?: string | null;
      sourceMsgId?: string | null;
      nowIso: string;
      defaultTimezone: string;
      deduplicate?: boolean;
      undo?: {
        recordTodoTouch: (todoId: string) => void;
        recordLinkAdded: (todoId: string, nodeId: string, relation: string) => void;
        recordCompletionAdded: (completionId: string) => void;
      };
    }
  ): TodoMutationResult {
    const validatedActorPerson = meta.actorPersonId?.trim()
      ? this.validatePersonNodeIdSync(
          meta.actorPersonId.trim(),
          "created_by_person_id"
        )
      : null;
    const normalizedActorPersonId = validatedActorPerson?.id ?? null;

    const affectedTodoIds: string[] = [];
    const trackAffected = (id: string) => {
      if (!affectedTodoIds.includes(id)) affectedTodoIds.push(id);
    };
    const skippedDuplicates: Array<{
      title: string;
      existingId: string;
      reason: string;
    }> = [];
    const headsUps: TodoHeadsUpEvent[] = [];
    const completedSummaries: string[] = [];

    for (const op of ops) {
      if (op.op === "upsert") {
        const trimmedTitle = op.title.trim();
        if (!trimmedTitle) {
          throw new TodoValidationError("TODO title cannot be empty.");
        }

        // Validate optional fields upfront
        let validatedAssignee: { id: string; label: string } | null | undefined;
        if (op.assignee_person_id === undefined) {
          validatedAssignee = undefined;
        } else if (
          op.assignee_person_id === null ||
          op.assignee_person_id.trim() === ""
        ) {
          validatedAssignee = null;
        } else {
          validatedAssignee = this.validatePersonNodeIdSync(
            op.assignee_person_id,
            "assignee_person_id"
          );
        }

        let validatedCalendarId: string | null | undefined;
        if (op.calendar_event_id === undefined) {
          validatedCalendarId = undefined;
        } else if (
          op.calendar_event_id === null ||
          op.calendar_event_id.trim() === ""
        ) {
          validatedCalendarId = null;
        } else {
          validatedCalendarId = this.validateCalendarEventIdSync(
            op.calendar_event_id
          );
        }

        let validatedDueDate: string | null | undefined;
        if (op.due_date === undefined) {
          validatedDueDate = undefined;
        } else if (op.due_date === null || op.due_date.trim() === "") {
          validatedDueDate = null;
        } else {
          const ymd = op.due_date.trim().slice(0, 10);
          if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) {
            throw new TodoValidationError(
              `Invalid due_date "${op.due_date}" (expected YYYY-MM-DD).`
            );
          }
          validatedDueDate = ymd;
        }

        let validatedRrule: string | null | undefined;
        if (op.rrule === undefined) {
          validatedRrule = undefined;
        } else if (op.rrule === null || op.rrule.trim() === "") {
          validatedRrule = null;
        } else {
          const cleaned = op.rrule.trim().replace(/^RRULE:/i, "");
          if (!parseRRule(cleaned)) {
            throw new TodoValidationError(
              `Invalid recurrence rule (RRULE): "${op.rrule}".`
            );
          }
          validatedRrule = cleaned;
        }

        const validatedLinks: Array<{
          node_id: string;
          relation: TodoLinkRelation;
          props: NodeProps;
        }> = [];
        for (const link of op.links ?? []) {
          const cleanNodeId = this.validateLinkedNodeIdSync(link.node_id);
          validatedLinks.push({
            node_id: cleanNodeId,
            relation: link.relation,
            props: link.props ?? {},
          });
        }

        // Determine target existing row (explicit id vs deduplication vs new unique ID)
        let existing: TodoRow | undefined;
        let targetId: string;

        if (op.id?.trim()) {
          existing = this.getTodoRowSync(op.id.trim());
          targetId = existing
            ? existing.id
            : normalizeCanonicalTodoId(op.id.trim(), trimmedTitle);
        } else {
          const scopeAssigneeId =
            validatedAssignee === undefined ? null : validatedAssignee?.id ?? null;
          if (meta.deduplicate) {
            const dup = this.findDuplicateTodoSync({
              title: trimmedTitle,
              assignee_person_id: scopeAssigneeId,
            });
            if (dup) {
              const dupRow = this.getTodoRowDirectSync(dup.todo.id)!;
              const existingLinkKeys = new Set(
                dup.todo.links.map((l) => `${l.node_id}|${l.relation}`)
              );
              const hasNewNotes =
                op.notes !== undefined &&
                op.notes !== null &&
                op.notes.trim().length > 0 &&
                op.notes.trim() !== (dupRow.notes ?? "").trim();
              const hasNewDue =
                validatedDueDate !== undefined &&
                validatedDueDate !== null &&
                validatedDueDate !== dupRow.due_date;
              const hasNewRrule =
                validatedRrule !== undefined &&
                validatedRrule !== null &&
                validatedRrule !== dupRow.rrule;
              const hasHigherPriority =
                op.priority === "high" && dupRow.priority !== "high";
              const hasNewCal =
                validatedCalendarId !== undefined &&
                validatedCalendarId !== null &&
                validatedCalendarId !== dupRow.calendar_event_id;
              // Links Kinbrain added on its own (props.auto) don't make a duplicate an update.
              const hasNewLinks = validatedLinks.some(
                (l) => l.props.auto !== true && !existingLinkKeys.has(`${l.node_id}|${l.relation}`)
              );

              if (
                !hasNewNotes &&
                !hasNewDue &&
                !hasNewRrule &&
                !hasHigherPriority &&
                !hasNewCal &&
                !hasNewLinks
              ) {
                skippedDuplicates.push({
                  title: trimmedTitle,
                  existingId: dupRow.id,
                  reason: `already_exists: ${dup.reason}`,
                });
                continue;
              }
              existing = dupRow;
              targetId = dupRow.id;
            } else {
              const baseId = normalizeCanonicalTodoId(trimmedTitle);
              targetId = this.allocateUniqueTodoIdSync(baseId);
            }
          } else {
            const baseId = normalizeCanonicalTodoId(trimmedTitle);
            targetId = this.allocateUniqueTodoIdSync(baseId);
          }
        }

        meta.undo?.recordTodoTouch(targetId);

        const nextTimezone =
          op.timezone?.trim() || existing?.timezone || meta.defaultTimezone;
        const todayLocal = getLocalYmd(meta.nowIso, nextTimezone);

        const nextNotes =
          op.notes === undefined
            ? existing?.notes ?? null
            : op.notes === null || op.notes.trim() === ""
              ? null
              : op.notes.trim();
        const nextStatus: TodoStatus =
          op.status ?? (existing?.status as TodoStatus) ?? "open";
        const nextPriority: TodoPriority =
          op.priority ?? (existing?.priority as TodoPriority) ?? "normal";
        const nextAssigneeId =
          validatedAssignee === undefined
            ? existing?.assignee_person_id ?? null
            : validatedAssignee?.id ?? null;
        const nextCalendarEventId =
          validatedCalendarId === undefined
            ? existing?.calendar_event_id ?? null
            : validatedCalendarId;

        const nextRrule =
          validatedRrule === undefined
            ? existing?.rrule ?? null
            : validatedRrule;
        const rruleChanged =
          validatedRrule !== undefined &&
          validatedRrule !== (existing?.rrule ?? null);

        let nextDueDate: string | null;
        let nextRecurrenceStartDate: string | null;

        if (!existing) {
          if (nextRrule) {
            if (validatedDueDate) {
              nextDueDate = validatedDueDate;
              nextRecurrenceStartDate = validatedDueDate;
            } else {
              const seeded = seedRecurringDueDate(
                nextRrule,
                todayLocal,
                nextTimezone
              );
              if (!seeded) {
                throw new TodoValidationError(
                  `Recurrence rule "${nextRrule}" produced no upcoming due date on or after ${todayLocal}.`
                );
              }
              nextDueDate = seeded;
              nextRecurrenceStartDate = seeded;
            }
          } else {
            nextDueDate = validatedDueDate ?? null;
            nextRecurrenceStartDate = null;
          }
        } else {
          if (nextRrule) {
            if (rruleChanged) {
              if (validatedDueDate) {
                nextDueDate = validatedDueDate;
                nextRecurrenceStartDate = validatedDueDate;
              } else {
                const seeded = seedRecurringDueDate(
                  nextRrule,
                  todayLocal,
                  nextTimezone
                );
                if (!seeded) {
                  throw new TodoValidationError(
                    `Recurrence rule "${nextRrule}" produced no upcoming due date on or after ${todayLocal}.`
                  );
                }
                nextDueDate = seeded;
                nextRecurrenceStartDate = seeded;
              }
            } else {
              nextDueDate =
                validatedDueDate === undefined
                  ? existing.due_date
                  : validatedDueDate;
              nextRecurrenceStartDate =
                existing.recurrence_start_date ?? nextDueDate;
            }
          } else {
            nextDueDate =
              validatedDueDate === undefined
                ? existing.due_date
                : validatedDueDate;
            nextRecurrenceStartDate = null;
          }
        }

        const createdByPersonId =
          existing?.created_by_person_id ?? normalizedActorPersonId;
        const createdBy = existing?.created_by ?? meta.actorName;
        const sourceMsgId =
          meta.sourceMsgId ?? existing?.source_msg_id ?? null;
        const createdAt = existing?.created_at ?? meta.nowIso;

        this.ctx.storage.sql.exec(
          `INSERT INTO todos (
             id, title, notes, status, assignee_person_id, created_by_person_id,
             created_by, priority, due_date, rrule, recurrence_start_date, timezone,
             calendar_event_id, last_completed_at, last_completed_by, source_msg_id,
             created_at, updated_at
           )
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             title = excluded.title,
             notes = excluded.notes,
             status = excluded.status,
             assignee_person_id = excluded.assignee_person_id,
             priority = excluded.priority,
             due_date = excluded.due_date,
             rrule = excluded.rrule,
             recurrence_start_date = excluded.recurrence_start_date,
             timezone = excluded.timezone,
             calendar_event_id = excluded.calendar_event_id,
             source_msg_id = COALESCE(excluded.source_msg_id, todos.source_msg_id),
             updated_at = excluded.updated_at`,
          targetId,
          trimmedTitle,
          nextNotes,
          nextStatus,
          nextAssigneeId,
          createdByPersonId,
          createdBy,
          nextPriority,
          nextDueDate,
          nextRrule,
          nextRecurrenceStartDate,
          nextTimezone,
          nextCalendarEventId,
          existing?.last_completed_at ?? null,
          existing?.last_completed_by ?? null,
          sourceMsgId,
          createdAt,
          meta.nowIso
        );

        if (op.replaceLinks) {
          this.ctx.storage.sql.exec(
            "DELETE FROM todo_links WHERE todo_id = ?",
            targetId
          );
        }

        for (const link of validatedLinks) {
          const existingLink = this.ctx.storage.sql
            .exec<TodoLinkRow>(
              "SELECT todo_id, node_id, relation, props FROM todo_links WHERE todo_id = ? AND node_id = ? AND relation = ?",
              targetId,
              link.node_id,
              link.relation
            )
            .toArray()[0];
          if (!existingLink) {
            meta.undo?.recordLinkAdded(targetId, link.node_id, link.relation);
          }
          this.ctx.storage.sql.exec(
            `INSERT INTO todo_links (todo_id, node_id, relation, props)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(todo_id, node_id, relation) DO UPDATE SET
               props = excluded.props`,
            targetId,
            link.node_id,
            link.relation,
            JSON.stringify(link.props)
          );
        }

        // Cross-person heads-up detection
        if (
          nextStatus === "open" &&
          nextAssigneeId &&
          nextAssigneeId !== normalizedActorPersonId
        ) {
          const isCreated = !existing;
          const isReassigned =
            Boolean(existing) && existing!.assignee_person_id !== nextAssigneeId;
          if (isCreated || isReassigned) {
            const assigneeLabel =
              validatedAssignee?.label ??
              this.ctx.storage.sql
                .exec<{ label: string }>(
                  "SELECT label FROM nodes WHERE id = ?",
                  nextAssigneeId
                )
                .toArray()[0]?.label ??
              nextAssigneeId;
            headsUps.push({
              todoId: targetId,
              title: trimmedTitle,
              assigneePersonId: nextAssigneeId,
              assigneeLabel,
              actorName: meta.actorName,
              dueDate: nextDueDate,
              rrule: nextRrule,
              notes: nextNotes,
              action: isCreated ? "created" : "reassigned",
            });
          }
        }

        trackAffected(targetId);
      } else if (op.op === "complete") {
        const existing = this.getTodoRowSync(op.id);
        if (!existing) {
          throw new TodoValidationError(`TODO "${op.id}" not found.`);
        }
        if (existing.status === "cancelled") {
          throw new TodoValidationError(
            `Cannot complete TODO "${existing.id}" because it is cancelled.`
          );
        }
        if (!existing.rrule && existing.status === "done") {
          trackAffected(existing.id);
          continue;
        }
        meta.undo?.recordTodoTouch(existing.id);

        const todayLocal = getLocalYmd(meta.nowIso, existing.timezone);
        const completionId = crypto.randomUUID();
        this.ctx.storage.sql.exec(
          `INSERT INTO todo_completions (id, todo_id, completed_for_date, completed_at, completed_by, skipped)
           VALUES (?, ?, ?, ?, ?, 0)`,
          completionId,
          existing.id,
          existing.due_date,
          meta.nowIso,
          meta.actorName
        );
        meta.undo?.recordCompletionAdded(completionId);

        if (existing.rrule) {
          const anchor =
            existing.recurrence_start_date ?? existing.due_date ?? todayLocal;
          const { nextDueDate, seriesEnded } = computeNextTodoDueDate({
            rrule: existing.rrule,
            recurrenceStartDate: anchor,
            currentDueDate: existing.due_date,
            todayLocal,
            timezone: existing.timezone,
          });
          if (seriesEnded || !nextDueDate) {
            this.ctx.storage.sql.exec(
              `UPDATE todos
               SET status = 'done',
                   last_completed_at = ?,
                   last_completed_by = ?,
                   updated_at = ?
               WHERE id = ?`,
              meta.nowIso,
              meta.actorName,
              meta.nowIso,
              existing.id
            );
            completedSummaries.push(
              `Done: ${existing.title} (series complete)`
            );
          } else {
            this.ctx.storage.sql.exec(
              `UPDATE todos
               SET status = 'open',
                   due_date = ?,
                   recurrence_start_date = COALESCE(recurrence_start_date, ?),
                   last_completed_at = ?,
                   last_completed_by = ?,
                   updated_at = ?
               WHERE id = ?`,
              nextDueDate,
              anchor,
              meta.nowIso,
              meta.actorName,
              meta.nowIso,
              existing.id
            );
            completedSummaries.push(
              `Done: ${existing.title} (next due ${nextDueDate})`
            );
          }
        } else {
          this.ctx.storage.sql.exec(
            `UPDATE todos
             SET status = 'done',
                 last_completed_at = ?,
                 last_completed_by = ?,
                 updated_at = ?
             WHERE id = ?`,
            meta.nowIso,
            meta.actorName,
            meta.nowIso,
            existing.id
          );
          completedSummaries.push(`Done: ${existing.title}`);
        }
        trackAffected(existing.id);
      } else if (op.op === "skip") {
        const existing = this.getTodoRowSync(op.id);
        if (!existing) {
          throw new TodoValidationError(`TODO "${op.id}" not found.`);
        }
        if (existing.status === "cancelled") {
          throw new TodoValidationError(
            `Cannot skip TODO "${existing.id}" because it is cancelled.`
          );
        }
        if (!existing.rrule) {
          throw new TodoValidationError(
            `Cannot skip TODO "${existing.id}" because it is not recurring.`
          );
        }
        meta.undo?.recordTodoTouch(existing.id);

        const todayLocal = getLocalYmd(meta.nowIso, existing.timezone);
        const completionId = crypto.randomUUID();
        this.ctx.storage.sql.exec(
          `INSERT INTO todo_completions (id, todo_id, completed_for_date, completed_at, completed_by, skipped)
           VALUES (?, ?, ?, ?, ?, 1)`,
          completionId,
          existing.id,
          existing.due_date,
          meta.nowIso,
          meta.actorName
        );
        meta.undo?.recordCompletionAdded(completionId);

        const anchor =
          existing.recurrence_start_date ?? existing.due_date ?? todayLocal;
        const { nextDueDate, seriesEnded } = computeNextTodoDueDate({
          rrule: existing.rrule,
          recurrenceStartDate: anchor,
          currentDueDate: existing.due_date,
          todayLocal,
          timezone: existing.timezone,
        });
        if (seriesEnded || !nextDueDate) {
          this.ctx.storage.sql.exec(
            `UPDATE todos
             SET status = 'done',
                 updated_at = ?
             WHERE id = ?`,
            meta.nowIso,
            existing.id
          );
          completedSummaries.push(
            `Skipped: ${existing.title} (series complete)`
          );
        } else {
          this.ctx.storage.sql.exec(
            `UPDATE todos
             SET status = 'open',
                 due_date = ?,
                 recurrence_start_date = COALESCE(recurrence_start_date, ?),
                 updated_at = ?
             WHERE id = ?`,
            nextDueDate,
            anchor,
            meta.nowIso,
            existing.id
          );
          completedSummaries.push(
            `Skipped: ${existing.title} (next due ${nextDueDate})`
          );
        }
        trackAffected(existing.id);
      } else if (op.op === "reopen") {
        const existing = this.getTodoRowSync(op.id);
        if (!existing) {
          throw new TodoValidationError(`TODO "${op.id}" not found.`);
        }
        meta.undo?.recordTodoTouch(existing.id);

        let nextDueDate = existing.due_date;
        if (op.due_date !== undefined) {
          if (op.due_date === null || op.due_date.trim() === "") {
            nextDueDate = null;
          } else {
            const ymd = op.due_date.trim().slice(0, 10);
            if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) {
              throw new TodoValidationError(
                `Invalid due_date "${op.due_date}" (expected YYYY-MM-DD).`
              );
            }
            nextDueDate = ymd;
          }
        }
        this.ctx.storage.sql.exec(
          `UPDATE todos
           SET status = 'open',
               due_date = ?,
               updated_at = ?
           WHERE id = ?`,
          nextDueDate,
          meta.nowIso,
          existing.id
        );
        trackAffected(existing.id);
      } else if (op.op === "cancel") {
        const existing = this.getTodoRowSync(op.id);
        if (!existing) {
          throw new TodoValidationError(`TODO "${op.id}" not found.`);
        }
        meta.undo?.recordTodoTouch(existing.id);

        const nextNotes = op.reason?.trim()
          ? [existing.notes, `Cancelled: ${op.reason.trim()}`]
              .filter(Boolean)
              .join("\n")
          : existing.notes;
        this.ctx.storage.sql.exec(
          `UPDATE todos
           SET status = 'cancelled',
               notes = ?,
               updated_at = ?
           WHERE id = ?`,
          nextNotes,
          meta.nowIso,
          existing.id
        );
        trackAffected(existing.id);
      }
    }

    const finalRows: TodoRow[] = [];
    for (const id of affectedTodoIds) {
      const row = this.getTodoRowDirectSync(id);
      if (row) finalRows.push(row);
    }

    return {
      ok: true,
      todos: this.hydrateTodosSync(finalRows),
      skippedDuplicates,
      headsUps,
      completedSummaries,
    };
  }

  async listTodos(input?: ListTodosInput): Promise<TodoWithLinks[]> {
    const config = await this.getHouseholdConfig();
    const prefs: BriefingPreferences = {
      ...DEFAULT_BRIEFING_PREFERENCES,
      ...(config.briefingPrefs ?? {}),
    };
    const defaultTz =
      config.timezone || this.env.DEFAULT_TIMEZONE || "Europe/London";

    const where: string[] = [];
    const params: SqlStorageValue[] = [];

    const status = input?.status ?? "open";
    if (status !== "all") {
      where.push("status = ?");
      params.push(status);
    }

    const scope = input?.scope;
    if (scope === "shared") {
      where.push("assignee_person_id IS NULL");
    } else if (scope === "person") {
      if (input?.assigneePersonId === null) {
        where.push("assignee_person_id IS NULL");
      } else if (input?.assigneePersonId?.trim()) {
        where.push("assignee_person_id = ?");
        params.push(
          normalizeCanonicalNodeId(input.assigneePersonId.trim(), "Person")
        );
      } else {
        return [];
      }
    } else if (scope === undefined && input?.assigneePersonId !== undefined) {
      if (input.assigneePersonId === null) {
        where.push("assignee_person_id IS NULL");
      } else if (input.assigneePersonId.trim()) {
        where.push("assignee_person_id = ?");
        params.push(
          normalizeCanonicalNodeId(input.assigneePersonId.trim(), "Person")
        );
      }
    }

    if (input?.dueBefore?.trim()) {
      where.push("due_date IS NOT NULL AND due_date <= ?");
      params.push(input.dueBefore.trim().slice(0, 10));
    }

    if (input?.overdueOnly) {
      const todayLocal =
        input.todayLocal?.trim().slice(0, 10) ||
        getLocalYmd(new Date().toISOString(), defaultTz);
      where.push("due_date IS NOT NULL AND due_date < ?");
      params.push(todayLocal);
    }

    const limit = Math.max(1, Math.min(input?.limit ?? 100, 500));
    params.push(limit);

    const sql = `SELECT id, title, notes, status, assignee_person_id, created_by_person_id,
                        created_by, priority, due_date, rrule, recurrence_start_date, timezone,
                        calendar_event_id, last_completed_at, last_completed_by, source_msg_id,
                        created_at, updated_at
                 FROM todos
                 ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""}
                 ORDER BY CASE WHEN due_date IS NULL THEN 1 ELSE 0 END ASC,
                          due_date ASC,
                          CASE WHEN priority = 'high' THEN 0 ELSE 1 END ASC,
                          updated_at DESC
                 LIMIT ?`;

    const rows = this.ctx.storage.sql.exec<TodoRow>(sql, ...params).toArray();
    return this.hydrateTodosSync(rows);
  }

  async getTodoById(todoId: string): Promise<TodoWithLinks | null> {
    const row = this.getTodoRowSync(todoId);
    if (!row) return null;
    return this.hydrateTodosSync([row])[0] ?? null;
  }

  async listTodoCompletions(input?: {
    sinceIso?: string;
    todoId?: string;
    includeSkipped?: boolean;
    limit?: number;
  }): Promise<
    Array<TodoCompletion & { todo_title: string; assignee_label: string | null }>
  > {
    const where: string[] = [];
    const params: SqlStorageValue[] = [];

    if (!input?.includeSkipped) {
      where.push("c.skipped = 0");
    }
    if (input?.sinceIso?.trim()) {
      where.push("c.completed_at >= ?");
      params.push(input.sinceIso.trim());
    }
    if (input?.todoId?.trim()) {
      const resolved = this.getTodoRowSync(input.todoId.trim());
      where.push("c.todo_id = ?");
      params.push(resolved?.id ?? input.todoId.trim());
    }

    const limit = Math.max(1, Math.min(input?.limit ?? 50, 200));
    params.push(limit);

    const rows = this.ctx.storage.sql
      .exec<TodoCompletionJoinedRow>(
        `SELECT c.id, c.todo_id, c.completed_for_date, c.completed_at,
                c.completed_by, c.skipped,
                t.title AS todo_title,
                p.label AS assignee_label
         FROM todo_completions c
         JOIN todos t ON t.id = c.todo_id
         LEFT JOIN nodes p ON p.id = t.assignee_person_id
         ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""}
         ORDER BY c.completed_at DESC
         LIMIT ?`,
        ...params
      )
      .toArray();

    return rows.map((r) => ({
      id: r.id,
      todo_id: r.todo_id,
      completed_for_date: r.completed_for_date,
      completed_at: r.completed_at,
      completed_by: r.completed_by,
      skipped: r.skipped === 1,
      todo_title: r.todo_title,
      assignee_label: r.assignee_label,
    }));
  }

  async findDuplicateTodo(candidate: {
    id?: string;
    title: string;
    assignee_person_id?: string | null;
  }): Promise<{ todo: TodoWithLinks; score: number; reason: string } | null> {
    return this.findDuplicateTodoSync(candidate);
  }

  async applyTodoOps(
    ops: TodoProposalOp[],
    meta: {
      actorName: string;
      actorPersonId?: string | null;
      sourceMsgId?: string | null;
      nowIso?: string;
      deduplicate?: boolean;
    }
  ): Promise<TodoMutationResult> {
    const config = await this.getHouseholdConfig();
    const defaultTimezone =
      config.timezone || this.env.DEFAULT_TIMEZONE || "Europe/London";
    const nowIso = meta.nowIso ?? new Date().toISOString();

    let result!: TodoMutationResult;
    try {
      this.ctx.storage.transactionSync(() => {
        result = this.applyTodoOpsInTransaction(ops, {
          actorName: meta.actorName,
          actorPersonId: meta.actorPersonId,
          sourceMsgId: meta.sourceMsgId,
          nowIso,
          defaultTimezone,
          deduplicate: meta.deduplicate,
        });
      });
    } catch (error) {
      if (error instanceof TodoValidationError) {
        return {
          ok: false,
          error: error.message,
          todos: [],
          skippedDuplicates: [],
          headsUps: [],
          completedSummaries: [],
        };
      }
      throw error;
    }

    if (result.todos.length > 0 || result.completedSummaries.length > 0) {
      await this.recordAudit(
        meta.actorName,
        "apply_todo_ops",
        `${ops.length} ops`,
        result.todos.map((t) => t.id).join(", ")
      );
    }

    return result;
  }

  async commitTodosWithUndo(input: {
    summary: string;
    ops: TodoProposalOp[];
    nodes?: UpsertNodeInput[];
    edges?: UpsertEdgeInput[];
    actorName: string;
    actorPersonId?: string | null;
    sourceMsgId?: string | null;
    nowIso?: string;
    deduplicate?: boolean;
  }): Promise<TodoMutationResult & { mutationId: string }> {
    const temporalMode: TemporalMode = "supersede";
    const changedEdges: ChangedEdge[] = [];
    const config = await this.getHouseholdConfig();
    const defaultTimezone =
      config.timezone || this.env.DEFAULT_TIMEZONE || "Europe/London";
    const nowIso = input.nowIso ?? new Date().toISOString();
    const mutationId = crypto.randomUUID().slice(0, 12);

    const previousNodes: NodeRow[] = [];
    const addedNodeIds: string[] = [];
    const addedEdges: Array<{
      source_id: string;
      target_id: string;
      relation: string;
    }> = [];

    const seenTodoIds = new Set<string>();
    const touchedExistingTodoIds = new Set<string>();
    const previousTodos: TodoRow[] = [];
    const addedTodoIds: string[] = [];
    const previousLinks: TodoLinkRow[] = [];
    const addedLinks: Array<{
      todo_id: string;
      node_id: string;
      relation: string;
    }> = [];
    const addedCompletionIds: string[] = [];

    const recordTodoTouch = (todoId: string) => {
      if (seenTodoIds.has(todoId)) return;
      seenTodoIds.add(todoId);
      const existing = this.getTodoRowDirectSync(todoId);
      if (existing) {
        previousTodos.push(existing);
        touchedExistingTodoIds.add(existing.id);
        const existingLinks = this.ctx.storage.sql
          .exec<TodoLinkRow>(
            "SELECT todo_id, node_id, relation, props FROM todo_links WHERE todo_id = ?",
            existing.id
          )
          .toArray();
        previousLinks.push(...existingLinks);
      } else {
        addedTodoIds.push(todoId);
      }
    };

    const recordLinkAdded = (
      todo_id: string,
      node_id: string,
      relation: string
    ) => {
      addedLinks.push({ todo_id, node_id, relation });
    };

    const recordCompletionAdded = (completionId: string) => {
      addedCompletionIds.push(completionId);
    };

    let result!: TodoMutationResult;
    try {
      this.ctx.storage.transactionSync(() => {
        for (const node of input.nodes ?? []) {
          const existing = this.ctx.storage.sql
            .exec<NodeRow>(
              "SELECT id, type, label, props, source_msg_id, updated_at FROM nodes WHERE id = ?",
              node.id
            )
            .toArray()[0];

          if (existing) {
            previousNodes.push(existing);
          } else {
            addedNodeIds.push(node.id);
          }

          const mergedProps: NodeProps = {
            ...(existing ? safeJsonParse<NodeProps>(existing.props, {}) : {}),
            ...(node.props ?? {}),
          };

          this.ctx.storage.sql.exec(
            `INSERT INTO nodes (id, type, label, props, source_msg_id, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
               type = excluded.type,
               label = excluded.label,
               props = excluded.props,
               source_msg_id = COALESCE(excluded.source_msg_id, nodes.source_msg_id),
               updated_at = excluded.updated_at`,
            node.id,
            node.type,
            node.label,
            JSON.stringify(mergedProps),
            node.source_msg_id ?? input.sourceMsgId ?? null,
            nowIso
          );
        }

        for (const edge of input.edges ?? []) {
          const written = this.writeEdgeSync(edge, temporalMode, changedEdges);
          if (written.added) {
            addedEdges.push({ source_id: edge.source_id, target_id: edge.target_id, relation: edge.relation });
          }
        }

        result = this.applyTodoOpsInTransaction(input.ops, {
          actorName: input.actorName,
          actorPersonId: input.actorPersonId,
          sourceMsgId: input.sourceMsgId,
          nowIso,
          defaultTimezone,
          deduplicate: input.deduplicate,
          undo: { recordTodoTouch, recordLinkAdded, recordCompletionAdded },
        });

        const todoSnapshot: TodoUndoSnapshot = {
          previousTodos,
          addedTodoIds,
          previousLinks,
          addedLinks,
          touchedExistingTodoIds: [...touchedExistingTodoIds],
          addedCompletionIds,
        };

        this.ctx.storage.sql.exec(
          `INSERT INTO mutation_log (id, summary, previous_nodes, added_node_ids, added_edges, calendar_snapshot, todo_snapshot, undone, created_at)
           VALUES (?, ?, ?, ?, ?, '{}', ?, 0, ?)`,
          mutationId,
          input.summary,
          JSON.stringify(previousNodes),
          JSON.stringify(addedNodeIds),
          JSON.stringify(addedEdges),
          JSON.stringify(todoSnapshot),
          nowIso
        );
        if (changedEdges.length > 0) {
          this.ctx.storage.sql.exec(
            "UPDATE mutation_log SET changed_edges = ? WHERE id = ?",
            JSON.stringify(changedEdges),
            mutationId
          );
        }
      });
    } catch (error) {
      if (error instanceof TodoValidationError) {
        return {
          ok: false,
          error: error.message,
          todos: [],
          skippedDuplicates: [],
          headsUps: [],
          completedSummaries: [],
          mutationId: "",
        };
      }
      throw error;
    }

    await this.recordAudit(
      input.actorName,
      "auto_commit_todos",
      mutationId,
      input.summary
    );
    return { ...result, mutationId };
  }

  async deleteTodo(
    todoId: string,
    opts?: { hard?: boolean; actorName?: string }
  ): Promise<{ deleted: boolean; hard: boolean }> {
    const hard = Boolean(opts?.hard);
    const actor = opts?.actorName ?? "admin";
    const existing = this.getTodoRowSync(todoId);
    if (!existing) {
      return { deleted: false, hard };
    }

    const nowIso = new Date().toISOString();
    if (hard) {
      this.ctx.storage.transactionSync(() => {
        this.ctx.storage.sql.exec(
          "DELETE FROM todo_links WHERE todo_id = ?",
          existing.id
        );
        this.ctx.storage.sql.exec(
          "DELETE FROM todo_completions WHERE todo_id = ?",
          existing.id
        );
        this.ctx.storage.sql.exec(
          "DELETE FROM todos WHERE id = ?",
          existing.id
        );
      });
      await this.recordAudit(actor, "hard_delete_todo", existing.id, existing.title);
      return { deleted: true, hard: true };
    }

    this.ctx.storage.sql.exec(
      "UPDATE todos SET status = 'cancelled', updated_at = ? WHERE id = ?",
      nowIso,
      existing.id
    );
    await this.recordAudit(actor, "cancel_todo", existing.id, existing.title);
    return { deleted: true, hard: false };
  }

  // ---- First-Class Household Shopping ----

  private resolveShoppingCategorySync(
    name: string,
    normalizedName: string,
    explicitCategory?: ShoppingCategory | null,
    existingCategory?: string | null
  ): ShoppingCategory {
    const validExplicit = toValidShoppingCategory(explicitCategory);
    if (validExplicit) return validExplicit;

    const histRow = this.ctx.storage.sql
      .exec<{ category: string }>(
        "SELECT category FROM shopping_history WHERE normalized_name = ?",
        normalizedName
      )
      .toArray()[0];
    const histCategory = toValidShoppingCategory(histRow?.category);
    if (histCategory) return histCategory;

    const existingCat = toValidShoppingCategory(existingCategory);
    if (existingCat) return existingCat;

    return inferShoppingCategory(name);
  }

  private upsertShoppingHistorySync(params: {
    name: string;
    normalizedName: string;
    category?: ShoppingCategory | null;
    quantity?: string | null;
    incrementBuyCount: boolean;
    timestamp: string;
  }): void {
    const existing = this.ctx.storage.sql
      .exec<ShoppingHistoryRow>(
        "SELECT normalized_name, display_name, category, default_quantity, buy_count, last_bought_at FROM shopping_history WHERE normalized_name = ?",
        params.normalizedName
      )
      .toArray()[0];

    const resolvedCategory =
      toValidShoppingCategory(params.category) ??
      toValidShoppingCategory(existing?.category) ??
      inferShoppingCategory(params.name);

    if (!existing) {
      const defaultQty =
        params.quantity !== undefined ? params.quantity?.trim() || null : null;
      this.ctx.storage.sql.exec(
        `INSERT INTO shopping_history (normalized_name, display_name, category, default_quantity, buy_count, last_bought_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        params.normalizedName,
        params.name,
        resolvedCategory,
        defaultQty,
        params.incrementBuyCount ? 1 : 0,
        params.timestamp
      );
      return;
    }

    const nextDefaultQty =
      params.quantity === undefined
        ? existing.default_quantity
        : params.quantity?.trim() || null;
    const nextBuyCount = params.incrementBuyCount
      ? existing.buy_count + 1
      : existing.buy_count;
    const nextLastBoughtAt = params.incrementBuyCount
      ? params.timestamp
      : existing.last_bought_at;

    this.ctx.storage.sql.exec(
      `UPDATE shopping_history
       SET display_name = ?,
           category = ?,
           default_quantity = ?,
           buy_count = ?,
           last_bought_at = ?
       WHERE normalized_name = ?`,
      params.name,
      resolvedCategory,
      nextDefaultQty,
      nextBuyCount,
      nextLastBoughtAt,
      params.normalizedName
    );
  }

  private getShoppingRowByIdSync(id: string): ShoppingItemRow | undefined {
    return this.ctx.storage.sql
      .exec<ShoppingItemRow>(
        "SELECT id, name, normalized_name, quantity, category, notes, status, added_by, bought_at, bought_by, source_msg_id, created_at, updated_at FROM shopping_items WHERE id = ?",
        id
      )
      .toArray()[0];
  }

  private findShoppingItemByIdOrNameSync(
    target: { id?: string; name?: string },
    statusFilter?: ShoppingStatus
  ): ShoppingItemRow | null {
    const cleanId = target.id?.trim();
    if (cleanId) {
      const sql = statusFilter
        ? "SELECT id, name, normalized_name, quantity, category, notes, status, added_by, bought_at, bought_by, source_msg_id, created_at, updated_at FROM shopping_items WHERE id = ? AND status = ?"
        : "SELECT id, name, normalized_name, quantity, category, notes, status, added_by, bought_at, bought_by, source_msg_id, created_at, updated_at FROM shopping_items WHERE id = ?";
      const row = (
        statusFilter
          ? this.ctx.storage.sql.exec<ShoppingItemRow>(sql, cleanId, statusFilter)
          : this.ctx.storage.sql.exec<ShoppingItemRow>(sql, cleanId)
      ).toArray()[0];
      if (row) return row;
    }

    const cleanName = target.name?.trim();
    if (cleanName) {
      const norm = normalizeShoppingName(cleanName);
      if (!norm) return null;
      const sql = statusFilter
        ? "SELECT id, name, normalized_name, quantity, category, notes, status, added_by, bought_at, bought_by, source_msg_id, created_at, updated_at FROM shopping_items WHERE normalized_name = ? AND status = ?"
        : "SELECT id, name, normalized_name, quantity, category, notes, status, added_by, bought_at, bought_by, source_msg_id, created_at, updated_at FROM shopping_items WHERE normalized_name = ?";
      const row = (
        statusFilter
          ? this.ctx.storage.sql.exec<ShoppingItemRow>(sql, norm, statusFilter)
          : this.ctx.storage.sql.exec<ShoppingItemRow>(sql, norm)
      ).toArray()[0];
      if (row) return row;
    }

    return null;
  }

  private findShoppingItemForBuySync(target: {
    id?: string;
    name?: string;
  }): ShoppingItemRow | null {
    const openRows = this.ctx.storage.sql
      .exec<ShoppingItemRow>(
        "SELECT id, name, normalized_name, quantity, category, notes, status, added_by, bought_at, bought_by, source_msg_id, created_at, updated_at FROM shopping_items WHERE status = 'open'"
      )
      .toArray();

    const cleanId = target.id?.trim();
    if (cleanId) {
      const byId = openRows.find((r) => r.id === cleanId);
      if (byId) return byId;
    }

    const cleanName = target.name?.trim();
    if (!cleanName) return null;

    const norm = normalizeShoppingName(cleanName);
    if (!norm) return null;

    const exact = openRows.find((r) => r.normalized_name === norm);
    if (exact) return exact;

    const variants = shoppingSingularPluralVariants(norm);
    const exactVariantMatches = openRows.filter((r) =>
      variants.includes(r.normalized_name)
    );
    if (exactVariantMatches.length === 1) return exactVariantMatches[0]!;
    if (exactVariantMatches.length > 1) return null;

    const phraseMatches = openRows.filter(
      (r) =>
        containsShoppingPhraseOnWordBoundary(r.normalized_name, norm) ||
        (r.normalized_name.length >= 3 &&
          containsShoppingPhraseOnWordBoundary(norm, r.normalized_name))
    );
    if (phraseMatches.length === 1) return phraseMatches[0]!;
    if (phraseMatches.length > 1) return null;

    const variantPhraseMatches = openRows.filter((r) =>
      variants.some(
        (v) =>
          containsShoppingPhraseOnWordBoundary(r.normalized_name, v) ||
          (r.normalized_name.length >= 3 &&
            containsShoppingPhraseOnWordBoundary(v, r.normalized_name))
      )
    );
    return variantPhraseMatches.length === 1 ? variantPhraseMatches[0]! : null;
  }

  private applySingleShoppingAddSync(params: {
    name: string;
    quantity?: string | null;
    category?: ShoppingCategory | null;
    notes?: string | null;
    actor: string | null;
    sourceMsgId: string | null;
    createdAt?: string;
    nowIso: string;
    existingIds: Set<string>;
    snapshotBeforeTouch?: (row: ShoppingItemRow) => void;
    markAdded?: (id: string) => void;
  }): { item: ShoppingItem; kind: "created" | "updated" | "reopened" } {
    const trimmedName = params.name.trim();
    const norm = normalizeShoppingName(trimmedName);
    const existing = this.ctx.storage.sql
      .exec<ShoppingItemRow>(
        "SELECT id, name, normalized_name, quantity, category, notes, status, added_by, bought_at, bought_by, source_msg_id, created_at, updated_at FROM shopping_items WHERE normalized_name = ?",
        norm
      )
      .toArray()[0];

    const resolvedCategory = this.resolveShoppingCategorySync(
      trimmedName,
      norm,
      params.category,
      existing?.category
    );

    if (existing) {
      params.snapshotBeforeTouch?.(existing);
      const nextQuantity =
        params.quantity === undefined
          ? existing.quantity
          : params.quantity?.trim() || null;
      const nextNotes =
        params.notes === undefined
          ? existing.notes
          : params.notes?.trim() || null;
      const wasBought = existing.status === "bought";

      this.ctx.storage.sql.exec(
        `UPDATE shopping_items
         SET name = ?,
             quantity = ?,
             category = ?,
             notes = ?,
             status = 'open',
             added_by = COALESCE(?, added_by),
             bought_at = NULL,
             bought_by = NULL,
             source_msg_id = COALESCE(?, source_msg_id),
             updated_at = ?
         WHERE id = ?`,
        trimmedName,
        nextQuantity,
        resolvedCategory,
        nextNotes,
        params.actor,
        params.sourceMsgId,
        params.nowIso,
        existing.id
      );

      this.upsertShoppingHistorySync({
        name: trimmedName,
        normalizedName: norm,
        category: resolvedCategory,
        quantity: params.quantity === undefined ? undefined : nextQuantity,
        incrementBuyCount: false,
        timestamp: params.nowIso,
      });

      const updatedRow = this.getShoppingRowByIdSync(existing.id)!;
      return {
        item: parseShoppingItemRow(updatedRow),
        kind: wasBought ? "reopened" : "updated",
      };
    }

    const id = buildShoppingItemId(trimmedName, params.existingIds);
    params.existingIds.add(id);
    params.markAdded?.(id);

    const nextQuantity = params.quantity?.trim() || null;
    const nextNotes = params.notes?.trim() || null;
    const createdAt = params.createdAt ?? params.nowIso;

    this.ctx.storage.sql.exec(
      `INSERT INTO shopping_items (
         id, name, normalized_name, quantity, category, notes, status,
         added_by, bought_at, bought_by, source_msg_id, created_at, updated_at
       )
       VALUES (?, ?, ?, ?, ?, ?, 'open', ?, NULL, NULL, ?, ?, ?)`,
      id,
      trimmedName,
      norm,
      nextQuantity,
      resolvedCategory,
      nextNotes,
      params.actor,
      params.sourceMsgId,
      createdAt,
      params.nowIso
    );

    this.upsertShoppingHistorySync({
      name: trimmedName,
      normalizedName: norm,
      category: resolvedCategory,
      quantity: params.quantity === undefined ? undefined : nextQuantity,
      incrementBuyCount: false,
      timestamp: params.nowIso,
    });

    const insertedRow = this.getShoppingRowByIdSync(id)!;
    return {
      item: parseShoppingItemRow(insertedRow),
      kind: "created",
    };
  }

  private applySingleShoppingUpdateSync(params: {
    id: string;
    name?: string;
    quantity?: string | null;
    category?: ShoppingCategory;
    notes?: string | null;
    status?: ShoppingStatus;
    actor: string | null;
    nowIso: string;
    snapshotBeforeTouch?: (row: ShoppingItemRow) => void;
  }):
    | { ok: true; item: ShoppingItem }
    | { ok: false; code: "not_found" | "conflict"; error: string } {
    const existing = this.getShoppingRowByIdSync(params.id);
    if (!existing) {
      return {
        ok: false,
        code: "not_found",
        error: `Shopping item "${params.id}" not found.`,
      };
    }

    let nextName = existing.name;
    let nextNorm = existing.normalized_name;
    if (params.name !== undefined) {
      const trimmedName = params.name.trim();
      const candidateNorm = normalizeShoppingName(trimmedName);
      if (!trimmedName || !candidateNorm) {
        return {
          ok: false,
          code: "conflict",
          error: "Shopping item name cannot be empty.",
        };
      }
      const colliding = this.ctx.storage.sql
        .exec<{ id: string; name: string }>(
          "SELECT id, name FROM shopping_items WHERE normalized_name = ? AND id <> ?",
          candidateNorm,
          existing.id
        )
        .toArray()[0];
      if (colliding) {
        return {
          ok: false,
          code: "conflict",
          error: `An item named "${colliding.name}" already exists on the shopping list.`,
        };
      }
      nextName = trimmedName;
      nextNorm = candidateNorm;
    }

    params.snapshotBeforeTouch?.(existing);

    const nextQuantity =
      params.quantity === undefined
        ? existing.quantity
        : params.quantity?.trim() || null;
    const nextNotes =
      params.notes === undefined ? existing.notes : params.notes?.trim() || null;
    const nextCategory =
      params.category !== undefined
        ? (toValidShoppingCategory(params.category) ??
            (toValidShoppingCategory(existing.category) ?? "other"))
        : (toValidShoppingCategory(existing.category) ?? "other");
    const nextStatus: ShoppingStatus =
      params.status ?? (existing.status === "bought" ? "bought" : "open");

    const transitionedToBought =
      existing.status !== "bought" && nextStatus === "bought";
    const transitionedToOpen =
      existing.status === "bought" && nextStatus === "open";

    const nextBoughtAt = transitionedToBought
      ? params.nowIso
      : transitionedToOpen
        ? null
        : existing.bought_at;
    const nextBoughtBy = transitionedToBought
      ? params.actor
      : transitionedToOpen
        ? null
        : existing.bought_by;

    this.ctx.storage.sql.exec(
      `UPDATE shopping_items
       SET name = ?,
           normalized_name = ?,
           quantity = ?,
           category = ?,
           notes = ?,
           status = ?,
           bought_at = ?,
           bought_by = ?,
           updated_at = ?
       WHERE id = ?`,
      nextName,
      nextNorm,
      nextQuantity,
      nextCategory,
      nextNotes,
      nextStatus,
      nextBoughtAt,
      nextBoughtBy,
      params.nowIso,
      existing.id
    );

    const changedMeta =
      params.name !== undefined ||
      params.category !== undefined ||
      params.quantity !== undefined;
    if (transitionedToBought || changedMeta) {
      this.upsertShoppingHistorySync({
        name: nextName,
        normalizedName: nextNorm,
        category: nextCategory,
        quantity: transitionedToBought
          ? (nextQuantity ?? undefined)
          : nextQuantity,
        incrementBuyCount: transitionedToBought,
        timestamp: params.nowIso,
      });
    }

    return {
      ok: true,
      item: parseShoppingItemRow(this.getShoppingRowByIdSync(existing.id)!),
    };
  }

  private applyShoppingOpsInTransaction(
    ops: ShoppingOp[],
    opts: {
      actor?: string | null;
      sourceMsgId?: string | null;
      nowIso: string;
    }
  ): ShoppingBatchResult {
    const actor = opts.actor?.trim() || null;
    const sourceMsgId = opts.sourceMsgId?.trim() || null;

    const existingIds = new Set(
      this.ctx.storage.sql
        .exec<{ id: string }>("SELECT id FROM shopping_items")
        .toArray()
        .map((r) => r.id)
    );

    const seenPreBatchIds = new Set<string>();
    const addedIdsSet = new Set<string>();
    const previousItems: ShoppingItem[] = [];
    const addedItemIds: string[] = [];

    const snapshotBeforeTouch = (row: ShoppingItemRow) => {
      if (addedIdsSet.has(row.id) || seenPreBatchIds.has(row.id)) return;
      seenPreBatchIds.add(row.id);
      previousItems.push(parseShoppingItemRow(row));
    };

    const markAdded = (id: string) => {
      if (seenPreBatchIds.has(id) || addedIdsSet.has(id)) return;
      addedIdsSet.add(id);
      addedItemIds.push(id);
    };

    const added: ShoppingItem[] = [];
    const updated: ShoppingItem[] = [];
    const reopened: ShoppingItem[] = [];
    const bought: ShoppingItem[] = [];
    const unbought: ShoppingItem[] = [];
    const removed: string[] = [];
    let clearedCount = 0;
    const historyRecorded: string[] = [];
    const notFound: string[] = [];
    const conflicts: string[] = [];

    for (const op of ops) {
      if (op.op === "add") {
        const trimmedName = op.name?.trim() ?? "";
        if (!trimmedName || !normalizeShoppingName(trimmedName)) {
          notFound.push(trimmedName || "(empty)");
          continue;
        }
        const res = this.applySingleShoppingAddSync({
          name: trimmedName,
          quantity: op.quantity,
          category: op.category,
          notes: op.notes,
          actor,
          sourceMsgId,
          nowIso: opts.nowIso,
          existingIds,
          snapshotBeforeTouch,
          markAdded,
        });
        if (res.kind === "created") added.push(res.item);
        else if (res.kind === "reopened") reopened.push(res.item);
        else updated.push(res.item);
      } else if (op.op === "buy") {
        const targetLabel = op.name?.trim() || op.id?.trim() || "";
        if (!targetLabel) {
          notFound.push("(empty)");
          continue;
        }
        const target = this.findShoppingItemForBuySync(op);
        if (!target) {
          notFound.push(targetLabel);
          continue;
        }
        snapshotBeforeTouch(target);
        this.ctx.storage.sql.exec(
          `UPDATE shopping_items
           SET status = 'bought',
               bought_at = ?,
               bought_by = ?,
               updated_at = ?
           WHERE id = ?`,
          opts.nowIso,
          actor,
          opts.nowIso,
          target.id
        );
        this.upsertShoppingHistorySync({
          name: target.name,
          normalizedName: target.normalized_name,
          category: toValidShoppingCategory(target.category),
          quantity: target.quantity ?? undefined,
          incrementBuyCount: true,
          timestamp: opts.nowIso,
        });
        bought.push(parseShoppingItemRow(this.getShoppingRowByIdSync(target.id)!));
      } else if (op.op === "unbuy") {
        const targetLabel = op.name?.trim() || op.id?.trim() || "";
        if (!targetLabel) {
          notFound.push("(empty)");
          continue;
        }
        const target = this.findShoppingItemByIdOrNameSync(op, "bought");
        if (!target) {
          notFound.push(targetLabel);
          continue;
        }
        snapshotBeforeTouch(target);
        this.ctx.storage.sql.exec(
          `UPDATE shopping_items
           SET status = 'open',
               bought_at = NULL,
               bought_by = NULL,
               updated_at = ?
           WHERE id = ?`,
          opts.nowIso,
          target.id
        );
        unbought.push(parseShoppingItemRow(this.getShoppingRowByIdSync(target.id)!));
      } else if (op.op === "update") {
        const res = this.applySingleShoppingUpdateSync({
          id: op.id,
          name: op.name,
          quantity: op.quantity,
          category: op.category,
          notes: op.notes,
          actor,
          nowIso: opts.nowIso,
          snapshotBeforeTouch,
        });
        if (!res.ok) {
          if (res.code === "not_found") notFound.push(op.id);
          else conflicts.push(op.id);
        } else {
          updated.push(res.item);
        }
      } else if (op.op === "remove") {
        const targetLabel = op.name?.trim() || op.id?.trim() || "";
        if (!targetLabel) {
          notFound.push("(empty)");
          continue;
        }
        const target = this.findShoppingItemByIdOrNameSync(op);
        if (!target) {
          notFound.push(targetLabel);
          continue;
        }
        snapshotBeforeTouch(target);
        this.ctx.storage.sql.exec(
          "DELETE FROM shopping_items WHERE id = ?",
          target.id
        );
        existingIds.delete(target.id);
        removed.push(target.id);
      } else if (op.op === "clear_bought") {
        const boughtRows = this.ctx.storage.sql
          .exec<ShoppingItemRow>(
            "SELECT id, name, normalized_name, quantity, category, notes, status, added_by, bought_at, bought_by, source_msg_id, created_at, updated_at FROM shopping_items WHERE status = 'bought'"
          )
          .toArray();
        for (const r of boughtRows) {
          snapshotBeforeTouch(r);
          existingIds.delete(r.id);
        }
        if (boughtRows.length > 0) {
          this.ctx.storage.sql.exec(
            "DELETE FROM shopping_items WHERE status = 'bought'"
          );
        }
        clearedCount += boughtRows.length;
      } else if (op.op === "record_history") {
        const trimmedName = op.name?.trim() ?? "";
        const norm = normalizeShoppingName(trimmedName);
        if (!trimmedName || !norm) continue;
        const resolvedCat = this.resolveShoppingCategorySync(
          trimmedName,
          norm,
          op.category
        );
        this.upsertShoppingHistorySync({
          name: trimmedName,
          normalizedName: norm,
          category: resolvedCat,
          quantity:
            op.quantity === undefined
              ? undefined
              : op.quantity === null
                ? null
                : op.quantity.trim() || undefined,
          incrementBuyCount: true,
          timestamp: opts.nowIso,
        });
        historyRecorded.push(trimmedName);
      }
    }

    return {
      added,
      updated,
      reopened,
      bought,
      unbought,
      removed,
      clearedCount,
      historyRecorded,
      notFound,
      conflicts,
      undoSnapshot: {
        previousItems,
        addedItemIds,
      },
    };
  }

  async listShopping(options?: {
    status?: "open" | "bought" | "all";
    historyLimit?: number;
  }): Promise<{
    open: ShoppingItem[];
    bought: ShoppingItem[];
    history: ShoppingHistoryItem[];
  }> {
    const status = options?.status ?? "all";
    const open =
      status === "bought"
        ? []
        : sortOpenShoppingItems(
            this.ctx.storage.sql
              .exec<ShoppingItemRow>(
                "SELECT id, name, normalized_name, quantity, category, notes, status, added_by, bought_at, bought_by, source_msg_id, created_at, updated_at FROM shopping_items WHERE status = 'open'"
              )
              .toArray()
              .map(parseShoppingItemRow)
          );

    const bought =
      status === "open"
        ? []
        : this.ctx.storage.sql
            .exec<ShoppingItemRow>(
              "SELECT id, name, normalized_name, quantity, category, notes, status, added_by, bought_at, bought_by, source_msg_id, created_at, updated_at FROM shopping_items WHERE status = 'bought' ORDER BY bought_at DESC, updated_at DESC"
            )
            .toArray()
            .map(parseShoppingItemRow);

    const historyLimit = Math.max(
      0,
      Math.min(options?.historyLimit ?? 250, 500)
    );
    const history =
      historyLimit === 0
        ? []
        : this.ctx.storage.sql
            .exec<ShoppingHistoryRow>(
              "SELECT normalized_name, display_name, category, default_quantity, buy_count, last_bought_at FROM shopping_history ORDER BY buy_count DESC, last_bought_at DESC LIMIT ?",
              historyLimit
            )
            .toArray()
            .map(parseShoppingHistoryRow);

    return { open, bought, history };
  }

  async upsertShoppingItem(input: {
    name: string;
    quantity?: string | null;
    category?: ShoppingCategory | null;
    notes?: string | null;
    actor?: string | null;
    sourceMsgId?: string | null;
    nowIso?: string;
  }): Promise<{
    item: ShoppingItem;
    action: "created" | "updated" | "reopened";
  }> {
    const trimmedName = input.name.trim();
    if (!trimmedName || !normalizeShoppingName(trimmedName)) {
      throw new Error("Shopping item name cannot be empty.");
    }
    const nowIso = input.nowIso ?? new Date().toISOString();
    let res!: { item: ShoppingItem; kind: "created" | "updated" | "reopened" };

    this.ctx.storage.transactionSync(() => {
      const existingIds = new Set(
        this.ctx.storage.sql
          .exec<{ id: string }>("SELECT id FROM shopping_items")
          .toArray()
          .map((r) => r.id)
      );
      res = this.applySingleShoppingAddSync({
        name: trimmedName,
        quantity: input.quantity,
        category: input.category,
        notes: input.notes,
        actor: input.actor?.trim() || null,
        sourceMsgId: input.sourceMsgId?.trim() || null,
        nowIso,
        existingIds,
      });
    });

    await this.recordAudit(
      input.actor?.trim() || "user",
      `shopping_${res.kind}`,
      res.item.id,
      res.item.name
    );

    return { item: res.item, action: res.kind };
  }

  async updateShoppingItem(
    id: string,
    patch: {
      name?: string;
      quantity?: string | null;
      category?: ShoppingCategory;
      notes?: string | null;
      status?: ShoppingStatus;
    },
    actor?: string | null,
    nowIso?: string
  ): Promise<
    | { ok: true; item: ShoppingItem }
    | { ok: false; code: "not_found" | "conflict"; error: string }
  > {
    const effectiveNowIso = nowIso ?? new Date().toISOString();
    let res!:
      | { ok: true; item: ShoppingItem }
      | { ok: false; code: "not_found" | "conflict"; error: string };

    this.ctx.storage.transactionSync(() => {
      res = this.applySingleShoppingUpdateSync({
        id,
        name: patch.name,
        quantity: patch.quantity,
        category: patch.category,
        notes: patch.notes,
        status: patch.status,
        actor: actor?.trim() || null,
        nowIso: effectiveNowIso,
      });
    });

    if (res.ok) {
      await this.recordAudit(
        actor?.trim() || "user",
        "shopping_updated",
        res.item.id,
        res.item.name
      );
    }

    return res;
  }

  async deleteShoppingItem(id: string): Promise<{ deleted: boolean }> {
    const existing = this.getShoppingRowByIdSync(id);
    if (!existing) return { deleted: false };
    this.ctx.storage.sql.exec("DELETE FROM shopping_items WHERE id = ?", id);
    return { deleted: true };
  }

  async clearBoughtShoppingItems(): Promise<{ deletedCount: number }> {
    let deletedCount = 0;
    this.ctx.storage.transactionSync(() => {
      deletedCount = this.ctx.storage.sql
        .exec<{ c: number }>(
          "SELECT COUNT(*) AS c FROM shopping_items WHERE status = 'bought'"
        )
        .one().c;
      if (deletedCount > 0) {
        this.ctx.storage.sql.exec(
          "DELETE FROM shopping_items WHERE status = 'bought'"
        );
      }
    });
    return { deletedCount };
  }

  async applyShoppingOps(
    ops: ShoppingOp[],
    opts?: {
      actor?: string | null;
      sourceMsgId?: string | null;
      nowIso?: string;
    }
  ): Promise<ShoppingBatchResult> {
    const nowIso = opts?.nowIso ?? new Date().toISOString();
    let result!: ShoppingBatchResult;

    this.ctx.storage.transactionSync(() => {
      result = this.applyShoppingOpsInTransaction(ops, {
        actor: opts?.actor,
        sourceMsgId: opts?.sourceMsgId,
        nowIso,
      });
    });

    return result;
  }

  async commitShoppingOpsWithUndo(input: {
    ops: ShoppingOp[];
    summary: string;
    actor?: string | null;
    sourceMsgId?: string | null;
    nowIso?: string;
  }): Promise<ShoppingBatchResult & { mutationId: string }> {
    const nowIso = input.nowIso ?? new Date().toISOString();
    const mutationId = crypto.randomUUID().slice(0, 12);
    let result!: ShoppingBatchResult;

    this.ctx.storage.transactionSync(() => {
      result = this.applyShoppingOpsInTransaction(input.ops, {
        actor: input.actor,
        sourceMsgId: input.sourceMsgId,
        nowIso,
      });
      this.ctx.storage.sql.exec(
        `INSERT INTO mutation_log (
           id, summary, previous_nodes, added_node_ids, added_edges,
           calendar_snapshot, todo_snapshot, shopping_snapshot, undone, created_at
         )
         VALUES (?, ?, '[]', '[]', '[]', '{}', '{}', ?, 0, ?)`,
        mutationId,
        input.summary,
        JSON.stringify(result.undoSnapshot),
        nowIso
      );
    });

    await this.recordAudit(
      input.actor?.trim() || resolveAppName(this.env),
      "commit_shopping_ops",
      mutationId,
      input.summary
    );

    return { ...result, mutationId };
  }

  async ensureLegacyShoppingMigrated(): Promise<{
    alreadyMigrated: boolean;
    convertedToAsset: number;
    migratedToShopping: number;
    deletedItems: number;
  }> {
    const already = await this.ctx.storage.get<boolean>(
      MIGRATED_SHOPPING_ITEMS_KEY
    );
    if (already) {
      return {
        alreadyMigrated: true,
        convertedToAsset: 0,
        migratedToShopping: 0,
        deletedItems: 0,
      };
    }

    let convertedToAsset = 0;
    let migratedToShopping = 0;
    let deletedItems = 0;
    const nowIso = new Date().toISOString();

    this.ctx.storage.transactionSync(() => {
      const itemRows = this.ctx.storage.sql
        .exec<NodeRow>(
          "SELECT id, type, label, props, source_msg_id, updated_at FROM nodes WHERE type = 'Item'"
        )
        .toArray();

      if (itemRows.length === 0) return;

      const kitItemIds = new Set<string>();
      for (const r of this.ctx.storage.sql
        .exec<{ id: string }>("SELECT DISTINCT node_id AS id FROM calendar_links")
        .toArray()) {
        kitItemIds.add(r.id);
      }
      for (const r of this.ctx.storage.sql
        .exec<{ id: string }>("SELECT DISTINCT node_id AS id FROM todo_links")
        .toArray()) {
        kitItemIds.add(r.id);
      }
      for (const r of this.ctx.storage.sql
        .exec<{ id: string }>(
          "SELECT source_id AS id FROM edges WHERE relation = 'REQUIRES' UNION SELECT target_id AS id FROM edges WHERE relation = 'REQUIRES'"
        )
        .toArray()) {
        kitItemIds.add(r.id);
      }

      const existingIds = new Set(
        this.ctx.storage.sql
          .exec<{ id: string }>("SELECT id FROM shopping_items")
          .toArray()
          .map((r) => r.id)
      );

      for (const row of itemRows) {
        if (kitItemIds.has(row.id)) {
          this.ctx.storage.sql.exec(
            "UPDATE nodes SET type = 'Asset' WHERE id = ?",
            row.id
          );
          convertedToAsset++;
          continue;
        }

        const node = parseNodeRow(row);
        if (isOnShoppingList(node)) {
          const name = node.label.trim();
          if (name && normalizeShoppingName(name)) {
            const rawQty = node.props.quantity;
            const quantity =
              rawQty !== undefined && rawQty !== null
                ? String(rawQty).trim() || undefined
                : undefined;
            const rawNotes = node.props.notes;
            const notes =
              rawNotes !== undefined && rawNotes !== null
                ? String(rawNotes).trim() || undefined
                : undefined;
            const explicitCategory =
              typeof node.props.category === "string"
                ? toValidShoppingCategory(node.props.category)
                : null;
            const itemTs = node.updated_at || nowIso;

            this.applySingleShoppingAddSync({
              name,
              quantity,
              category: explicitCategory,
              notes,
              actor: null,
              sourceMsgId: node.source_msg_id,
              createdAt: itemTs,
              nowIso: itemTs,
              existingIds,
            });
            migratedToShopping++;
          }
        }

        this.ctx.storage.sql.exec(
          "DELETE FROM edges WHERE source_id = ? OR target_id = ?",
          row.id,
          row.id
        );
        this.ctx.storage.sql.exec("DELETE FROM nodes WHERE id = ?", row.id);
        deletedItems++;
      }
    });

    await this.ctx.storage.put(MIGRATED_SHOPPING_ITEMS_KEY, true);
    return {
      alreadyMigrated: false,
      convertedToAsset,
      migratedToShopping,
      deletedItems,
    };
  }

  // ---- First-Class Timed & Recurring Reminders ----

  private getNextReminderFireMsSync(): number | null {
    const row = this.ctx.storage.sql
      .exec<{ next_ms: number | null }>(
        "SELECT MIN(fire_at_ms) AS next_ms FROM reminders WHERE status = 'scheduled'"
      )
      .toArray()[0];
    return typeof row?.next_ms === "number" && Number.isFinite(row.next_ms)
      ? row.next_ms
      : null;
  }

  private getReminderRowByIdSync(id: string): ReminderItem | null {
    const row = this.ctx.storage.sql
      .exec<ReminderRow>("SELECT * FROM reminders WHERE id = ?", id)
      .toArray()[0];
    return row ? parseReminderRow(row) : null;
  }

  private resolveReminderRecipientSync(
    raw: string | null | undefined,
    fallbackPersonId: string | null
  ): string | null {
    if (raw === undefined) {
      return fallbackPersonId ? normalizeCanonicalNodeId(fallbackPersonId, "Person") : null;
    }
    if (raw === null) return null;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.toLowerCase() === "household" || trimmed.toLowerCase() === "all" || trimmed.toLowerCase() === "everyone") {
      return null;
    }
    if (trimmed.toLowerCase() === "me" || trimmed.toLowerCase() === "mine" || trimmed.toLowerCase() === "self") {
      return fallbackPersonId ? normalizeCanonicalNodeId(fallbackPersonId, "Person") : null;
    }
    if (trimmed.toLowerCase().startsWith("person:")) {
      return normalizeCanonicalNodeId(trimmed, "Person");
    }
    // Try matching an existing Person node by label (case-insensitive)
    const lower = trimmed.toLowerCase();
    const personNodes = this.ctx.storage.sql
      .exec<{ id: string; label: string }>("SELECT id, label FROM nodes WHERE type = 'Person'")
      .toArray();
    const exact = personNodes.find((p) => p.label.toLowerCase() === lower);
    if (exact) return exact.id;
    const firstMatch = personNodes.find(
      (p) => p.label.toLowerCase().split(/\s+/)[0] === lower
    );
    if (firstMatch) return firstMatch.id;
    return normalizeCanonicalNodeId(trimmed, "Person");
  }

  /**
   * Notes on a reminder's chat messages (`reminder:<id>:<firedAtMs>:<recipient>`)
   * that it was answered, wherever that happened. A message whose snooze has
   * already run out keeps its answer: the reminder posted a new one since.
   */
  private recordReminderAnswerSync(
    reminderId: string,
    status: "done" | "snoozed",
    snoozedUntil: string | null,
    nowIso: string
  ): void {
    const prefix = `reminder:${reminderId}:`;
    this.ctx.storage.sql.exec(
      `INSERT INTO reminder_message_status (message_id, status, snoozed_until, answered_at)
       SELECT id, ?, ?, ? FROM conversation_messages WHERE id >= ? AND id < ?
       ON CONFLICT(message_id) DO UPDATE SET
         status = excluded.status, snoozed_until = excluded.snoozed_until, answered_at = excluded.answered_at
       WHERE reminder_message_status.snoozed_until > excluded.answered_at`,
      status,
      snoozedUntil,
      nowIso,
      prefix,
      `${prefix}\uffff`
    );
  }

  private findReminderByIdOrTitleSync(
    id: string | undefined,
    title: string | undefined,
    preferredStatuses?: ReminderStatus[]
  ): ReminderItem | null {
    const trimmedId = id?.trim();
    if (trimmedId) {
      const byId = this.getReminderRowByIdSync(trimmedId);
      if (byId) return byId;
    }
    const trimmedTitle = title?.trim();
    if (!trimmedTitle) return null;

    const norm = normalizeReminderTitle(trimmedTitle);
    const all = this.ctx.storage.sql
      .exec<ReminderRow>(
        "SELECT * FROM reminders WHERE status <> 'cancelled' ORDER BY CASE status WHEN 'fired' THEN 0 WHEN 'scheduled' THEN 1 ELSE 2 END, fire_at_ms ASC"
      )
      .toArray()
      .map(parseReminderRow);

    const pool =
      preferredStatuses && preferredStatuses.length > 0
        ? all.filter((r) => preferredStatuses.includes(r.status))
        : all;

    const exact = pool.find((r) => normalizeReminderTitle(r.title) === norm);
    if (exact) return exact;
    const contains = pool.find((r) => {
      const rn = normalizeReminderTitle(r.title);
      return rn.includes(norm) || norm.includes(rn);
    });
    return contains ?? null;
  }

  /**
   * The upcoming reminder an `add` is asking for again: same title, person and
   * repeat, from an earlier message (one message asking twice wants both).
   */
  private findRepeatedReminderSync(
    op: Extract<ReminderOp, { op: "add" }>,
    recipientId: string | null,
    rrule: string | null,
    sourceMsgId: string | null
  ): ReminderItem | null {
    if (op.separate) return null;
    const norm = normalizeReminderTitle(op.title);
    if (!norm) return null;
    return (
      this.ctx.storage.sql
        .exec<ReminderRow>(
          "SELECT * FROM reminders WHERE status = 'scheduled' AND recipient_person_id IS ? AND rrule IS ? ORDER BY created_at DESC",
          recipientId,
          rrule
        )
        .toArray()
        .map(parseReminderRow)
        .find(
          (r) =>
            normalizeReminderTitle(r.title) === norm &&
            !(sourceMsgId && r.source_msg_id === sourceMsgId)
        ) ?? null
    );
  }

  private applyReminderOpsInTransaction(
    ops: ReminderOp[],
    opts: {
      actorName: string;
      actorPersonId: string | null;
      sourceMsgId?: string | null;
      nowIso: string;
      defaultTimezone: string;
    }
  ): ReminderBatchResult {
    const nowMs = Date.parse(opts.nowIso) || Date.now();
    const added: ReminderItem[] = [];
    const updated: ReminderItem[] = [];
    const moved: ReminderItem[] = [];
    const completed: ReminderItem[] = [];
    const snoozed: ReminderItem[] = [];
    const cancelled: ReminderItem[] = [];
    const notFound: string[] = [];
    const errors: string[] = [];

    const previousById = new Map<string, ReminderItem>();
    const addedIds = new Set<string>();
    const existingIds = new Set<string>(
      this.ctx.storage.sql
        .exec<{ id: string }>("SELECT id FROM reminders")
        .toArray()
        .map((r) => r.id)
    );

    const snapshotBeforeTouch = (item: ReminderItem) => {
      if (!addedIds.has(item.id) && !previousById.has(item.id)) {
        previousById.set(item.id, { ...item });
      }
    };

    // Reminders set by this batch, so a second `add` in it is never taken for a repeat.
    const setHere = new Set<string>();

    for (const op of ops) {
      if (op.op === "add") {
        const title = op.title.trim();
        if (!title) {
          errors.push("Reminder title cannot be empty.");
          continue;
        }
        const tz = op.timezone?.trim() || opts.defaultTimezone || "Europe/London";
        const rrule =
          op.rrule === undefined || op.rrule === null || op.rrule.trim() === ""
            ? null
            : op.rrule.trim().replace(/^RRULE:/i, "");
        const resolved = resolveReminderFireTime(
          {
            in_minutes: op.in_minutes,
            local_date: op.local_date,
            local_time: op.local_time,
            fire_at: op.fire_at,
            rrule,
          },
          nowMs,
          tz
        );
        if (!resolved.ok) {
          errors.push(resolved.error);
          continue;
        }

        const recipientId = this.resolveReminderRecipientSync(
          op.recipient_person_id,
          opts.actorPersonId
        );
        const createdByPersonId = opts.actorPersonId
          ? normalizeCanonicalNodeId(opts.actorPersonId, "Person")
          : null;

        const repeated = this.findRepeatedReminderSync(op, recipientId, rrule, opts.sourceMsgId ?? null);
        if (repeated && !setHere.has(repeated.id)) {
          snapshotBeforeTouch(repeated);
          setHere.add(repeated.id);
          const item: ReminderItem = {
            ...repeated,
            notes: op.notes?.trim() || repeated.notes,
            fire_at: resolved.value.fireAtIso,
            fire_at_ms: resolved.value.fireAtMs,
            local_time: resolved.value.localTime,
            timezone: resolved.value.timezone,
            recurrence_start_date: rrule ? resolved.value.localDate : null,
            snoozed_until: null,
            source_msg_id: opts.sourceMsgId ?? repeated.source_msg_id,
            updated_at: opts.nowIso,
          };
          this.ctx.storage.sql.exec(
            `UPDATE reminders
             SET notes = ?, fire_at = ?, fire_at_ms = ?, local_time = ?, timezone = ?,
                 recurrence_start_date = ?, snoozed_until = NULL, source_msg_id = ?, updated_at = ?
             WHERE id = ?`,
            item.notes,
            item.fire_at,
            item.fire_at_ms,
            item.local_time,
            item.timezone,
            item.recurrence_start_date,
            item.source_msg_id,
            item.updated_at,
            item.id
          );
          moved.push(repeated);
          updated.push(item);
          continue;
        }

        const id = buildReminderId(title, existingIds);
        existingIds.add(id);
        addedIds.add(id);
        setHere.add(id);

        const item: ReminderItem = {
          id,
          title,
          notes: op.notes?.trim() || null,
          status: "scheduled",
          recipient_person_id: recipientId,
          created_by_person_id: createdByPersonId,
          created_by: opts.actorName || resolveAppName(this.env),
          fire_at: resolved.value.fireAtIso,
          fire_at_ms: resolved.value.fireAtMs,
          local_time: resolved.value.localTime,
          timezone: resolved.value.timezone,
          rrule,
          recurrence_start_date: rrule ? resolved.value.localDate : null,
          snoozed_until: null,
          snooze_count: 0,
          last_fired_at: null,
          source_msg_id: opts.sourceMsgId ?? null,
          created_at: opts.nowIso,
          updated_at: opts.nowIso,
        };

        this.ctx.storage.sql.exec(
          `INSERT INTO reminders (
             id, title, notes, status, recipient_person_id, created_by_person_id,
             created_by, fire_at, fire_at_ms, local_time, timezone, rrule,
             recurrence_start_date, snoozed_until, snooze_count, last_fired_at,
             source_msg_id, created_at, updated_at
           )
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          item.id,
          item.title,
          item.notes,
          item.status,
          item.recipient_person_id,
          item.created_by_person_id,
          item.created_by,
          item.fire_at,
          item.fire_at_ms,
          item.local_time,
          item.timezone,
          item.rrule,
          item.recurrence_start_date,
          item.snoozed_until,
          item.snooze_count,
          item.last_fired_at,
          item.source_msg_id,
          item.created_at,
          item.updated_at
        );
        added.push(item);
      } else if (op.op === "update") {
        const existing = this.getReminderRowByIdSync(op.id);
        if (!existing) {
          notFound.push(op.id);
          continue;
        }
        snapshotBeforeTouch(existing);

        const nextTitle = op.title?.trim() || existing.title;
        const nextNotes =
          op.notes === undefined
            ? existing.notes
            : op.notes === null || op.notes.trim() === ""
              ? null
              : op.notes.trim();
        const nextTz = op.timezone?.trim() || existing.timezone;
        const nextRrule =
          op.rrule === undefined
            ? existing.rrule
            : op.rrule === null || op.rrule.trim() === ""
              ? null
              : op.rrule.trim().replace(/^RRULE:/i, "");
        const nextRecipient =
          op.recipient_person_id === undefined
            ? existing.recipient_person_id
            : this.resolveReminderRecipientSync(
                op.recipient_person_id,
                opts.actorPersonId
              );

        let nextFireAt = existing.fire_at;
        let nextFireAtMs = existing.fire_at_ms;
        let nextLocalTime = existing.local_time;
        let nextRecStart = nextRrule ? existing.recurrence_start_date : null;
        let nextStatus: ReminderStatus = existing.status;
        let nextSnoozedUntil = existing.snoozed_until;

        const timeTouched =
          op.in_minutes !== undefined ||
          op.local_date !== undefined ||
          op.local_time !== undefined ||
          op.fire_at !== undefined ||
          op.timezone !== undefined ||
          (op.rrule !== undefined && nextRrule !== existing.rrule);

        if (timeTouched) {
          const existingLocal = localYmdAndTimeFromMs(existing.fire_at_ms, nextTz);
          const resolved = resolveReminderFireTime(
            {
              in_minutes: op.in_minutes,
              local_date:
                op.local_date ??
                (op.in_minutes === undefined && op.fire_at === undefined && op.local_time !== undefined
                  ? undefined
                  : op.in_minutes === undefined && op.fire_at === undefined
                    ? existingLocal.ymd
                    : undefined),
              local_time:
                op.local_time ??
                (op.in_minutes === undefined && op.fire_at === undefined
                  ? existing.local_time
                  : undefined),
              fire_at: op.fire_at,
              rrule: nextRrule,
            },
            nowMs,
            nextTz
          );
          if (!resolved.ok) {
            errors.push(resolved.error);
            continue;
          }
          nextFireAt = resolved.value.fireAtIso;
          nextFireAtMs = resolved.value.fireAtMs;
          nextLocalTime = resolved.value.localTime;
          nextRecStart = nextRrule ? resolved.value.localDate : null;
          nextStatus = "scheduled";
          nextSnoozedUntil = null;
        }

        const nextItem: ReminderItem = {
          ...existing,
          title: nextTitle,
          notes: nextNotes,
          status: nextStatus,
          recipient_person_id: nextRecipient,
          fire_at: nextFireAt,
          fire_at_ms: nextFireAtMs,
          local_time: nextLocalTime,
          timezone: nextTz,
          rrule: nextRrule,
          recurrence_start_date: nextRecStart,
          snoozed_until: nextSnoozedUntil,
          updated_at: opts.nowIso,
        };

        this.ctx.storage.sql.exec(
          `UPDATE reminders
           SET title = ?, notes = ?, status = ?, recipient_person_id = ?,
               fire_at = ?, fire_at_ms = ?, local_time = ?, timezone = ?,
               rrule = ?, recurrence_start_date = ?, snoozed_until = ?, updated_at = ?
           WHERE id = ?`,
          nextItem.title,
          nextItem.notes,
          nextItem.status,
          nextItem.recipient_person_id,
          nextItem.fire_at,
          nextItem.fire_at_ms,
          nextItem.local_time,
          nextItem.timezone,
          nextItem.rrule,
          nextItem.recurrence_start_date,
          nextItem.snoozed_until,
          nextItem.updated_at,
          nextItem.id
        );
        updated.push(nextItem);
      } else if (op.op === "done") {
        const target = this.findReminderByIdOrTitleSync(op.id, op.title, [
          "fired",
          "scheduled",
        ]);
        if (!target) {
          notFound.push(op.id ?? op.title ?? "unknown");
          continue;
        }
        snapshotBeforeTouch(target);
        this.recordReminderAnswerSync(target.id, "done", null, new Date(nowMs).toISOString());

        // If recurring and already rolled forward to a future occurrence after firing,
        // acknowledge cleanly without double-advancing or killing the series.
        if (target.rrule && target.status === "scheduled" && target.last_fired_at && !target.snoozed_until && target.fire_at_ms > nowMs) {
          const acked: ReminderItem = { ...target, updated_at: opts.nowIso };
          this.ctx.storage.sql.exec(
            "UPDATE reminders SET updated_at = ? WHERE id = ?",
            opts.nowIso,
            target.id
          );
          completed.push(acked);
          continue;
        }

        // If recurring and snoozed (or completing early before next fire), advance to next occurrence.
        if (target.rrule && target.status === "scheduled") {
          const next = computeNextRecurringReminderFire(
            { ...target, rrule: target.rrule },
            nowMs
          );
          if (!next.seriesEnded) {
            const rolled: ReminderItem = {
              ...target,
              fire_at: next.nextFireAtIso,
              fire_at_ms: next.nextFireAtMs,
              snoozed_until: null,
              status: "scheduled",
              updated_at: opts.nowIso,
            };
            this.ctx.storage.sql.exec(
              `UPDATE reminders
               SET fire_at = ?, fire_at_ms = ?, snoozed_until = NULL, status = 'scheduled', updated_at = ?
               WHERE id = ?`,
              rolled.fire_at,
              rolled.fire_at_ms,
              opts.nowIso,
              target.id
            );
            completed.push(rolled);
            continue;
          }
        }

        const doneItem: ReminderItem = {
          ...target,
          status: "done",
          snoozed_until: null,
          updated_at: opts.nowIso,
        };
        this.ctx.storage.sql.exec(
          "UPDATE reminders SET status = 'done', snoozed_until = NULL, updated_at = ? WHERE id = ?",
          opts.nowIso,
          target.id
        );
        completed.push(doneItem);
      } else if (op.op === "snooze") {
        const target = this.findReminderByIdOrTitleSync(op.id, op.title, [
          "fired",
          "scheduled",
        ]);
        if (!target) {
          notFound.push(op.id ?? op.title ?? "unknown");
          continue;
        }
        snapshotBeforeTouch(target);

        const snz = computeSnoozeFireTime(nowMs, target.timezone, {
          minutes: op.minutes,
          untilTomorrow: op.until_tomorrow,
        });
        const snoozedItem: ReminderItem = {
          ...target,
          status: "scheduled",
          fire_at: snz.fireAtIso,
          fire_at_ms: snz.fireAtMs,
          snoozed_until: snz.fireAtIso,
          snooze_count: target.snooze_count + 1,
          updated_at: opts.nowIso,
        };
        this.ctx.storage.sql.exec(
          `UPDATE reminders
           SET status = 'scheduled', fire_at = ?, fire_at_ms = ?,
               snoozed_until = ?, snooze_count = ?, updated_at = ?
           WHERE id = ?`,
          snoozedItem.fire_at,
          snoozedItem.fire_at_ms,
          snoozedItem.snoozed_until,
          snoozedItem.snooze_count,
          opts.nowIso,
          target.id
        );
        this.recordReminderAnswerSync(target.id, "snoozed", snz.fireAtIso, new Date(nowMs).toISOString());
        snoozed.push(snoozedItem);
      } else if (op.op === "cancel") {
        const target = this.findReminderByIdOrTitleSync(op.id, op.title, [
          "fired",
          "scheduled",
          "done",
        ]);
        if (!target) {
          notFound.push(op.id ?? op.title ?? "unknown");
          continue;
        }
        snapshotBeforeTouch(target);

        const cancelledItem: ReminderItem = {
          ...target,
          status: "cancelled",
          snoozed_until: null,
          updated_at: opts.nowIso,
        };
        this.ctx.storage.sql.exec(
          "UPDATE reminders SET status = 'cancelled', snoozed_until = NULL, updated_at = ? WHERE id = ?",
          opts.nowIso,
          target.id
        );
        cancelled.push(cancelledItem);
      }
    }

    return {
      added,
      updated,
      moved,
      completed,
      snoozed,
      cancelled,
      notFound,
      errors,
      undoSnapshot: {
        previousReminders: Array.from(previousById.values()),
        addedReminderIds: Array.from(addedIds),
      },
    };
  }

  async listReminders(opts?: {
    status?: "upcoming" | ReminderStatus | "all";
    recipientPersonId?: string | null;
    includeHousehold?: boolean;
  }): Promise<ReminderItem[]> {
    const status = opts?.status ?? "upcoming";
    let sql = "SELECT * FROM reminders";
    const where: string[] = [];
    const params: SqlStorageValue[] = [];

    if (status === "upcoming") {
      where.push("status IN ('fired', 'scheduled')");
    } else if (status !== "all") {
      where.push("status = ?");
      params.push(status);
    } else {
      where.push("status <> 'cancelled'");
    }

    if (opts?.recipientPersonId === "household") {
      where.push("recipient_person_id IS NULL");
    } else if (opts?.recipientPersonId) {
      const norm = normalizeCanonicalNodeId(opts.recipientPersonId, "Person");
      if (opts.includeHousehold !== false) {
        where.push("(recipient_person_id = ? OR recipient_person_id IS NULL)");
        params.push(norm);
      } else {
        where.push("recipient_person_id = ?");
        params.push(norm);
      }
    }

    if (where.length > 0) {
      sql += ` WHERE ${where.join(" AND ")}`;
    }
    sql +=
      " ORDER BY CASE status WHEN 'fired' THEN 0 WHEN 'scheduled' THEN 1 WHEN 'done' THEN 2 ELSE 3 END, fire_at_ms ASC";

    return this.ctx.storage.sql
      .exec<ReminderRow>(sql, ...params)
      .toArray()
      .map(parseReminderRow);
  }

  async getReminder(id: string): Promise<ReminderItem | null> {
    return this.getReminderRowByIdSync(id);
  }

  async applyReminderOps(
    ops: ReminderOp[],
    opts?: {
      actorName?: string;
      actorPersonId?: string | null;
      sourceMsgId?: string | null;
      nowIso?: string;
    }
  ): Promise<ReminderBatchResult> {
    const config = await this.getHouseholdConfig();
    const nowIso = opts?.nowIso ?? new Date().toISOString();
    let result!: ReminderBatchResult;

    this.ctx.storage.transactionSync(() => {
      result = this.applyReminderOpsInTransaction(ops, {
        actorName: opts?.actorName ?? resolveAppName(this.env),
        actorPersonId: opts?.actorPersonId ?? null,
        sourceMsgId: opts?.sourceMsgId ?? null,
        nowIso,
        defaultTimezone: config.timezone || "Europe/London",
      });
    });

    await this.syncNextAlarm();
    return result;
  }

  async commitReminderOpsWithUndo(input: {
    ops: ReminderOp[];
    summary: string;
    actorName?: string;
    actorPersonId?: string | null;
    sourceMsgId?: string | null;
    nowIso?: string;
  }): Promise<ReminderBatchResult & { mutationId: string }> {
    const config = await this.getHouseholdConfig();
    const nowIso = input.nowIso ?? new Date().toISOString();
    const mutationId = crypto.randomUUID().slice(0, 12);
    let result!: ReminderBatchResult;

    this.ctx.storage.transactionSync(() => {
      result = this.applyReminderOpsInTransaction(input.ops, {
        actorName: input.actorName ?? resolveAppName(this.env),
        actorPersonId: input.actorPersonId ?? null,
        sourceMsgId: input.sourceMsgId ?? null,
        nowIso,
        defaultTimezone: config.timezone || "Europe/London",
      });
      this.ctx.storage.sql.exec(
        `INSERT INTO mutation_log (
           id, summary, previous_nodes, added_node_ids, added_edges,
           calendar_snapshot, todo_snapshot, shopping_snapshot, reminder_snapshot, undone, created_at
         )
         VALUES (?, ?, '[]', '[]', '[]', '{}', '{}', '{}', ?, 0, ?)`,
        mutationId,
        input.summary,
        JSON.stringify(result.undoSnapshot),
        nowIso
      );
    });

    await this.syncNextAlarm();
    await this.recordAudit(
      input.actorName?.trim() || resolveAppName(this.env),
      "commit_reminder_ops",
      mutationId,
      input.summary
    );

    return { ...result, mutationId };
  }

  async createReminder(input: {
    title: string;
    fire_at?: string;
    local_date?: string;
    local_time?: string;
    in_minutes?: number;
    timezone?: string;
    rrule?: string | null;
    recipient_person_id?: string | null;
    notes?: string | null;
    actorName?: string;
    actorPersonId?: string | null;
    nowIso?: string;
  }): Promise<{ ok: true; reminder: ReminderItem } | { ok: false; error: string }> {
    const res = await this.applyReminderOps(
      [
        {
          op: "add",
          // The app's form and `/remind` ask for a new reminder outright.
          separate: true,
          title: input.title,
          fire_at: input.fire_at,
          local_date: input.local_date,
          local_time: input.local_time,
          in_minutes: input.in_minutes,
          timezone: input.timezone,
          rrule: input.rrule,
          recipient_person_id: input.recipient_person_id,
          notes: input.notes,
        },
      ],
      {
        actorName: input.actorName ?? "App",
        actorPersonId: input.actorPersonId ?? null,
        nowIso: input.nowIso,
      }
    );
    if (res.added[0]) {
      return { ok: true, reminder: res.added[0] };
    }
    return { ok: false, error: res.errors[0] ?? "Failed to create reminder." };
  }

  async updateReminder(
    id: string,
    patch: {
      title?: string;
      fire_at?: string;
      local_date?: string;
      local_time?: string;
      in_minutes?: number;
      timezone?: string;
      rrule?: string | null;
      recipient_person_id?: string | null;
      notes?: string | null;
      actorName?: string;
      actorPersonId?: string | null;
      nowIso?: string;
    }
  ): Promise<{ ok: true; reminder: ReminderItem } | { ok: false; error: string; notFound?: boolean }> {
    const res = await this.applyReminderOps(
      [
        {
          op: "update",
          id,
          ...(patch.title !== undefined ? { title: patch.title } : {}),
          ...(patch.fire_at !== undefined ? { fire_at: patch.fire_at } : {}),
          ...(patch.local_date !== undefined ? { local_date: patch.local_date } : {}),
          ...(patch.local_time !== undefined ? { local_time: patch.local_time } : {}),
          ...(patch.in_minutes !== undefined ? { in_minutes: patch.in_minutes } : {}),
          ...(patch.timezone !== undefined ? { timezone: patch.timezone } : {}),
          ...(patch.rrule !== undefined ? { rrule: patch.rrule } : {}),
          ...(patch.recipient_person_id !== undefined
            ? { recipient_person_id: patch.recipient_person_id }
            : {}),
          ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
        },
      ],
      {
        actorName: patch.actorName ?? "App",
        actorPersonId: patch.actorPersonId ?? null,
        nowIso: patch.nowIso,
      }
    );
    if (res.updated[0]) return { ok: true, reminder: res.updated[0] };
    if (res.notFound.length > 0) {
      return { ok: false, error: "Reminder not found.", notFound: true };
    }
    return { ok: false, error: res.errors[0] ?? "Failed to update reminder." };
  }

  async completeReminder(
    id: string,
    opts?: { actorName?: string; actorPersonId?: string | null; nowIso?: string }
  ): Promise<{ ok: true; reminder: ReminderItem } | { ok: false; error: string; notFound?: boolean }> {
    const res = await this.applyReminderOps([{ op: "done", id }], opts);
    if (res.completed[0]) return { ok: true, reminder: res.completed[0] };
    return { ok: false, error: "Reminder not found.", notFound: true };
  }

  async snoozeReminder(
    id: string,
    opts?: {
      minutes?: number;
      untilTomorrow?: boolean;
      actorName?: string;
      actorPersonId?: string | null;
      nowIso?: string;
    }
  ): Promise<{ ok: true; reminder: ReminderItem } | { ok: false; error: string; notFound?: boolean }> {
    const res = await this.applyReminderOps(
      [
        {
          op: "snooze",
          id,
          ...(opts?.minutes !== undefined ? { minutes: opts.minutes } : {}),
          ...(opts?.untilTomorrow !== undefined
            ? { until_tomorrow: opts.untilTomorrow }
            : {}),
        },
      ],
      opts
    );
    if (res.snoozed[0]) return { ok: true, reminder: res.snoozed[0] };
    return { ok: false, error: "Reminder not found.", notFound: true };
  }

  async deleteReminder(
    id: string,
    opts?: { actorName?: string; actorPersonId?: string | null; nowIso?: string }
  ): Promise<{ deleted: boolean }> {
    const res = await this.applyReminderOps([{ op: "cancel", id }], opts);
    return { deleted: res.cancelled.length > 0 };
  }

  /**
   * Atomically claims all scheduled reminders due at or before `nowMs` (updating
   * SQLite state BEFORE external network calls so retries never spam-loop), then
   * delivers each ping to its target recipient(s) with Done / Snooze buttons.
   */
  async fireDueReminders(nowMs = Date.now()): Promise<{ firedCount: number; deliveredCount: number }> {
    const nowIso = new Date(nowMs).toISOString();
    const claimed: Array<{ reminder: ReminderItem; nextFireAtMs: number | null }> = [];

    this.ctx.storage.transactionSync(() => {
      const dueRows = this.ctx.storage.sql
        .exec<ReminderRow>(
          "SELECT * FROM reminders WHERE status = 'scheduled' AND fire_at_ms <= ? ORDER BY fire_at_ms ASC",
          nowMs
        )
        .toArray()
        .map(parseReminderRow);

      for (const r of dueRows) {
        if (r.rrule) {
          const next = computeNextRecurringReminderFire(
            { ...r, rrule: r.rrule },
            nowMs
          );
          if (!next.seriesEnded) {
            this.ctx.storage.sql.exec(
              `UPDATE reminders
               SET fire_at = ?, fire_at_ms = ?, last_fired_at = ?,
                   snoozed_until = NULL, updated_at = ?
               WHERE id = ?`,
              next.nextFireAtIso,
              next.nextFireAtMs,
              nowIso,
              nowIso,
              r.id
            );
            claimed.push({ reminder: r, nextFireAtMs: next.nextFireAtMs });
            continue;
          }
        }

        this.ctx.storage.sql.exec(
          `UPDATE reminders
           SET status = 'fired', last_fired_at = ?, snoozed_until = NULL, updated_at = ?
           WHERE id = ?`,
          nowIso,
          nowIso,
          r.id
        );
        claimed.push({ reminder: r, nextFireAtMs: null });
      }
    });

    if (claimed.length === 0) {
      return { firedCount: 0, deliveredCount: 0 };
    }

    const config = await this.getHouseholdConfig();
    const isEval = await this.isEvalFamily();
    let deliveredCount = 0;

    for (const { reminder, nextFireAtMs } of claimed) {
      const text = formatReminderPing(reminder, nextFireAtMs, nowMs);
      const buttons = [
        { id: `${REMINDER_DONE_PREFIX}${reminder.id}`, title: "Done" },
        { id: `${REMINDER_SNOOZE_1H_PREFIX}${reminder.id}`, title: "Snooze 1h" },
        { id: `${REMINDER_SNOOZE_TOMORROW_PREFIX}${reminder.id}`, title: "Tomorrow 9am" },
      ];

      if (isEval) {
        this.ctx.storage.sql.exec(
          `INSERT INTO eval_outbox (turn_id, kind, recipient_id, body, buttons, created_at)
           VALUES (NULL, 'reminder', ?, ?, ?, ?)`,
          reminder.recipient_person_id ?? "household",
          text,
          JSON.stringify(buttons),
          nowIso
        );
        deliveredCount++;
        continue;
      }

      const targets = selectReminderRecipients(config, reminder.recipient_person_id);
      const appName = resolveAppName(this.env);
      for (const recipient of targets) {
        if (recipient.channel === "app") {
          try {
            const { episode } = await this.resolveEpisode({
              channel: "app",
              senderId: recipient.recipientId,
              timestampIso: nowIso,
            });
            const msgId = `reminder:${reminder.id}:${nowMs}:${recipient.recipientId}`;
            await this.recordMessage({
              id: msgId,
              channel: "app",
              senderId: "kinbrain",
              senderName: appName,
              role: "assistant",
              text,
              createdAt: nowIso,
              episodeId: episode.id,
            });
            deliveredCount++;
            await this.sendPushToRecipient(recipient.recipientId, {
              title: appName,
              body: "You have a reminder.",
              url: "/app/",
              tag: `reminder-${reminder.id}`,
            });
          } catch (error) {
            console.error(
              JSON.stringify({
                message: "failed to deliver reminder ping",
                reminderId: reminder.id,
                channel: recipient.channel,
                error: error instanceof Error ? error.message : String(error),
              })
            );
          }
          continue;
        }
        if (recipient.channel !== "telegram") continue;
        try {
          await telegramAdapter.sendInteractiveButtons(
            recipient.recipientId,
            text,
            buttons,
            this.env
          );
          deliveredCount++;
        } catch (error) {
          console.error(
            JSON.stringify({
              message: "failed to deliver reminder ping",
              reminderId: reminder.id,
              channel: recipient.channel,
              error: error instanceof Error ? error.message : String(error),
            })
          );
        }
      }
    }

    return { firedCount: claimed.length, deliveredCount };
  }

  async runLegacyShoppingMigrationForTest(): Promise<{
    alreadyMigrated: boolean;
    convertedToAsset: number;
    migratedToShopping: number;
    deletedItems: number;
  }> {
    await this.ctx.storage.delete(MIGRATED_SHOPPING_ITEMS_KEY);
    return this.ensureLegacyShoppingMigrated();
  }

  async resolvePersonByNameOrId(input: {
    personId?: string;
    name?: string;
  }): Promise<GraphNode | null> {
    return this.resolvePersonSync(input);
  }

  async resolveRecipientForPerson(personId: string): Promise<{
    channel: string;
    recipientId: string;
    name?: string;
    personId?: string;
  } | null> {
    const trimmed = personId.trim();
    if (!trimmed) return null;

    const config = await this.getHouseholdConfig();
    const normalizedId = normalizeCanonicalNodeId(trimmed, "Person");
    // Exclude Telegram group/supergroup chat IDs (negative IDs) so personal DM heads-ups never leak into group chats.
    const dmRecipients = config.recipients.filter(
      (r) => !(r.channel === "telegram" && r.recipientId.startsWith("-"))
    );

    // 1. Direct personId link on recipient config (honouring member's primary channel if set)
    const directMatches = dmRecipients.filter(
      (r) =>
        r.personId &&
        (r.personId === trimmed ||
          normalizeCanonicalNodeId(r.personId, "Person") === normalizedId)
    );
    const preferred = config.primaryChannels?.[normalizedId];
    const directMatch =
      (preferred && preferred !== "none"
        ? directMatches.find((r) => r.channel === preferred)
        : undefined) ?? directMatches[0];
    if (directMatch) {
      return {
        channel: directMatch.channel,
        recipientId: directMatch.recipientId,
        ...(directMatch.name ? { name: directMatch.name } : {}),
        ...(directMatch.personId ? { personId: directMatch.personId } : {}),
      };
    }

    // 2. Fallback to matching Person node label against recipient.name
    //    (skipping recipients explicitly bound to a different personId)
    const personNode = this.resolvePersonSync({ personId: normalizedId });
    if (!personNode) return null;

    const labelLower = personNode.label.trim().toLowerCase();
    const firstToken = labelLower.split(/\s+/)[0] ?? "";
    const nameMatch = dmRecipients.find((r) => {
      if (
        r.personId?.trim() &&
        normalizeCanonicalNodeId(r.personId.trim(), "Person") !== normalizedId
      ) {
        return false;
      }
      if (!r.name?.trim()) return false;
      const rLower = r.name.trim().toLowerCase();
      return (
        rLower === labelLower ||
        labelLower.startsWith(`${rLower} `) ||
        rLower.startsWith(`${labelLower} `) ||
        (firstToken.length > 0 && rLower.split(/\s+/)[0] === firstToken)
      );
    });
    if (!nameMatch) return null;

    return {
      channel: nameMatch.channel,
      recipientId: nameMatch.recipientId,
      ...(nameMatch.name ? { name: nameMatch.name } : {}),
      ...(nameMatch.personId ? { personId: nameMatch.personId } : {}),
    };
  }

  // ---- Household Rate Limiter, Approval Mode & Audit Log ----

  async checkRateLimit(
    nowMs = Date.now()
  ): Promise<{ allowed: boolean; remaining: number; limit: number }> {
    const config = await this.getHouseholdConfig();
    const limit = config.rateLimitPerHour ?? 60;
    const windowStart = nowMs - 60 * 60 * 1000;

    this.ctx.storage.sql.exec(
      "DELETE FROM rate_limit_hits WHERE hit_ms < ?",
      windowStart
    );
    const current = this.ctx.storage.sql
      .exec<{ c: number }>("SELECT COUNT(*) AS c FROM rate_limit_hits")
      .one().c;

    if (current >= limit) {
      return { allowed: false, remaining: 0, limit };
    }

    this.ctx.storage.sql.exec(
      "INSERT INTO rate_limit_hits (hit_ms) VALUES (?)",
      nowMs
    );
    return { allowed: true, remaining: Math.max(0, limit - current - 1), limit };
  }

  // ── AI guardrails: usage metering, daily allowance, pause ──────────────────

  private async guardTimezone(): Promise<string> {
    const config = await this.getHouseholdConfig();
    return config.timezone || this.env.DEFAULT_TIMEZONE || "Europe/London";
  }

  private billableUsedOn(day: string): number {
    const row = this.ctx.storage.sql
      .exec<{ used: number | null }>(
        `SELECT SUM(MAX(input_tokens - cached_input_tokens, 0) + output_tokens) AS used
           FROM ai_usage_daily WHERE day = ?`,
        day
      )
      .toArray()[0];
    return row?.used ?? 0;
  }

  /** Adds one AI turn's tokens to today's row for its source. */
  async recordAiUsage(input: { source: AiUsageSource; usage: TokenUsage; nowMs: number }): Promise<void> {
    const day = localDay(input.nowMs, await this.guardTimezone());
    const u = input.usage;
    this.ctx.storage.sql.exec(
      `INSERT INTO ai_usage_daily (day, source, calls, input_tokens, cached_input_tokens, output_tokens)
         VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(day, source) DO UPDATE SET
         calls = calls + excluded.calls,
         input_tokens = input_tokens + excluded.input_tokens,
         cached_input_tokens = cached_input_tokens + excluded.cached_input_tokens,
         output_tokens = output_tokens + excluded.output_tokens`,
      day,
      input.source,
      Math.max(0, u.calls ?? 0),
      Math.max(0, u.inputTokens),
      Math.max(0, u.cachedInputTokens),
      Math.max(0, u.outputTokens)
    );
  }

  async getGuardSettings(): Promise<GuardSettings> {
    const stored = await this.ctx.storage.get<Partial<GuardSettings>>(GUARD_SETTINGS_KEY);
    return {
      dailyTokenAllowance:
        typeof stored?.dailyTokenAllowance === "number" &&
        Number.isFinite(stored.dailyTokenAllowance) &&
        stored.dailyTokenAllowance >= 0
          ? Math.floor(stored.dailyTokenAllowance)
          : null,
      paused: stored?.paused === true,
    };
  }

  // ---- Staff access transparency & consent-based support ----

  /** Records that Kinbrain staff (ops or legacy admin tools) touched this household. */
  async recordStaffAccess(input: { actor: string; action: string; detail?: string; nowMs?: number }): Promise<void> {
    this.ctx.storage.sql.exec(
      "INSERT INTO staff_access_log (id, at_ms, actor, action, detail) VALUES (?, ?, ?, ?, ?)",
      crypto.randomUUID(),
      input.nowMs ?? Date.now(),
      input.actor.slice(0, 200) || "unknown",
      input.action.slice(0, 200),
      (input.detail ?? "").slice(0, 500)
    );
  }

  async listStaffAccess(limit = 100): Promise<StaffAccessEntry[]> {
    const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
    return this.ctx.storage.sql
      .exec<{ id: string; at_ms: number; actor: string; action: string; detail: string }>(
        "SELECT id, at_ms, actor, action, detail FROM staff_access_log ORDER BY at_ms DESC LIMIT ?",
        safeLimit
      )
      .toArray()
      .map((r) => ({ id: r.id, atMs: r.at_ms, actor: r.actor, action: r.action, detail: r.detail }));
  }

  /** The active support grant, or null when there is none or it has expired. */
  async getSupportGrant(nowMs = Date.now()): Promise<SupportGrant | null> {
    const grant = await this.ctx.storage.get<SupportGrant>(SUPPORT_GRANT_KEY);
    if (!grant || grant.expiresAtMs <= nowMs) return null;
    return grant;
  }

  async grantSupportAccess(input: { grantedBy: string; hours: number; nowMs?: number }): Promise<SupportGrant> {
    const nowMs = input.nowMs ?? Date.now();
    const requested = Number.isFinite(input.hours) && input.hours > 0 ? input.hours : 24;
    const hours = Math.max(1, Math.min(SUPPORT_GRANT_MAX_HOURS, Math.ceil(requested)));
    const grant: SupportGrant = {
      grantedBy: input.grantedBy,
      grantedAtMs: nowMs,
      expiresAtMs: nowMs + hours * 3_600_000,
    };
    await this.ctx.storage.put(SUPPORT_GRANT_KEY, grant);
    return grant;
  }

  async revokeSupportAccess(): Promise<void> {
    await this.ctx.storage.delete(SUPPORT_GRANT_KEY);
  }

  /**
   * Omitted fields keep their value. `dailyTokenAllowance: null` goes back to the Worker default;
   * `0` means no limit for this household, whatever the default.
   */
  async setGuardSettings(input: Partial<GuardSettings>): Promise<GuardSettings> {
    const current = await this.getGuardSettings();
    const next: GuardSettings = {
      dailyTokenAllowance:
        input.dailyTokenAllowance === undefined
          ? current.dailyTokenAllowance
          : typeof input.dailyTokenAllowance === "number" &&
              Number.isFinite(input.dailyTokenAllowance) &&
              input.dailyTokenAllowance >= 0
            ? Math.floor(input.dailyTokenAllowance)
            : null,
      paused: input.paused === undefined ? current.paused : input.paused === true,
    };
    await this.ctx.storage.put(GUARD_SETTINGS_KEY, next);
    return next;
  }

  /**
   * Decides whether a chat message may reach the AI. Households on their own AI key are not
   * held to the allowance. `warn` is true once per day, the first time use reaches 80%.
   */
  async guardCheck(input: { nowMs: number; defaultDailyAllowance: number | null }): Promise<GuardCheckResult> {
    const settings = await this.getGuardSettings();
    const day = localDay(input.nowMs, await this.guardTimezone());
    const usedToday = this.billableUsedOn(day);
    const allowance = effectiveAllowance(settings.dailyTokenAllowance, input.defaultDailyAllowance);
    const stored = await this.getStoredAiConfig();
    const exempt = Boolean(stored?.encryptedApiKey || stored?.provider === "ollama");
    const base = { day, usedToday, allowance, exempt, warn: false };

    if (settings.paused) return { ...base, decision: "paused" };
    if (exempt || allowance === null) return { ...base, decision: "allow" };
    if (usedToday >= allowance) return { ...base, decision: "daily_limit" };
    if (usedToday >= allowance * WARN_FRACTION) {
      const warnedDay = await this.ctx.storage.get<string>(GUARD_WARNED_DAY_KEY);
      if (warnedDay !== day) {
        // Marked by markAllowanceWarned once the heads-up has actually been sent.
        return { ...base, decision: "allow", warn: true };
      }
    }
    return { ...base, decision: "allow" };
  }

  /** Records that today's 80% heads-up reached the household, so it isn't sent again. */
  async markAllowanceWarned(day: string): Promise<void> {
    await this.ctx.storage.put(GUARD_WARNED_DAY_KEY, day);
  }

  /** Usage for the ops console: the last `days` days by source, and today's total. */
  async getAiUsageReport(input: { nowMs: number; defaultDailyAllowance: number | null; days?: number }): Promise<{
    today: { day: string; used: number; allowance: number | null };
    days: Array<{
      day: string;
      source: string;
      calls: number;
      inputTokens: number;
      cachedInputTokens: number;
      outputTokens: number;
    }>;
    settings: GuardSettings;
  }> {
    const tz = await this.guardTimezone();
    const today = localDay(input.nowMs, tz);
    const span = Math.max(1, Math.min(90, input.days ?? 14));
    const since = localDay(input.nowMs - (span - 1) * 86_400_000, tz);
    const rows = this.ctx.storage.sql
      .exec<{
        day: string;
        source: string;
        calls: number;
        input_tokens: number;
        cached_input_tokens: number;
        output_tokens: number;
      }>(
        "SELECT * FROM ai_usage_daily WHERE day >= ? ORDER BY day DESC, source ASC",
        since
      )
      .toArray();
    const settings = await this.getGuardSettings();
    return {
      today: {
        day: today,
        used: this.billableUsedOn(today),
        allowance: effectiveAllowance(settings.dailyTokenAllowance, input.defaultDailyAllowance),
      },
      days: rows.map((r) => ({
        day: r.day,
        source: r.source,
        calls: r.calls,
        inputTokens: r.input_tokens,
        cachedInputTokens: r.cached_input_tokens,
        outputTokens: r.output_tokens,
      })),
      settings,
    };
  }

  async setApprovalMode(
    mode: ApprovalMode,
    actor: string
  ): Promise<HouseholdConfig> {
    const existing = await this.getHouseholdConfig();
    const nextConfig: HouseholdConfig = {
      ...existing,
      approvalMode: mode,
    };
    await this.ctx.storage.put(HOUSEHOLD_CONFIG_KEY, nextConfig);
    await this.recordAudit(actor, "set_approval_mode", "household_config", mode);
    return nextConfig;
  }

  async setMemberPrimaryChannel(
    personId: string,
    channel: PrimaryChannelChoice | null,
    actor: string
  ): Promise<HouseholdConfig> {
    const normalizedId = normalizeCanonicalNodeId(personId.trim(), "Person");
    const existing = await this.getHouseholdConfig();
    const nextPrimary: Record<string, PrimaryChannelChoice> = {
      ...(existing.primaryChannels ?? {}),
    };
    if (channel === null) {
      delete nextPrimary[normalizedId];
    } else {
      nextPrimary[normalizedId] = channel;
    }
    const nextConfig: HouseholdConfig = {
      ...existing,
      primaryChannels: nextPrimary,
    };
    await this.ctx.storage.put(HOUSEHOLD_CONFIG_KEY, nextConfig);
    await this.recordAudit(
      actor,
      "set_primary_channel",
      normalizedId,
      channel ?? "default"
    );
    return nextConfig;
  }

  async setHouseholdTheme(
    theme: ThemePreset,
    actor: string
  ): Promise<HouseholdConfig> {
    const valid: ThemePreset = (THEME_PRESETS as readonly string[]).includes(theme)
      ? theme
      : "ice";
    const existing = await this.getHouseholdConfig();
    const nextConfig: HouseholdConfig = {
      ...existing,
      theme: valid,
    };
    await this.ctx.storage.put(HOUSEHOLD_CONFIG_KEY, nextConfig);
    await this.recordAudit(actor, "set_household_theme", "household_config", valid);
    return nextConfig;
  }

  async getCustomIcon(): Promise<StoredCustomIcon | null> {
    return (await this.ctx.storage.get<StoredCustomIcon>(CUSTOM_ICON_KEY)) ?? null;
  }

  async getCustomIconMeta(): Promise<{ updatedAt: string; mimeType: string } | null> {
    const stored = await this.ctx.storage.get<StoredCustomIcon>(CUSTOM_ICON_KEY);
    if (!stored) return null;
    return { updatedAt: stored.updatedAt, mimeType: stored.mimeType };
  }

  async setCustomIcon(
    input: { mimeType: StoredCustomIcon["mimeType"]; dataBase64: string },
    actor: string
  ): Promise<StoredCustomIcon> {
    const record: StoredCustomIcon = {
      mimeType: input.mimeType,
      dataBase64: input.dataBase64,
      updatedAt: new Date().toISOString(),
    };
    await this.ctx.storage.put(CUSTOM_ICON_KEY, record);
    await this.recordAudit(actor, "set_custom_icon", "custom_icon", input.mimeType);
    return record;
  }

  async deleteCustomIcon(actor: string): Promise<boolean> {
    const existed = (await this.ctx.storage.get(CUSTOM_ICON_KEY)) !== undefined;
    await this.ctx.storage.delete(CUSTOM_ICON_KEY);
    if (existed) {
      await this.recordAudit(actor, "delete_custom_icon", "custom_icon");
    }
    return existed;
  }

  async recordAudit(
    actor: string,
    action: string,
    target?: string | null,
    details?: string | null
  ): Promise<void> {
    this.ctx.storage.sql.exec(
      `INSERT INTO audit_log (id, actor, action, target, details, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      crypto.randomUUID(),
      actor,
      action,
      target ?? null,
      details ? details.slice(0, 500) : null,
      new Date().toISOString()
    );
  }

  /**
   * Posts an assistant message into a member's in-app Chat thread and pushes a
   * notification. Idempotent per `msgId`: a repeat neither posts nor pushes again. Pending Confirm/Ignore cards need no
   * extra work: the app lists pending staged actions alongside the thread.
   */
  async deliverAppNotice(input: {
    recipientId: string;
    msgId: string;
    text: string;
    pushBody: string;
    pushTag: string;
    /** Shows an Undo button on the message until this mutation is undone. */
    undoMutationId?: string | null;
  }): Promise<void> {
    const nowIso = new Date().toISOString();
    const appName = resolveAppName(this.env);
    const { episode } = await this.resolveEpisode({
      channel: "app",
      senderId: input.recipientId,
      timestampIso: nowIso,
    });
    const isNew = await this.recordMessage({
      id: input.msgId,
      channel: "app",
      senderId: "kinbrain",
      senderName: appName,
      role: "assistant",
      text: input.text,
      createdAt: nowIso,
      episodeId: episode.id,
    });
    if (input.undoMutationId) {
      this.ctx.storage.sql.exec(
        "INSERT OR IGNORE INTO message_undo (message_id, mutation_id) VALUES (?, ?)",
        input.msgId,
        input.undoMutationId
      );
    }
    if (!isNew) return;
    await this.sendPushToRecipient(input.recipientId, {
      title: appName,
      body: input.pushBody,
      url: "/app/",
      tag: input.pushTag,
    });
  }

  /**
   * Delivers one recipient's daily briefing.
   * - `"app"`: posts the briefing straight into the member's in-app Chat thread
   *   (idempotent per day, no external messaging channel required).
   * - `"telegram"`: sends via Telegram with the 👎 footer.
   * Whatever was actually sent is recorded so 👎 mistake reporting can freeze it.
   */
  async deliverDailyBriefing(
    recipient: { channel: string; recipientId: string; name?: string },
    personalBriefing: string
  ): Promise<void> {
    const nowIso = new Date().toISOString();
    if (recipient.channel === "app") {
      const appName = resolveAppName(this.env);
      const { episode } = await this.resolveEpisode({
        channel: "app",
        senderId: recipient.recipientId,
        timestampIso: nowIso,
      });
      const msgId = `briefing:${nowIso.slice(0, 10)}:${recipient.recipientId}`;
      const isNew = await this.recordMessage({
        id: msgId,
        channel: "app",
        senderId: "kinbrain",
        senderName: appName,
        role: "assistant",
        text: personalBriefing,
        createdAt: nowIso,
        episodeId: episode.id,
      });
      // An alarm that runs again finds today's briefing already delivered.
      if (!isNew) return;
      await this.recordSentBriefing(recipient.recipientId, personalBriefing, nowIso, msgId);
      await this.sendPushToRecipient(recipient.recipientId, {
        title: appName,
        body: "Your morning briefing is ready.",
        url: "/app/",
        tag: `briefing-${nowIso.slice(0, 10)}`,
      });
      return;
    }
    if (recipient.channel === "telegram") {
      const footed = withFeedbackFooter(personalBriefing);
      const channelMsgId = await telegramAdapter.sendText(recipient.recipientId, footed, this.env);
      await this.recordSentBriefing(recipient.recipientId, footed, nowIso, channelMsgId || null);
    }
  }

  // ---- W3C Web Push (VAPID) subscriptions per app member ----

  async upsertPushSubscription(input: {
    recipientId: string;
    endpoint: string;
    p256dh: string;
    auth: string;
    userAgent?: string | null;
  }): Promise<{ ok: true; subscribedCount: number } | { ok: false; error: string }> {
    const recipientId = input.recipientId.trim();
    if (!recipientId) {
      return { ok: false, error: "recipientId is required." };
    }
    const validated = validatePushSubscriptionInput({
      endpoint: input.endpoint,
      p256dh: input.p256dh,
      auth: input.auth,
    });
    if (!validated.ok) {
      return { ok: false, error: validated.error };
    }
    const nowIso = new Date().toISOString();
    const userAgent = input.userAgent?.trim().slice(0, 240) || null;
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec(
        `INSERT INTO push_subscriptions (
           endpoint, recipient_id, p256dh, auth, user_agent, created_at, updated_at, last_error
         ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)
         ON CONFLICT(endpoint) DO UPDATE SET
           recipient_id = excluded.recipient_id,
           p256dh = excluded.p256dh,
           auth = excluded.auth,
           user_agent = excluded.user_agent,
           updated_at = excluded.updated_at,
           last_error = NULL`,
        validated.subscription.endpoint,
        recipientId,
        validated.subscription.p256dh,
        validated.subscription.auth,
        userAgent,
        nowIso,
        nowIso
      );
      // Cap at 10 active browser subscriptions per member, evicting oldest.
      this.ctx.storage.sql.exec(
        `DELETE FROM push_subscriptions
         WHERE recipient_id = ? AND endpoint NOT IN (
           SELECT endpoint FROM push_subscriptions
           WHERE recipient_id = ?
           ORDER BY updated_at DESC, endpoint DESC
           LIMIT 10
         )`,
        recipientId,
        recipientId
      );
    });
    return { ok: true, subscribedCount: await this.countPushSubscriptions(recipientId) };
  }

  async deletePushSubscription(input: {
    recipientId: string;
    endpoint: string;
  }): Promise<{ deleted: boolean; subscribedCount: number }> {
    const recipientId = input.recipientId.trim();
    const endpoint = input.endpoint.trim();
    const before = await this.countPushSubscriptions(recipientId);
    if (recipientId && endpoint) {
      this.ctx.storage.sql.exec(
        "DELETE FROM push_subscriptions WHERE recipient_id = ? AND endpoint = ?",
        recipientId,
        endpoint
      );
    }
    const after = await this.countPushSubscriptions(recipientId);
    return { deleted: after < before, subscribedCount: after };
  }

  async deletePushSubscriptionsForRecipient(recipientId: string): Promise<number> {
    const trimmed = recipientId.trim();
    if (!trimmed) return 0;
    const before = await this.countPushSubscriptions(trimmed);
    this.ctx.storage.sql.exec(
      "DELETE FROM push_subscriptions WHERE recipient_id = ?",
      trimmed
    );
    return before;
  }

  async countPushSubscriptions(recipientId: string): Promise<number> {
    const trimmed = recipientId.trim();
    if (!trimmed) return 0;
    const row = this.ctx.storage.sql
      .exec<{ cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM push_subscriptions WHERE recipient_id = ?",
        trimmed
      )
      .toArray()[0];
    return Number(row?.cnt ?? 0);
  }

  async checkAndRecordPushTestCooldown(
    recipientId: string,
    nowMs = Date.now(),
    cooldownMs = 60_000
  ): Promise<{ allowed: boolean; retryAfterSec: number }> {
    const key = `push_test_at:${recipientId.trim()}`;
    const lastMs = await this.ctx.storage.get<number>(key);
    if (typeof lastMs === "number" && nowMs - lastMs < cooldownMs) {
      const remainingMs = Math.max(1_000, cooldownMs - (nowMs - lastMs));
      return { allowed: false, retryAfterSec: Math.ceil(remainingMs / 1_000) };
    }
    await this.ctx.storage.put(key, nowMs);
    return { allowed: true, retryAfterSec: 0 };
  }

  async sendPushToRecipient(
    recipientId: string,
    payload: WebPushPayload
  ): Promise<{ attempted: number; delivered: number; removed: number }> {
    const trimmed = recipientId.trim();
    if (!trimmed) return { attempted: 0, delivered: 0, removed: 0 };
    if (await this.isEvalFamily()) return { attempted: 0, delivered: 0, removed: 0 };
    if (!(await isWebPushConfigured(this.env))) {
      return { attempted: 0, delivered: 0, removed: 0 };
    }

    // Belt-and-suspenders: never push to a revoked portal account.
    if (trimmed.startsWith("mobile:") && this.env.USER_ROUTING) {
      const email = trimmed.slice("mobile:".length);
      try {
        const portalUser = await getPortalUser(this.env, email);
        if (portalUser && portalUser.status === "revoked") {
          const removed = await this.deletePushSubscriptionsForRecipient(trimmed);
          return { attempted: 0, delivered: 0, removed };
        }
      } catch {
        // Non-fatal: proceed if KV lookup transiently fails.
      }
    }

    const rows = this.ctx.storage.sql
      .exec<{ endpoint: string; p256dh: string; auth: string }>(
        "SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE recipient_id = ? ORDER BY updated_at DESC",
        trimmed
      )
      .toArray();
    if (rows.length === 0) return { attempted: 0, delivered: 0, removed: 0 };

    let delivered = 0;
    let removed = 0;
    for (const row of rows) {
      try {
        const res = await sendWebPush({
          subscription: { endpoint: row.endpoint, p256dh: row.p256dh, auth: row.auth },
          payload,
          env: this.env,
        });
        const nowIso = new Date().toISOString();
        if (res.status === "delivered") {
          delivered++;
          this.ctx.storage.sql.exec(
            "UPDATE push_subscriptions SET last_success_at = ?, last_error = NULL WHERE endpoint = ?",
            nowIso,
            row.endpoint
          );
        } else if (res.status === "gone") {
          removed++;
          this.ctx.storage.sql.exec(
            "DELETE FROM push_subscriptions WHERE endpoint = ?",
            row.endpoint
          );
        } else {
          this.ctx.storage.sql.exec(
            "UPDATE push_subscriptions SET last_error = ? WHERE endpoint = ?",
            (res.error ?? "Push failed").slice(0, 240),
            row.endpoint
          );
          console.error(
            JSON.stringify({
              message: "web push delivery failed",
              httpStatus: res.httpStatus ?? null,
              error: res.error ?? "unknown",
            })
          );
        }
      } catch (error) {
        console.error(
          JSON.stringify({
            message: "web push unexpected error",
            error: error instanceof Error ? error.message : String(error),
          })
        );
      }
    }
    return { attempted: rows.length, delivered, removed };
  }

  // ---- 👎 Mistake reports (household-private; never sent to ops) ----

  async recordSentBriefing(
    recipientId: string,
    text: string,
    sentAtIso: string,
    channelMsgId: string | null = null
  ): Promise<void> {
    this.ctx.storage.sql.exec(
      "INSERT INTO sent_briefings (recipient_id, sent_at, text, channel_msg_id) VALUES (?, ?, ?, ?)",
      recipientId,
      sentAtIso,
      text,
      channelMsgId
    );
    this.ctx.storage.sql.exec(
      `DELETE FROM sent_briefings WHERE recipient_id = ? AND id NOT IN (
         SELECT id FROM sent_briefings WHERE recipient_id = ? ORDER BY sent_at DESC, id DESC LIMIT 7
       )`,
      recipientId,
      recipientId
    );
  }

  async latestSentBriefing(recipientId: string): Promise<{ sentAt: string; text: string } | null> {
    const row = this.ctx.storage.sql
      .exec<{ sent_at: string; text: string }>(
        "SELECT sent_at, text FROM sent_briefings WHERE recipient_id = ? ORDER BY sent_at DESC, id DESC LIMIT 1",
        recipientId
      )
      .toArray()[0];
    return row ? { sentAt: row.sent_at, text: row.text } : null;
  }

  /** The sent briefing whose channel message id is [channelMsgId], if it was one. */
  async sentBriefingByChannelId(
    recipientId: string,
    channelMsgId: string
  ): Promise<{ sentAt: string; text: string } | null> {
    const row = this.ctx.storage.sql
      .exec<{ sent_at: string; text: string }>(
        "SELECT sent_at, text FROM sent_briefings WHERE recipient_id = ? AND channel_msg_id = ? LIMIT 1",
        recipientId,
        channelMsgId
      )
      .toArray()[0];
    return row ? { sentAt: row.sent_at, text: row.text } : null;
  }

  /** Whether the latest briefing to this recipient has a known channel message id. */
  async latestSentBriefingHasChannelId(recipientId: string): Promise<boolean> {
    const row = this.ctx.storage.sql
      .exec<{ channel_msg_id: string | null }>(
        "SELECT channel_msg_id FROM sent_briefings WHERE recipient_id = ? ORDER BY sent_at DESC, id DESC LIMIT 1",
        recipientId
      )
      .toArray()[0];
    return !!row?.channel_msg_id;
  }

  async countSentBriefings(recipientId: string): Promise<number> {
    return (
      this.ctx.storage.sql
        .exec<{ c: number }>("SELECT COUNT(*) AS c FROM sent_briefings WHERE recipient_id = ?", recipientId)
        .toArray()[0]?.c ?? 0
    );
  }

  /** When Kinbrain last replied in chat to this sender (ISO), or null. */
  async lastAssistantReplyAt(channel: string, senderId: string): Promise<string | null> {
    return (
      this.ctx.storage.sql
        .exec<{ created_at: string }>(
          "SELECT created_at FROM conversation_messages WHERE channel = ? AND sender_id = ? AND role = 'assistant' ORDER BY created_at DESC LIMIT 1",
          channel,
          senderId
        )
        .toArray()[0]?.created_at ?? null
    );
  }

  private snapshotEventRows(where: string, ...args: (string | number)[]): Omit<SnapshotEvent, "role">[] {
    const rows = this.ctx.storage.sql
      .exec<{
        id: string;
        title: string;
        start_at: string;
        end_at: string | null;
        all_day: number;
        timezone: string;
        rrule: string | null;
        status: string;
        source_msg_id: string | null;
        created_by: string | null;
        created_at: string;
        updated_at: string;
      }>(
        `SELECT id, title, start_at, end_at, all_day, timezone, rrule, status, source_msg_id, created_by, created_at, updated_at
           FROM calendar_events WHERE ${where}`,
        ...args
      )
      .toArray();
    return rows.map((r) => ({
      ...r,
      all_day: r.all_day === 1,
      forPeople: this.ctx.storage.sql
        .exec<{ label: string }>(
          `SELECT DISTINCT n.label AS label FROM calendar_links l JOIN nodes n ON n.id = l.node_id
            WHERE l.event_id = ? AND n.type = 'Person' AND l.relation IN ('ATTENDS', 'ASSIGNED_TO', 'ABOUT', 'DRIVES_TO')
            ORDER BY n.label`,
          r.id
        )
        .toArray()
        .map((x) => x.label),
    }));
  }

  private snapshotTodoRows(where: string, ...args: (string | number)[]): Omit<SnapshotTodo, "role">[] {
    return this.ctx.storage.sql
      .exec<Omit<SnapshotTodo, "role">>(
        `SELECT t.id, t.title, t.status, t.due_date, t.rrule, t.source_msg_id, t.created_by, t.created_at, t.updated_at,
                n.label AS assignee
           FROM todos t LEFT JOIN nodes n ON n.id = t.assignee_person_id WHERE ${where}`,
        ...args
      )
      .toArray();
  }

  private async buildMistakeSnapshot(input: CreateMistakeInput, nowIso: string): Promise<MistakeSnapshot> {
    const config = await this.getHouseholdConfig();
    const timezone = config.timezone || this.env.DEFAULT_TIMEZONE || "Europe/London";
    const today = getLocalYmd(nowIso, timezone);

    // Conversation: the targeted episode, else the reporter's recent chat with Kinbrain.
    let messageRows: ConversationMessageRow[] = [];
    if ((input.targetKind === "episode" || input.targetKind === "message") && input.targetId) {
      const episodeId =
        input.targetKind === "episode"
          ? input.targetId
          : (this.ctx.storage.sql
              .exec<{ episode_id: string | null }>("SELECT episode_id FROM conversation_messages WHERE id = ?", input.targetId)
              .toArray()[0]?.episode_id ?? null);
      if (episodeId) {
        messageRows = this.ctx.storage.sql
          .exec<ConversationMessageRow>(
            "SELECT id, channel, sender_id, sender_name, role, text, created_at, summarized, episode_id, reply_to_msg_id FROM conversation_messages WHERE episode_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 40",
            episodeId
          )
          .toArray()
          .reverse();
      }
    }
    if (messageRows.length === 0 && input.channel && input.senderId) {
      messageRows = this.ctx.storage.sql
        .exec<ConversationMessageRow>(
          "SELECT id, channel, sender_id, sender_name, role, text, created_at, summarized, episode_id, reply_to_msg_id FROM conversation_messages WHERE channel = ? AND sender_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 20",
          input.channel,
          input.senderId
        )
        .toArray()
        .reverse();
    }
    const messages: SnapshotMessage[] = messageRows.map((m) => ({
      id: m.id,
      role: m.role === "assistant" ? "assistant" : "user",
      senderName: m.sender_name,
      text: m.text,
      createdAt: m.created_at,
    }));

    const briefing =
      input.source === "briefing" && input.senderId
        ? ((input.channelMsgId ? await this.sentBriefingByChannelId(input.senderId, input.channelMsgId) : null) ??
          (await this.latestSentBriefing(input.senderId)))
        : null;

    const events: SnapshotEvent[] = [];
    const addEvents = (rows: Omit<SnapshotEvent, "role">[], role: SnapshotEvent["role"]) => {
      for (const r of rows) if (!events.some((e) => e.id === r.id)) events.push({ ...r, role });
    };
    const todos: SnapshotTodo[] = [];
    const addTodos = (rows: Omit<SnapshotTodo, "role">[], role: SnapshotTodo["role"]) => {
      for (const r of rows) if (!todos.some((t) => t.id === r.id)) todos.push({ ...r, role });
    };

    if (input.targetKind === "event" && input.targetId) addEvents(this.snapshotEventRows("id = ?", input.targetId), "target");
    if (input.targetKind === "todo" && input.targetId) addTodos(this.snapshotTodoRows("t.id = ?", input.targetId), "target");

    // Touched by the conversation: created from one of its messages, or
    // changed while it was going on (first message to 10 min after the last).
    if (messages.length > 0) {
      const ids = messages.map((m) => m.id);
      const placeholders = ids.map(() => "?").join(", ");
      const from = messages[0]!.createdAt;
      const lastMs = Date.parse(messages[messages.length - 1]!.createdAt);
      const to = Number.isFinite(lastMs) ? new Date(lastMs + 10 * 60_000).toISOString() : nowIso;
      addEvents(
        this.snapshotEventRows(
          `source_msg_id IN (${placeholders}) OR (updated_at >= ? AND updated_at <= ?) ORDER BY updated_at DESC LIMIT 20`,
          ...ids,
          from,
          to
        ),
        "touched"
      );
      addTodos(
        this.snapshotTodoRows(
          `t.source_msg_id IN (${placeholders}) OR (t.updated_at >= ? AND t.updated_at <= ?) ORDER BY t.updated_at DESC LIMIT 20`,
          ...ids,
          from,
          to
        ),
        "touched"
      );
    }

    if (input.source === "briefing") {
      // A day either side so local-vs-UTC midnight doesn't drop anything;
      // repeating events count if they started before the window ends.
      const todayMs = Date.parse(`${today}T00:00:00Z`);
      const start = new Date(todayMs - 86_400_000).toISOString().slice(0, 10);
      const end = new Date(todayMs + 9 * 86_400_000).toISOString().slice(0, 10);
      addEvents(
        this.snapshotEventRows(
          `status != 'cancelled' AND ((start_at >= ? AND start_at < ?) OR (rrule IS NOT NULL AND rrule != '' AND start_at < ?)) ORDER BY start_at LIMIT 40`,
          start,
          end,
          end
        ),
        "briefing_window"
      );
    }

    // Near-duplicates of anything in play, within ±3 days.
    if (events.length > 0) {
      const days = events.map((e) => Date.parse(`${e.start_at.slice(0, 10)}T00:00:00Z`)).filter(Number.isFinite);
      if (days.length > 0) {
        const from = new Date(Math.min(...days) - 3 * 86_400_000).toISOString().slice(0, 10);
        const to = new Date(Math.max(...days) + 4 * 86_400_000).toISOString().slice(0, 10);
        const candidates = this.snapshotEventRows(
          "start_at >= ? AND start_at < ? AND status != 'cancelled' LIMIT 200",
          from,
          to
        );
        const dupIds = new Set(findNearDuplicates(events, candidates));
        addEvents(
          candidates.filter((c) => dupIds.has(c.id)),
          "near_duplicate"
        );
      }
    }

    return capSnapshot({ takenAt: nowIso, timezone, today, messages, briefing, events, todos });
  }

  async createMistakeReport(input: CreateMistakeInput): Promise<CreateMistakeResult> {
    const now = new Date();
    const nowIso = now.toISOString();
    const hourAgo = new Date(now.getTime() - 3_600_000).toISOString();
    const recent =
      this.ctx.storage.sql
        .exec<{ c: number }>(
          "SELECT COUNT(*) AS c FROM mistake_reports WHERE reporter_id = ? AND created_at > ?",
          input.reporterId,
          hourAgo
        )
        .toArray()[0]?.c ?? 0;
    if (recent >= MISTAKE_RATE_LIMIT_PER_HOUR) return { ok: false, error: "rate_limited" };

    const comment = input.comment?.trim().slice(0, MISTAKE_COMMENT_MAX) || null;
    const snapshot = await this.buildMistakeSnapshot(input, nowIso);
    const report: MistakeReport = {
      id: crypto.randomUUID(),
      createdAt: nowIso,
      reporterId: input.reporterId,
      reporterName: input.reporterName,
      source: input.source,
      reason: input.reason ?? null,
      comment,
      targetKind: input.targetKind ?? null,
      targetId: input.targetId ?? null,
      channelMsgId: input.channelMsgId ?? null,
      status: "open",
      snapshot,
    };
    this.ctx.storage.sql.exec(
      `INSERT INTO mistake_reports
         (id, created_at, reporter_id, reporter_name, source, reason, comment, target_kind, target_id, channel_msg_id, status, snapshot)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
      report.id,
      report.createdAt,
      report.reporterId,
      report.reporterName,
      report.source,
      report.reason,
      report.comment,
      report.targetKind,
      report.targetId,
      report.channelMsgId,
      JSON.stringify(snapshot)
    );
    return { ok: true, report };
  }

  async listMistakeReports(
    opts: { status?: MistakeStatus; since?: string; limit?: number; reporterId?: string } = {}
  ): Promise<MistakeReport[]> {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (opts.status) {
      where.push("status = ?");
      args.push(opts.status);
    }
    if (opts.since) {
      where.push("created_at >= ?");
      args.push(opts.since);
    }
    if (opts.reporterId) {
      where.push("reporter_id = ?");
      args.push(opts.reporterId);
    }
    // Snapshots can be tens of KB each, so lists stay short.
    const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 10), 1), 50);
    const rows = this.ctx.storage.sql
      .exec<{
        id: string;
        created_at: string;
        reporter_id: string;
        reporter_name: string;
        source: string;
        reason: string | null;
        comment: string | null;
        target_kind: string | null;
        target_id: string | null;
        channel_msg_id: string | null;
        status: string;
        snapshot: string;
      }>(
        `SELECT * FROM mistake_reports ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC, rowid DESC LIMIT ?`,
        ...args,
        limit
      )
      .toArray();
    return rows.map((r) => ({
      id: r.id,
      createdAt: r.created_at,
      reporterId: r.reporter_id,
      reporterName: r.reporter_name,
      source: r.source as MistakeReport["source"],
      reason: r.reason as MistakeReport["reason"],
      comment: r.comment,
      targetKind: r.target_kind as MistakeReport["targetKind"],
      targetId: r.target_id,
      channelMsgId: r.channel_msg_id,
      status: r.status === "reviewed" ? "reviewed" : "open",
      snapshot: safeJsonParse<MistakeSnapshot>(r.snapshot, {
        takenAt: r.created_at,
        timezone: "Europe/London",
        today: r.created_at.slice(0, 10),
        messages: [],
        briefing: null,
        events: [],
        todos: [],
      }),
    }));
  }

  async setMistakeReportStatus(id: string, status: MistakeStatus): Promise<boolean> {
    const cur = this.ctx.storage.sql.exec("UPDATE mistake_reports SET status = ? WHERE id = ?", status, id);
    return cur.rowsWritten > 0;
  }

  async deleteMistakeReport(id: string): Promise<boolean> {
    const cur = this.ctx.storage.sql.exec("DELETE FROM mistake_reports WHERE id = ?", id);
    return cur.rowsWritten > 0;
  }

  async getAuditLog(limit = 40): Promise<AuditLogEntry[]> {
    const clamped = Math.max(1, Math.min(limit, 100));
    return this.ctx.storage.sql
      .exec<AuditLogRow>(
        "SELECT id, actor, action, target, details, created_at FROM audit_log ORDER BY created_at DESC LIMIT ?",
        clamped
      )
      .toArray()
      .map(parseAuditLogRow);
  }

  // ---- Encrypted Per-Household BYOK AI Provider Config ----

  async getStoredAiConfig(): Promise<StoredAiConfig | null> {
    return (await this.ctx.storage.get<StoredAiConfig>(AI_CONFIG_KEY)) ?? null;
  }

  async getPublicAiConfig(): Promise<PublicAiConfig> {
    const stored = await this.getStoredAiConfig();
    if (!stored) {
      return {
        provider: "google",
        model: this.env.GOOGLE_AI_MODEL || DEFAULT_MODEL_BY_PROVIDER.google,
        hasCustomKey: false,
      };
    }
    return {
      provider: stored.provider,
      model: stored.model,
      ...(stored.visionModel ? { visionModel: stored.visionModel } : {}),
      ...(stored.backgroundModel ? { backgroundModel: stored.backgroundModel } : {}),
      hasCustomKey: Boolean(stored.encryptedApiKey),
      ...(stored.keyHint ? { keyHint: stored.keyHint } : {}),
      ...(stored.baseUrl ? { baseUrl: stored.baseUrl } : {}),
      ...(stored.headerNames?.length ? { headerNames: [...stored.headerNames] } : {}),
      updatedAt: stored.updatedAt,
      updatedBy: stored.updatedBy,
    };
  }

  async setAiConfig(input: {
    provider: AiProviderName;
    model?: string;
    /** Omitted: keep existing (same provider). Empty string or null: reset to "same as main". */
    visionModel?: string | null;
    /** Omitted: keep existing (same provider). Empty string or null: reset to "same as main". */
    backgroundModel?: string | null;
    apiKey?: string;
    baseUrl?: string;
    /** Omitted: keep the saved headers (same provider). `{}`: clear. */
    headers?: Record<string, string>;
    updatedBy: string;
  }): Promise<{ ok: true; config: PublicAiConfig } | { ok: false; error: string }> {
    const existing = await this.getStoredAiConfig();
    const model =
      input.model?.trim() || DEFAULT_MODEL_BY_PROVIDER[input.provider];
    const baseUrl = input.baseUrl?.trim() || undefined;
    const rawKey = input.apiKey?.trim();

    const sameProvider = existing?.provider === input.provider;
    let encryptedApiKey = sameProvider ? existing?.encryptedApiKey : undefined;
    let keyHint = sameProvider ? existing?.keyHint : undefined;

    const visionModel =
      input.visionModel === undefined
        ? sameProvider
          ? existing?.visionModel
          : undefined
        : input.visionModel?.trim() || undefined;
    const backgroundModel =
      input.backgroundModel === undefined
        ? sameProvider
          ? existing?.backgroundModel
          : undefined
        : input.backgroundModel?.trim() || undefined;

    const acceptsHeaders = providerAcceptsHeaders(input.provider, baseUrl);
    let encryptedHeaders =
      sameProvider && acceptsHeaders ? existing?.encryptedHeaders : undefined;
    let headerNames =
      sameProvider && acceptsHeaders ? existing?.headerNames : undefined;
    if (input.headers !== undefined) {
      const checked = validateAiHeaders(input.headers);
      if (!checked.ok) return checked;
      const names = Object.keys(checked.headers);
      if (names.length > 0 && !acceptsHeaders) {
        return {
          ok: false,
          error:
            "Extra headers only work with a custom endpoint (a base URL, OpenRouter or Ollama).",
        };
      }
      if (names.length === 0) {
        encryptedHeaders = undefined;
        headerNames = undefined;
      } else {
        const masterKey = await resolveByokMasterKey(this.env);
        if (!masterKey) {
          return {
            ok: false,
            error: "BYOK master encryption key is not configured on this Worker.",
          };
        }
        encryptedHeaders = await encryptSecret(JSON.stringify(checked.headers), masterKey);
        headerNames = names;
      }
    }

    if (rawKey) {
      const masterKey = await resolveByokMasterKey(this.env);
      if (!masterKey) {
        return {
          ok: false,
          error: "BYOK master encryption key is not configured on this Worker.",
        };
      }
      encryptedApiKey = await encryptSecret(rawKey, masterKey);
      keyHint = maskApiKey(rawKey);
    }

    const nowIso = new Date().toISOString();
    const next: StoredAiConfig = {
      provider: input.provider,
      model,
      ...(visionModel ? { visionModel } : {}),
      ...(backgroundModel ? { backgroundModel } : {}),
      ...(encryptedApiKey ? { encryptedApiKey } : {}),
      ...(keyHint ? { keyHint } : {}),
      ...(baseUrl ? { baseUrl } : {}),
      ...(encryptedHeaders && headerNames?.length ? { encryptedHeaders, headerNames } : {}),
      updatedAt: nowIso,
      updatedBy: input.updatedBy,
    };

    await this.ctx.storage.put(AI_CONFIG_KEY, next);
    await this.recordAudit(
      input.updatedBy,
      "set_ai_config",
      input.provider,
      `model=${model} vision=${visionModel ?? "same"} bg=${backgroundModel ?? "same"} customKey=${Boolean(encryptedApiKey)} headers=${encryptedHeaders ? headerNames?.length ?? 0 : 0}`
    );

    return { ok: true, config: await this.getPublicAiConfig() };
  }

  async clearAiConfig(actor: string): Promise<PublicAiConfig> {
    await this.ctx.storage.delete(AI_CONFIG_KEY);
    await this.recordAudit(actor, "clear_ai_config", "default");
    return this.getPublicAiConfig();
  }

  // ---- Per-Household R2 Encryption Keyring & Crypto-Shredding ----

  private async getStoredKeyring(): Promise<HouseholdKeyring> {
    const existing = await this.ctx.storage.get<HouseholdKeyring>(R2_KEYRING_KEY);
    if (existing) {
      return existing;
    }
    return {
      activeVersion: 0,
      nextVersion: 1,
      keys: {},
      shredCount: 0,
    };
  }

  private async requireVaultMasterKey(): Promise<string> {
    const masterKey = await resolveByokMasterKey(this.env);
    if (!masterKey) {
      throw new Error(
        "Vault master encryption key (BYOK_ENCRYPTION_KEY) is not configured on this Worker."
      );
    }
    return masterKey;
  }

  /**
   * Returns the household's active 256-bit DEK (base64), lazily minting and
   * wrapping a new version if none is active. Fails closed if the Worker master
   * key is missing. Internal DO RPC only — never exposed via HTTP APIs.
   */
  async getOrCreateActiveDek(
    actor = "system"
  ): Promise<{ version: number; rawKeyBase64: string }> {
    const masterKey = await this.requireVaultMasterKey();
    const keyring = await this.getStoredKeyring();

    if (keyring.activeVersion > 0) {
      const existing = keyring.keys[String(keyring.activeVersion)];
      if (existing && existing.status === "active") {
        const rawKeyBase64 = await decryptSecret(existing.wrappedKey, masterKey);
        return { version: existing.version, rawKeyBase64 };
      }
    }

    const version = Math.max(1, keyring.nextVersion || 1);
    const rawKey = generateRawDek();
    const rawKeyBase64 = rawKeyToBase64(rawKey);
    const wrappedKey = await encryptSecret(rawKeyBase64, masterKey);
    const fingerprint = await computeKeyFingerprint(rawKey);
    const nowIso = new Date().toISOString();

    const entry: StoredDekEntry = {
      version,
      wrappedKey,
      fingerprint,
      status: "active",
      createdAt: nowIso,
      createdBy: actor,
    };

    const nextKeyring: HouseholdKeyring = {
      ...keyring,
      activeVersion: version,
      nextVersion: version + 1,
      keys: {
        ...keyring.keys,
        [String(version)]: entry,
      },
    };
    await this.ctx.storage.put(R2_KEYRING_KEY, nextKeyring);
    await this.recordAudit(
      actor,
      "provision_r2_dek",
      `v${version}`,
      `fingerprint=${fingerprint}`
    );

    return { version, rawKeyBase64 };
  }

  /**
   * Unwraps a specific DEK version for decrypting an R2 object.
   * Returns `null` if that version was pruned or crypto-shredded.
   */
  async getDekForVersion(
    version: number
  ): Promise<{ version: number; rawKeyBase64: string } | null> {
    const keyring = await this.getStoredKeyring();
    const entry = keyring.keys[String(version)];
    if (!entry) {
      return null;
    }
    const masterKey = await this.requireVaultMasterKey();
    const rawKeyBase64 = await decryptSecret(entry.wrappedKey, masterKey);
    return { version: entry.version, rawKeyBase64 };
  }

  /**
   * Returns non-secret vault metadata (versions, fingerprints, timestamps,
   * and Document encryption counts) for the Admin Console / mobile app.
   * Never returns raw or wrapped key material.
   */
  async getPublicVaultStatus(): Promise<PublicVaultStatus> {
    const keyring = await this.getStoredKeyring();
    const keys: PublicDekEntry[] = Object.values(keyring.keys)
      .sort((a, b) => b.version - a.version)
      .map((entry) => ({
        version: entry.version,
        fingerprint: entry.fingerprint,
        status: entry.status,
        createdAt: entry.createdAt,
        createdBy: entry.createdBy,
        ...(entry.retiredAt ? { retiredAt: entry.retiredAt } : {}),
      }));

    const docRows = this.ctx.storage.sql
      .exec<{ props: string }>("SELECT props FROM nodes WHERE type = 'Document'")
      .toArray();

    let encryptedDocs = 0;
    let legacyUnencryptedDocs = 0;
    let shreddedDocs = 0;
    const docsByKeyVersion: Record<string, number> = {};

    for (const row of docRows) {
      let props: Record<string, unknown> = {};
      try {
        props = JSON.parse(row.props) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (props.shredded === true) {
        shreddedDocs++;
        continue;
      }
      if (typeof props.r2_key === "string" && props.r2_key.trim().length > 0) {
        const dv = props.dek_version;
        if (typeof dv === "number" && Number.isInteger(dv) && dv >= 1) {
          encryptedDocs++;
          const k = String(dv);
          docsByKeyVersion[k] = (docsByKeyVersion[k] ?? 0) + 1;
        } else {
          legacyUnencryptedDocs++;
        }
      }
    }

    return {
      activeVersion: keyring.activeVersion,
      nextVersion: keyring.nextVersion,
      keys,
      ...(keyring.shreddedAt ? { shreddedAt: keyring.shreddedAt } : {}),
      ...(keyring.shreddedBy ? { shreddedBy: keyring.shreddedBy } : {}),
      shredCount: keyring.shredCount ?? 0,
      encryptedDocs,
      legacyUnencryptedDocs,
      shreddedDocs,
      docsByKeyVersion,
    };
  }

  /**
   * Rotates the household R2 DEK: mints a new active version and marks
   * previous active version(s) as `retired` (still usable for reads until pruned).
   */
  async rotateHouseholdDek(actor: string): Promise<{
    activeVersion: number;
    retiredVersions: number[];
    fingerprint: string;
  }> {
    const masterKey = await this.requireVaultMasterKey();
    const keyring = await this.getStoredKeyring();
    const nowIso = new Date().toISOString();
    const retiredVersions: number[] = [];

    const nextKeys: Record<string, StoredDekEntry> = {};
    for (const [k, entry] of Object.entries(keyring.keys)) {
      if (entry.status === "active") {
        retiredVersions.push(entry.version);
        nextKeys[k] = {
          ...entry,
          status: "retired",
          retiredAt: nowIso,
        };
      } else {
        nextKeys[k] = entry;
      }
    }

    const version = Math.max(1, keyring.nextVersion || keyring.activeVersion + 1);
    const rawKey = generateRawDek();
    const rawKeyBase64 = rawKeyToBase64(rawKey);
    const wrappedKey = await encryptSecret(rawKeyBase64, masterKey);
    const fingerprint = await computeKeyFingerprint(rawKey);

    nextKeys[String(version)] = {
      version,
      wrappedKey,
      fingerprint,
      status: "active",
      createdAt: nowIso,
      createdBy: actor,
    };

    const nextKeyring: HouseholdKeyring = {
      ...keyring,
      activeVersion: version,
      nextVersion: version + 1,
      keys: nextKeys,
    };
    await this.ctx.storage.put(R2_KEYRING_KEY, nextKeyring);
    await this.recordAudit(
      actor,
      "rotate_r2_dek",
      `v${version}`,
      `fingerprint=${fingerprint} retired=${retiredVersions.join(",") || "none"}`
    );

    return {
      activeVersion: version,
      retiredVersions,
      fingerprint,
    };
  }

  /**
   * Permanently deletes retired DEK versions not present in `keepVersions`.
   * Never deletes the currently active DEK.
   */
  async pruneRetiredDeks(
    keepVersions: number[],
    actor: string
  ): Promise<number[]> {
    const keyring = await this.getStoredKeyring();
    const keep = new Set<number>(keepVersions);
    if (keyring.activeVersion > 0) {
      keep.add(keyring.activeVersion);
    }

    const pruned: number[] = [];
    const nextKeys: Record<string, StoredDekEntry> = {};
    for (const [k, entry] of Object.entries(keyring.keys)) {
      if (entry.status === "retired" && !keep.has(entry.version)) {
        pruned.push(entry.version);
      } else {
        nextKeys[k] = entry;
      }
    }

    if (pruned.length > 0) {
      await this.ctx.storage.put(R2_KEYRING_KEY, {
        ...keyring,
        keys: nextKeys,
      });
      await this.recordAudit(
        actor,
        "prune_retired_r2_deks",
        pruned.map((v) => `v${v}`).join(",")
      );
    }

    return pruned.sort((a, b) => a - b);
  }

  /**
   * Crypto-shred: permanently destroys all wrapped DEKs for this household.
   * Monotonically preserves `nextVersion` so future uploads never collide with
   * shredded key version IDs.
   */
  async shredHouseholdKeyring(actor: string): Promise<{
    destroyedVersions: number[];
    shreddedAt: string;
  }> {
    const keyring = await this.getStoredKeyring();
    const destroyedVersions = Object.values(keyring.keys)
      .map((k) => k.version)
      .sort((a, b) => a - b);
    const maxVersion =
      destroyedVersions.length > 0
        ? destroyedVersions[destroyedVersions.length - 1]!
        : keyring.activeVersion;
    const nextVersion = Math.max(keyring.nextVersion || 1, maxVersion + 1);
    const shreddedAt = new Date().toISOString();

    const nextKeyring: HouseholdKeyring = {
      activeVersion: 0,
      nextVersion,
      keys: {},
      shreddedAt,
      shreddedBy: actor,
      shredCount: (keyring.shredCount ?? 0) + 1,
    };

    await this.ctx.storage.put(R2_KEYRING_KEY, nextKeyring);
    await this.recordAudit(
      actor,
      "shred_r2_keyring",
      `versions=${destroyedVersions.join(",") || "none"}`,
      `shredCount=${nextKeyring.shredCount}`
    );

    return { destroyedVersions, shreddedAt };
  }

  /**
   * Marks all Document nodes carrying an `r2_key` as crypto-shredded and strips
   * their `r2_key` and `dek_version` references.
   */
  async markDocumentsShredded(
    actor: string,
    shreddedAt: string
  ): Promise<number> {
    const rows = this.ctx.storage.sql
      .exec<{ id: string; props: string }>(
        "SELECT id, props FROM nodes WHERE type = 'Document'"
      )
      .toArray();

    let updated = 0;
    this.ctx.storage.transactionSync(() => {
      for (const row of rows) {
        let props: Record<string, unknown> = {};
        try {
          props = JSON.parse(row.props) as Record<string, unknown>;
        } catch {
          continue;
        }
        if (typeof props.r2_key === "string" && props.r2_key.trim().length > 0) {
          delete props.r2_key;
          delete props.dek_version;
          props.shredded = true;
          props.shredded_at = shreddedAt;
          props.shredded_by = actor;
          this.ctx.storage.sql.exec(
            "UPDATE nodes SET props = ?, updated_at = ? WHERE id = ?",
            JSON.stringify(props),
            shreddedAt,
            row.id
          );
          updated++;
        }
      }
    });
    return updated;
  }

  /**
   * Updates `props.dek_version` on Document nodes whose `props.r2_key` matches
   * the provided entries (used after R2 migration / key rotation re-encryption).
   */
  async updateDocumentDekVersions(
    updates: Array<{ r2Key: string; dekVersion: number }>
  ): Promise<number> {
    if (updates.length === 0) return 0;
    const versionByKey = new Map<string, number>();
    for (const u of updates) {
      versionByKey.set(u.r2Key, u.dekVersion);
    }

    const rows = this.ctx.storage.sql
      .exec<{ id: string; props: string }>(
        "SELECT id, props FROM nodes WHERE type = 'Document'"
      )
      .toArray();

    const nowIso = new Date().toISOString();
    let updated = 0;
    this.ctx.storage.transactionSync(() => {
      for (const row of rows) {
        let props: Record<string, unknown> = {};
        try {
          props = JSON.parse(row.props) as Record<string, unknown>;
        } catch {
          continue;
        }
        const r2Key = typeof props.r2_key === "string" ? props.r2_key : "";
        const nextVersion = versionByKey.get(r2Key);
        if (nextVersion !== undefined && props.dek_version !== nextVersion) {
          props.dek_version = nextVersion;
          this.ctx.storage.sql.exec(
            "UPDATE nodes SET props = ?, updated_at = ? WHERE id = ?",
            JSON.stringify(props),
            nowIso,
            row.id
          );
          updated++;
        }
      }
    });
    return updated;
  }

  /**
   * Full household brain wipe: destroys DEKs, clears every SQLite table and
   * KV storage key inside this `KinbrainDO`, and cancels any scheduled alarm.
   */
  async wipeHouseholdData(): Promise<{
    destroyedVersions: number[];
    tablesCleared: number;
    /** USER_ROUTING keys of this household's feed and MCP tokens, for the caller to delete. */
    kvKeys: string[];
  }> {
    // Read the household's own token list before it is cleared: KV list() is eventually
    // consistent, so a scan alone can miss a token created moments before the wipe.
    const kvKeys = [
      ...this.ctx.storage.sql
        .exec<{ token: string }>("SELECT token FROM calendar_feed_tokens")
        .toArray()
        .map((r) => `calfeed:${r.token}`),
      ...this.ctx.storage.sql
        .exec<{ token_hash: string }>("SELECT token_hash FROM mcp_tokens")
        .toArray()
        .map((r) => `mcp:${r.token_hash}`),
    ];
    const keyring = await this.getStoredKeyring();
    const destroyedVersions = Object.values(keyring.keys)
      .map((k) => k.version)
      .sort((a, b) => a - b);

    const tables = [
      "push_subscriptions",
      "reminders",
      "shopping_items",
      "shopping_history",
      "todo_completions",
      "todo_links",
      "todos",
      "calendar_links",
      "calendar_events",
      "calendar_feed_tokens",
      "edges",
      "nodes",
      "staged_actions",
      "message_undo",
      "reminder_message_status",
      "conversation_messages",
      "episodes",
      "memory_summaries",
      "profiles",
      "playbooks",
      "mutation_log",
      "email_allowlist",
      "email_ingest_log",
      "mcp_tokens",
      "rate_limit_hits",
      "ai_usage_daily",
      "staff_access_log",
      "audit_log",
    ];

    this.ctx.storage.transactionSync(() => {
      for (const table of tables) {
        this.ctx.storage.sql.exec(`DELETE FROM ${table}`);
      }
      // Clean standalone FTS5 tables explicitly as well.
      this.ctx.storage.sql.exec("DELETE FROM nodes_fts");
      this.ctx.storage.sql.exec("DELETE FROM messages_fts");
      this.ctx.storage.sql.exec("DELETE FROM episodes_fts");
      this.ctx.storage.sql.exec("DELETE FROM playbooks_fts");
    });

    for (const job of backupJobs.listActiveJobs(this.ctx.storage.sql)) {
      try {
        await backupSweep.abortJobUpload(this.env as unknown as backupSweep.SweepEnv, job);
      } catch (err) {
        backupSweep.logSweepError(`wipe abort upload ${job.id}`, err);
      }
    }
    for (const jobId of backupJobs.listSnapshotJobIds(this.ctx.storage.sql)) {
      backupJobs.dropSnapshot(this.ctx.storage, jobId);
    }
    for (const t of ["backup_job_entries", "backup_job_objects", "backup_jobs"]) {
      this.ctx.storage.sql.exec(`DELETE FROM ${t}`);
    }

    await this.ctx.storage.delete([
      NEXT_BACKUP_SWEEP_MS_KEY,
      HOUSEHOLD_CONFIG_KEY,
      CUSTOM_ICON_KEY,
      AI_CONFIG_KEY,
      R2_KEYRING_KEY,
      NEXT_BRIEFING_MS_KEY,
      NEXT_EPISODE_CLOSE_MS_KEY,
      NEXT_HYGIENE_MS_KEY,
      NEXT_TIDY_QUEUE_MS_KEY,
      LAST_TIDY_QUEUE_RUN_MS_KEY,
      LAST_HYGIENE_REPORT_KEY,
      LAST_DAILY_GARDENER_MS_KEY,
      MIGRATED_SHOPPING_ITEMS_KEY,
      GUARD_SETTINGS_KEY,
      GUARD_WARNED_DAY_KEY,
      SUPPORT_GRANT_KEY,
    ]);
    await this.ctx.storage.deleteAlarm();

    return {
      destroyedVersions,
      tablesCleared: tables.length,
      kvKeys,
    };
  }

  /**
   * Synchronous atomic merge body shared by `mergeNodes()` and `confirmStagedAction()`.
   * Must be invoked inside a `transactionSync` block.
   */
  private mergeNodesInTransaction(
    duplicateId: string,
    canonicalId: string,
    nowIso: string
  ): { merged: boolean; repointedEdges: number; error?: string } {
    if (!duplicateId || !canonicalId || duplicateId === canonicalId) {
      return {
        merged: false,
        repointedEdges: 0,
        error: "duplicateId and canonicalId must be distinct non-empty IDs",
      };
    }

    const dupRow = this.ctx.storage.sql
      .exec<NodeRow>(
        "SELECT id, type, label, props, source_msg_id, updated_at FROM nodes WHERE id = ?",
        duplicateId
      )
      .toArray()[0];
    const canonRow = this.ctx.storage.sql
      .exec<NodeRow>(
        "SELECT id, type, label, props, source_msg_id, updated_at FROM nodes WHERE id = ?",
        canonicalId
      )
      .toArray()[0];

    if (!dupRow || !canonRow) {
      return {
        merged: false,
        repointedEdges: 0,
        error: !dupRow
          ? `Duplicate node "${duplicateId}" not found`
          : `Canonical node "${canonicalId}" not found`,
      };
    }

    let repointedEdges = 0;
    const dupProps = safeJsonParse<NodeProps>(dupRow.props, {});
    const canonProps = safeJsonParse<NodeProps>(canonRow.props, {});
    // Canonical properties win on key collisions; duplicate fills any gaps.
    const mergedProps: NodeProps = { ...dupProps, ...canonProps };

    this.ctx.storage.sql.exec(
      "UPDATE nodes SET props = ?, updated_at = ? WHERE id = ?",
      JSON.stringify(mergedProps),
      nowIso,
      canonicalId
    );

    const touchedEdges = this.ctx.storage.sql
      .exec<EdgeRow>(
        "SELECT source_id, target_id, relation, props FROM edges WHERE source_id = ? OR target_id = ?",
        duplicateId,
        duplicateId
      )
      .toArray();

    this.ctx.storage.sql.exec(
      "DELETE FROM edges WHERE source_id = ? OR target_id = ?",
      duplicateId,
      duplicateId
    );

    for (const edge of touchedEdges) {
      const nextSource =
        edge.source_id === duplicateId ? canonicalId : edge.source_id;
      const nextTarget =
        edge.target_id === duplicateId ? canonicalId : edge.target_id;
      if (nextSource === nextTarget) continue;

      this.ctx.storage.sql.exec(
        `INSERT OR IGNORE INTO edges (source_id, target_id, relation, props)
         VALUES (?, ?, ?, ?)`,
        nextSource,
        nextTarget,
        edge.relation,
        edge.props
      );
      repointedEdges++;
    }

    const touchedCalLinks = this.ctx.storage.sql
      .exec<CalendarLinkRow>(
        "SELECT event_id, node_id, relation, props FROM calendar_links WHERE node_id = ?",
        duplicateId
      )
      .toArray();
    this.ctx.storage.sql.exec(
      "DELETE FROM calendar_links WHERE node_id = ?",
      duplicateId
    );
    for (const link of touchedCalLinks) {
      this.ctx.storage.sql.exec(
        `INSERT OR IGNORE INTO calendar_links (event_id, node_id, relation, props)
         VALUES (?, ?, ?, ?)`,
        link.event_id,
        canonicalId,
        link.relation,
        link.props
      );
    }

    const touchedTodoLinks = this.ctx.storage.sql
      .exec<TodoLinkRow>(
        "SELECT todo_id, node_id, relation, props FROM todo_links WHERE node_id = ?",
        duplicateId
      )
      .toArray();
    this.ctx.storage.sql.exec(
      "DELETE FROM todo_links WHERE node_id = ?",
      duplicateId
    );
    for (const link of touchedTodoLinks) {
      this.ctx.storage.sql.exec(
        `INSERT OR IGNORE INTO todo_links (todo_id, node_id, relation, props)
         VALUES (?, ?, ?, ?)`,
        link.todo_id,
        canonicalId,
        link.relation,
        link.props
      );
    }
    this.ctx.storage.sql.exec(
      "UPDATE todos SET assignee_person_id = ?, updated_at = ? WHERE assignee_person_id = ?",
      canonicalId,
      nowIso,
      duplicateId
    );
    this.ctx.storage.sql.exec(
      "UPDATE todos SET created_by_person_id = ?, updated_at = ? WHERE created_by_person_id = ?",
      canonicalId,
      nowIso,
      duplicateId
    );

    this.ctx.storage.sql.exec("DELETE FROM nodes WHERE id = ?", duplicateId);

    if (dupRow.type === "Person") {
      this.ctx.storage.sql.exec(
        "UPDATE person_merges SET canonical_id = ?, routing_synced_at = NULL WHERE canonical_id = ?",
        canonicalId,
        duplicateId
      );
      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO person_merges (duplicate_id, canonical_id, merged_at, routing_synced_at) VALUES (?, ?, ?, NULL)",
        duplicateId,
        canonicalId,
        nowIso
      );
    }

    return { merged: true, repointedEdges };
  }

  // ---------------------------------------------------------------------------
  // One-Way Email Ingestion: Approved Sender Allowlist & Idempotency Log
  // ---------------------------------------------------------------------------

  async listEmailAllowlist(): Promise<EmailAllowlistEntry[]> {
    const rows = this.ctx.storage.sql
      .exec<{
        pattern: string;
        label: string | null;
        added_by: string;
        created_at: string;
      }>(
        "SELECT pattern, label, added_by, created_at FROM email_allowlist ORDER BY pattern ASC"
      )
      .toArray();
    return rows.map((r) => ({
      pattern: r.pattern,
      label: r.label,
      added_by: r.added_by,
      created_at: r.created_at,
    }));
  }

  async addEmailAllowlistEntry(
    rawPattern: string,
    addedBy: string,
    label?: string
  ): Promise<
    { ok: true; entry: EmailAllowlistEntry } | { ok: false; error: string }
  > {
    const pattern = normalizeAllowlistPattern(rawPattern);
    if (!pattern) {
      return {
        ok: false,
        error:
          "Invalid email allowlist entry. Use a full email (parent@example.com) or domain (@school.org.uk).",
      };
    }

    const nowIso = new Date().toISOString();
    const cleanLabel = label?.trim().slice(0, 80) || null;

    this.ctx.storage.sql.exec(
      `INSERT INTO email_allowlist (pattern, label, added_by, created_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(pattern) DO UPDATE SET
         label = COALESCE(excluded.label, email_allowlist.label),
         added_by = excluded.added_by,
         created_at = excluded.created_at`,
      pattern,
      cleanLabel,
      addedBy,
      nowIso
    );

    await this.recordAudit(
      addedBy,
      "email_allowlist_add",
      pattern,
      cleanLabel ?? undefined
    );

    return {
      ok: true,
      entry: {
        pattern,
        label: cleanLabel,
        added_by: addedBy,
        created_at: nowIso,
      },
    };
  }

  async removeEmailAllowlistEntry(
    rawPattern: string,
    actor: string
  ): Promise<{ removed: boolean }> {
    const pattern =
      normalizeAllowlistPattern(rawPattern) ?? rawPattern.trim().toLowerCase();
    const existing = this.ctx.storage.sql
      .exec<{ pattern: string }>(
        "SELECT pattern FROM email_allowlist WHERE pattern = ?",
        pattern
      )
      .toArray()[0];
    if (!existing) {
      return { removed: false };
    }

    this.ctx.storage.sql.exec(
      "DELETE FROM email_allowlist WHERE pattern = ?",
      pattern
    );
    await this.recordAudit(actor, "email_allowlist_remove", pattern);
    return { removed: true };
  }

  async isEmailSenderAllowed(senderRaw: string): Promise<boolean> {
    const rows = this.ctx.storage.sql
      .exec<{ pattern: string }>("SELECT pattern FROM email_allowlist")
      .toArray();
    if (rows.length === 0) return false;
    return matchesEmailAllowlist(
      senderRaw,
      rows.map((r) => r.pattern)
    );
  }

  async claimInboundEmail(input: {
    id: string;
    messageId: string | null;
    sender: string;
    recipient: string;
    subject: string;
    attachmentCount: number;
    receivedAt: string;
  }): Promise<{ claimed: boolean }> {
    const cleanMessageId = input.messageId?.trim() || null;
    let claimed = false;

    this.ctx.storage.transactionSync(() => {
      if (cleanMessageId) {
        const existing = this.ctx.storage.sql
          .exec<{ id: string }>(
            "SELECT id FROM email_ingest_log WHERE message_id = ?",
            cleanMessageId
          )
          .toArray()[0];
        if (existing) {
          claimed = false;
          return;
        }
      }

      this.ctx.storage.sql.exec(
        `INSERT INTO email_ingest_log (id, message_id, sender, recipient, subject, attachment_count, status, received_at)
         VALUES (?, ?, ?, ?, ?, ?, 'queued', ?)`,
        input.id,
        cleanMessageId,
        input.sender,
        input.recipient,
        input.subject.slice(0, 200),
        input.attachmentCount,
        input.receivedAt
      );
      claimed = true;
    });

    return { claimed };
  }

  async updateInboundEmailStatus(
    id: string,
    status: "queued" | "processed" | "failed"
  ): Promise<void> {
    this.ctx.storage.sql.exec(
      "UPDATE email_ingest_log SET status = ? WHERE id = ?",
      status,
      id
    );
  }

  async listRecentIngestedEmails(
    limit = 20
  ): Promise<IngestedEmailLogEntry[]> {
    const safeLimit = Math.max(1, Math.min(limit, 100));
    const rows = this.ctx.storage.sql
      .exec<{
        id: string;
        message_id: string | null;
        sender: string;
        recipient: string;
        subject: string;
        attachment_count: number;
        status: string;
        received_at: string;
      }>(
        `SELECT id, message_id, sender, recipient, subject, attachment_count, status, received_at
         FROM email_ingest_log
         ORDER BY received_at DESC
         LIMIT ?`,
        safeLimit
      )
      .toArray();
    return rows.map((r) => ({
      id: r.id,
      message_id: r.message_id,
      sender: r.sender,
      recipient: r.recipient,
      subject: r.subject,
      attachment_count: r.attachment_count,
      status: r.status,
      received_at: r.received_at,
    }));
  }

  // ---------------------------------------------------------------------------
  // Authenticated MCP Server Tokens (SHA-256 hashed metadata)
  // ---------------------------------------------------------------------------

  async saveMcpToken(record: McpTokenRecord): Promise<void> {
    this.ctx.storage.sql.exec(
      `INSERT INTO mcp_tokens (token_hash, token_prefix, family_id, label, scope, created_by, created_at, revoked, revoked_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(token_hash) DO UPDATE SET
         label = excluded.label,
         scope = excluded.scope,
         revoked = excluded.revoked,
         revoked_at = excluded.revoked_at`,
      record.tokenHash,
      record.tokenPrefix,
      record.familyId,
      record.label,
      record.scope,
      record.createdBy,
      record.createdAt,
      record.revoked ? 1 : 0,
      record.revokedAt ?? null
    );
    await this.recordAudit(
      record.createdBy,
      "mcp_token_mint",
      record.tokenPrefix,
      `label="${record.label}" scope=${record.scope}`
    );
  }

  async listMcpTokens(includeRevoked = false): Promise<McpTokenRecord[]> {
    const rows = this.ctx.storage.sql
      .exec<{
        token_hash: string;
        token_prefix: string;
        family_id: string;
        label: string;
        scope: string;
        created_by: string;
        created_at: string;
        revoked: number;
        revoked_at: string | null;
      }>(
        includeRevoked
          ? "SELECT token_hash, token_prefix, family_id, label, scope, created_by, created_at, revoked, revoked_at FROM mcp_tokens ORDER BY created_at DESC"
          : "SELECT token_hash, token_prefix, family_id, label, scope, created_by, created_at, revoked, revoked_at FROM mcp_tokens WHERE revoked = 0 ORDER BY created_at DESC"
      )
      .toArray();
    return rows.map((r) => ({
      tokenHash: r.token_hash,
      tokenPrefix: r.token_prefix,
      familyId: r.family_id,
      label: r.label,
      scope: (r.scope === "read-write" ? "read-write" : "read") as McpTokenScope,
      createdBy: r.created_by,
      createdAt: r.created_at,
      revoked: r.revoked === 1,
      revokedAt: r.revoked_at,
    }));
  }

  async revokeMcpToken(tokenHash: string, actor: string): Promise<boolean> {
    const existing = this.ctx.storage.sql
      .exec<{ token_prefix: string; revoked: number }>(
        "SELECT token_prefix, revoked FROM mcp_tokens WHERE token_hash = ?",
        tokenHash
      )
      .toArray()[0];
    if (!existing || existing.revoked === 1) return false;
    this.ctx.storage.sql.exec(
      "UPDATE mcp_tokens SET revoked = 1, revoked_at = ? WHERE token_hash = ?",
      new Date().toISOString(),
      tokenHash
    );
    await this.recordAudit(actor, "mcp_token_revoke", existing.token_prefix);
    return true;
  }

  async revokeAllMcpTokens(actor: string): Promise<number> {
    const active = await this.listMcpTokens(false);
    if (active.length === 0) return 0;
    const nowIso = new Date().toISOString();
    this.ctx.storage.sql.exec(
      "UPDATE mcp_tokens SET revoked = 1, revoked_at = ? WHERE revoked = 0",
      nowIso
    );
    await this.recordAudit(
      actor,
      "mcp_token_revoke_all",
      `${active.length} revoked`
    );
    return active.length;
  }

  /**
   * Checks whether a proposed calendar entry matches an existing active
   * (non-cancelled) event on the same date/time (or identical recurring rule)
   * with a matching title. Used preventively before creating/staging events.
   */
  async findDuplicateCalendarEvent(
    candidate: CalendarDuplicateCandidate
  ): Promise<CalendarEventWithLinks | null> {
    const existing = await this.listCalendarEvents({ includeCancelled: false });
    return findMatchingCalendarEvent(candidate, existing);
  }

  /**
   * Synchronous atomic merge of two duplicate `calendar_events` rows.
   * Preserves non-null details (`end_at`, `location`, `notes`, `rrule`,
   * `reminder_minutes`) and repoints `calendar_links` from `duplicateEventId`
   * onto `canonicalEventId`, then removes the duplicate row.
   * Must be invoked inside a `transactionSync` block.
   */
  private mergeCalendarEventsInTransaction(
    duplicateEventId: string,
    canonicalEventId: string,
    nowIso: string
  ): { merged: boolean; repointedLinks: number; error?: string } {
    if (
      !duplicateEventId ||
      !canonicalEventId ||
      duplicateEventId === canonicalEventId
    ) {
      return {
        merged: false,
        repointedLinks: 0,
        error:
          "duplicateEventId and canonicalEventId must be distinct non-empty IDs",
      };
    }

    const dupRow = this.getCalendarEventRowSync(duplicateEventId);
    const canonRow = this.getCalendarEventRowSync(canonicalEventId);
    if (!dupRow || !canonRow) {
      return {
        merged: false,
        repointedLinks: 0,
        error: !dupRow
          ? `Duplicate event "${duplicateEventId}" not found`
          : `Canonical event "${canonicalEventId}" not found`,
      };
    }

    // An end time belongs to its own start: borrow the other event's only when both start together.
    const sameStart =
      !!canonRow.all_day === !!dupRow.all_day && sameEventStart(canonRow.start_at, dupRow.start_at);
    const mergedEndAt = canonRow.end_at || (sameStart ? dupRow.end_at : null) || null;
    const mergedLocation = canonRow.location || dupRow.location || null;
    const mergedRrule = canonRow.rrule || dupRow.rrule || null;
    const mergedReminder =
      canonRow.reminder_minutes ?? dupRow.reminder_minutes ?? null;
    let mergedNotes = canonRow.notes || dupRow.notes || null;
    if (
      canonRow.notes &&
      dupRow.notes &&
      canonRow.notes.trim() !== dupRow.notes.trim() &&
      !canonRow.notes.includes(dupRow.notes.trim())
    ) {
      mergedNotes = `${canonRow.notes.trim()}\n${dupRow.notes.trim()}`;
    }

    this.ctx.storage.sql.exec(
      `UPDATE calendar_events
       SET end_at = ?, location = ?, notes = ?, rrule = ?, reminder_minutes = ?,
           sequence = sequence + 1, updated_at = ?
       WHERE id = ?`,
      mergedEndAt,
      mergedLocation,
      mergedNotes,
      mergedRrule,
      mergedReminder,
      nowIso,
      canonicalEventId
    );

    const dupLinks = this.ctx.storage.sql
      .exec<CalendarLinkRow>(
        "SELECT event_id, node_id, relation, props FROM calendar_links WHERE event_id = ?",
        duplicateEventId
      )
      .toArray();
    this.ctx.storage.sql.exec(
      "DELETE FROM calendar_links WHERE event_id = ?",
      duplicateEventId
    );

    let repointedLinks = 0;
    for (const link of dupLinks) {
      this.ctx.storage.sql.exec(
        `INSERT OR IGNORE INTO calendar_links (event_id, node_id, relation, props)
         VALUES (?, ?, ?, ?)`,
        canonicalEventId,
        link.node_id,
        link.relation,
        link.props
      );
      repointedLinks++;
    }

    this.ctx.storage.sql.exec(
      "UPDATE todos SET calendar_event_id = ?, updated_at = ? WHERE calendar_event_id = ?",
      canonicalEventId,
      nowIso,
      duplicateEventId
    );

    this.ctx.storage.sql.exec(
      "DELETE FROM calendar_events WHERE id = ?",
      duplicateEventId
    );

    return { merged: true, repointedLinks };
  }

  /**
   * Graph hygiene RPC: merges `duplicateEventId` into `canonicalEventId` atomically.
   */
  async mergeCalendarEvents(
    duplicateEventId: string,
    canonicalEventId: string
  ): Promise<{ merged: boolean; repointedLinks: number; error?: string }> {
    const nowIso = new Date().toISOString();
    let result: { merged: boolean; repointedLinks: number; error?: string } = {
      merged: false,
      repointedLinks: 0,
    };
    this.ctx.storage.transactionSync(() => {
      result = this.mergeCalendarEventsInTransaction(
        duplicateEventId,
        canonicalEventId,
        nowIso
      );
    });
    return result;
  }

  /**
   * Graph hygiene RPC: merges `duplicateId` into `canonicalId` by preserving
   * non-conflicting properties, repointing all inbound/outbound edges (skipping
   * self-loops and exact duplicates), and removing the duplicate node atomically.
   */
  async mergeNodes(
    duplicateId: string,
    canonicalId: string
  ): Promise<{ merged: boolean; repointedEdges: number; error?: string }> {
    const nowIso = new Date().toISOString();
    let result: { merged: boolean; repointedEdges: number; error?: string } = {
      merged: false,
      repointedEdges: 0,
    };
    this.ctx.storage.transactionSync(() => {
      result = this.mergeNodesInTransaction(duplicateId, canonicalId, nowIso);
    });
    if (result.merged) await this.repointPersonConfig();
    return result;
  }

  /** Person records merged into another, each mapped to the person it now is. */
  async listPersonMerges(
    opts: { pendingRoutingOnly?: boolean } = {}
  ): Promise<Array<{ duplicateId: string; canonicalId: string }>> {
    // A merged-away id that exists again is a different, newer person: skip it.
    const where =
      " WHERE duplicate_id NOT IN (SELECT id FROM nodes)" +
      (opts.pendingRoutingOnly ? " AND routing_synced_at IS NULL" : "");
    return this.ctx.storage.sql
      .exec<{ duplicate_id: string; canonical_id: string }>(
        `SELECT duplicate_id, canonical_id FROM person_merges${where} ORDER BY merged_at`
      )
      .toArray()
      .map((r) => ({ duplicateId: r.duplicate_id, canonicalId: r.canonical_id }));
  }

  /** The Worker has carried these merges into chat records and sign-ins. */
  async markPersonMergesRoutingSynced(
    merges: Array<{ duplicateId: string; canonicalId: string }>,
    nowIso = new Date().toISOString()
  ): Promise<void> {
    for (const m of merges) {
      this.ctx.storage.sql.exec(
        "UPDATE person_merges SET routing_synced_at = ? WHERE duplicate_id = ? AND canonical_id = ?",
        nowIso,
        m.duplicateId,
        m.canonicalId
      );
    }
  }

  /** The person a (possibly merged-away) person id now refers to. */
  private canonicalPersonId(id: string): string {
    const live = this.ctx.storage.sql
      .exec<{ id: string }>("SELECT id FROM nodes WHERE id = ?", id)
      .toArray()[0];
    if (live) return id;
    const row = this.ctx.storage.sql
      .exec<{ canonical_id: string }>(
        "SELECT canonical_id FROM person_merges WHERE duplicate_id = ?",
        id
      )
      .toArray()[0];
    return row?.canonical_id ?? id;
  }

  /**
   * After person merges: chat recipients point at the kept person, and a merged
   * person's channel choice moves over unless the kept person already has one.
   */
  private async repointPersonConfig(): Promise<void> {
    const config = await this.getHouseholdConfig();
    let changed = false;
    const recipients = config.recipients.map((r) => {
      if (!r.personId) return r;
      const next = this.canonicalPersonId(r.personId);
      if (next === r.personId) return r;
      changed = true;
      return { ...r, personId: next };
    });
    let primaryChannels = config.primaryChannels;
    if (primaryChannels) {
      const next: Record<string, PrimaryChannelChoice> = {};
      const moved: Array<[string, PrimaryChannelChoice]> = [];
      for (const [id, choice] of Object.entries(primaryChannels)) {
        const target = this.canonicalPersonId(id);
        if (target === id) next[id] = choice;
        else {
          moved.push([target, choice]);
          changed = true;
        }
      }
      for (const [target, choice] of moved) {
        if (!(target in next)) next[target] = choice;
      }
      primaryChannels = next;
    }
    if (!changed) return;
    await this.ctx.storage.put(HOUSEHOLD_CONFIG_KEY, {
      ...config,
      recipients,
      ...(primaryChannels ? { primaryChannels } : {}),
    });
  }

  /**
   * Graph hygiene RPC: deletes a node and any edges referencing it atomically.
   * Returns `r2Key` if the deleted node was a `Document` with an archived R2 object
   * so callers can cascade R2 deletion.
   */
  async deleteNode(nodeId: string): Promise<{ deleted: boolean; r2Key?: string }> {
    const existing = this.ctx.storage.sql
      .exec<{ id: string; type: string; props: string }>(
        "SELECT id, type, props FROM nodes WHERE id = ?",
        nodeId
      )
      .toArray()[0];
    if (!existing) {
      return { deleted: false };
    }

    let r2Key: string | undefined;
    if (existing.type === "Document") {
      try {
        const props = JSON.parse(existing.props) as Record<string, unknown>;
        if (typeof props.r2_key === "string" && props.r2_key.trim().length > 0) {
          r2Key = props.r2_key.trim();
        }
      } catch {
        // ignore malformed props
      }
    }

    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec(
        "DELETE FROM todo_links WHERE node_id = ?",
        nodeId
      );
      this.ctx.storage.sql.exec(
        "UPDATE todos SET assignee_person_id = NULL WHERE assignee_person_id = ?",
        nodeId
      );
      this.ctx.storage.sql.exec(
        "UPDATE todos SET created_by_person_id = NULL WHERE created_by_person_id = ?",
        nodeId
      );
      this.ctx.storage.sql.exec(
        "DELETE FROM calendar_links WHERE node_id = ?",
        nodeId
      );
      this.ctx.storage.sql.exec(
        "DELETE FROM edges WHERE source_id = ? OR target_id = ?",
        nodeId,
        nodeId
      );
      this.ctx.storage.sql.exec("DELETE FROM nodes WHERE id = ?", nodeId);
    });

    return r2Key ? { deleted: true, r2Key } : { deleted: true };
  }

  /**
   * Updates a graph node's label and/or merges fields into its `props` JSON.
   */
  async updateNodeDetails(
    nodeId: string,
    updates: {
      label?: string;
      propsPatch?: Record<string, string | number | boolean | null>;
    },
    actor = "admin"
  ): Promise<GraphNode | null> {
    const existing = await this.getNodeById(nodeId);
    if (!existing) return null;

    const nextLabel = updates.label?.trim() || existing.label;
    const nextProps: NodeProps = { ...existing.props };
    if (updates.propsPatch) {
      for (const [k, v] of Object.entries(updates.propsPatch)) {
        if (v === null || v === "") {
          delete nextProps[k];
        } else {
          nextProps[k] = v;
        }
      }
    }
    if (
      existing.type === "Document" &&
      updates.label?.trim() &&
      updates.propsPatch?.title === undefined
    ) {
      nextProps.title = nextLabel;
    }
    const nowIso = new Date().toISOString();
    this.ctx.storage.sql.exec(
      "UPDATE nodes SET label = ?, props = ?, updated_at = ? WHERE id = ?",
      nextLabel,
      JSON.stringify(nextProps),
      nowIso,
      nodeId
    );
    await this.recordAudit(actor, "update_node", nodeId, `label=${nextLabel}`);
    return this.getNodeById(nodeId);
  }

  /**
   * Graph Shell read RPC: returns a single node by ID (used by `read_document`).
   */
  async getNodeById(nodeId: string): Promise<GraphNode | null> {
    const row = this.ctx.storage.sql
      .exec<NodeRow>(
        "SELECT id, type, label, props, source_msg_id, updated_at FROM nodes WHERE id = ?",
        nodeId
      )
      .toArray()[0];
    return row ? parseNodeRow(row) : null;
  }

  /**
   * Graph Shell read RPC: lists nodes of a specific type ordered by recency.
   */
  async listNodes(type?: NodeType, limit = 30): Promise<GraphNode[]> {
    const clamped = Math.max(1, Math.min(limit, 50));
    if (type) {
      return this.ctx.storage.sql
        .exec<NodeRow>(
          type === "Item"
            ? "SELECT id, type, label, props, source_msg_id, updated_at FROM nodes WHERE type = ? AND lower(COALESCE(json_extract(props, '$.status'), '')) <> 'bought' ORDER BY updated_at DESC LIMIT ?"
            : "SELECT id, type, label, props, source_msg_id, updated_at FROM nodes WHERE type = ? ORDER BY updated_at DESC LIMIT ?",
          type,
          clamped
        )
        .toArray()
        .map(parseNodeRow);
    }
    return this.ctx.storage.sql
      .exec<NodeRow>(
        "SELECT id, type, label, props, source_msg_id, updated_at FROM nodes ORDER BY updated_at DESC LIMIT ?",
        clamped
      )
      .toArray()
      .map(parseNodeRow);
  }

  /**
   * The people, pets, organisations, places, vehicles, projects and assets the
   * household knows, for linking calendar entries and TODOs that name them.
   */
  /**
   * The "which one?" / "what time?" Kinbrain just asked this person, kept for
   * 30 minutes so a short answer ("Smith") completes the original request.
   */
  async rememberOpenQuestions(
    actor: string,
    questions: Array<Omit<OpenQuestion, "askedAt">>,
    nowIso: string
  ): Promise<void> {
    await this.ctx.storage.put(`open-questions:${actor}`, questions.map((q) => ({ ...q, askedAt: nowIso })));
  }

  async openQuestions(actor: string, nowIso: string): Promise<OpenQuestion[]> {
    const stored = (await this.ctx.storage.get<OpenQuestion[]>(`open-questions:${actor}`)) ?? [];
    const now = Date.parse(nowIso);
    return stored.filter((q) => now - Date.parse(q.askedAt) <= OPEN_QUESTION_MS);
  }

  /** Close all of this person's questions, or only those about these ids / entry titles. */
  async clearOpenQuestions(actor: string, about?: { ids?: string[]; titles?: string[] }): Promise<void> {
    const key = `open-questions:${actor}`;
    if (!about) {
      await this.ctx.storage.delete(key);
      return;
    }
    const stored = (await this.ctx.storage.get<OpenQuestion[]>(key)) ?? [];
    const ids = new Set(about.ids ?? []);
    const titles = new Set(about.titles ?? []);
    const keep = stored.filter(
      (q) =>
        !q.ids.some((id) => ids.has(id)) &&
        !(q.titles ?? []).some((t) => titles.has(t)) &&
        !((q.kind === "time" || q.kind === "who") && titles.has(q.mention))
    );
    if (keep.length === stored.length) return;
    if (keep.length === 0) await this.ctx.storage.delete(key);
    else await this.ctx.storage.put(key, keep);
  }

  /**
   * Existing nodes of one type (up to 400, not archived) with their graph
   * neighbours, for scoring a new mention against (see src/graph/matching.ts).
   */
  /**
   * Who needs a lift in the Heads-up. Children: child-role members and the
   * children of members. Adults: other members, their partners, and anyone
   * who is a parent; an adult is never a child, even when the graph records
   * their own parents (Tessa's mum PARENT_OF Tessa).
   */
  briefingChildAndAdultIds(
    recipients: ReadonlyArray<{ personId?: string | null; role?: string }>
  ): [Set<string>, Set<string>] {
    const adults = new Set<string>();
    const children = new Set<string>();
    for (const r of recipients) {
      if (!r.personId) continue;
      (r.role === "child" ? children : adults).add(r.personId);
    }
    const edges = this.ctx.storage.sql
      .exec<{ source_id: string; target_id: string; relation: string }>(
        "SELECT source_id, target_id, relation FROM edges WHERE relation IN ('PARENT_OF', 'PARTNER_OF')"
      )
      .toArray();
    for (const e of edges) {
      if (e.relation === "PARENT_OF") adults.add(e.source_id);
      else if (adults.has(e.source_id) || adults.has(e.target_id)) {
        adults.add(e.source_id);
        adults.add(e.target_id);
      }
    }
    for (const e of edges) {
      if (e.relation === "PARENT_OF" && !adults.has(e.target_id)) children.add(e.target_id);
    }
    for (const id of children) adults.delete(id);
    return [children, adults];
  }

  /** Members' first names and nicknames, lower-case, for the briefing check (aliases as Kinbrain stores them). */
  async briefingMemberNames(ids: string[]): Promise<Array<{ id: string; names: string[] }>> {
    return this.briefingMemberNamesSync(ids);
  }

  private briefingMemberNamesSync(ids: string[]): Array<{ id: string; names: string[] }> {
    return ids.map((id) => {
      const row = this.ctx.storage.sql.exec<{ label: string; props: string }>("SELECT label, props FROM nodes WHERE id = ?", id).toArray()[0];
      const props = row ? safeJsonParse<NodeProps>(row.props, {}) : {};
      const extra = aliasesOf(props as Record<string, unknown>)
        .map((n) => n.trim().split(/\s+/)[0]!.toLowerCase())
        .filter(Boolean);
      const first = (row?.label ?? id.replace(/^person:/, "")).trim().split(/[\s-]+/)[0]!.toLowerCase();
      return { id, names: [...new Set([first, ...extra])] };
    });
  }

  /** Lines the briefing check dropped, newest first, last 50 kept (to turn into evals). */
  async recordBriefingRejections(items: Array<{ text: string; by: string; reason: string }>, nowIso: string): Promise<void> {
    if (items.length === 0) return;
    const log = (await this.ctx.storage.get<Array<{ at: string; text: string; by: string; reason: string }>>("briefing:rejections")) ?? [];
    const fresh = [...items].reverse().map((i) => ({ at: nowIso, text: i.text, by: i.by, reason: i.reason }));
    await this.ctx.storage.put("briefing:rejections", [...fresh, ...log].slice(0, 50));
  }

  async listBriefingRejections(): Promise<Array<{ at: string; text: string; by: string; reason: string }>> {
    return (await this.ctx.storage.get<Array<{ at: string; text: string; by: string; reason: string }>>("briefing:rejections")) ?? [];
  }

  /** The household: the people behind chat recipients, plus their children and partners. */
  async householdPersonIds(): Promise<string[]> {
    const config = await this.getHouseholdConfig();
    const household = new Set(config.recipients.map((r) => r.personId).filter((id): id is string => !!id));
    for (const id of [...household]) {
      for (const row of this.ctx.storage.sql
        .exec<{ target_id: string }>(
          "SELECT target_id FROM edges WHERE source_id = ? AND relation IN ('PARENT_OF', 'PARTNER_OF')",
          id
        )
        .toArray()) {
        household.add(row.target_id);
      }
    }
    return [...household];
  }

  async listMatchCandidates(
    type: string
  ): Promise<Array<GraphNode & { household: boolean; neighbors: Array<{ id: string; label: string; relation: string }> }>> {
    const household = new Set(await this.householdPersonIds());
    const nodes = this.ctx.storage.sql
      .exec<NodeRow>(
        "SELECT id, type, label, props, source_msg_id, updated_at FROM nodes WHERE type = ? ORDER BY updated_at DESC LIMIT 400",
        type
      )
      .toArray()
      .map(parseNodeRow)
      .filter((n) => !isArchivedNode(n));
    return nodes.map((node) => {
      const neighbors = this.ctx.storage.sql
        .exec<{ id: string; label: string; relation: string }>(
          `SELECT n.id AS id, n.label AS label, e.relation AS relation
             FROM edges e JOIN nodes n ON n.id = CASE WHEN e.source_id = ? THEN e.target_id ELSE e.source_id END
            WHERE e.source_id = ? OR e.target_id = ?`,
          node.id,
          node.id,
          node.id
        )
        .toArray();
      return { ...node, household: household.has(node.id), neighbors };
    });
  }

  async listLinkableEntities(limit = 400): Promise<GraphNode[]> {
    return this.ctx.storage.sql
      .exec<NodeRow>(
        `SELECT id, type, label, props, source_msg_id, updated_at FROM nodes
         WHERE type IN ('Person','Pet','Organization','Place','Vehicle','Project','Asset')
         ORDER BY updated_at DESC LIMIT ?`,
        Math.max(1, Math.min(limit, 1000))
      )
      .toArray()
      .map(parseNodeRow)
      .filter((n) => !isArchivedNode(n));
  }

  /**
   * Graph Shell read RPC: lists recent conversation episodes (open & closed).
   */
  async listEpisodes(limit = 15, ownThread?: string): Promise<Episode[]> {
    const clamped = Math.max(1, Math.min(limit, 50));
    const where = ownThread !== undefined ? `WHERE ${ownThreadSql("thread_key", ownThread)}` : "";
    return this.ctx.storage.sql
      .exec<EpisodeRow>(
        `SELECT id, channel, thread_key, status, title, summary, topics, message_count, started_at, last_activity_at, closed_at FROM episodes ${where} ORDER BY last_activity_at DESC LIMIT ?`,
        clamped
      )
      .toArray()
      .map(parseEpisodeRow);
  }

  /**
   * Graph Shell read RPC: full-text search across nodes, episodes, and past
   * conversation messages using SQLite FTS5 (`bm25` ranked) with a safe `LIKE`
   * substring fallback for punctuation/reference numbers/phone numbers.
   */
  async searchBrain(input: SearchBrainInput): Promise<BrainSearchHit[]> {
    const rawQuery = input.query.trim();
    if (!rawQuery) return [];

    const scopes = new Set(
      input.scopes ?? ["node", "calendar", "todo", "episode", "message"]
    );
    const limit = Math.max(1, Math.min(input.limit ?? 12, 30));
    const ftsQuery = buildFts5Query(rawQuery);
    const likePattern = `%${rawQuery}%`;
    const hits: BrainSearchHit[] = [];
    // Conversations are private to the person having them.
    const own = input.ownThread;
    const ownEpisodeFilter = (column: string) =>
      own === undefined ? "1 = 1" : ownThreadSql(column, own);
    const ownMessageFilter = (table: string) =>
      own === undefined
        ? "1 = 1"
        : `(${table}.sender_id = '${own.replace(/'/g, "''")}' OR ${table}.episode_id IN (SELECT id FROM episodes WHERE ${ownThreadSql("thread_key", own)}))`;

    if (scopes.has("node")) {
      let nodeRows: NodeRow[] = [];
      if (ftsQuery) {
        try {
          nodeRows = this.ctx.storage.sql
            .exec<NodeRow>(
              `SELECT n.id, n.type, n.label, n.props, n.source_msg_id, n.updated_at
               FROM nodes_fts f
               JOIN nodes n ON n.id = f.node_id
               WHERE nodes_fts MATCH ?
               ORDER BY bm25(nodes_fts)
               LIMIT ?`,
              ftsQuery,
              limit
            )
            .toArray();
        } catch {
          nodeRows = [];
        }
      }
      if (nodeRows.length === 0) {
        nodeRows = this.ctx.storage.sql
          .exec<NodeRow>(
            `SELECT id, type, label, props, source_msg_id, updated_at
             FROM nodes
             WHERE id LIKE ? OR label LIKE ? OR props LIKE ?
             ORDER BY updated_at DESC
             LIMIT ?`,
            likePattern,
            likePattern,
            likePattern,
            limit
          )
          .toArray();
      }

      const typeFilter = input.nodeTypes?.length
        ? new Set(input.nodeTypes)
        : null;
      for (const row of nodeRows) {
        if (typeFilter && !typeFilter.has(row.type as NodeType)) continue;
        const parsed = parseNodeRow(row);
        hits.push({
          scope: "node",
          id: parsed.id,
          title: parsed.label,
          type: parsed.type,
          props: parsed.props,
          snippet: `${parsed.type}: ${parsed.label} ${JSON.stringify(parsed.props)}`.slice(
            0,
            300
          ),
          timestamp: parsed.updated_at,
        });
      }
    }

    if (scopes.has("calendar")) {
      let calRows: CalendarEventRow[] = [];
      if (ftsQuery) {
        try {
          calRows = this.ctx.storage.sql
            .exec<CalendarEventRow>(
              `SELECT c.id, c.uid, c.kind, c.title, c.start_at, c.end_at, c.all_day, c.timezone,
                      c.rrule, c.exdates, c.recurrence_parent_id, c.recurrence_instance_date,
                      c.status, c.location, c.notes, c.reminder_minutes, c.sequence,
                      c.supersedes_id, c.source_msg_id, c.created_by, c.created_at, c.updated_at
               FROM calendar_events_fts f
               JOIN calendar_events c ON c.rowid = f.rowid
               WHERE calendar_events_fts MATCH ? AND c.status != 'cancelled'
               ORDER BY bm25(calendar_events_fts)
               LIMIT ?`,
              ftsQuery,
              limit
            )
            .toArray();
        } catch {
          calRows = [];
        }
      }
      if (calRows.length === 0) {
        calRows = this.ctx.storage.sql
          .exec<CalendarEventRow>(
            `SELECT id, uid, kind, title, start_at, end_at, all_day, timezone,
                    rrule, exdates, recurrence_parent_id, recurrence_instance_date,
                    status, location, notes, reminder_minutes, sequence,
                    supersedes_id, source_msg_id, created_by, created_at, updated_at
             FROM calendar_events
             WHERE status != 'cancelled'
               AND (id LIKE ? OR title LIKE ? OR COALESCE(location, '') LIKE ? OR COALESCE(notes, '') LIKE ?)
             ORDER BY start_at ASC
             LIMIT ?`,
            likePattern,
            likePattern,
            likePattern,
            likePattern,
            limit
          )
          .toArray();
      }
      for (const row of calRows) {
        const ev = parseCalendarEventRow(row);
        const when = ev.end_at ? `${ev.start_at} → ${ev.end_at}` : ev.start_at;
        const loc = ev.location ? ` @ ${ev.location}` : "";
        const rec = ev.rrule ? ` [${ev.rrule}]` : "";
        hits.push({
          scope: "calendar",
          id: ev.id,
          title: ev.title,
          type: ev.kind,
          snippet: `${ev.kind.toUpperCase()}: ${ev.title} (${when}${loc}${rec})`.slice(
            0,
            300
          ),
          timestamp: ev.start_at,
        });
      }
    }

    if (scopes.has("todo")) {
      let todoRows: TodoRow[] = [];
      if (ftsQuery) {
        try {
          todoRows = this.ctx.storage.sql
            .exec<TodoRow>(
              `SELECT t.id, t.title, t.notes, t.status, t.assignee_person_id, t.created_by_person_id,
                      t.created_by, t.priority, t.due_date, t.rrule, t.recurrence_start_date, t.timezone,
                      t.calendar_event_id, t.last_completed_at, t.last_completed_by, t.source_msg_id,
                      t.created_at, t.updated_at
               FROM todos_fts f
               JOIN todos t ON t.rowid = f.rowid
               WHERE todos_fts MATCH ? AND t.status != 'cancelled'
               ORDER BY bm25(todos_fts)
               LIMIT ?`,
              ftsQuery,
              limit
            )
            .toArray();
        } catch {
          todoRows = [];
        }
      }
      if (todoRows.length === 0) {
        todoRows = this.ctx.storage.sql
          .exec<TodoRow>(
            `SELECT id, title, notes, status, assignee_person_id, created_by_person_id,
                    created_by, priority, due_date, rrule, recurrence_start_date, timezone,
                    calendar_event_id, last_completed_at, last_completed_by, source_msg_id,
                    created_at, updated_at
             FROM todos
             WHERE status != 'cancelled'
               AND (id LIKE ? OR title LIKE ? OR COALESCE(notes, '') LIKE ?)
             ORDER BY CASE WHEN status = 'open' THEN 0 ELSE 1 END ASC, updated_at DESC
             LIMIT ?`,
            likePattern,
            likePattern,
            likePattern,
            limit
          )
          .toArray();
      }
      const hydratedTodos = this.hydrateTodosSync(todoRows);
      for (const td of hydratedTodos) {
        const who = td.assignee_label ?? (td.assignee_person_id ? td.assignee_person_id : "Shared");
        const due = td.due_date ? `, due ${td.due_date}` : "";
        const rec = td.rrule ? `, ${td.rrule}` : "";
        const notePart = td.notes ? ` — ${td.notes}` : "";
        hits.push({
          scope: "todo",
          id: td.id,
          title: td.title,
          type: td.status,
          snippet: `TODO (${td.status}, ${who}${due}${rec}): ${td.title}${notePart}`.slice(
            0,
            300
          ),
          timestamp: td.due_date ?? td.updated_at,
        });
      }
    }

    if (scopes.has("episode")) {
      let epRows: EpisodeRow[] = [];
      if (ftsQuery) {
        try {
          epRows = this.ctx.storage.sql
            .exec<EpisodeRow>(
              `SELECT e.id, e.channel, e.thread_key, e.status, e.title, e.summary, e.topics, e.message_count, e.started_at, e.last_activity_at, e.closed_at
               FROM episodes_fts f
               JOIN episodes e ON e.id = f.episode_id
               WHERE episodes_fts MATCH ? AND ${ownEpisodeFilter("e.thread_key")}
               ORDER BY bm25(episodes_fts)
               LIMIT ?`,
              ftsQuery,
              limit
            )
            .toArray();
        } catch {
          epRows = [];
        }
      }
      if (epRows.length === 0) {
        epRows = this.ctx.storage.sql
          .exec<EpisodeRow>(
            `SELECT id, channel, thread_key, status, title, summary, topics, message_count, started_at, last_activity_at, closed_at
             FROM episodes
             WHERE (COALESCE(title, '') LIKE ? OR COALESCE(summary, '') LIKE ? OR topics LIKE ?)
               AND ${ownEpisodeFilter("thread_key")}
             ORDER BY last_activity_at DESC
             LIMIT ?`,
            likePattern,
            likePattern,
            likePattern,
            limit
          )
          .toArray();
      }
      for (const row of epRows) {
        const ep = parseEpisodeRow(row);
        if (!ep.summary && !ep.title) continue;
        hits.push({
          scope: "episode",
          id: ep.id,
          title: ep.title ?? "Conversation Episode",
          snippet: (ep.summary ?? "").slice(0, 300),
          timestamp: ep.closed_at ?? ep.last_activity_at,
        });
      }
    }

    if (scopes.has("message")) {
      let msgRows: ConversationMessageRow[] = [];
      if (ftsQuery) {
        try {
          msgRows = this.ctx.storage.sql
            .exec<ConversationMessageRow>(
              `SELECT m.id, m.channel, m.sender_id, m.sender_name, m.role, m.text, m.created_at, m.summarized, m.episode_id, m.reply_to_msg_id
               FROM messages_fts f
               JOIN conversation_messages m ON m.id = f.message_id
               WHERE messages_fts MATCH ? AND ${ownMessageFilter("m")}
               ORDER BY bm25(messages_fts)
               LIMIT ?`,
              ftsQuery,
              limit
            )
            .toArray();
        } catch {
          msgRows = [];
        }
      }
      if (msgRows.length === 0) {
        msgRows = this.ctx.storage.sql
          .exec<ConversationMessageRow>(
            `SELECT id, channel, sender_id, sender_name, role, text, created_at, summarized, episode_id, reply_to_msg_id
             FROM conversation_messages
             WHERE (text LIKE ? OR sender_name LIKE ?)
               AND ${ownMessageFilter("conversation_messages")}
             ORDER BY created_at DESC
             LIMIT ?`,
            likePattern,
            likePattern,
            limit
          )
          .toArray();
      }
      for (const row of msgRows) {
        hits.push({
          scope: "message",
          id: row.id,
          title: `${row.role === "assistant" ? resolveAppName(this.env) : row.sender_name} (${row.created_at.slice(0, 10)})`,
          snippet: row.text.slice(0, 300),
          timestamp: row.created_at,
        });
      }
    }

    return hits.slice(0, limit);
  }

  /**
   * Graph Shell read RPC: 1-to-2 hop neighborhood traversal around a node ID.
   */
  async getNeighbors(input: GetNeighborsInput): Promise<NeighborResult> {
    const depth = Math.max(1, Math.min(input.depth ?? 1, 2));
    const relationFilter = input.relations?.length
      ? new Set(input.relations)
      : null;

    const centerRow = this.ctx.storage.sql
      .exec<NodeRow>(
        "SELECT id, type, label, props, source_msg_id, updated_at FROM nodes WHERE id = ?",
        input.nodeId
      )
      .toArray()[0];

    const visitedIds = new Set<string>([input.nodeId]);
    let frontier = [input.nodeId];
    const edgeMap = new Map<string, GraphEdge>();

    for (let hop = 0; hop < depth && frontier.length > 0; hop++) {
      const nextFrontier: string[] = [];
      for (const currentId of frontier) {
        const edgeRows = this.ctx.storage.sql
          .exec<EdgeRow>(
            "SELECT source_id, target_id, relation, props FROM edges WHERE source_id = ? OR target_id = ?",
            currentId,
            currentId
          )
          .toArray();

        for (const row of edgeRows) {
          if (relationFilter && !relationFilter.has(row.relation as EdgeRelation)) {
            continue;
          }
          const edge = parseEdgeRow(row);
          edgeMap.set(`${edge.source_id}|${edge.relation}|${edge.target_id}`, edge);
          const otherId =
            edge.source_id === currentId ? edge.target_id : edge.source_id;
          if (!visitedIds.has(otherId)) {
            visitedIds.add(otherId);
            nextFrontier.push(otherId);
          }
        }
      }
      frontier = nextFrontier.slice(0, 30);
    }

    const neighborIds = [...visitedIds].filter((id) => id !== input.nodeId);
    const nodes: GraphNode[] = [];
    for (const id of neighborIds) {
      const row = this.ctx.storage.sql
        .exec<NodeRow>(
          "SELECT id, type, label, props, source_msg_id, updated_at FROM nodes WHERE id = ?",
          id
        )
        .toArray()[0];
      if (row) nodes.push(parseNodeRow(row));
    }

    const linkedCalRows = this.ctx.storage.sql
      .exec<CalendarEventRow>(
        `SELECT DISTINCT c.id, c.uid, c.kind, c.title, c.start_at, c.end_at, c.all_day, c.timezone,
                c.rrule, c.exdates, c.recurrence_parent_id, c.recurrence_instance_date,
                c.status, c.location, c.notes, c.reminder_minutes, c.sequence,
                c.supersedes_id, c.source_msg_id, c.created_by, c.created_at, c.updated_at
         FROM calendar_links l
         JOIN calendar_events c ON c.id = l.event_id
         WHERE l.node_id = ? AND c.status != 'cancelled'
         ORDER BY c.start_at ASC
         LIMIT 25`,
        input.nodeId
      )
      .toArray();
    const calendarEvents = this.hydrateCalendarEventsSync(linkedCalRows);

    const relatedTodoRows = this.ctx.storage.sql
      .exec<TodoRow>(
        `SELECT DISTINCT t.id, t.title, t.notes, t.status, t.assignee_person_id, t.created_by_person_id,
                t.created_by, t.priority, t.due_date, t.rrule, t.recurrence_start_date, t.timezone,
                t.calendar_event_id, t.last_completed_at, t.last_completed_by, t.source_msg_id,
                t.created_at, t.updated_at
         FROM todos t
         LEFT JOIN todo_links l ON l.todo_id = t.id
         WHERE t.status != 'cancelled'
           AND (t.assignee_person_id = ? OR l.node_id = ?)
         ORDER BY CASE WHEN t.status = 'open' THEN 0 ELSE 1 END ASC,
                  CASE WHEN t.due_date IS NULL THEN 1 ELSE 0 END ASC,
                  t.due_date ASC,
                  t.updated_at DESC
         LIMIT 25`,
        input.nodeId,
        input.nodeId
      )
      .toArray();
    const todos = this.hydrateTodosSync(relatedTodoRows);

    return {
      center: centerRow ? parseNodeRow(centerRow) : null,
      nodes,
      edges: [...edgeMap.values()],
      calendarEvents,
      todos,
    };
  }

  /**
   * Graph Shell read-only SQL tool RPC: strictly validated single-statement
   * SELECT/WITH query capped at 50 rows and 16 KB JSON output.
   */
  async runReadOnlySql(
    rawSql: string,
    hiddenNodeIds: string[] = [],
    /** The asking person's own conversation; others' chats stay out of reach. */
    ownThread?: string
  ): Promise<ReadOnlySqlResult> {
    const validated = validateReadOnlySql(rawSql, undefined, hiddenNodeIds, ownThread);
    if (!validated.ok) {
      return { ok: false, error: validated.error };
    }

    try {
      const rawRows = this.ctx.storage.sql
        .exec<Record<string, SqlStorageValue>>(validated.sql)
        .toArray();

      const rows: Array<Record<string, PropValue>> = [];
      let byteEstimate = 2;
      let truncated = false;

      for (const row of rawRows) {
        const cleanRow: Record<string, PropValue> = {};
        for (const [k, v] of Object.entries(row)) {
          if (
            v === null ||
            typeof v === "string" ||
            typeof v === "number" ||
            typeof v === "boolean"
          ) {
            cleanRow[k] = v;
          } else if (v instanceof ArrayBuffer) {
            cleanRow[k] = `<binary ${v.byteLength} bytes>`;
          } else {
            cleanRow[k] = String(v);
          }
        }
        const serialized = JSON.stringify(cleanRow);
        if (byteEstimate + serialized.length > MAX_SQL_JSON_BYTES && rows.length > 0) {
          truncated = true;
          break;
        }
        rows.push(cleanRow);
        byteEstimate += serialized.length + 1;
      }

      return {
        ok: true,
        rows,
        rowCount: rows.length,
        truncated,
      };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /**
   * Records a user or assistant conversation turn for working memory and
   * episode consolidation.
   */
  /** Returns false when nothing was saved: empty text, or a message with this id is already there. */
  async recordMessage(input: RecordMessageInput): Promise<boolean> {
    const text = input.text.trim();
    if (!text) return false;

    const createdAt = input.createdAt ?? new Date().toISOString();

    return this.ctx.storage.transactionSync(() => {
      const isNew =
        this.ctx.storage.sql
          .exec("SELECT 1 FROM conversation_messages WHERE id = ?", input.id)
          .toArray().length === 0;
      this.ctx.storage.sql.exec(
        `INSERT OR IGNORE INTO conversation_messages
           (id, channel, sender_id, sender_name, role, text, created_at, summarized, episode_id, reply_to_msg_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        input.id,
        input.channel,
        input.senderId,
        input.senderName,
        input.role,
        text.slice(0, 4000),
        createdAt,
        input.episodeId ?? null,
        input.replyToMsgId ?? null
      );

      if (input.episodeId) {
        this.ctx.storage.sql.exec(
          `UPDATE episodes
           SET last_activity_at = CASE WHEN ? > last_activity_at THEN ? ELSE last_activity_at END,
               message_count = (SELECT COUNT(*) FROM conversation_messages WHERE episode_id = ?)
           WHERE id = ?`,
          createdAt,
          createdAt,
          input.episodeId,
          input.episodeId
        );
      }
      return isNew;
    });
  }

  /**
   * Returns unsummarized conversation turns in chronological order.
   */
  async getUnsummarizedMessages(limit = 40): Promise<ConversationMessage[]> {
    return this.ctx.storage.sql
      .exec<ConversationMessageRow>(
        "SELECT id, channel, sender_id, sender_name, role, text, created_at, summarized, episode_id, reply_to_msg_id FROM conversation_messages WHERE summarized = 0 ORDER BY created_at ASC LIMIT ?",
        limit
      )
      .toArray()
      .map(parseConversationMessageRow);
  }

  /**
   * Returns the most recent conversation turns (including summarized ones) in
   * chronological order for rendering the mobile/portal Chat timeline.
   */
  async listRecentConversationMessages(
    limit = 50
  ): Promise<ConversationMessage[]> {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    return this.ctx.storage.sql
      .exec<ConversationMessageRow>(
        `SELECT id, channel, sender_id, sender_name, role, text, created_at, summarized, episode_id, reply_to_msg_id
         FROM conversation_messages
         ORDER BY created_at DESC
         LIMIT ?`,
        safeLimit
      )
      .toArray()
      .map(parseConversationMessageRow)
      .reverse();
  }

  /**
   * Recent messages from one person's own conversation on one channel: their
   * messages and Kinbrain's replies in their episodes. Other members' chats stay
   * private to them.
   */
  async listThreadMessages(
    channel: string,
    senderId: string,
    limit = 50,
    before?: string
  ): Promise<{ messages: ConversationMessage[]; hasMore: boolean }> {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const clearedAt =
      (await this.ctx.storage.get<string>(chatClearedKey(channel, senderId))) ?? "";
    const rows = this.ctx.storage.sql
      .exec<ThreadMessageRow>(
        `SELECT m.id, m.channel, m.sender_id, m.sender_name, m.role, m.text, m.created_at, m.summarized, m.episode_id, m.reply_to_msg_id,
                l.id AS undo_mutation_id, l.summary AS undo_summary,
                r.status AS reminder_status, r.snoozed_until AS reminder_snoozed_until
         FROM conversation_messages m
         LEFT JOIN message_undo u ON u.message_id = m.id
         LEFT JOIN mutation_log l ON l.id = u.mutation_id AND l.undone = 0
         LEFT JOIN reminder_message_status r ON r.message_id = m.id
         WHERE m.channel = ?
           AND (
             m.sender_id = ?
             OR m.episode_id IN (
               SELECT id FROM episodes
               WHERE channel = ? AND thread_key = ?
             )
           )
           AND m.created_at > ?
           AND (? = '' OR m.created_at < ?)
         ORDER BY m.created_at DESC
         LIMIT ?`,
        channel,
        senderId,
        channel,
        senderId,
        clearedAt,
        before ?? "",
        before ?? "",
        safeLimit + 1
      )
      .toArray();
    return {
      messages: rows
        .slice(0, safeLimit)
        .map((row) => ({
          ...parseConversationMessageRow(row),
          ...(row.undo_mutation_id
            ? { undo_mutation_id: row.undo_mutation_id, undo_summary: row.undo_summary }
            : {}),
          ...(row.reminder_status
            ? { reminder_status: row.reminder_status, reminder_snoozed_until: row.reminder_snoozed_until }
            : {}),
        }))
        .reverse(),
      hasMore: rows.length > safeLimit,
    };
  }

  /**
   * "Clear chat": hides everything said so far from this person's chat view.
   * Nothing is deleted, and whatever Kinbrain saved from it stays saved.
   */
  async clearChatView(channel: string, senderId: string, atIso: string): Promise<void> {
    await this.ctx.storage.put(chatClearedKey(channel, senderId), atIso);
    await this.recordAudit(senderId, "clear_chat_view", channel, atIso);
  }

  /**
   * Returns currently pending staged actions awaiting Confirm/Ignore approval.
   * Auto-dismisses any pending cards whose calendar/to-do proposals are already
   * satisfied in the live database, and ensures `payload.sourceChannel` is set.
   */
  async listPendingStagedActions(limit = 20): Promise<StagedAction[]> {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
    this.reconcileSatisfiedStagedActionsSync();
    return this.ctx.storage.sql
      .exec<StagedActionRow>(
        `SELECT id, proposed_by, payload, status, created_at
         FROM staged_actions
         WHERE status = 'pending'
         ORDER BY created_at DESC
         LIMIT ?`,
        safeLimit
      )
      .toArray()
      .map((row) => {
        const action = parseStagedActionRow(row);
        if (!action.payload.sourceChannel) {
          const inferred = this.inferStagedSourceChannelSync(
            action.payload,
            action.proposed_by
          );
          if (inferred) {
            action.payload = { ...action.payload, sourceChannel: inferred };
          }
        }
        return action;
      })
      .reverse();
  }

  /**
   * Persists a consolidated memory summary and marks its source messages as summarized.
   */
  async saveMemorySummary(
    input: SaveMemorySummaryInput
  ): Promise<MemorySummary> {
    const id = `mem:${crypto.randomUUID()}`;
    const createdAt = new Date().toISOString();

    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec(
        `INSERT INTO memory_summaries (id, summary, message_count, from_ts, to_ts, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        id,
        input.summary,
        input.messageIds.length,
        input.fromTs,
        input.toTs,
        createdAt
      );

      for (const messageId of input.messageIds) {
        this.ctx.storage.sql.exec(
          "UPDATE conversation_messages SET summarized = 1 WHERE id = ?",
          messageId
        );
      }
    });

    return {
      id,
      summary: input.summary,
      message_count: input.messageIds.length,
      from_ts: input.fromTs,
      to_ts: input.toTs,
      created_at: createdAt,
    };
  }

  async getMemorySummaries(limit = 10): Promise<MemorySummary[]> {
    return this.ctx.storage.sql
      .exec<MemorySummaryRow>(
        "SELECT id, summary, message_count, from_ts, to_ts, created_at FROM memory_summaries ORDER BY created_at DESC LIMIT ?",
        limit
      )
      .toArray()
      .reverse()
      .map(parseMemorySummaryRow);
  }

  /**
   * Atomically upserts nodes and edges into the household SQLite graph.
   * Existing node properties are merged with incoming properties so updates
   * enrich canonical records rather than wiping prior context.
   */
  /**
   * Every graph write passes through here: edges to nodes that don't exist are
   * dropped, edges written backwards (Organization BILLED_BY Account) are
   * flipped, and edges the node types can't support are dropped.
   */
  /**
   * The one way an edge is written: props merge into what is stored, and
   * one-at-a-time relationships (lives at, enrolled at, insured by, billed by)
   * end the previous value instead of overwriting it (see graph/temporal.ts).
   * Previous props of every edge it changes go into `journal` for Undo.
   */
  private writeEdgeSync(
    edge: { source_id: string; target_id: string; relation: EdgeRelation; props?: NodeProps },
    mode: TemporalMode,
    journal?: ChangedEdge[]
  ): { added: boolean; written: boolean } {
    const rows = this.ctx.storage.sql
      .exec<EdgeRow>(
        "SELECT source_id, target_id, relation, props FROM edges WHERE source_id = ? AND relation = ?",
        edge.source_id,
        edge.relation
      )
      .toArray();
    const same = rows.find((r) => r.target_id === edge.target_id);
    const plan = planEdgeWrite(
      edge,
      same ? safeJsonParse<NodeProps>(same.props, {}) : null,
      rows.filter((r) => r.target_id !== edge.target_id).map((r) => ({ target_id: r.target_id, props: safeJsonParse<NodeProps>(r.props, {}) })),
      mode,
      new Date().toISOString().slice(0, 10)
    );
    for (const ended of plan.end) {
      const prev = rows.find((r) => r.target_id === ended.target_id);
      if (prev) journal?.push({ source_id: prev.source_id, target_id: prev.target_id, relation: prev.relation, props: prev.props });
      this.ctx.storage.sql.exec(
        "UPDATE edges SET props = ? WHERE source_id = ? AND target_id = ? AND relation = ?",
        JSON.stringify(ended.props),
        edge.source_id,
        ended.target_id,
        edge.relation
      );
    }
    if (!plan.write) return { added: false, written: false };
    if (same) journal?.push({ source_id: same.source_id, target_id: same.target_id, relation: same.relation, props: same.props });
    this.ctx.storage.sql.exec(
      `INSERT INTO edges (source_id, target_id, relation, props)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(source_id, target_id, relation) DO UPDATE SET
         props = excluded.props`,
      edge.source_id,
      edge.target_id,
      edge.relation,
      JSON.stringify(plan.write)
    );
    return { added: !same, written: true };
  }

  private sanitizeMutationEdges(mutation: GraphMutationInput): GraphMutationInput {
    if (mutation.edges.length === 0) return mutation;
    const inMutation = new Map(mutation.nodes.map((n) => [n.id, n.type] as const));
    const typeOf = (id: string): NodeType | null =>
      inMutation.get(id) ??
      ((this.ctx.storage.sql
        .exec<{ type: string }>("SELECT type FROM nodes WHERE id = ?", id)
        .toArray()[0]?.type as NodeType | undefined) ?? null);
    const fix = sanitizeEdges(mutation.edges, typeOf);
    if (fix.dangling.length + fix.flipped.length + fix.invalid.length > 0) {
      const fmt = (e: { source_id: string; relation: string; target_id: string }) =>
        `${e.source_id} ${e.relation} ${e.target_id}`;
      console.log(
        JSON.stringify({
          message: "graph edge guard",
          dangling: fix.dangling.map(fmt),
          flipped: fix.flipped.map(fmt),
          invalid: fix.invalid.map(fmt),
        })
      );
    }
    return { ...mutation, edges: fix.edges };
  }

  async commitMutation(
    rawMutation: GraphMutationInput
  ): Promise<CommitMutationResult> {
    const mutation = this.sanitizeMutationEdges(rawMutation);
    const nowIso = new Date().toISOString();
    let nodesUpserted = 0;
    let edgesUpserted = 0;

    this.ctx.storage.transactionSync(() => {
      for (const node of mutation.nodes) {
        const existing = this.ctx.storage.sql
          .exec<NodeRow>("SELECT props FROM nodes WHERE id = ?", node.id)
          .toArray()[0];

        const existingProps = existing ? safeJsonParse<NodeProps>(existing.props, {}) : {};
        const mergedProps: NodeProps = {
          ...existingProps,
          ...(node.props ?? {}),
        };
        const hasIncomingTitle =
          typeof node.props?.title === "string" && node.props.title.trim().length > 0;
        const effectiveLabel =
          node.type === "Document" &&
          typeof mergedProps.title === "string" &&
          mergedProps.title.trim().length > 0 &&
          !hasIncomingTitle
            ? mergedProps.title.trim()
            : node.label;

        this.ctx.storage.sql.exec(
          `INSERT INTO nodes (id, type, label, props, source_msg_id, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             type = excluded.type,
             label = excluded.label,
             props = excluded.props,
             source_msg_id = COALESCE(excluded.source_msg_id, nodes.source_msg_id),
             updated_at = excluded.updated_at`,
          node.id,
          node.type,
          effectiveLabel,
          JSON.stringify(mergedProps),
          node.source_msg_id ?? mutation.sourceMsgId ?? null,
          nowIso
        );
        nodesUpserted++;
      }

      for (const edge of mutation.edges) {
        this.writeEdgeSync(edge, "supersede");
        edgesUpserted++;
      }
    });

    return { nodesUpserted, edgesUpserted };
  }

  /**
   * Stages a high-stakes graph mutation for explicit human approval.
   */
  async stageAction(
    proposedBy: string,
    payload: StagedActionPayload
  ): Promise<StagedAction> {
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();

    if (!payload.sourceChannel) {
      const inferred = this.inferStagedSourceChannelSync(payload, proposedBy);
      if (inferred) payload = { ...payload, sourceChannel: inferred };
    }

    const { notes, closesTodoIds } = this.replaceSameAppointmentCardsSync(payload);
    if (closesTodoIds.length > 0) {
      payload = { ...payload, closesTodoIds: [...new Set([...(payload.closesTodoIds ?? []), ...closesTodoIds])] };
    }
    if (notes.length > 0) payload = { ...payload, summary: [payload.summary, ...notes].filter(Boolean).join("\n") };
    this.ctx.storage.sql.exec(
      `INSERT INTO staged_actions (id, proposed_by, payload, status, created_at)
       VALUES (?, ?, ?, 'pending', ?)`,
      id,
      proposedBy,
      JSON.stringify(payload),
      createdAt
    );

    return {
      id,
      proposed_by: proposedBy,
      payload,
      status: "pending",
      created_at: createdAt,
    };
  }

  /**
   * Infers which channel/source originated a staged action card so the app can
   * label cards clearly (e.g. Telegram, Email, App, Tidy-up).
   */
  private inferStagedSourceChannelSync(
    payload: StagedActionPayload,
    proposedBy: string
  ): StagedActionSourceChannel | undefined {
    if (payload.sourceChannel) return payload.sourceChannel;
    const msgId = payload.sourceMessageId?.trim() ?? "";
    if (msgId.startsWith("mob:")) return "app";
    if (msgId.startsWith("email:")) return "email";
    if (msgId.startsWith("tg:")) return "telegram";

    const senderId = payload.senderId?.trim() ?? "";
    if (senderId.startsWith("mobile:")) return "app";
    if (senderId.startsWith("email:")) return "email";

    if (msgId) {
      const row = this.ctx.storage.sql
        .exec<{ channel: string }>(
          "SELECT channel FROM conversation_messages WHERE id = ? LIMIT 1",
          msgId
        )
        .toArray()[0];
      const ch = row?.channel?.toLowerCase();
      if (ch === "app" || ch === "telegram" || ch === "email") {
        return ch;
      }
    }

    const reason = (payload.reason ?? "").toLowerCase();
    const by = (proposedBy ?? "").toLowerCase();
    if (reason.includes("wrapping up")) return "wrap_up";
    if (
      reason.includes("hygiene") ||
      reason.includes("tidy-up") ||
      by.includes("tidy") ||
      by.includes("hygiene")
    ) {
      return "tidy";
    }
    return undefined;
  }

  /**
   * Auto-dismisses pending staged cards whose calendar/to-do proposals are
   * already satisfied in the live database (e.g. a sibling card was confirmed
   * on another channel, or the item was committed directly). Never dismisses
   * cards that also contain merges, playbooks, archives, or graph writes.
   */
  private reconcileSatisfiedStagedActionsSync(): number {
    const rows = this.ctx.storage.sql
      .exec<StagedActionRow>(
        "SELECT id, proposed_by, payload, status, created_at FROM staged_actions WHERE status = 'pending'"
      )
      .toArray();
    if (rows.length === 0) return 0;

    let liveEvents: Array<{
      id: string;
      title: string;
      start_at: string;
      location: string | null;
      rrule: string | null;
      status: string;
      people: string[];
    }> | null = null;

    let liveTodos: Array<{
      id: string;
      title: string;
      status: string;
      due_date: string | null;
      assignee_person_id: string | null;
    }> | null = null;

    const getLiveEvents = () => {
      if (liveEvents) return liveEvents;
      const evRows = this.ctx.storage.sql
        .exec<{
          id: string;
          title: string;
          start_at: string;
          location: string | null;
          rrule: string | null;
          status: string;
        }>(
          "SELECT id, title, start_at, location, rrule, status FROM calendar_events"
        )
        .toArray();
      const linkRows = this.ctx.storage.sql
        .exec<{ event_id: string; node_id: string; label: string | null }>(
          `SELECT cl.event_id, cl.node_id, n.label
           FROM calendar_links cl
           LEFT JOIN nodes n ON n.id = cl.node_id`
        )
        .toArray();
      const linksByEvent = new Map<
        string,
        Array<{ node_id: string; node_label: string | null }>
      >();
      for (const l of linkRows) {
        const list = linksByEvent.get(l.event_id) ?? [];
        list.push({ node_id: l.node_id, node_label: l.label });
        linksByEvent.set(l.event_id, list);
      }
      liveEvents = evRows.map((e) => ({
        ...e,
        people: firstNamesOf(linksByEvent.get(e.id)),
      }));
      return liveEvents;
    };

    const getLiveTodos = () => {
      if (liveTodos) return liveTodos;
      liveTodos = this.ctx.storage.sql
        .exec<{
          id: string;
          title: string;
          status: string;
          due_date: string | null;
          assignee_person_id: string | null;
        }>(
          "SELECT id, title, status, due_date, assignee_person_id FROM todos"
        )
        .toArray();
      return liveTodos;
    };

    const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
    const dismissed: string[] = [];

    for (const row of rows) {
      const action = parseStagedActionRow(row);
      const p = action.payload;
      if (
        p.mergeProposals?.length ||
        p.calendarMergeProposals?.length ||
        p.playbookProposal ||
        p.archiveNodeIds?.length ||
        p.nodes?.length ||
        p.edges?.length
      ) {
        continue;
      }

      const calOps = p.calendarProposals ?? [];
      const todoOps = p.todoProposals ?? [];
      if (calOps.length === 0 && todoOps.length === 0) continue;

      const allCalSatisfied = calOps.every((op) => {
        const events = getLiveEvents();
        if (op.op === "cancel") {
          const existing = events.find((e) => e.id === op.id);
          return !existing || existing.status === "cancelled";
        }
        if (op.op === "upsert") {
          const active = events.filter((e) => e.status !== "cancelled");
          if (op.id && active.some((e) => e.id === op.id)) return true;
          const incoming = {
            title: op.title,
            start_at: op.start_at,
            location: op.location ?? null,
            rrule: op.rrule ?? null,
            people: firstNamesOf(op.links),
          };
          return active.some((e) => {
            if (op.rrule || e.rrule) {
              return (
                norm(e.title) === norm(op.title) &&
                e.start_at.slice(0, 16) === op.start_at.slice(0, 16) &&
                (e.rrule ?? null) === (op.rrule ?? null)
              );
            }
            return (
              looksLikeSameAppointment(incoming, e) &&
              lookAlikeKind(incoming, e) === "same"
            );
          });
        }
        return false;
      });
      if (!allCalSatisfied) continue;

      const allTodosSatisfied = todoOps.every((op) => {
        const todos = getLiveTodos();
        if (op.op === "complete") {
          const existing = todos.find((t) => t.id === op.id);
          return Boolean(existing && existing.status === "done");
        }
        if (op.op === "cancel") {
          const existing = todos.find((t) => t.id === op.id);
          return !existing || existing.status === "cancelled";
        }
        if (op.op === "upsert") {
          if (op.id && todos.some((t) => t.id === op.id && t.status !== "cancelled")) {
            return true;
          }
          const titleNorm = norm(op.title);
          const assigneeNorm = op.assignee_person_id
            ? normalizeCanonicalNodeId(op.assignee_person_id, "Person")
            : null;
          return todos.some((t) => {
            if (t.status === "cancelled") return false;
            if (norm(t.title) !== titleNorm) return false;
            if (op.due_date && t.due_date && t.due_date.slice(0, 10) !== op.due_date.slice(0, 10)) {
              return false;
            }
            if (
              assigneeNorm &&
              t.assignee_person_id &&
              normalizeCanonicalNodeId(t.assignee_person_id, "Person") !== assigneeNorm
            ) {
              return false;
            }
            return true;
          });
        }
        return false;
      });
      if (!allTodosSatisfied) continue;

      this.ctx.storage.sql.exec(
        "UPDATE staged_actions SET status = 'ignored' WHERE id = ? AND status = 'pending'",
        row.id
      );
      dismissed.push(row.id);
    }

    if (dismissed.length > 0) {
      console.log(
        JSON.stringify({
          message: "staged card auto-dismissed (already satisfied)",
          dismissed,
        })
      );
    }
    return dismissed.length;
  }

  /**
   * One booking, one Confirm, and nothing dropped without saying so. Against
   * each pending card for a look-alike booking (sameAppointment.ts):
   * - same booking (same day, same or unknown people): a correction; the older
   *   card is set aside and the new one says "Replaces the earlier card ..."
   *   (only when it holds nothing else: to-dos, merges or a playbook keep it);
   * - anything else (a sibling's slot, another day): both stay, and the new card
   *   says the other is waiting, so the household confirms only one if it's a copy.
   * Returns the lines to add to the new card's summary, and the TODOs the replaced cards were moving.
   */
  private replaceSameAppointmentCardsSync(payload: StagedActionPayload): { notes: string[]; closesTodoIds: string[] } {
    const incoming = (payload.calendarProposals ?? [])
      .filter((op) => op.op === "upsert")
      .map((op) => ({ title: op.title, start_at: op.start_at, location: op.location ?? null, rrule: op.rrule ?? null, people: firstNamesOf(op.links) }));
    if (incoming.length === 0) return { notes: [], closesTodoIds: [] };
    const notes: string[] = [];
    const closesTodoIds: string[] = [];
    const replaced: string[] = [];
    const who = (people: string[]) => (people.length ? ` for ${people.map((n) => n.charAt(0).toUpperCase() + n.slice(1)).join(" & ")}` : "");
    const rows = this.ctx.storage.sql
      .exec<StagedActionRow>("SELECT id, proposed_by, payload, status, created_at FROM staged_actions WHERE status = 'pending'")
      .toArray();
    for (const row of rows) {
      const p = parseStagedActionRow(row).payload;
      const ops = (p.calendarProposals ?? [])
        .filter((op) => op.op === "upsert")
        .map((op) => ({ title: op.title, start_at: op.start_at, location: op.location ?? null, rrule: op.rrule ?? null, people: firstNamesOf(op.links) }));
      const matches = ops.map((op) => ({ op, with: incoming.find((n) => looksLikeSameAppointment(n, op)) })).filter((m) => m.with);
      if (matches.length === 0) continue;
      const onlyCalendar = !(p.todoProposals?.length || p.shoppingProposals?.length || p.mergeProposals?.length || p.calendarMergeProposals?.length || p.playbookProposal);
      const allSame = matches.length === ops.length && matches.every((m) => lookAlikeKind(m.with!, m.op) === "same");
      if (allSame && onlyCalendar) {
        this.ctx.storage.sql.exec("UPDATE staged_actions SET status = 'ignored' WHERE id = ? AND status = 'pending'", row.id);
        replaced.push(row.id);
        closesTodoIds.push(...(p.closesTodoIds ?? []));
        for (const m of matches) notes.push(`Replaces the earlier card for ${m.op.title} on ${m.op.start_at.slice(0, 10)}.`);
      } else {
        for (const m of matches) {
          notes.push(`Also waiting for your OK: ${m.op.title} on ${m.op.start_at.slice(0, 10)}${who(m.op.people)}. If it's the same booking, confirm only one.`);
        }
      }
    }
    if (replaced.length > 0) {
      console.log(JSON.stringify({ message: "staged card replaced by a newer card for the same appointment", replaced }));
    }
    return { notes, closesTodoIds };
  }

  /**
   * A TODO being moved onto the calendar closes when its pending card is
   * confirmed. Returns the updated card, or null when it isn't pending.
   */
  async closeTodoOnConfirm(actionId: string, todoId: string): Promise<StagedAction | null> {
    const row = this.ctx.storage.sql
      .exec<StagedActionRow>(
        "SELECT id, proposed_by, payload, status, created_at FROM staged_actions WHERE id = ? AND status = 'pending'",
        actionId
      )
      .toArray()[0];
    const todo = this.getTodoRowSync(todoId);
    if (!row || !todo) return null;
    const action = parseStagedActionRow(row);
    const ids = action.payload.closesTodoIds ?? [];
    if (ids.includes(todo.id)) return action;
    const payload: StagedActionPayload = {
      ...action.payload,
      closesTodoIds: [...ids, todo.id],
      summary: `${action.payload.summary}\nTakes "${todo.title}" off the to-do list`,
    };
    this.ctx.storage.sql.exec("UPDATE staged_actions SET payload = ? WHERE id = ?", JSON.stringify(payload), actionId);
    return { ...action, payload };
  }

  /**
   * Writes held nodes (props merged into what is stored) and their edges, the
   * way a confirmed card saves them. Must be invoked inside a `transactionSync` block.
   */
  private commitHeldGraphInTransaction(
    nodes: StagedActionPayload["nodes"],
    edges: StagedActionPayload["edges"],
    nowIso: string,
    fallbackSourceMsgId?: string | null
  ): void {
    for (const node of nodes) {
      const existing = this.ctx.storage.sql
        .exec<NodeRow>("SELECT props FROM nodes WHERE id = ?", node.id)
        .toArray()[0];

      const mergedProps: NodeProps = {
        ...(existing ? safeJsonParse<NodeProps>(existing.props, {}) : {}),
        ...(node.props ?? {}),
      };

      this.ctx.storage.sql.exec(
        `INSERT INTO nodes (id, type, label, props, source_msg_id, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           type = excluded.type,
           label = excluded.label,
           props = excluded.props,
           source_msg_id = COALESCE(excluded.source_msg_id, nodes.source_msg_id),
           updated_at = excluded.updated_at`,
        node.id,
        node.type,
        node.label,
        JSON.stringify(mergedProps),
        node.source_msg_id ?? fallbackSourceMsgId ?? null,
        nowIso
      );
    }

    for (const edge of edges) {
      this.writeEdgeSync(edge, "supersede");
    }
  }

  /**
   * The calendar can change while a card waits (another card for the same
   * booking gets confirmed first), so look again at Confirm: a new entry that
   * is already saved, same start and same thing, updates that entry instead of
   * adding a second copy. What is saved wins; the card only fills in gaps.
   * Must be invoked inside a `transactionSync` block.
   */
  private withoutSecondCopiesSync(ops: CalendarProposalOp[]): CalendarProposalOp[] {
    const saved = this.hydrateCalendarEventsSync(
      this.ctx.storage.sql
        .exec<CalendarEventRow>("SELECT * FROM calendar_events WHERE status != 'cancelled'")
        .toArray()
    );
    return ops.map((op) => {
      if (op.op !== "upsert" || op.supersedes_id || op.status === "cancelled" || op.rrule) return op;
      const id = normalizeCanonicalCalendarId(op.id ?? op.title, op.title);
      if (this.getCalendarEventRowSync(id)) return op;
      const allDay = op.all_day ?? /^\d{4}-\d{2}-\d{2}$/.test(op.start_at.trim());
      const people = firstNamesOf(op.links);
      const candidates = saved.filter((e) => {
        if (e.rrule || e.all_day !== allDay) return false;
        const sameStart = allDay
          ? e.start_at.slice(0, 10) === op.start_at.slice(0, 10)
          : sameEventStart(e.start_at, op.start_at);
        if (!sameStart) return false;
        const theirs = firstNamesOf(e.links);
        return people.length === 0 || theirs.length === 0 || people.some((p) => theirs.includes(p));
      });
      const twin = findMatchingCalendarEvent({ kind: op.kind, title: op.title, start_at: op.start_at, all_day: allDay }, candidates);
      if (!twin) return op;
      console.log(JSON.stringify({ message: "confirm: already on the calendar, updating it instead of adding a copy", id: twin.id }));
      const moreSpecific = calendarTitleWords(op.title).size > calendarTitleWords(twin.title).size;
      return {
        ...op,
        id: twin.id,
        kind: twin.kind,
        title: moreSpecific ? op.title : twin.title,
        start_at: twin.start_at,
        end_at: twin.end_at ?? op.end_at,
        location: twin.location ?? op.location,
        notes: twin.notes ?? op.notes,
        reminder_minutes: twin.reminder_minutes ?? op.reminder_minutes,
        status: twin.status === "confirmed" ? twin.status : op.status,
        replaceLinks: false,
      };
    });
  }

  /**
   * Confirms a pending staged action and atomically commits its graph mutation.
   */
  async confirmStagedAction(actionId: string): Promise<StagedActionResolution> {
    const row = this.ctx.storage.sql
      .exec<StagedActionRow>(
        "SELECT id, proposed_by, payload, status, created_at FROM staged_actions WHERE id = ?",
        actionId
      )
      .toArray()[0];

    if (!row) {
      return { status: "not_found" };
    }

    const action = parseStagedActionRow(row);
    if (action.status !== "pending") {
      return { status: "already_resolved", action };
    }

    const nowIso = new Date().toISOString();
    const config = await this.getHouseholdConfig();
    const defaultTz = config.timezone || this.env.DEFAULT_TIMEZONE || "Europe/London";
    const hasTodoProposals = Boolean(
      action.payload.todoProposals && action.payload.todoProposals.length > 0
    );
    let todoHeadsUps: TodoHeadsUpEvent[] = [];

    this.ctx.storage.transactionSync(() => {
      this.commitHeldGraphInTransaction(
        action.payload.nodes,
        action.payload.edges,
        nowIso,
        action.payload.sourceMessageId
      );

      if (action.payload.playbookProposal) {
        const pb = action.payload.playbookProposal;
        const scan = scanForPromptInjection(
          `${pb.title}\n${pb.triggers.join(", ")}\n${pb.content}`
        );
        if (scan.safe) {
          const cleanSlug = pb.slug
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9-]+/g, "-")
            .replace(/^-+|-+$/g, "")
            .slice(0, 60);
          const existingPb = this.ctx.storage.sql
            .exec<PlaybookRow>(
              "SELECT id, slug, title, triggers, content, version, use_count, updated_at, updated_by FROM playbooks WHERE slug = ?",
              cleanSlug
            )
            .toArray()[0];
          const pbId = existingPb?.id ?? `playbook:${cleanSlug}`;
          const nextVer = (existingPb?.version ?? 0) + 1;
          this.ctx.storage.sql.exec(
            `INSERT INTO playbooks (id, slug, title, triggers, content, version, use_count, updated_at, updated_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(slug) DO UPDATE SET
               title = excluded.title,
               triggers = excluded.triggers,
               content = excluded.content,
               version = excluded.version,
               updated_at = excluded.updated_at,
               updated_by = excluded.updated_by`,
            pbId,
            cleanSlug,
            pb.title.trim().slice(0, 120),
            JSON.stringify(pb.triggers.slice(0, 10)),
            pb.content.trim().slice(0, 4000),
            nextVer,
            existingPb?.use_count ?? 0,
            nowIso,
            action.proposed_by
          );
        }
      }

      if (
        action.payload.calendarProposals &&
        action.payload.calendarProposals.length > 0
      ) {
        this.applyCalendarProposalOpsSync(this.withoutSecondCopiesSync(action.payload.calendarProposals), {
          sourceMsgId: action.payload.sourceMessageId,
          actor: action.proposed_by,
          defaultTimezone: defaultTz,
          nowIso,
        });
      }

      // TODOs moved onto the calendar by this card: only those still open (one may have been done since).
      const moved = (action.payload.closesTodoIds ?? []).filter((id) => this.getTodoRowSync(id)?.status === "open");
      if (moved.length > 0) {
        this.applyTodoOpsInTransaction(
          moved.map((id) => ({ op: "cancel" as const, id, reason: "Moved to the calendar" })),
          {
            actorName: action.payload.senderName ?? action.proposed_by,
            sourceMsgId: action.payload.sourceMessageId ?? null,
            nowIso,
            defaultTimezone: defaultTz,
          }
        );
      }

      if (hasTodoProposals) {
        // Resolve acting person for cross-person heads-up detection
        let actorPersonId: string | null = null;
        if (action.payload.senderId) {
          const senderRec = config.recipients.find(
            (r) => r.recipientId === action.payload.senderId
          );
          if (senderRec?.personId) {
            actorPersonId =
              this.resolvePersonSync({ personId: senderRec.personId })?.id ?? null;
          } else if (senderRec?.name) {
            actorPersonId =
              this.resolvePersonSync({ name: senderRec.name })?.id ?? null;
          }
        }
        if (!actorPersonId) {
          const candidateName = action.payload.senderName ?? action.proposed_by;
          actorPersonId =
            this.resolvePersonSync({ name: candidateName })?.id ?? null;
        }

        const todoResult = this.applyTodoOpsInTransaction(
          action.payload.todoProposals!,
          {
            actorName: action.payload.senderName ?? action.proposed_by,
            actorPersonId,
            sourceMsgId: action.payload.sourceMessageId ?? null,
            nowIso,
            defaultTimezone: defaultTz,
            deduplicate: true,
          }
        );
        todoHeadsUps = todoResult.headsUps;
      }

      if (
        action.payload.shoppingProposals &&
        action.payload.shoppingProposals.length > 0
      ) {
        this.applyShoppingOpsInTransaction(action.payload.shoppingProposals, {
          actor: action.payload.senderName ?? action.proposed_by,
          sourceMsgId: action.payload.sourceMessageId ?? null,
          nowIso,
        });
      }

      const hasReminderProposals = Boolean(
        action.payload.reminderProposals &&
          action.payload.reminderProposals.length > 0
      );
      if (hasReminderProposals) {
        this.applyReminderOpsInTransaction(action.payload.reminderProposals!, {
          actorName: action.payload.senderName ?? action.proposed_by,
          actorPersonId: null,
          sourceMsgId: action.payload.sourceMessageId ?? null,
          nowIso,
          defaultTimezone: defaultTz,
        });
      }

      if (
        action.payload.mergeProposals &&
        action.payload.mergeProposals.length > 0
      ) {
        for (const mp of action.payload.mergeProposals) {
          this.mergeNodesInTransaction(mp.duplicateId, mp.canonicalId, nowIso);
        }
      }

      if (
        action.payload.calendarMergeProposals &&
        action.payload.calendarMergeProposals.length > 0
      ) {
        for (const cmp of action.payload.calendarMergeProposals) {
          this.mergeCalendarEventsInTransaction(
            cmp.duplicateEventId,
            cmp.canonicalEventId,
            nowIso
          );
        }
      }

      if (
        action.payload.archiveNodeIds &&
        action.payload.archiveNodeIds.length > 0
      ) {
        for (const archiveId of action.payload.archiveNodeIds) {
          const existing = this.ctx.storage.sql
            .exec<NodeRow>("SELECT props FROM nodes WHERE id = ?", archiveId)
            .toArray()[0];
          if (!existing) continue;
          const nextProps: NodeProps = {
            ...safeJsonParse<NodeProps>(existing.props, {}),
            archived: true,
            archived_at: nowIso,
          };
          this.ctx.storage.sql.exec(
            "UPDATE nodes SET props = ?, updated_at = ? WHERE id = ?",
            JSON.stringify(nextProps),
            nowIso,
            archiveId
          );
        }
      }

      this.ctx.storage.sql.exec(
        "UPDATE staged_actions SET status = 'confirmed' WHERE id = ?",
        actionId
      );
      this.reconcileSatisfiedStagedActionsSync();
    });

    if (
      action.payload.reminderProposals &&
      action.payload.reminderProposals.length > 0
    ) {
      await this.syncNextAlarm();
    }

    if (action.payload.mergeProposals && action.payload.mergeProposals.length > 0) {
      await this.repointPersonConfig();
    }

    await this.recordAudit(
      action.proposed_by,
      "confirm_staged",
      actionId,
      action.payload.summary
    );

    return {
      status: "confirmed",
      action: { ...action, status: "confirmed" },
      ...(hasTodoProposals ? { todoHeadsUps } : {}),
    };
  }

  /**
   * Marks a pending staged action as ignored without mutating the graph.
   */
  async ignoreStagedAction(actionId: string): Promise<StagedActionResolution> {
    const row = this.ctx.storage.sql
      .exec<StagedActionRow>(
        "SELECT id, proposed_by, payload, status, created_at FROM staged_actions WHERE id = ?",
        actionId
      )
      .toArray()[0];

    if (!row) {
      return { status: "not_found" };
    }

    const action = parseStagedActionRow(row);
    if (action.status !== "pending") {
      return { status: "already_resolved", action };
    }

    this.ctx.storage.sql.exec(
      "UPDATE staged_actions SET status = 'ignored' WHERE id = ?",
      actionId
    );

    return {
      status: "ignored",
      action: { ...action, status: "ignored" },
    };
  }

  /**
   * Returns the entire household SQLite graph and staged actions for debugging.
   */
  async getGraphSnapshot(): Promise<GraphSnapshot> {
    const nodes = this.ctx.storage.sql
      .exec<NodeRow>(
        "SELECT id, type, label, props, source_msg_id, updated_at FROM nodes ORDER BY updated_at DESC"
      )
      .toArray()
      .map(parseNodeRow);

    const edges = this.ctx.storage.sql
      .exec<EdgeRow>(
        "SELECT source_id, target_id, relation, props FROM edges ORDER BY source_id ASC"
      )
      .toArray()
      .map(parseEdgeRow);

    const staged_actions = this.ctx.storage.sql
      .exec<StagedActionRow>(
        "SELECT id, proposed_by, payload, status, created_at FROM staged_actions ORDER BY created_at DESC"
      )
      .toArray()
      .map(parseStagedActionRow);

    const recent_messages = this.ctx.storage.sql
      .exec<ConversationMessageRow>(
        "SELECT id, channel, sender_id, sender_name, role, text, created_at, summarized, episode_id, reply_to_msg_id FROM conversation_messages ORDER BY created_at DESC LIMIT 30"
      )
      .toArray()
      .reverse()
      .map(parseConversationMessageRow);

    const memory_summaries = this.ctx.storage.sql
      .exec<MemorySummaryRow>(
        "SELECT id, summary, message_count, from_ts, to_ts, created_at FROM memory_summaries ORDER BY created_at DESC LIMIT 10"
      )
      .toArray()
      .reverse()
      .map(parseMemorySummaryRow);

    const episodes = this.ctx.storage.sql
      .exec<EpisodeRow>(
        "SELECT id, channel, thread_key, status, title, summary, topics, message_count, started_at, last_activity_at, closed_at FROM episodes ORDER BY last_activity_at DESC LIMIT 20"
      )
      .toArray()
      .map(parseEpisodeRow);

    const profiles = await this.listProfiles();
    const playbooks = await this.listPlaybooks(30);
    const audit_log = await this.getAuditLog(30);
    const config = await this.getHouseholdConfig();
    const ai_config = await this.getPublicAiConfig();
    const calendar_events = await this.listCalendarEvents({
      includeCancelled: false,
    });
    const todos = await this.listTodos({ status: "all", limit: 200 });

    return {
      nodes,
      edges,
      staged_actions,
      recent_messages,
      memory_summaries,
      episodes,
      profiles,
      playbooks,
      audit_log,
      approval_mode: config.approvalMode ?? "smart",
      ai_config,
      calendar_events,
      todos,
    };
  }

  /**
   * Registers a household member for 07:30 AM daily briefings and ensures
   * an alarm is scheduled.
   */
  async registerRecipient(
    recipient: {
      channel: string;
      recipientId: string;
      name?: string;
      role?: "admin" | "member" | "child";
      personId?: string;
    },
    timezone?: string
  ): Promise<HouseholdConfig> {
    const existing = await this.getHouseholdConfig();
    const nextConfig: HouseholdConfig = {
      timezone: timezone ?? existing.timezone,
      briefingHour: existing.briefingHour,
      briefingMinute: existing.briefingMinute,
      approvalMode: existing.approvalMode ?? "smart",
      rateLimitPerHour: existing.rateLimitPerHour ?? 60,
      briefingPrefs: existing.briefingPrefs ?? { ...DEFAULT_BRIEFING_PREFERENCES },
      ...(existing.theme ? { theme: existing.theme } : {}),
      ...(existing.primaryChannels ? { primaryChannels: existing.primaryChannels } : {}),
      recipients: upsertRecipient(existing.recipients, recipient),
    };

    await this.ctx.storage.put(HOUSEHOLD_CONFIG_KEY, nextConfig);

    const currentAlarm = await this.ctx.storage.getAlarm();
    if (currentAlarm === null) {
      await this.scheduleNextBriefing();
    }
    const existingTidy = await this.ctx.storage.get<number>(
      NEXT_TIDY_QUEUE_MS_KEY
    );
    if (existingTidy === undefined) {
      await this.scheduleNextTidyQueue();
    }

    return nextConfig;
  }

  async getHouseholdConfig(): Promise<HouseholdConfig> {
    const stored =
      await this.ctx.storage.get<HouseholdConfig>(HOUSEHOLD_CONFIG_KEY);
    if (stored) {
      return {
        ...stored,
        theme: stored.theme ?? "ice",
        approvalMode: stored.approvalMode ?? "smart",
        rateLimitPerHour: stored.rateLimitPerHour ?? 60,
        briefingPrefs: {
          ...DEFAULT_BRIEFING_PREFERENCES,
          ...(stored.briefingPrefs ?? {}),
        },
      };
    }
    return {
      timezone: this.env.DEFAULT_TIMEZONE || "UTC",
      briefingHour: DEFAULT_BRIEFING_HOUR,
      briefingMinute: DEFAULT_BRIEFING_MINUTE,
      theme: "ice",
      approvalMode: "smart",
      rateLimitPerHour: 60,
      briefingPrefs: { ...DEFAULT_BRIEFING_PREFERENCES },
      recipients: [],
    };
  }

  // ---------------------------------------------------------------------
  // Eval support (dev-only). All methods except evalInit require the eval
  // flag, which can only be set for ids matching isEvalFamilyId.
  // ---------------------------------------------------------------------

  private async isEvalFamily(): Promise<boolean> {
    return (await this.ctx.storage.get<string>(EVAL_FAMILY_KEY)) !== undefined;
  }

  private async assertEval(): Promise<void> {
    if (!(await this.isEvalFamily())) {
      throw new Error("eval mode not enabled for this family");
    }
  }

  async evalInit(familyId: string): Promise<void> {
    if (!isEvalEnabled(this.env)) {
      throw new Error("eval mode disabled");
    }
    if (!isEvalFamilyId(familyId)) {
      throw new Error("invalid eval family id");
    }
    await this.ctx.storage.put(EVAL_FAMILY_KEY, familyId);
    await this.ctx.storage.deleteAlarm();
  }

  async evalBeginTurn(turnId: string): Promise<void> {
    await this.assertEval();
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO eval_turns (turn_id, status, started_at) VALUES (?, 'pending', ?)",
      turnId,
      new Date().toISOString()
    );
    await this.ctx.storage.put(EVAL_CURRENT_TURN_KEY, turnId);
  }

  async evalAppendOutbox(
    entry: Omit<EvalOutboxEntry, "seq" | "turnId" | "createdAt">
  ): Promise<void> {
    await this.assertEval();
    const turnId =
      (await this.ctx.storage.get<string>(EVAL_CURRENT_TURN_KEY)) ?? null;
    this.ctx.storage.sql.exec(
      "INSERT INTO eval_outbox (turn_id, kind, recipient_id, body, buttons, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      turnId,
      entry.kind,
      entry.recipientId,
      entry.body,
      entry.buttons ? JSON.stringify(entry.buttons) : null,
      new Date().toISOString()
    );
  }

  async evalRecordAgentResult(
    turnId: string,
    trace: EvalTurnRecord["agent"]
  ): Promise<void> {
    await this.assertEval();
    this.ctx.storage.sql.exec(
      "UPDATE eval_turns SET agent = ? WHERE turn_id = ?",
      trace ? JSON.stringify(trace) : null,
      turnId
    );
  }

  async evalFinishTurn(turnId: string, error?: string): Promise<void> {
    await this.assertEval();
    const now = new Date().toISOString();
    this.ctx.storage.sql.exec(
      "INSERT INTO eval_turns (turn_id, status, error, started_at, finished_at) VALUES (?, 'done', ?, ?, ?) " +
        "ON CONFLICT(turn_id) DO UPDATE SET status = 'done', error = excluded.error, finished_at = excluded.finished_at",
      turnId,
      error ?? null,
      now,
      now
    );
  }

  private evalBuildTurn(row: {
    turn_id: string;
    status: string;
    error: string | null;
    started_at: string;
    finished_at: string | null;
    agent: string | null;
  }): EvalTurnRecord {
    const replies = this.ctx.storage.sql
      .exec<{
        seq: number;
        turn_id: string | null;
        kind: EvalOutboxEntry["kind"];
        recipient_id: string;
        body: string;
        buttons: string | null;
        created_at: string;
      }>(
        "SELECT seq, turn_id, kind, recipient_id, body, buttons, created_at FROM eval_outbox WHERE turn_id = ? AND kind NOT IN ('interim', 'delete') ORDER BY seq ASC",
        row.turn_id
      )
      .toArray()
      .map((r): EvalOutboxEntry => ({
        seq: r.seq,
        turnId: r.turn_id,
        kind: r.kind,
        recipientId: r.recipient_id,
        body: r.body,
        ...(r.buttons ? { buttons: JSON.parse(r.buttons) } : {}),
        createdAt: r.created_at,
      }));
    const record: EvalTurnRecord = {
      turnId: row.turn_id,
      status: row.status === "done" ? "done" : "pending",
      startedAt: row.started_at,
      replies,
    };
    if (row.error !== null) record.error = row.error;
    if (row.finished_at !== null) record.finishedAt = row.finished_at;
    if (row.agent) record.agent = JSON.parse(row.agent);
    return record;
  }

  async evalGetTurn(turnId: string): Promise<EvalTurnRecord | null> {
    await this.assertEval();
    const rows = this.ctx.storage.sql
      .exec<{
        turn_id: string;
        status: string;
        error: string | null;
        started_at: string;
        finished_at: string | null;
        agent: string | null;
      }>(
        "SELECT turn_id, status, error, started_at, finished_at, agent FROM eval_turns WHERE turn_id = ?",
        turnId
      )
      .toArray();
    return rows[0] ? this.evalBuildTurn(rows[0]) : null;
  }

  async evalSnapshot(): Promise<EvalSnapshot> {
    await this.assertEval();
    const graph = await this.getGraphSnapshot();
    const turnRows = this.ctx.storage.sql
      .exec<{
        turn_id: string;
        status: string;
        error: string | null;
        started_at: string;
        finished_at: string | null;
        agent: string | null;
      }>(
        "SELECT turn_id, status, error, started_at, finished_at, agent FROM eval_turns ORDER BY started_at ASC, rowid ASC"
      )
      .toArray();
    const stagedActions = this.ctx.storage.sql
      .exec<{ id: string; status: string; payload: string }>(
        "SELECT id, status, payload FROM staged_actions ORDER BY created_at ASC"
      )
      .toArray()
      .map((r) => {
        let payload: unknown = r.payload;
        try {
          payload = JSON.parse(r.payload);
        } catch {
          // keep raw string
        }
        const summary =
          payload && typeof payload === "object" &&
          typeof (payload as { summary?: unknown }).summary === "string"
            ? (payload as { summary: string }).summary
            : "";
        return { id: r.id, status: r.status, summary, payload };
      });
    const shoppingList = await this.listShopping({ status: "all", historyLimit: 0 });
    return {
      calendar: await this.listCalendarEvents(),
      todos: await this.listTodos({ status: "all" }),
      shopping: {
        open: shoppingList.open,
        bought: shoppingList.bought,
      },
      nodes: graph.nodes,
      edges: graph.edges,
      stagedActions,
      turns: turnRows.map((r) => this.evalBuildTurn(r)),
      tidy: this.ctx.storage.sql
        .exec("SELECT * FROM tidy_queue ORDER BY created_at ASC, rowid ASC")
        .toArray()
        .map((r) => {
          const row = this.parseTidyRow(r);
          return { id: row.id, kind: row.kind, status: row.status, payload: row.payload };
        }),
    };
  }

  /**
   * Long-memory evals: loads past chats as episodes, oldest first, and wraps
   * each one up exactly as the alarm would once it went idle (same model
   * consolidation, same applyConsolidation), with that moment as "now" so
   * dated facts start and end in order. Then, unless told not to, one silent
   * tidy-up with the gardener, as the daily pass would have run.
   */
  async evalLoadEpisodes(
    episodes: EvalEpisodeMessage[][],
    opts: { tidy: boolean }
  ): Promise<{ episodes: number; messages: number }> {
    await this.assertEval();
    const ordered = episodes
      .filter((msgs) => msgs.length > 0)
      .map((msgs) => [...msgs].sort((a, b) => a.at.localeCompare(b.at)))
      .sort((a, b) => a[0]!.at.localeCompare(b[0]!.at));
    let messages = 0;
    for (const msgs of ordered) {
      const id = `ep:eval-${crypto.randomUUID()}`;
      const first = msgs[0]!.at;
      this.ctx.storage.sql.exec(
        `INSERT INTO episodes (id, channel, thread_key, status, title, summary, topics, message_count, started_at, last_activity_at, closed_at)
         VALUES (?, 'eval', 'eval-seed', 'open', NULL, NULL, '[]', 0, ?, ?, NULL)`,
        id,
        first,
        first
      );
      for (const [idx, m] of msgs.entries()) {
        await this.recordMessage({
          id: `${id}:${idx}`,
          channel: "eval",
          senderId: m.senderId,
          senderName: m.senderName,
          role: m.role,
          text: m.text,
          createdAt: m.at,
          episodeId: id,
        });
        messages++;
      }
      const idleAt = Date.parse(msgs[msgs.length - 1]!.at) + DEFAULT_EPISODE_IDLE_GAP_MS + 60_000;
      await this.consolidateIdleEpisodesInAlarm(new Date(idleAt).toISOString());
    }
    if (opts.tidy) await this.tidyUp({ mode: "silent", gardener: true, proposedBy: "graph-gardener" });
    return { episodes: ordered.length, messages };
  }

  async evalWipe(): Promise<void> {
    await this.assertEval();
    const familyId = await this.ctx.storage.get<string>(EVAL_FAMILY_KEY);
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    // deleteAll drops tables; rebuild schema so this live instance stays usable.
    await this.initSchema();
    // Keep the eval guard so an in-flight turn can't turn this into a live DO
    // with perpetual briefing/hygiene alarms.
    if (familyId !== undefined) await this.ctx.storage.put(EVAL_FAMILY_KEY, familyId);
  }

  /**
   * Updates daily briefing schedule, timezone, and section toggles, and
   * reschedules the DO briefing alarm immediately.
   */
  async updateBriefingSettings(
    input: {
      timezone?: string;
      briefingHour?: number;
      briefingMinute?: number;
      briefingPrefs?: Partial<BriefingPreferences>;
    },
    actor = "admin"
  ): Promise<HouseholdConfig> {
    const existing = await this.getHouseholdConfig();
    const hour =
      typeof input.briefingHour === "number" &&
      Number.isInteger(input.briefingHour) &&
      input.briefingHour >= 0 &&
      input.briefingHour <= 23
        ? input.briefingHour
        : existing.briefingHour;
    const minute =
      typeof input.briefingMinute === "number" &&
      Number.isInteger(input.briefingMinute) &&
      input.briefingMinute >= 0 &&
      input.briefingMinute <= 59
        ? input.briefingMinute
        : existing.briefingMinute;
    const tz = input.timezone?.trim() || existing.timezone;
    const nextPrefs: BriefingPreferences = {
      ...DEFAULT_BRIEFING_PREFERENCES,
      ...(existing.briefingPrefs ?? {}),
      ...(input.briefingPrefs ?? {}),
    };

    const nextConfig: HouseholdConfig = {
      ...existing,
      timezone: tz,
      briefingHour: hour,
      briefingMinute: minute,
      briefingPrefs: nextPrefs,
    };

    await this.ctx.storage.put(HOUSEHOLD_CONFIG_KEY, nextConfig);
    await this.scheduleNextBriefing();
    await this.recordAudit(
      actor,
      "update_briefing_settings",
      `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")} ${tz}`,
      `enabled=${nextPrefs.enabled} cal=${nextPrefs.includeCalendar} todos=${nextPrefs.includeTodos} deadlines=${nextPrefs.includeDeadlines} warranties=${nextPrefs.includeWarranties}`
    );
    return nextConfig;
  }

  /**
   * Updates or links a registered chat recipient (e.g. App/Telegram) to a
   * canonical Graph `Person` node, display name, and role.
   */
  async linkRecipientPerson(input: {
    channel: string;
    recipientId: string;
    name?: string;
    role?: "admin" | "member" | "child";
    personId?: string | null;
  }): Promise<HouseholdConfig> {
    const existing = await this.getHouseholdConfig();
    const idx = existing.recipients.findIndex(
      (r) => r.channel === input.channel && r.recipientId === input.recipientId
    );
    const nextRecipients = [...existing.recipients];
    if (idx >= 0) {
      const cur = nextRecipients[idx]!;
      const updated = {
        ...cur,
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.role !== undefined ? { role: input.role } : {}),
      };
      if (input.personId === null || input.personId === "") {
        delete updated.personId;
      } else if (input.personId !== undefined) {
        updated.personId = input.personId;
      }
      nextRecipients[idx] = updated;
    } else {
      nextRecipients.push({
        channel: input.channel,
        recipientId: input.recipientId,
        ...(input.name ? { name: input.name } : {}),
        ...(input.role ? { role: input.role } : {}),
        ...(input.personId ? { personId: input.personId } : {}),
      });
    }
    const nextConfig: HouseholdConfig = {
      ...existing,
      recipients: nextRecipients,
    };
    await this.ctx.storage.put(HOUSEHOLD_CONFIG_KEY, nextConfig);
    return nextConfig;
  }

  /**
   * Removes a chat recipient from `HouseholdConfig.recipients` (used when
   * permanently deleting a household member).
   */
  async removeRecipient(channel: string, recipientId: string): Promise<void> {
    const existing = await this.getHouseholdConfig();
    const filtered = existing.recipients.filter(
      (r) => !(r.channel === channel && r.recipientId === recipientId)
    );
    if (filtered.length !== existing.recipients.length) {
      await this.ctx.storage.put(HOUSEHOLD_CONFIG_KEY, {
        ...existing,
        recipients: filtered,
      });
    }
  }

  async scheduleNextBriefing(nowMs = Date.now()): Promise<number> {
    if (await this.isEvalFamily()) return -1;
    const config = await this.getHouseholdConfig();
    const nextRunMs = computeNextLocalTimeMs(
      nowMs,
      config.briefingHour,
      config.briefingMinute,
      config.timezone
    );
    await this.ctx.storage.put(NEXT_BRIEFING_MS_KEY, nextRunMs);
    await this.syncNextAlarm();
    return nextRunMs;
  }

  /**
   * Schedules the nightly tidy-queue fill (02:00 household time) on the
   * multiplexed DO alarm without clobbering briefings or episode idle checks.
   * Eval families never get one.
   */
  async scheduleNextTidyQueue(nowMs = Date.now()): Promise<number> {
    if (await this.isEvalFamily()) return -1;
    const config = await this.getHouseholdConfig();
    const nextRunMs = computeNextLocalTimeMs(
      nowMs,
      TIDY_QUEUE_HOUR,
      TIDY_QUEUE_MINUTE,
      config.timezone
    );
    await this.ctx.storage.put(NEXT_TIDY_QUEUE_MS_KEY, nextRunMs);
    await this.syncNextAlarm();
    return nextRunMs;
  }

  /**
   * Schedules an episode-idle check on the multiplexed DO alarm without
   * clobbering the daily 07:30 AM briefing alarm.
   */
  async scheduleEpisodeIdleCheck(closeAtMs: number): Promise<void> {
    const existingBriefing =
      await this.ctx.storage.get<number>(NEXT_BRIEFING_MS_KEY);
    if (existingBriefing === undefined) {
      await this.scheduleNextBriefing();
    }
    await this.ctx.storage.put(NEXT_EPISODE_CLOSE_MS_KEY, closeAtMs);
    await this.syncNextAlarm();
  }

  private async syncNextAlarm(): Promise<void> {
    const briefingMs =
      (await this.ctx.storage.get<number>(NEXT_BRIEFING_MS_KEY)) ?? null;
    const episodeCloseMs =
      (await this.ctx.storage.get<number>(NEXT_EPISODE_CLOSE_MS_KEY)) ?? null;
    const tidyMs =
      (await this.ctx.storage.get<number>(NEXT_TIDY_QUEUE_MS_KEY)) ?? null;
    const backupSweepMs =
      (await this.ctx.storage.get<number>(NEXT_BACKUP_SWEEP_MS_KEY)) ?? null;
    let reminderMs = (await this.isEvalFamily())
      ? null
      : this.getNextReminderFireMsSync();
    // Reminders held back by a restore are due already: look again in a minute, not at once.
    if (reminderMs !== null && this.isRestoreWriting()) {
      reminderMs = Math.max(reminderMs, Date.now() + 60_000);
    }

    const candidates = [briefingMs, episodeCloseMs, tidyMs, reminderMs, backupSweepMs].filter(
      (ms): ms is number => typeof ms === "number" && Number.isFinite(ms)
    );
    if (candidates.length > 0) {
      await this.ctx.storage.setAlarm(Math.min(...candidates));
    }
  }

  private collectHygieneSuppressionSets(): {
    suppressedMergePairs: Set<string>;
    suppressedArchiveKeys: Set<string>;
    suppressedTodoPairs: Set<string>;
  } {
    const rows = this.ctx.storage.sql
      .exec<StagedActionRow>(
        "SELECT id, proposed_by, payload, status, created_at FROM staged_actions WHERE status IN ('pending', 'ignored')"
      )
      .toArray();

    const suppressedMergePairs = new Set<string>();
    const suppressedArchiveKeys = new Set<string>();
    const suppressedTodoPairs = new Set<string>();

    // A permanent "No" in the tidy queue means never ask about that pair again.
    const noRows = this.ctx.storage.sql
      .exec<{ kind: string; payload: string }>(
        "SELECT kind, payload FROM tidy_queue WHERE status = 'no' AND kind IN ('merge_person', 'merge_other', 'merge_event', 'merge_todo')"
      )
      .toArray();
    for (const r of noRows) {
      try {
        const p = JSON.parse(r.payload) as TidyPayload;
        if (p.kind === "merge_person" || p.kind === "merge_other") {
          suppressedMergePairs.add(mergePairKey(p.duplicateId, p.canonicalId));
        } else if (p.kind === "merge_event") {
          suppressedMergePairs.add(mergePairKey(p.duplicateEventId, p.canonicalEventId));
        } else if (p.kind === "merge_todo") {
          suppressedTodoPairs.add(mergePairKey(p.firstId, p.secondId));
        }
      } catch {
        /* ignore unparseable row */
      }
    }

    for (const row of rows) {
      const action = parseStagedActionRow(row);
      if (action.payload.mergeProposals) {
        for (const mp of action.payload.mergeProposals) {
          suppressedMergePairs.add(mergePairKey(mp.duplicateId, mp.canonicalId));
        }
      }
      if (action.payload.calendarMergeProposals) {
        for (const cmp of action.payload.calendarMergeProposals) {
          suppressedMergePairs.add(
            mergePairKey(cmp.duplicateEventId, cmp.canonicalEventId)
          );
        }
      }
      if (
        action.payload.archiveNodeIds &&
        action.payload.archiveNodeIds.length > 0
      ) {
        const key = [...action.payload.archiveNodeIds].sort().join(",");
        suppressedArchiveKeys.add(key);
      }
    }

    return { suppressedMergePairs, suppressedArchiveKeys, suppressedTodoPairs };
  }

  private parseTidyRow(r: Record<string, unknown>): TidyRow {
    return {
      id: r.id as string,
      kind: r.kind as TidyRow["kind"],
      dedupe_key: r.dedupe_key as string,
      payload: JSON.parse(r.payload as string) as TidyPayload,
      priority: r.priority as number,
      status: r.status as TidyRow["status"],
      answer: r.answer ? JSON.parse(r.answer as string) : null,
      answered_by: (r.answered_by as string | null) ?? null,
      sort_key: (r.sort_key as string | null) ?? null,
      created_at: r.created_at as string,
      updated_at: r.updated_at as string,
      resurface_at: (r.resurface_at as string | null) ?? null,
    };
  }

  /** Adds items to the tidy queue; skips anything already queued unless it may be re-opened. */
  async enqueueTidyItems(
    items: TidyPayload[],
    nowIso = new Date().toISOString()
  ): Promise<{ added: number }> {
    let added = 0;
    const sql = this.ctx.storage.sql;
    this.ctx.storage.transactionSync(() => {
      for (const item of items) {
        const key = tidyDedupeKey(item);
        const sortKey = item.kind === "merge_event" ? item.duplicateStartAt : null;
        const existing = sql
          .exec<{ id: string; kind: string; status: string; updated_at: string }>(
            "SELECT id, kind, status, updated_at FROM tidy_queue WHERE dedupe_key = ?",
            key
          )
          .toArray()[0];
        if (existing) {
          if (
            !canReenqueue(
              {
                kind: existing.kind as TidyRow["kind"],
                status: existing.status as TidyRow["status"],
                updated_at: existing.updated_at,
              },
              nowIso
            )
          ) {
            continue;
          }
          sql.exec(
            `UPDATE tidy_queue SET payload = ?, priority = ?, status = 'pending', answer = NULL,
               answered_by = NULL, sort_key = ?, created_at = ?, updated_at = ?, resurface_at = NULL
             WHERE id = ?`,
            JSON.stringify(item),
            TIDY_BANDS[item.kind],
            sortKey,
            nowIso,
            nowIso,
            existing.id
          );
        } else {
          sql.exec(
            `INSERT INTO tidy_queue
               (id, kind, dedupe_key, payload, priority, status, sort_key, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
            `tidy:${crypto.randomUUID()}`,
            item.kind,
            key,
            JSON.stringify(item),
            TIDY_BANDS[item.kind],
            sortKey,
            nowIso,
            nowIso
          );
        }
        added++;
        if (item.kind === "save_money") this.staleOlderMoneyCardsSync(item, key, nowIso);
      }
    });
    return { added };
  }

  /**
   * A newer money card replaces any waiting one about the same thing (same
   * node or same link), so an old amount can never be saved over a newer one.
   */
  private staleOlderMoneyCardsSync(
    item: Extract<TidyPayload, { kind: "save_money" }>,
    key: string,
    nowIso: string
  ): void {
    const sql = this.ctx.storage.sql;
    const mine = moneyTouches(item);
    const nodeIds = new Set(mine.nodeIds);
    const edgeKeys = new Set(mine.edgeKeys);
    const waiting = sql
      .exec("SELECT * FROM tidy_queue WHERE kind = 'save_money' AND status IN ('pending', 'later') AND dedupe_key != ?", key)
      .toArray()
      .map((r) => this.parseTidyRow(r));
    for (const row of waiting) {
      if (row.payload.kind !== "save_money") continue;
      const theirs = moneyTouches(row.payload);
      if (theirs.nodeIds.some((id) => nodeIds.has(id)) || theirs.edgeKeys.some((k) => edgeKeys.has(k))) {
        sql.exec("UPDATE tidy_queue SET status = 'stale', updated_at = ? WHERE id = ?", nowIso, row.id);
      }
    }
  }

  /** True while everything a queued row refers to still exists and has not gone out of date. */
  private isTidyRowLiveSync(row: TidyRow, nowIso: string): boolean {
    const sql = this.ctx.storage.sql;
    const nodeExists = (id: string) =>
      sql.exec("SELECT 1 FROM nodes WHERE id = ?", id).toArray().length > 0;
    const p = row.payload;
    switch (p.kind) {
      case "merge_person":
      case "merge_other":
        return nodeExists(p.duplicateId) && nodeExists(p.canonicalId);
      case "merge_event": {
        // Both events must still be exactly what the card shows: a moved or
        // renamed event is a different question, so never join it on an old Yes.
        const same = (id: string, title: string, startAt: string) => {
          const ev = sql
            .exec<{ title: string; start_at: string }>("SELECT title, start_at FROM calendar_events WHERE id = ?", id)
            .toArray()[0];
          return !!ev && ev.title === title && ev.start_at === startAt;
        };
        return (
          same(p.duplicateEventId, p.duplicateTitle, p.duplicateStartAt) &&
          same(p.canonicalEventId, p.canonicalTitle, p.canonicalStartAt)
        );
      }
      case "merge_todo": {
        // Both to-dos must be open and still exactly what the card showed.
        const sides = [
          { id: p.firstId, snap: p.snapshot?.first },
          { id: p.secondId, snap: p.snapshot?.second },
        ];
        return sides.every(({ id, snap }) => {
          const t = sql
            .exec<{ title: string; assignee_person_id: string | null; due_date: string | null }>(
              "SELECT title, assignee_person_id, due_date FROM todos WHERE id = ? AND status = 'open'",
              id
            )
            .toArray()[0];
          if (!t) return false;
          return (
            !snap ||
            (t.title === snap.title &&
              t.assignee_person_id === snap.assignee_person_id &&
              t.due_date === snap.due_date)
          );
        });
      }
      case "pick_match":
        if (Date.parse(nowIso) - Date.parse(row.created_at) > PICK_MATCH_STALE_MS) return false;
        // sourceId is the conversation the mention came from, not a node.
        return p.candidates.every((c) => nodeExists(c.id));
      case "save_money": {
        if (Date.parse(nowIso) - Date.parse(row.created_at) > SAVE_MONEY_STALE_MS) return false;
        // Every link end the card does not itself save must still be there
        // (a person joined into someone else since is a different question).
        const { nodeIds, edgeEnds } = moneyTouches(p);
        const held = new Set(nodeIds);
        return edgeEnds.every((id) => held.has(id) || nodeExists(id));
      }
      case "gap_question":
        return (
          sql
            .exec("SELECT 1 FROM graph_questions WHERE id = ? AND status IN ('pending', 'asked')", p.questionId)
            .toArray().length > 0
        );
      default:
        return true;
    }
  }

  /** The next batch of cards to show, in order. Rows that went out of date are marked stale first. */
  async listTidyCards(
    opts: { limit?: number; nowIso?: string } = {}
  ): Promise<TidyCardView[]> {
    const nowIso = opts.nowIso ?? new Date().toISOString();
    const tz = (await this.getHouseholdConfig()).timezone;
    const sql = this.ctx.storage.sql;
    const rows = sql
      .exec("SELECT * FROM tidy_queue WHERE status IN ('pending', 'later')")
      .toArray()
      .map((r) => this.parseTidyRow(r));
    const live: TidyRow[] = [];
    for (const row of rows) {
      if (this.isTidyRowLiveSync(row, nowIso)) {
        live.push(row);
      } else {
        sql.exec(
          "UPDATE tidy_queue SET status = 'stale', updated_at = ? WHERE id = ?",
          nowIso,
          row.id
        );
      }
    }
    return orderTidyRows(live, nowIso, opts.limit).map((r) => describeTidyCard(r, tz));
  }

  /** How many cards are waiting right now (pending, or "later" rows whose time has come). */
  async tidySummary(nowIso = new Date().toISOString()): Promise<{ waiting: number }> {
    const rows = this.ctx.storage.sql
      .exec("SELECT * FROM tidy_queue WHERE status IN ('pending', 'later')")
      .toArray()
      .map((r) => this.parseTidyRow(r));
    const waiting = orderTidyRows(
      rows.filter((r) => this.isTidyRowLiveSync(r, nowIso)),
      nowIso,
      Number.MAX_SAFE_INTEGER
    ).length;
    return { waiting };
  }

  /**
   * Answers one tidy card. First answer wins: the check and the write happen in
   * one transaction, so a second answer gets 409. Every Yes is a silent write
   * (no card, no chat message). `later` hides the card for three days.
   */
  async answerTidyCard(
    id: string,
    input: { answer: TidyAnswer; value?: string; personId: string; nowIso?: string }
  ): Promise<TidyAnswerResult> {
    const nowIso = input.nowIso ?? new Date().toISOString();
    const sql = this.ctx.storage.sql;
    if (input.answer === "yes") {
      const peek = sql.exec("SELECT kind FROM tidy_queue WHERE id = ?", id).toArray()[0];
      if (peek?.kind === "gap_question") return this.answerGapQuestion(id, input.value, input.personId, nowIso);
    }
    let result = { ok: false, status: 404 } as TidyAnswerResult;
    try {
      this.ctx.storage.transactionSync(() => {
        const raw = sql.exec("SELECT * FROM tidy_queue WHERE id = ?", id).toArray()[0];
        if (!raw) {
          result = { ok: false, status: 404 };
          return;
        }
        const row = this.parseTidyRow(raw);
        const blocked = this.tidyAnswerGateSync(row, nowIso);
        if (blocked) {
          result = blocked;
          return;
        }
        if (row.kind === "gap_question" && input.answer === "yes") {
          result = { ok: false, status: 400, error: "answer must be typed" };
          return;
        }
        if (input.answer !== "yes" && input.answer !== "no" && input.answer !== "later") {
          result = { ok: false, status: 400, error: "answer must be yes, no or later" };
          return;
        }

        if (input.answer === "later") {
          sql.exec(
            "UPDATE tidy_queue SET status = 'later', resurface_at = ?, updated_at = ? WHERE id = ?",
            new Date(Date.parse(nowIso) + LATER_RESURFACE_MS).toISOString(),
            nowIso,
            id
          );
          result = { ok: true, applied: "I'll ask again in a few days" };
          return;
        }
        if (input.answer === "no") {
          sql.exec(
            "UPDATE tidy_queue SET status = 'no', answered_by = ?, resurface_at = NULL, updated_at = ? WHERE id = ?",
            input.personId,
            nowIso,
            id
          );
          if (row.kind === "gap_question") {
            sql.exec(
              "UPDATE graph_questions SET status = 'dismissed', resolved_at = ? WHERE id = ? AND status != 'answered'",
              nowIso,
              (row.payload as { questionId: string }).questionId
            );
          }
          result = { ok: true, applied: "Okay, left as it is" };
          return;
        }

        const applied = this.applyTidyYesSync(row, input.value, nowIso);
        if (!applied.ok && applied.result.status === 409) {
          sql.exec("UPDATE tidy_queue SET status = 'stale', updated_at = ? WHERE id = ?", nowIso, id);
          result = applied.result;
          return;
        }
        if (!applied.ok) {
          result = applied.result;
          if (applied.result.status === 502) throw new TidyApplyFailed();
          return;
        }
        sql.exec(
          `UPDATE tidy_queue SET status = ?, answer = ?, answered_by = ?, resurface_at = NULL, updated_at = ?
           WHERE id = ?`,
          row.kind === "pick_match" ? "answered" : "yes",
          row.kind === "pick_match" ? JSON.stringify({ value: input.value }) : null,
          input.personId,
          nowIso,
          id
        );
        result = { ok: true, applied: applied.text };
      });
    } catch (err) {
      // A failed apply rolls the whole answer back; the card stays open.
      if (!(err instanceof TidyApplyFailed)) throw err;
    }
    if (result.ok) {
      if (input.answer === "yes") await this.repointPersonConfig();
      await this.recordAudit(input.personId, "tidy_answer", id, `${input.answer}: ${result.applied}`);
    }
    return result;
  }

  /**
   * Why a card can't be answered right now (404/409), or null when it can.
   * Marks the row stale when it has gone out of date. Call inside a `transactionSync`.
   */
  private tidyAnswerGateSync(
    row: TidyRow,
    nowIso: string
  ): Extract<TidyAnswerResult, { ok: false; status: 409 }> | null {
    const sql = this.ctx.storage.sql;
    if (row.status === "stale") return { ok: false, status: 409, stale: true };
    const resurfaced =
      row.status === "later" &&
      row.resurface_at !== null &&
      Date.parse(row.resurface_at) <= Date.parse(nowIso);
    if (row.status !== "pending" && !resurfaced) {
      // Who answered, by name; a sign-in with no person behind it is never shown as an id or email.
      const who = row.answered_by
        ? sql.exec<{ label: string }>("SELECT label FROM nodes WHERE id = ?", row.answered_by).toArray()[0]?.label
        : undefined;
      return who ? { ok: false, status: 409, alreadyAnsweredBy: who } : { ok: false, status: 409 };
    }
    if (!this.isTidyRowLiveSync(row, nowIso)) {
      sql.exec("UPDATE tidy_queue SET status = 'stale', updated_at = ? WHERE id = ?", nowIso, row.id);
      return { ok: false, status: 409, stale: true };
    }
    return null;
  }

  /**
   * A typed answer to a gap question. The model reads it outside any
   * transaction; then one transaction re-checks the card and claims it (first
   * answer wins) before the facts are saved. A failed save hands the card back.
   */
  private async answerGapQuestion(
    id: string,
    rawValue: string | undefined,
    personId: string,
    nowIso: string
  ): Promise<TidyAnswerResult> {
    const sql = this.ctx.storage.sql;
    const load = (): { row: TidyRow } | { blocked: TidyAnswerResult } => {
      let out: { row: TidyRow } | { blocked: TidyAnswerResult } = { blocked: { ok: false, status: 404 } };
      this.ctx.storage.transactionSync(() => {
        const raw = sql.exec("SELECT * FROM tidy_queue WHERE id = ?", id).toArray()[0];
        if (!raw) return;
        const row = this.parseTidyRow(raw);
        const blocked = this.tidyAnswerGateSync(row, nowIso);
        out = blocked ? { blocked } : { row };
      });
      return out;
    };
    const first = load();
    if ("blocked" in first) return first.blocked;
    const value = (rawValue ?? "").trim();
    if (!value) return { ok: false, status: 400, error: "Type an answer, or skip." };
    const payload = first.row.payload as { questionId: string; question: string };

    const labelRow = sql
      .exec<{ label: string }>("SELECT label FROM nodes WHERE id = ?", personId)
      .toArray()[0];
    const portalName = personId.startsWith("portal:") ? personId.slice("portal:".length).split("@")[0] : "";
    const senderName = labelRow?.label ?? (portalName || "member");

    let consolidated: MemoryConsolidationResult;
    try {
      const storedAiConfig = await this.getStoredAiConfig();
      const msg = (role: "user" | "assistant", text: string, name: string, sender: string) => ({
        id: `tidy:${id}:${role}`,
        channel: "app",
        sender_id: sender,
        sender_name: name,
        role,
        text,
        created_at: nowIso,
        summarized: false,
      });
      consolidated = await this.summarizer.consolidate(
        {
          existingSummaries: await this.getMemorySummaries(5),
          messages: [
            msg("assistant", payload.question, resolveAppName(this.env), "kinbrain"),
            msg("user", value, senderName, personId),
          ],
          context: await this.getPreInterceptContext(nowIso),
          existingHouseholdProfile: (await this.getProfile("household"))?.content,
          storedAiConfig,
        },
        this.env
      );
    } catch (error) {
      console.error(
        JSON.stringify({ message: "tidy gap answer failed", id, error: error instanceof Error ? error.message : String(error) })
      );
      return { ok: false, status: 502, error: "Couldn't save that just now. Try again in a moment." };
    }

    // Claim the card and the question together; someone may have answered meanwhile.
    let priorQuestionStatus = "asked";
    const second = (() => {
      let out: TidyAnswerResult | null = null;
      this.ctx.storage.transactionSync(() => {
        const raw = sql.exec("SELECT * FROM tidy_queue WHERE id = ?", id).toArray()[0];
        if (!raw) {
          out = { ok: false, status: 404 };
          return;
        }
        const blocked = this.tidyAnswerGateSync(this.parseTidyRow(raw), nowIso);
        if (blocked) {
          out = blocked;
          return;
        }
        sql.exec(
          `UPDATE tidy_queue SET status = 'answered', answer = ?, answered_by = ?, resurface_at = NULL, updated_at = ?
           WHERE id = ?`,
          JSON.stringify({ text: value }),
          personId,
          nowIso,
          id
        );
        priorQuestionStatus =
          sql
            .exec<{ status: string }>("SELECT status FROM graph_questions WHERE id = ?", payload.questionId)
            .toArray()[0]?.status ?? "asked";
        sql.exec(
          "UPDATE graph_questions SET status = 'answered', resolved_at = ? WHERE id = ?",
          nowIso,
          payload.questionId
        );
      });
      return out as TidyAnswerResult | null;
    })();
    if (second) return second;

    try {
      await this.applyConsolidation(consolidated, {
        sourceId: `tidy:${id}`,
        nowIso,
        proposedBy: "tidy-queue",
        senderId: personId,
        senderName,
        quiet: true,
      });
    } catch (error) {
      console.error(
        JSON.stringify({ message: "tidy gap answer apply failed", id, error: error instanceof Error ? error.message : String(error) })
      );
      // Hand the card back so the answer can be tried again.
      this.ctx.storage.transactionSync(() => {
        sql.exec(
          "UPDATE tidy_queue SET status = 'pending', answer = NULL, answered_by = NULL, updated_at = ? WHERE id = ?",
          nowIso,
          id
        );
        sql.exec(
          "UPDATE graph_questions SET status = ?, resolved_at = NULL WHERE id = ?",
          priorQuestionStatus,
          payload.questionId
        );
      });
      return { ok: false, status: 502, error: "Couldn't save that just now. Try again in a moment." };
    }
    await this.recordAudit(personId, "tidy_answer", id, "yes: Thanks \u2014 saved");
    return { ok: true, applied: "Thanks \u2014 saved" };
  }

  /**
   * Folds one duplicate to-do into another (only due_date, assignee and links are carried over): the kept to-do gains any due date,
   * assignee and links it lacks, and the other is cancelled with a note.
   * With `prefer: "close"` the closed to-do's assignee and due date win over the
   * kept one's. Completion history is left alone. Call inside a `transactionSync`.
   */
  private mergeTodosInTransaction(
    keepId: string,
    closeId: string,
    opts: { prefer?: "keep" | "close"; nowIso: string }
  ): void {
    const sql = this.ctx.storage.sql;
    type T = { title: string; notes: string | null; assignee_person_id: string | null; due_date: string | null };
    const read = (id: string) =>
      sql.exec<T>("SELECT title, notes, assignee_person_id, due_date FROM todos WHERE id = ?", id).toArray()[0];
    const keep = read(keepId);
    const close = read(closeId);
    if (!keep || !close) throw new Error("to-do not found");
    const pick = <K extends "assignee_person_id" | "due_date">(k: K): T[K] =>
      opts.prefer === "close" ? (close[k] ?? keep[k]) : (keep[k] ?? close[k]);
    sql.exec(
      "UPDATE todos SET assignee_person_id = ?, due_date = ?, updated_at = ? WHERE id = ?",
      pick("assignee_person_id"),
      pick("due_date"),
      opts.nowIso,
      keepId
    );
    sql.exec(
      `INSERT OR IGNORE INTO todo_links (todo_id, node_id, relation, props)
       SELECT ?, node_id, relation, props FROM todo_links WHERE todo_id = ?`,
      keepId,
      closeId
    );
    const note = `Duplicate of: ${keep.title}`;
    sql.exec(
      "UPDATE todos SET status = 'cancelled', notes = ?, updated_at = ? WHERE id = ?",
      close.notes ? `${close.notes}\n${note}` : note,
      opts.nowIso,
      closeId
    );
  }

  /** Applies a Yes (or a pick) on a live row. Must be invoked inside a `transactionSync` block. */
  private applyTidyYesSync(
    row: TidyRow,
    value: string | undefined,
    nowIso: string
  ):
    | { ok: true; text: string }
    | { ok: false; result: Extract<TidyAnswerResult, { status: 400 | 409 | 502 }> } {
    const p = row.payload;
    const sql = this.ctx.storage.sql;
    const failed = (error: string) => ({ ok: false as const, result: { ok: false as const, status: 502 as const, error } });
    switch (p.kind) {
      case "merge_person":
      case "merge_other": {
        const r = this.mergeNodesInTransaction(p.duplicateId, p.canonicalId, nowIso);
        if (!r.merged) return failed(r.error ?? "could not join them");
        const both =
          p.duplicateLabel.trim().toLowerCase() === p.canonicalLabel.trim().toLowerCase()
            ? `Both ${p.canonicalLabel} entries are`
            : `${p.duplicateLabel} and ${p.canonicalLabel} are`;
        return { ok: true, text: `${both} now one${p.kind === "merge_person" ? " person" : ""}` };
      }
      case "merge_event": {
        // Different times: the family picks which one is right; that event is kept.
        let keepDuplicate = false;
        if (!sameEventStart(p.duplicateStartAt, p.canonicalStartAt)) {
          if (value !== "duplicate" && value !== "canonical") {
            return { ok: false, result: { ok: false, status: 400, error: "pick which time is right" } };
          }
          keepDuplicate = value === "duplicate";
        }
        const [goneId, keptId, keptTitle] = keepDuplicate
          ? [p.canonicalEventId, p.duplicateEventId, p.duplicateTitle]
          : [p.duplicateEventId, p.canonicalEventId, p.canonicalTitle];
        const r = this.mergeCalendarEventsInTransaction(goneId, keptId, nowIso);
        if (!r.merged) return failed(r.error ?? "could not join the events");
        return { ok: true, text: `Kept one ${keptTitle}` };
      }
      case "merge_todo": {
        const older = (id: string) =>
          sql.exec<{ created_at: string }>("SELECT created_at FROM todos WHERE id = ?", id).toArray()[0]?.created_at ?? "";
        const firstIsOlder = older(p.firstId) <= older(p.secondId);
        const [keepId, closeId] = firstIsOlder ? [p.firstId, p.secondId] : [p.secondId, p.firstId];
        let prefer: "keep" | "close" | undefined;
        if (p.conflict) {
          if (value !== "first" && value !== "second") {
            return { ok: false, result: { ok: false, status: 400, error: "pick which one is right" } };
          }
          // "first"/"second" name a card side; map it onto the kept/closed rows.
          const winnerIsKept = (value === "first") === firstIsOlder;
          prefer = winnerIsKept ? "keep" : "close";
        }
        try {
          this.mergeTodosInTransaction(keepId, closeId, { prefer, nowIso });
        } catch (err) {
          return failed(err instanceof Error ? err.message : "could not join the to-dos");
        }
        const keptTitle = sql.exec<{ title: string }>("SELECT title FROM todos WHERE id = ?", keepId).toArray()[0]?.title;
        return { ok: true, text: `Kept one to-do: ${keptTitle ?? (firstIsOlder ? p.firstTitle : p.secondTitle)}` };
      }
      case "save_money":
        this.commitHeldGraphInTransaction(
          p.nodes as StagedActionPayload["nodes"],
          p.edges as StagedActionPayload["edges"],
          nowIso
        );
        return { ok: true, text: "Saved" };
      case "pick_match": {
        const mention = p.mention as StagedActionPayload["nodes"][number];
        const edges = p.edges as StagedActionPayload["edges"];
        const isNew = value === "new";
        const pick = isNew ? null : p.candidates.find((c) => c.id === value);
        if (!isNew && !pick) {
          return { ok: false, result: { ok: false, status: 400, error: "pick one of the options" } };
        }
        const targetId = isNew ? mention.id : pick!.id;
        const nodeExists = (nodeId: string) =>
          sql.exec("SELECT 1 FROM nodes WHERE id = ?", nodeId).toArray().length > 0;
        if (isNew) {
          // Something was saved under this id since the card was made: never overwrite it.
          if (nodeExists(mention.id)) {
            return { ok: false, result: { ok: false, status: 409, stale: true } };
          }
          this.commitHeldGraphInTransaction([mention], [], nowIso);
        }
        const repointed = edges
          .map((e) => ({
            ...e,
            source_id: e.source_id === mention.id ? targetId : e.source_id,
            target_id: e.target_id === mention.id ? targetId : e.target_id,
          }))
          // Never write a link to something that has gone since the card was made.
          .filter((e) => e.source_id !== e.target_id && nodeExists(e.source_id) && nodeExists(e.target_id));
        this.commitHeldGraphInTransaction([], repointed, nowIso);
        if (isNew) {
          return { ok: true, text: `Got it — ${mention.label} is ${p.type.toLowerCase() === "person" ? "someone" : "something"} new` };
        }
        return { ok: true, text: `Got it — that's ${pick!.label}` };
      }
      default:
        return { ok: false, result: { ok: false, status: 400, error: "not yet supported" } };
    }
  }

  /**
   * Read-only Automated Graph Hygiene preview (zero AI tokens, no mutations).
   */
  async previewGraphHygiene(
    nowIso = new Date().toISOString()
  ): Promise<GraphHygieneReport> {
    const nodes = this.ctx.storage.sql
      .exec<NodeRow>(
        "SELECT id, type, label, props, source_msg_id, updated_at FROM nodes"
      )
      .toArray()
      .map(parseNodeRow);

    const edges = this.ctx.storage.sql
      .exec<EdgeRow>(
        "SELECT source_id, target_id, relation, props FROM edges"
      )
      .toArray()
      .map(parseEdgeRow);

    const calendarEvents = await this.listCalendarEvents({
      includeCancelled: false,
    });

    const todos = await this.listTodos({ status: "open", limit: 500 });

    const { suppressedMergePairs } = this.collectHygieneSuppressionSets();

    return analyzeGraphHygiene(
      { nodes, edges, calendarEvents, todos, suppressedMergePairs },
      { nowIso }
    );
  }

  async getLastHygieneReport(): Promise<GraphHygieneReport | null> {
    return (
      (await this.ctx.storage.get<GraphHygieneReport>(
        LAST_HYGIENE_REPORT_KEY
      )) ?? null
    );
  }

  /**
   * Runs the Automated Graph Hygiene scan (zero AI tokens):
   * - Stages 1-tap Confirm/Ignore cards for each high-confidence duplicate merge.
   * - Stages a grouped Confirm/Ignore card to archive expired legacy `Event` nodes.
   * - Deduplicates against pending/ignored staged actions so rejected proposals
   *   are not re-surfaced.
   */
  /** What the graph gardener reads: the graph plus everything the household has told Kinbrain. */
  async gatherGardenerContext(nowIso = new Date().toISOString()): Promise<GardenerContext> {
    const config = await this.getHouseholdConfig();
    const tz = config.timezone || this.env.DEFAULT_TIMEZONE || "Europe/London";
    const nodes = this.ctx.storage.sql
      .exec<NodeRow>(
        "SELECT id, type, label, props, source_msg_id, updated_at FROM nodes ORDER BY updated_at DESC LIMIT 300"
      )
      .toArray()
      .map(parseNodeRow)
      .filter((n) => !isArchivedNode(n))
      .map((n) => ({ id: n.id, type: n.type, label: n.label, props: n.props }));
    const edges = this.ctx.storage.sql
      .exec<{ source_id: string; target_id: string; relation: EdgeRelation; props: string }>(
        "SELECT source_id, target_id, relation, props FROM edges LIMIT 500"
      )
      .toArray()
      .map((e) => ({
        source_id: e.source_id,
        target_id: e.target_id,
        relation: e.relation,
        note: edgeTimeNote(safeJsonParse<NodeProps>(e.props, {})),
      }));
    const calendar = (await this.listCalendarEvents())
      .sort((a, b) => (a.start_at < b.start_at ? 1 : -1))
      .slice(0, 150)
      .map((e) => ({
        id: e.id,
        title: e.title,
        start_at: e.start_at,
        location: e.location,
        notes: e.notes,
        links: e.links.map((l) => `${l.relation} ${l.node_id}`),
      }));
    const todos = (await this.listTodos({ status: "open", limit: 100 })).map((t) => t.title);
    const profiles = await this.listProfiles();
    const summaries = [
      ...this.ctx.storage.sql
        .exec<{ summary: string }>(
          "SELECT summary FROM episodes WHERE summary IS NOT NULL AND summary != '' ORDER BY last_activity_at DESC LIMIT 25"
        )
        .toArray()
        .map((r) => r.summary),
      ...this.ctx.storage.sql
        .exec<{ summary: string }>("SELECT summary FROM memory_summaries ORDER BY created_at DESC LIMIT 10")
        .toArray()
        .map((r) => r.summary),
    ];
    return {
      today: getLocalYmd(nowIso, tz),
      nodes,
      edges,
      calendar,
      todos,
      profile: profiles.length ? profiles.map((p) => `[${p.key}] ${p.content}`).join("\n") : null,
      summaries,
    };
  }

  /**
   * Registers the latest in-flight conversational message for a sender/thread
   * so an earlier turn still thinking can detect that a follow-up arrived
   * mid-flight and silently cancel its stale reply (zero stock lag).
   */
  async registerActiveTurn(
    turnKey: string,
    messageId: string,
    nowMs?: number
  ): Promise<void> {
    this.ctx.storage.sql.exec(
      `INSERT OR REPLACE INTO active_turns (turn_key, latest_message_id, updated_at_ms)
       VALUES (?, ?, ?)`,
      turnKey,
      messageId,
      nowMs ?? Date.now()
    );
  }

  /**
   * Returns true iff a newer message for `turnKey` has superseded `messageId`
   * while `messageId` was in flight.
   */
  async isTurnSuperseded(turnKey: string, messageId: string): Promise<boolean> {
    const row = this.ctx.storage.sql
      .exec<{ latest_message_id: string }>(
        "SELECT latest_message_id FROM active_turns WHERE turn_key = ?",
        turnKey
      )
      .toArray()[0];
    return Boolean(row && row.latest_message_id !== messageId);
  }

  /**
   * Seeds or updates a household or member-scoped personal Project node
   * (Principle P5: Show Each Person What Matters to Them).
   */
  async seedProject(
    input: SeedProjectInput,
    actor = "seed-project"
  ): Promise<{ nodeId: string; mutationId: string }> {
    const built = buildProjectSeedMutation(input);
    const committed = await this.commitMutationWithUndo(
      { nodes: built.nodes, edges: built.edges },
      `Project: ${input.label.trim()}`,
      actor
    );
    return { nodeId: built.nodeId, mutationId: committed.mutationId };
  }

  /**
   * Graph nodes the given member must not see: other members' personal
   * projects (and anything else scoped personal). Chat read tools drop them.
   */
  async listHiddenNodes(viewerPersonId: string | null): Promise<{ ids: string[]; labels: string[] }> {
    const personal = this.ctx.storage.sql
      .exec<NodeRow>(
        "SELECT id, type, label, props, source_msg_id, updated_at FROM nodes WHERE lower(json_extract(props, '$.scope')) = 'personal'"
      )
      .toArray()
      .map(parseNodeRow);
    const hidden = hiddenNodesFor(personal, viewerPersonId);
    return { ids: [...hidden.ids], labels: [...hidden.labels] };
  }

  /**
   * Lists active (non-archived, non-done/paused) Project nodes visible to the
   * given person. Personal projects are returned only to their owner.
   */
  async listActiveProjects(viewerPersonId?: string | null): Promise<ActiveProjectSummary[]> {
    const projectRows = this.ctx.storage.sql
      .exec<NodeRow>(
        "SELECT id, type, label, props, source_msg_id, updated_at FROM nodes WHERE type = 'Project' ORDER BY updated_at DESC LIMIT 50"
      )
      .toArray()
      .map(parseNodeRow);
    return extractActiveProjects(projectRows, viewerPersonId ?? null);
  }

  /**
   * Persists gap-filling questions from the graph gardener, deduplicating
   * against any previously queued, asked, answered, or dismissed question.
   */
  async recordGardenerQuestions(
    questions: readonly string[],
    nowIso?: string
  ): Promise<{ added: GraphQuestionRecord[]; skipped: number }> {
    const ts = nowIso ?? new Date().toISOString();
    const added: GraphQuestionRecord[] = [];
    let skipped = 0;

    for (const raw of questions) {
      const cleaned = raw.trim();
      const key = normalizeQuestionKey(cleaned);
      if (!key) {
        skipped++;
        continue;
      }
      const existing = this.ctx.storage.sql
        .exec<{ id: string }>("SELECT id FROM graph_questions WHERE dedupe_key = ?", key)
        .toArray()[0];
      if (existing) {
        skipped++;
        continue;
      }
      const id = `gq:${crypto.randomUUID().slice(0, 12)}`;
      this.ctx.storage.sql.exec(
        `INSERT INTO graph_questions (id, dedupe_key, question, status, created_at)
         VALUES (?, ?, ?, 'pending', ?)`,
        id,
        key,
        cleaned,
        ts
      );
      added.push({
        id,
        dedupe_key: key,
        question: cleaned,
        status: "pending",
        asked_to: null,
        asked_at: null,
        resolved_at: null,
        created_at: ts,
      });
    }

    return { added, skipped };
  }

  async listGraphQuestions(status?: GraphQuestionStatus): Promise<GraphQuestionRecord[]> {
    const rows = status
      ? this.ctx.storage.sql
          .exec<Record<string, SqlStorageValue>>(
            "SELECT id, dedupe_key, question, status, asked_to, asked_at, resolved_at, created_at FROM graph_questions WHERE status = ? ORDER BY created_at ASC",
            status
          )
          .toArray()
      : this.ctx.storage.sql
          .exec<Record<string, SqlStorageValue>>(
            "SELECT id, dedupe_key, question, status, asked_to, asked_at, resolved_at, created_at FROM graph_questions ORDER BY created_at ASC"
          )
          .toArray();
    return rows.map((r) => ({
      id: String(r.id),
      dedupe_key: String(r.dedupe_key),
      question: String(r.question),
      status: String(r.status) as GraphQuestionStatus,
      asked_to: r.asked_to === null ? null : String(r.asked_to),
      asked_at: r.asked_at === null ? null : String(r.asked_at),
      resolved_at: r.resolved_at === null ? null : String(r.resolved_at),
      created_at: String(r.created_at),
    }));
  }

  /**
   * Selects up to 2 pending gap-filling questions without exceeding the
   * rolling 7-day anti-nagging budget, optionally marking them as asked.
   */
  async pickGentleQuestionsToAsk(
    nowIso?: string,
    options?: {
      maxPerWeek?: number;
      maxPerBatch?: number;
      recipientId?: string;
      markAsked?: boolean;
    }
  ): Promise<GraphQuestionRecord[]> {
    const ts = nowIso ?? new Date().toISOString();
    const nowMs = Date.parse(ts);
    const cutoffIso = new Date(
      (Number.isFinite(nowMs) ? nowMs : Date.now()) - QUESTION_WINDOW_MS
    ).toISOString();
    const recentAskedCount = this.ctx.storage.sql
      .exec<{ count: number }>(
        "SELECT COUNT(*) AS count FROM graph_questions WHERE asked_at IS NOT NULL AND asked_at >= ?",
        cutoffIso
      )
      .one().count;

    const pending = await this.listGraphQuestions("pending");
    const chosen = selectQuestionsToAsk(pending, recentAskedCount, options);
    if (options?.markAsked !== false && chosen.length > 0) {
      const recipientId = options?.recipientId ?? null;
      for (const q of chosen) {
        this.ctx.storage.sql.exec(
          "UPDATE graph_questions SET status = 'asked', asked_at = ?, asked_to = ? WHERE id = ?",
          ts,
          recipientId,
          q.id
        );
        q.status = "asked";
        q.asked_at = ts;
        q.asked_to = recipientId;
      }
    }
    return chosen;
  }

  async resolveGraphQuestion(
    idOrKey: string,
    status: "answered" | "dismissed",
    nowIso?: string
  ): Promise<boolean> {
    const ts = nowIso ?? new Date().toISOString();
    const key = normalizeQuestionKey(idOrKey);
    const row = this.ctx.storage.sql
      .exec<{ id: string }>(
        "SELECT id FROM graph_questions WHERE id = ? OR dedupe_key = ? LIMIT 1",
        idOrKey,
        key
      )
      .toArray()[0];
    if (!row) return false;
    this.ctx.storage.sql.exec(
      "UPDATE graph_questions SET status = ?, resolved_at = ? WHERE id = ?",
      status,
      ts,
      row.id
    );
    return true;
  }

  /**
   * Checks a gardener proposal against the graph and applies it. New people,
   * places, organisations and links are saved silently (with an undo journal
   * entry, no card); only money/account details and merges, which can't be
   * undone quietly, are staged for Confirm. Questions are persisted so they
   * are never dropped; they wait for the tidy queue (answered in the app).
   */
  async applyGardenerOutput(
    output: GardenerOutput,
    options?: {
      nowIso?: string;
      proposedBy?: string;
      context?: GardenerContext;
      /** Apply the silent part only; leave merges and money details for a run that shows cards. */
      silentOnly?: boolean;
      /** Merge pairs (mergePairKey) already being asked about elsewhere in this run. */
      skipMergePairs?: ReadonlySet<string>;
      /** Nightly run: merges and held money details go to the tidy queue instead of being staged. */
      queue?: boolean;
    }
  ): Promise<{
    plan: GardenerPlan;
    applied: { nodes: number; edges: number; mutationId?: string };
    stagedActions: StagedAction[];
    queued: number;
  }> {
    const proposedBy = options?.proposedBy ?? "graph-gardener";
    const nowIso = options?.nowIso ?? new Date().toISOString();
    const ctx = options?.context ?? (await this.gatherGardenerContext(nowIso));
    const plan = planGardenerChanges(output, ctx);
    await this.recordGardenerQuestions(plan.questions, nowIso);
    const labels = new Map<string, string>([
      ...ctx.nodes.map((n) => [n.id, n.label] as const),
      ...plan.nodes.map((n) => [n.id, n.label] as const),
    ]);
    const split = await planRemember(this, plan.nodes, plan.edges, { untrusted: false });
    const stagedActions: StagedAction[] = [];
    const applied: { nodes: number; edges: number; mutationId?: string } = {
      nodes: split.quiet.nodes.length,
      edges: split.quiet.edges.length,
    };
    if (split.quiet.nodes.length > 0 || split.quiet.edges.length > 0) {
      const committed = await this.commitMutationWithUndo(
        { nodes: split.quiet.nodes, edges: split.quiet.edges },
        `Tidy-up: ${describeGardenerAdditions(
          { ...plan, nodes: split.quiet.nodes, edges: split.quiet.edges },
          (id) => labels.get(id) ?? id
        )}`,
        proposedBy,
        { temporal: "keep" }
      );
      applied.mutationId = committed.mutationId;
    }

    const tidyItems: TidyPayload[] = [];
    if (options?.queue) {
      if (split.held.nodes.length > 0 || split.held.edges.length > 0) {
        tidyItems.push({
          kind: "save_money",
          summary: describeHeldMoney(split.held, (id) => labels.get(id) ?? id),
          nodes: split.held.nodes,
          edges: split.held.edges,
        });
      }
    } else if (options?.silentOnly) {
      // Nothing is shown, so nothing is staged.
    } else if (split.held.nodes.length > 0 || split.held.edges.length > 0) {
      stagedActions.push(
        await this.stageAction(proposedBy, {
          summary: describeHeldMoney(split.held, (id) => labels.get(id) ?? id),
          stakes: "high",
          reason: "Money and account details are confirmed before saving them.",
          nodes: split.held.nodes,
          edges: split.held.edges,
        })
      );
    }
    const { suppressedMergePairs } = this.collectHygieneSuppressionSets();
    const askMerges = options?.silentOnly && !options?.queue
      ? []
      : plan.merges.filter((m) => {
          const key = mergePairKey(m.duplicateId, m.canonicalId);
          return !suppressedMergePairs.has(key) && !options?.skipMergePairs?.has(key);
        });
    if (options?.queue) {
      for (const merge of askMerges) {
        const nodeType = ctx.nodes.find((n) => n.id === merge.canonicalId)?.type ?? "Thing";
        tidyItems.push(this.mergeTidyPayloadSync({ ...merge, nodeType }));
      }
    }
    const queued = tidyItems.length > 0 ? (await this.enqueueTidyItems(tidyItems, nowIso)).added : 0;
    for (const merge of options?.queue ? [] : askMerges) {
      const type = (ctx.nodes.find((n) => n.id === merge.canonicalId)?.type ?? "thing").toLowerCase();
      const what = type === "person" ? "person" : type === "organization" ? "organisation" : type;
      stagedActions.push(
        await this.stageAction(proposedBy, {
          summary: [
            `Are "${merge.duplicateLabel}" and "${merge.canonicalLabel}" the same ${what}?`,
            `(${merge.reason}) Confirm and I'll treat them as one.`,
          ].join("\n"),
          stakes: "high",
          reason: `Graph gardener: ${merge.reason}`,
          nodes: [],
          edges: [],
          mergeProposals: [merge],
        })
      );
    }
    console.log(
      JSON.stringify({
        message: "graph gardener",
        nodes: plan.nodes.length,
        edges: plan.edges.length,
        applied: applied.nodes + applied.edges,
        merges: plan.merges.length,
        questions: plan.questions.length,
        queued,
        dropped: plan.dropped,
      })
    );
    if (applied.nodes + applied.edges > 0 || stagedActions.length > 0 || queued > 0) {
      await this.recordAudit(
        proposedBy,
        "graph_gardener_run",
        `${applied.nodes + applied.edges} applied, ${stagedActions.length} staged, ${queued} queued`,
        `nodes=${plan.nodes.length}, edges=${plan.edges.length}, merges=${plan.merges.length}`
      );
    }
    return { plan, applied, stagedActions, queued };
  }

  /** Runs the gardener with the household's model and applies what it finds. */
  async runGraphGardener(options?: {
    nowIso?: string;
    proposedBy?: string;
    silentOnly?: boolean;
    skipMergePairs?: ReadonlySet<string>;
    attachQuestions?: boolean;
    queue?: boolean;
    /** Test seam: use this proposal instead of calling the model. */
    output?: GardenerOutput;
  }): Promise<Awaited<ReturnType<KinbrainDO["applyGardenerOutput"]>>> {
    const { output: given, ...rest } = options ?? {};
    const context = await this.gatherGardenerContext(options?.nowIso);
    const output =
      given ?? (await householdGardenerModel(this.env, await this.getStoredAiConfig()).propose(context));
    return this.applyGardenerOutput(output, { ...rest, context });
  }

  /** A "same person?" / "same thing?" queue card, with a hint saying who or what each one is. */
  private mergeTidyPayloadSync(merge: {
    duplicateId: string;
    duplicateLabel: string;
    canonicalId: string;
    canonicalLabel: string;
    nodeType: string;
  }): TidyPayload {
    const hintOf = (id: string, otherId: string) =>
      neighbourHint(
        this.ctx.storage.sql
          .exec<{ id: string; label: string; relation: string }>(
            `SELECT n.id AS id, n.label AS label, e.relation AS relation
               FROM edges e JOIN nodes n ON n.id = CASE WHEN e.source_id = ? THEN e.target_id ELSE e.source_id END
              WHERE (e.source_id = ? OR e.target_id = ?) AND n.id != ?`,
            id,
            id,
            id,
            otherId
          )
          .toArray()
      );
    const duplicateHint = hintOf(merge.duplicateId, merge.canonicalId);
    const canonicalHint = hintOf(merge.canonicalId, merge.duplicateId);
    return {
      kind: merge.nodeType === "Person" ? "merge_person" : "merge_other",
      duplicateId: merge.duplicateId,
      duplicateLabel: merge.duplicateLabel,
      ...(duplicateHint ? { duplicateHint } : {}),
      canonicalId: merge.canonicalId,
      canonicalLabel: merge.canonicalLabel,
      ...(canonicalHint ? { canonicalHint } : {}),
      nodeType: merge.nodeType,
    };
  }

  async runGraphHygiene(options?: {
    nowIso?: string;
    proposedBy?: string;
  }): Promise<{ report: GraphHygieneReport; stagedActions: StagedAction[] }> {
    const nowIso = options?.nowIso ?? new Date().toISOString();
    const proposedBy = options?.proposedBy ?? "graph-hygiene";
    const report = await this.previewGraphHygiene(nowIso);
    const { suppressedArchiveKeys } = this.collectHygieneSuppressionSets();

    const stagedActions: StagedAction[] = [];

    for (const merge of report.duplicateMerges) {
      const staged = await this.stageAction(proposedBy, {
        summary: `Are "${merge.duplicateLabel}" and "${merge.canonicalLabel}" the same ${plainNodeType(merge.nodeType)}?\n(${merge.reason}) Confirm and I'll treat them as one.`,
        stakes: "high",
        reason: `Automated graph hygiene detected a likely duplicate ${merge.nodeType} (${merge.reason}).`,
        nodes: [],
        edges: [],
        mergeProposals: [
          {
            duplicateId: merge.duplicateId,
            duplicateLabel: merge.duplicateLabel,
            canonicalId: merge.canonicalId,
            canonicalLabel: merge.canonicalLabel,
            reason: merge.reason,
          },
        ],
      });
      stagedActions.push(staged);
    }

    for (const calMerge of report.duplicateCalendarEvents) {
      const staged = await this.stageAction(proposedBy, {
        summary: `These look like the same calendar ${calMerge.kind}:\n• "${calMerge.duplicateTitle}" (${calMerge.duplicateStartAt})\n• "${calMerge.canonicalTitle}" (${calMerge.canonicalStartAt})\nConfirm and I'll keep just one.`,
        stakes: "high",
        reason: `Automated graph hygiene detected a likely duplicate calendar ${calMerge.kind} (${calMerge.reason}).`,
        nodes: [],
        edges: [],
        calendarMergeProposals: [
          {
            duplicateEventId: calMerge.duplicateEventId,
            duplicateTitle: calMerge.duplicateTitle,
            duplicateStartAt: calMerge.duplicateStartAt,
            canonicalEventId: calMerge.canonicalEventId,
            canonicalTitle: calMerge.canonicalTitle,
            canonicalStartAt: calMerge.canonicalStartAt,
            reason: calMerge.reason,
          },
        ],
      });
      stagedActions.push(staged);
    }

    if (report.expiredEvents.length > 0) {
      const archiveNodeIds = report.expiredEvents.map((e) => e.nodeId);
      const archiveKey = [...archiveNodeIds].sort().join(",");
      if (!suppressedArchiveKeys.has(archiveKey)) {
        const previewLines = report.expiredEvents
          .slice(0, 6)
          .map((e) => `• ${e.label} (${e.eventDate})`);
        if (report.expiredEvents.length > 6) {
          previewLines.push(`• …and ${report.expiredEvents.length - 6} more`);
        }
        const staged = await this.stageAction(proposedBy, {
          summary: `Tidy-up: put away ${report.expiredEvents.length} old past entr${report.expiredEvents.length === 1 ? "y" : "ies"} from before the calendar:\n${previewLines.join("\n")}`,
          stakes: "high",
          reason:
            "Automated graph hygiene found past legacy Event nodes that can be archived out of active search.",
          nodes: [],
          edges: [],
          archiveNodeIds,
        });
        stagedActions.push(staged);
      }
    }

    await this.ctx.storage.put(LAST_HYGIENE_REPORT_KEY, report);

    if (stagedActions.length > 0) {
      await this.recordAudit(
        proposedBy,
        "graph_hygiene_run",
        `${stagedActions.length} staged`,
        `merges=${report.duplicateMerges.length}, expiredEvents=${report.expiredEvents.length}, overdueTasks=${report.overdueTasks.length}, warranties=${report.expiringWarranties.length}`
      );
    }

    return { report, stagedActions };
  }

  /**
   * Composes a tailored 07:30 AM daily briefing directly from `calendar_events`
   * + `calendar_links` (zero AI tokens).
   * - Today + next 7 days: expanded `event` and `routine` occurrences, personalized
   *   per recipient (`DRIVES_TO` -> "You're driving", `ATTENDS` -> "Attending"),
   *   showing `REQUIRES` kit items and `PROVES` source document filenames.
   * - Next 14 days: `deadline` entries with linked `ABOUT` subjects.
   */
  async buildDailyBriefing(
    nowIso = new Date().toISOString(),
    recipient?: { name?: string; personId?: string },
    options: {
      dates?: "human" | "iso";
      /** "ai": model-written Heads-up (falls back to "rules"); "rules": code flags only. */
      headsUp?: "ai" | "rules" | "none";
      /**
       * Whose personal projects may show. Defaults to the recipient; set it
       * when the recipient was chosen by someone else (an MCP client naming a person).
       */
      viewerPersonId?: string | null;
    } = {}
  ): Promise<string> {
    const config = await this.getHouseholdConfig();
    const prefs: BriefingPreferences = {
      ...DEFAULT_BRIEFING_PREFERENCES,
      ...(config.briefingPrefs ?? {}),
    };
    const defaultTz =
      config.timezone || this.env.DEFAULT_TIMEZONE || "Europe/London";
    const todayLocal = getLocalYmd(nowIso, defaultTz);
    const todayPrefix = todayLocal;
    const todayLocalMs = Date.parse(`${todayLocal}T00:00:00Z`);
    const sevenDayHorizon = new Date(
      (Number.isFinite(todayLocalMs) ? todayLocalMs : Date.now()) +
        7 * 24 * 60 * 60 * 1000
    )
      .toISOString()
      .slice(0, 10);
    const fourteenDayHorizon = new Date(
      (Number.isFinite(todayLocalMs) ? todayLocalMs : Date.now()) +
        14 * 24 * 60 * 60 * 1000
    )
      .toISOString()
      .slice(0, 10);

    // Resolve recipient Person node for personalized agenda & TODO traversal.
    const personNode = recipient
      ? this.resolvePersonSync({
          personId: recipient.personId,
          name: recipient.name,
        })
      : null;

    const scheduleOccurrences = await this.listCalendarOccurrences({
      from: todayPrefix,
      to: sevenDayHorizon,
      kinds: ["event", "routine"],
      includeCancelled: false,
    });

    const deadlineOccurrences = await this.listCalendarOccurrences({
      from: todayPrefix,
      to: fourteenDayHorizon,
      kinds: ["deadline"],
      includeCancelled: false,
    });

    const personalKeys = new Set<string>();
    const occKey = (o: CalendarOccurrence) => `${o.event_id}|${o.instanceDate}`;

    if (personNode) {
      for (const occ of scheduleOccurrences) {
        const personLink = occ.links.find(
          (l) =>
            l.node_id === personNode!.id &&
            (l.relation === "DRIVES_TO" ||
              l.relation === "ATTENDS" ||
              l.relation === "ASSIGNED_TO")
        );
        if (personLink) {
          personalKeys.add(occKey(occ));
        }
      }
    }

    const householdIds = new Set(await this.householdPersonIds());
    const tasks = this.ctx.storage.sql
      .exec<NodeRow>(
        "SELECT id, type, label, props, source_msg_id, updated_at FROM nodes WHERE type = 'Task' ORDER BY updated_at DESC LIMIT 20"
      )
      .toArray()
      .map(parseNodeRow)
      .filter(
        (task) =>
          !isArchivedNode(task) &&
          getStringProp(task.props, "status") !== "done"
      );

    const shoppingItems = sortOpenShoppingItems(
      this.ctx.storage.sql
        .exec<ShoppingItemRow>(
          "SELECT id, name, normalized_name, quantity, category, notes, status, added_by, bought_at, bought_by, source_msg_id, created_at, updated_at FROM shopping_items WHERE status = 'open'"
        )
        .toArray()
        .map(parseShoppingItemRow)
    );

    const activeProjects = await this.listActiveProjects(
      options.viewerPersonId !== undefined
        ? options.viewerPersonId === (personNode?.id ?? null)
          ? options.viewerPersonId
          : null
        : (personNode?.id ?? null)
    );

    const hygieneSnapshot = await this.previewGraphHygiene(nowIso);
    const legacyOverdueTasks = hygieneSnapshot.overdueTasks.filter(
      (t) => !t.nodeId.startsWith("todo:")
    );
    const overdueTaskIds = new Set(
      legacyOverdueTasks.map((t) => t.nodeId)
    );
    const nonOverdueTasks = tasks.filter((t) => !overdueTaskIds.has(t.id));

    const pendingCount = this.ctx.storage.sql
      .exec<{ count: number }>(
        "SELECT COUNT(*) AS count FROM staged_actions WHERE status = 'pending'"
      )
      .one().count;

    const lines: string[] = [briefingGreeting(personNode ? personNode.label.split(" ")[0]! : null, todayLocal)];
    const openTodos = await this.listTodos({ status: "open", limit: 200 });
    const tomorrowLocal = new Date((Number.isFinite(todayLocalMs) ? todayLocalMs : Date.now()) + 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);
    const labelOf = (id: string): string =>
      this.ctx.storage.sql.exec<{ label: string }>("SELECT label FROM nodes WHERE id = ?", id).toArray()[0]?.label ?? id;

    // A paid bill stays quiet: its deadline is about a settled node, or the
    // TODO for it is done.
    const doneTodoEventIds = new Set(
      this.ctx.storage.sql
        .exec<{ calendar_event_id: string }>(
          "SELECT calendar_event_id FROM todos WHERE status = 'done' AND calendar_event_id IS NOT NULL"
        )
        .toArray()
        .map((r) => r.calendar_event_id)
    );
    const isSettledDeadline = (dl: CalendarOccurrence): boolean =>
      doneTodoEventIds.has(dl.event_id) ||
      dl.links.some((l) => {
        if (l.relation !== "ABOUT") return false;
        const row = this.ctx.storage.sql
          .exec<{ props: string }>("SELECT props FROM nodes WHERE id = ?", l.node_id)
          .toArray()[0];
        return row ? isSettledWarrantyNode({ props: safeJsonParse<NodeProps>(row.props, {}) }) : false;
      });
    const liveDeadlines = deadlineOccurrences.filter((dl) => !isSettledDeadline(dl));
    const shownDeadlines = prefs.includeDeadlines ? liveDeadlines : [];
    const shownWarranties = prefs.includeWarranties
      ? hygieneSnapshot.expiringWarranties
      : [];

    const deadlineLines: string[] = [];
    for (const dl of shownDeadlines.slice(0, 8)) {
      const aboutLabels = dl.links.filter((l) => l.relation === "ABOUT").map((l) => l.node_label ?? l.node_id);
      deadlineLines.push(`${aboutLabels.length > 0 ? `${aboutLabels.join(", ")}: ` : ""}${dl.title} (${dl.start_at})`);
    }
    for (const w of shownWarranties.slice(0, 6)) {
      const timing =
        w.daysUntil < 0 ? `${pluralDays(Math.abs(w.daysUntil))} ago` : w.daysUntil === 0 ? "today" : `in ${pluralDays(w.daysUntil)}`;
      deadlineLines.push(
        `${w.label}: ${w.propKey.replace(/_/g, " ")} (${w.daysUntil === 0 ? w.expiresOn : `${w.expiresOn}, ${timing}`})`
      );
    }

    const sortBriefingTodos = (list: TodoWithLinks[]): TodoWithLinks[] =>
      [...list].sort((a, b) => {
        const bucket = (due: string | null): number => {
          if (!due) return 3;
          if (due < todayLocal) return 0;
          if (due <= sevenDayHorizon) return 1;
          return 2;
        };
        const ba = bucket(a.due_date);
        const bb = bucket(b.due_date);
        if (ba !== bb) return ba - bb;
        if (a.due_date && b.due_date && a.due_date !== b.due_date) {
          return a.due_date < b.due_date ? -1 : 1;
        }
        if (a.priority !== b.priority) {
          return a.priority === "high" ? -1 : 1;
        }
        return a.title.localeCompare(b.title);
      });

    const yourTodos = personNode
      ? sortBriefingTodos(
          openTodos.filter((t) => t.assignee_person_id === personNode.id)
        )
      : [];
    const sharedTodos = sortBriefingTodos(
      openTodos.filter((t) => t.assignee_person_id === null)
    );

    const formatTodoBriefingLine = (td: TodoWithLinks): string => {
      const priorityBadge = td.priority === "high" ? "! " : "";
      let duePart = "";
      if (td.due_date) {
        if (td.due_date < todayLocal) {
          const dueMs = Date.parse(`${td.due_date}T00:00:00Z`);
          const daysOverdue =
            Number.isFinite(dueMs) && Number.isFinite(todayLocalMs)
              ? Math.max(1, Math.round((todayLocalMs - dueMs) / 86_400_000))
              : 1;
          duePart = ` (due ${td.due_date}, ${pluralDays(daysOverdue)} overdue)`;
        } else if (td.due_date === todayLocal) {
          duePart = " (due today)";
        } else {
          duePart = ` (due ${td.due_date})`;
        }
      }
      const recPart = td.rrule ? ` (${describeRecurrence(td.rrule).toLowerCase()})` : "";
      return `- ${priorityBadge}${td.title}${duePart}${recPart}`;
    };

    const todoYours = prefs.includeTodos ? yourTodos.slice(0, 8).map((td) => formatTodoBriefingLine(td).slice(2)) : [];
    // Other members' to-dos due today or tomorrow, under their name.
    const todoFamily =
      prefs.includeTodos && prefs.includeCalendar && personNode
        ? openTodos
            .filter(
              (t) =>
                t.assignee_person_id &&
                t.assignee_person_id !== personNode.id &&
                householdIds.has(t.assignee_person_id) &&
                (t.due_date === todayLocal || t.due_date === tomorrowLocal)
            )
            .slice(0, 6)
            .map((t) => `${labelOf(t.assignee_person_id!).split(" ")[0]}: ${formatTodoBriefingLine(t).slice(2)}`)
        : [];
    const nearShared = sharedTodos.filter((td) => td.priority === "high" || !td.due_date || td.due_date <= sevenDayHorizon);
    const todoShared = prefs.includeTodos
      ? [
          ...nearShared.slice(0, 6).map((td) => {
            const line = formatTodoBriefingLine(td).slice(2);
            return line.startsWith("! ") ? `Shared, urgent: ${line.slice(2)}` : `Shared: ${line}`;
          }),
          ...nonOverdueTasks.slice(0, 5).map((task) => `Shared: ${task.label}`),
        ]
      : [];
    const laterShared = prefs.includeTodos ? sharedTodos.length - nearShared.length : 0;
    const overdueLines = prefs.includeOverdueTasks
      ? legacyOverdueTasks.slice(0, 5).map((task) => `${task.label} (due ${task.dueDate}, ${pluralDays(task.daysOverdue)} overdue)`)
      : [];

    const pendingLines: string[] = [];
    if (pendingCount > 0) {
      for (const action of await this.listPendingStagedActions(5)) {
        // The first informative line (skip "From your chat: shall I add these?").
        const summaryLines = (action.payload.summary ?? "Proposed change").split("\n").map((l) => l.trim()).filter(Boolean);
        const first =
          summaryLines.find((l) => !/^from your chat:?\s*shall i add/i.test(l)) ?? summaryLines[0] ?? "Proposed change";
        const cleaned = first.replace(/^[•*-]\s*/, "");
        pendingLines.push(cleaned.length > 120 ? `${cleaned.slice(0, 117)}…` : cleaned);
      }
      if (pendingCount > pendingLines.length) pendingLines.push(`…and ${pendingCount - pendingLines.length} more`);
    }

    const todayReminders = this.ctx.storage.sql
      .exec<ReminderRow>(
        "SELECT * FROM reminders WHERE status = 'scheduled' ORDER BY fire_at_ms ASC"
      )
      .toArray()
      .map(parseReminderRow)
      .filter((r) => {
        const remDay = localYmdAndTimeFromMs(r.fire_at_ms, r.timezone || defaultTz).ymd;
        if (remDay !== todayLocal) return false;
        if (!r.recipient_person_id) return true;
        if (!personNode) return true;
        return r.recipient_person_id === personNode.id;
      })
      .slice(0, 8)
      .map((r) =>
        formatReminderBriefingLine(
          r,
          r.timezone || defaultTz,
          labelOf,
          personNode?.id ?? null
        )
      );

    lines.push(
      ...renderBody({
        occurrences: scheduleOccurrences,
        recipientId: personNode?.id ?? null,
        household: householdIds,
        nameOf: labelOf,
        today: todayLocal,
        tz: defaultTz,
        todos: { yours: [...todoYours, ...todoFamily], shared: todoShared, laterShared },
        reminders: todayReminders,
        deadlines: deadlineLines,
        overdue: overdueLines,
        pending: { count: pendingCount, lines: pendingLines },
        shopping: shoppingItems.map((item) => formatShoppingBriefingItem(item)),
        projects: activeProjects.slice(0, 4).map((proj) => proj.label),
        includeCalendar: prefs.includeCalendar,
        sourceOf: (occ) => {
          const proof = occ.links.find((l) => l.relation === "PROVES");
          if (!proof) return null;
          const row = this.ctx.storage.sql
            .exec<{ label: string; props: string }>("SELECT label, props FROM nodes WHERE id = ?", proof.node_id)
            .toArray()[0];
          const props = row ? safeJsonParse<NodeProps>(row.props, {}) : {};
          const name = row
            ? (getStringProp(props, "title") ?? getStringProp(props, "filename") ?? row.label)
            : (proof.node_label ?? proof.node_id);
          // Auto-named chat attachments (file_5.jpg, voice_3.oga) don't help anyone.
          return /^(?:file|photo|image|img|voice|audio|video|ptt|document|doc|media)[_-]?\d+\.[a-z0-9]{2,5}$/i.test(name.trim())
            ? null
            : name;
        },
      })
    );

    // Hybrid Heads-up: code finds the certain problems; the model (optional)
    // joins things up across the week. Inserted under the greeting.
    const headsUpMode = options.headsUp ?? "rules";
    if (headsUpMode !== "none") {
      const personalOccurrences = personNode
        ? scheduleOccurrences.filter((o) => personalKeys.has(occKey(o)))
        : scheduleOccurrences;
      const openTitles = [...openTodos.map((t) => t.title), ...tasks.map((t) => t.label)];
      const flags: BriefingFlag[] = rankAndCapFlags([
        ...findClashes(personalOccurrences),
        ...findDuplicates(scheduleOccurrences),
        ...findCrossDayDuplicates(scheduleOccurrences),
        ...findOverdueStillOpen(
          hygieneSnapshot.expiringWarranties
            .filter((w) => w.daysUntil < 0)
            .map((w) => ({ label: w.label, date: w.expiresOn })),
          openTitles
        ),
        ...findUnassignedLogistics(
          scheduleOccurrences,
          todayLocal,
          personNode?.id ?? null,
          ...this.briefingChildAndAdultIds(config.recipients)
        ),
        ...findProjectSchedulePressure(
          activeProjects,
          personalOccurrences,
          todayLocal
        ),
        ...findRenewalWithoutTodo(
          hygieneSnapshot.expiringWarranties
            .filter((w) => w.daysUntil >= 0 && w.daysUntil <= 14)
            .map((w) => ({
              label: w.label,
              date: w.expiresOn,
              daysUntil: w.daysUntil,
            })),
          openTitles
        ),
      ]);
      let headsUp: string[] = headsUpFromFlags(flags).map((h) => h.replace(/^- /, "• "));
      let opener: string | null = null;
      const briefingGuard =
        headsUpMode === "ai"
          ? await this.guardCheck({
              nowMs: Date.now(),
              defaultDailyAllowance: parseAllowance(this.env.AI_DAILY_TOKEN_ALLOWANCE),
            })
          : null;
      if (headsUpMode === "ai" && briefingGuard?.decision === "allow") {
        // The model writes an opener and the Heads-up from the fact table; the code
        // check and a separate model check must both back every line, or it's dropped.
        try {
          const profile = await this.getProfile("household");
          const shown = factSourcesFor(prefs, scheduleOccurrences, openTodos.slice(0, 40));
          const facts = buildFacts({
            occurrences: shown.occurrences,
            todos: shown.todos,
            flags,
            household: householdIds,
            nameOf: labelOf,
            tz: defaultTz,
          });
          const voice = await composeCheckedVoice(
            {
              facts,
              flags,
              profile: profile?.content ?? null,
              today: todayLocal,
              reader: personNode?.label ?? null,
              body: lines.join("\n"),
              checkCtx: { today: todayLocal, readerId: personNode?.id ?? null, members: this.briefingMemberNamesSync([...householdIds]) },
            },
            householdVoiceModels(this.env, await this.getStoredAiConfig())
          );
          headsUp = voice.headsUp;
          opener = voice.opener;
          if (voice.rejected.length > 0) {
            console.log(JSON.stringify({ message: "briefing check rejected", rejected: voice.rejected }));
            await this.recordBriefingRejections(voice.rejected, nowIso);
          }
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          console.error(JSON.stringify({ message: "briefing voice failed; using rules", error: reason }));
          await this.recordBriefingRejections([{ text: "(briefing voice)", by: "error", reason }], nowIso);
        }
      }
      const top: string[] = [];
      if (opener) top.push(opener);
      if (headsUp.length > 0) top.push("", "Heads-up", ...headsUp);
      lines.splice(1, 0, ...top);
    }

    const text = lines.join("\n");
    return options.dates === "iso" ? text : humaniseDates(text, nowIso, defaultTz);
  }

  /**
   * The one tidy-up, behind /tidy, the nightly queue fill and the eval harness.
   * Bookkeeping happens silently: stale cards expire, old pre-calendar event
   * nodes are archived, the gardener saves what it has learned, and calendar
   * entries / TODOs are linked to the people and places they name. Only
   * decisions a person must make (duplicates to merge, money details) become
   * cards, at most `maxCards` per run, never one already asked or ignored.
   * In "silent" mode no cards are created at all. In "queue" mode nothing is
   * staged: those decisions, plus open gap questions, go to the tidy queue.
   */
  async tidyUp(options: TidyUpOptions): Promise<TidyUpResult> {
    const { queued: _queued, ...result } = await this.runTidyUp(options);
    return result;
  }

  private async runTidyUp(options: TidyUpOptions): Promise<TidyUpResult & { queued: number }> {
    const nowIso = options.nowIso ?? new Date().toISOString();
    const proposedBy = options.proposedBy ?? "tidy-up";
    const queueMode = options.mode === "queue";
    const maxCards = options.mode === "cards" ? (options.maxCards ?? 3) : 0;
    const expired = this.expireStaleStagedActionsSync(nowIso);
    const tasksMoved = await this.moveLegacyTasksToTodos(nowIso);

    const report = await this.previewGraphHygiene(nowIso);
    let archived = 0;
    const archiveNow = new Date().toISOString();
    for (const e of report.expiredEvents) {
      const row = this.ctx.storage.sql.exec<NodeRow>("SELECT props FROM nodes WHERE id = ?", e.nodeId).toArray()[0];
      if (!row) continue;
      this.ctx.storage.sql.exec(
        "UPDATE nodes SET props = ?, updated_at = ? WHERE id = ?",
        JSON.stringify({ ...safeJsonParse<NodeProps>(row.props, {}), archived: true, archived_at: archiveNow }),
        archiveNow,
        e.nodeId
      );
      archived++;
    }

    const stagedActions: StagedAction[] = [];
    const askedPairs = new Set<string>();
    const room = () => stagedActions.length < maxCards;
    for (const cal of report.duplicateCalendarEvents) {
      if (!room()) break;
      askedPairs.add(mergePairKey(cal.duplicateEventId, cal.canonicalEventId));
      stagedActions.push(
        await this.stageAction(proposedBy, {
          summary: `These look like the same calendar ${cal.kind}:\n• "${cal.duplicateTitle}" (${cal.duplicateStartAt})\n• "${cal.canonicalTitle}" (${cal.canonicalStartAt})\nConfirm and I'll keep just one.`,
          stakes: "high",
          reason: `Tidy-up found a likely duplicate calendar ${cal.kind} (${cal.reason}).`,
          nodes: [],
          edges: [],
          calendarMergeProposals: [cal],
        })
      );
    }
    for (const merge of report.duplicateMerges) {
      if (!room()) break;
      askedPairs.add(mergePairKey(merge.duplicateId, merge.canonicalId));
      stagedActions.push(
        await this.stageAction(proposedBy, {
          summary: `Are "${merge.duplicateLabel}" and "${merge.canonicalLabel}" the same ${plainNodeType(merge.nodeType)}?\n(${merge.reason}) Confirm and I'll treat them as one.`,
          stakes: "high",
          reason: `Tidy-up found a likely duplicate ${merge.nodeType} (${merge.reason}).`,
          nodes: [],
          edges: [],
          mergeProposals: [
            {
              duplicateId: merge.duplicateId,
              duplicateLabel: merge.duplicateLabel,
              canonicalId: merge.canonicalId,
              canonicalLabel: merge.canonicalLabel,
              reason: merge.reason,
            },
          ],
        })
      );
    }

    // Queue mode: every decision the scan found becomes a queue card.
    const tidyItems: TidyPayload[] = [];
    if (queueMode) {
      const { suppressedTodoPairs } = this.collectHygieneSuppressionSets();
      for (const merge of report.duplicateMerges) tidyItems.push(this.mergeTidyPayloadSync(merge));
      for (const cal of report.duplicateCalendarEvents) {
        tidyItems.push({
          kind: "merge_event",
          duplicateEventId: cal.duplicateEventId,
          duplicateTitle: cal.duplicateTitle,
          duplicateStartAt: cal.duplicateStartAt,
          canonicalEventId: cal.canonicalEventId,
          canonicalTitle: cal.canonicalTitle,
          canonicalStartAt: cal.canonicalStartAt,
        });
      }
      for (const dup of report.duplicateTodos) {
        if (suppressedTodoPairs.has(mergePairKey(dup.firstId, dup.secondId))) continue;
        const [first, second] = [await this.getTodoById(dup.firstId), await this.getTodoById(dup.secondId)];
        if (!first || !second) continue;
        // Cards never show an internal id: use the person's name, or nothing.
        const named = (t: typeof first) => {
          if (t.assignee_label || !t.assignee_person_id) return t;
          const label = this.ctx.storage.sql
            .exec<{ label: string }>("SELECT label FROM nodes WHERE id = ?", t.assignee_person_id)
            .toArray()[0]?.label;
          return { ...t, assignee_label: label || null };
        };
        tidyItems.push(buildMergeTodoPayload(named(first), named(second)));
      }
    }

    let learned = { nodes: 0, edges: 0 };
    let questions: string[] = [];
    let queued = 0;
    if (options.gardener !== false) {
      try {
        const gardened = await this.runGraphGardener({
          nowIso,
          proposedBy,
          silentOnly: !room(),
          skipMergePairs: askedPairs,
          queue: queueMode,
          output: options.gardenerOutput,
        });
        queued += gardened.queued;
        learned = { nodes: gardened.applied.nodes, edges: gardened.applied.edges };
        questions = gardened.plan.questions;
        // Over the cap: leave the rest pending for the next tidy-up's card budget.
        for (const extra of gardened.stagedActions) {
          if (room()) stagedActions.push(extra);
          else this.ctx.storage.sql.exec("DELETE FROM staged_actions WHERE id = ? AND status = 'pending'", extra.id);
        }
      } catch (error) {
        console.error(
          JSON.stringify({
            message: "tidy-up gardener failed",
            error: error instanceof Error ? error.message : String(error),
          })
        );
      }
    }

    if (queueMode) {
      // Gap questions wait in the queue until answered (including any the gardener just asked).
      const open = this.ctx.storage.sql
        .exec<{ id: string; question: string }>(
          "SELECT id, question FROM graph_questions WHERE status IN ('pending', 'asked') ORDER BY created_at ASC"
        )
        .toArray();
      for (const q of open) tidyItems.push({ kind: "gap_question", questionId: q.id, question: q.question });
      if (tidyItems.length > 0) queued += (await this.enqueueTidyItems(tidyItems, nowIso)).added;
    }

    const linksAdded = await this.linkKnownEntitiesEverywhere(nowIso);
    await this.ctx.storage.put(LAST_HYGIENE_REPORT_KEY, report);
    console.log(
      JSON.stringify({
        message: "tidy-up",
        mode: options.mode,
        linksAdded,
        archived,
        expired,
        learned,
        cards: stagedActions.length,
        queued,
        tasksMoved,
      })
    );
    return { linksAdded, archived, expired, learned, questions, stagedActions, tasksMoved, queued };
  }

  /**
   * The nightly run (02:00 household time): fills the tidy queue. The
   * gardener (one model call) only runs when something in the graph changed
   * since the last nightly run.
   */
  async runNightlyTidyQueue(nowMs: number): Promise<{ added: number; gardenerRan: boolean }> {
    const last = await this.ctx.storage.get<number>(LAST_TIDY_QUEUE_RUN_MS_KEY);
    const gardenerRan =
      last === undefined ||
      this.ctx.storage.sql
        .exec("SELECT 1 FROM nodes WHERE updated_at > ? LIMIT 1", new Date(last).toISOString())
        .toArray().length > 0;
    const { queued } = await this.runTidyUp({
      nowIso: new Date(nowMs).toISOString(),
      mode: "queue",
      proposedBy: "tidy-up",
      gardener: gardenerRan,
    });
    // After the run, so what this run wrote itself does not count as a change.
    await this.ctx.storage.put(LAST_TIDY_QUEUE_RUN_MS_KEY, Math.max(nowMs, Date.now()));
    console.log(JSON.stringify({ message: "nightly tidy queue", added: queued, gardenerRan }));
    return { added: queued, gardenerRan };
  }

  /**
   * Old extractor-era `Task` nodes become household TODOs (same title, due
   * date, assignee, notes and links); the node is archived with `moved_to`.
   * Done ones are just archived. Safe to run again: archived nodes are skipped.
   */
  private async moveLegacyTasksToTodos(nowIso: string): Promise<number> {
    const tasks = this.ctx.storage.sql
      .exec<NodeRow>("SELECT id, type, label, props, source_msg_id, updated_at FROM nodes WHERE type = 'Task'")
      .toArray()
      .map(parseNodeRow)
      .filter((t) => !isArchivedNode(t));
    let moved = 0;
    const archive = (task: GraphNode, extra: NodeProps) =>
      this.ctx.storage.sql.exec(
        "UPDATE nodes SET props = ?, updated_at = ? WHERE id = ?",
        JSON.stringify({ ...task.props, archived: true, archived_at: nowIso, ...extra }),
        nowIso,
        task.id
      );
    const linkRelations = new Set<string>(TODO_LINK_RELATIONS);

    for (const task of tasks) {
      const status = typeof task.props.status === "string" ? task.props.status.trim().toLowerCase() : "";
      if (DONE_TASK_STATUSES.has(status)) {
        archive(task, {});
        continue;
      }

      let dueDate: string | null = null;
      for (const key of ["due_date", "due", "deadline", "date"]) {
        const v = task.props[key];
        if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v)) {
          dueDate = v.slice(0, 10);
          break;
        }
      }
      const notes = [task.props.notes, task.props.description].find((v): v is string => typeof v === "string" && v.trim() !== "");

      let assignee: string | null = null;
      const links: Array<{ node_id: string; relation: TodoLinkRelation }> = [];
      const edges = this.ctx.storage.sql
        .exec<{ source_id: string; target_id: string; relation: string }>(
          "SELECT source_id, target_id, relation FROM edges WHERE source_id = ? OR target_id = ?",
          task.id,
          task.id
        )
        .toArray();
      for (const e of edges) {
        const otherId = e.source_id === task.id ? e.target_id : e.source_id;
        const other = this.ctx.storage.sql.exec<{ type: string }>("SELECT type FROM nodes WHERE id = ?", otherId).toArray()[0];
        if (!other || ["Task", "Event", "Routine"].includes(other.type)) continue;
        if (e.relation === "ASSIGNED_TO" && other.type === "Person" && !assignee) {
          assignee = otherId;
          continue;
        }
        if (links.some((l) => l.node_id === otherId)) continue;
        links.push({ node_id: otherId, relation: (linkRelations.has(e.relation) ? e.relation : "ABOUT") as TodoLinkRelation });
      }

      const todoId = `todo:${task.id.replace(/^task:/, "")}`;
      const result = await this.applyTodoOps(
        [
          {
            op: "upsert",
            id: todoId,
            title: task.label,
            ...(notes ? { notes } : {}),
            ...(dueDate ? { due_date: dueDate } : {}),
            ...(assignee ? { assignee_person_id: assignee } : {}),
            ...(links.length > 0 ? { links } : {}),
          },
        ],
        { actorName: "tidy-up", sourceMsgId: task.source_msg_id ?? null, nowIso }
      );
      if (!result.ok) {
        console.error(JSON.stringify({ message: "legacy task move failed", taskId: task.id, error: result.error }));
        continue;
      }
      archive(task, { moved_to: result.todos[0]?.id ?? todoId });
      moved++;
    }
    return moved;
  }

  /**
   * Cards nobody answered stop nagging: a pending card older than 14 days, or
   * one that only proposes one-off calendar entries already in the past, is
   * marked ignored (which also stops it being proposed again).
   */
  private expireStaleStagedActionsSync(nowIso: string): number {
    const nowMs = Date.parse(nowIso) || Date.now();
    const today = nowIso.slice(0, 10);
    const rows = this.ctx.storage.sql
      .exec<StagedActionRow>("SELECT id, proposed_by, payload, status, created_at FROM staged_actions WHERE status = 'pending'")
      .toArray();
    let expired = 0;
    for (const row of rows) {
      const action = parseStagedActionRow(row);
      const p = action.payload;
      const old = nowMs - (Date.parse(action.created_at) || nowMs) > STALE_CARD_MS;
      const cal = p.calendarProposals ?? [];
      const onlyPastCalendar =
        cal.length > 0 &&
        !(p.todoProposals?.length) &&
        !(p.shoppingProposals?.length) &&
        !(p.mergeProposals?.length) &&
        !(p.calendarMergeProposals?.length) &&
        !(p.nodes?.length) &&
        cal.every((op) => op.op === "upsert" && !op.rrule && op.start_at.slice(0, 10) < today);
      if (!old && !onlyPastCalendar) continue;
      this.ctx.storage.sql.exec("UPDATE staged_actions SET status = 'ignored' WHERE id = ?", action.id);
      expired++;
    }
    expired += this.reconcileSatisfiedStagedActionsSync();
    return expired;
  }

  /**
   * The one wrap-up after a conversation (idle close, /new, /summarize, the
   * next message after a gap): whatever the caller, the summariser's output is
   * applied the same way.
   * - The household profile is refreshed.
   * - Durable facts are remembered silently (reusing existing people/places;
   *   money details held for Confirm).
   * - Dated items and to-dos the chat agreed but nobody added become one card,
   *   skipping anything already on the calendar, in TODOs, or already
   *   proposed/ignored.
   * - Calendar entries and TODOs are linked to the people and places they name.
   */
  async applyConsolidation(
    consolidated: MemoryConsolidationResult,
    opts: {
      sourceId: string;
      nowIso?: string;
      proposedBy?: string;
      senderId?: string;
      senderName?: string;
      /** Save plain facts only: no dated items, to-dos or Confirm cards. Held money goes to the tidy queue. */
      quiet?: boolean;
    }
  ): Promise<{ factsSaved: number; staged?: StagedAction; linksAdded: number }> {
    const nowIso = opts.nowIso ?? new Date().toISOString();
    const proposedBy = opts.proposedBy ?? "episode-consolidator";
    // Taken before any filtering so edges touching dropped nodes are dropped too.
    const allFactNodes = consolidated.durableFacts;
    if (opts.quiet) {
      const dated = new Set<string>(["Event", "Routine", "Task"]);
      consolidated = {
        ...consolidated,
        missedCalendarItems: [],
        missedTodoItems: [],
        durableFacts: consolidated.durableFacts.filter((n) => !dated.has(n.type)),
      };
    }

    if (consolidated.updatedHouseholdProfile?.trim()) {
      await this.upsertProfile("household", consolidated.updatedHouseholdProfile, proposedBy);
    }

    // Facts: never dated or task nodes (those become proposals below), never Documents or retired Item nodes.
    const NOT_FACTS = new Set<string>(["Event", "Routine", "Task", "Document", "Item"]);
    const factNodes = consolidated.durableFacts
      .filter((n) => !NOT_FACTS.has(n.type))
      .map((n) => ({
        id: normalizeCanonicalNodeId(n.id, n.type),
        type: n.type,
        label: n.label,
        props: attributesToRecord(n.attributes),
        source_msg_id: opts.sourceId,
      }));
    const notFactIds = new Set(
      allFactNodes.filter((n) => NOT_FACTS.has(n.type)).map((n) => normalizeCanonicalNodeId(n.id, n.type))
    );
    const factEdges = consolidated.edges
      .map((e) => ({
        source_id: normalizeCanonicalNodeId(e.source_id),
        target_id: normalizeCanonicalNodeId(e.target_id),
        relation: e.relation,
        props: attributesToRecord(e.attributes),
      }))
      .filter((e) => e.relation !== "SUPERSEDES" && !notFactIds.has(e.source_id) && !notFactIds.has(e.target_id));
    const reused = await reuseExistingNodes(this as unknown as DurableObjectStub<KinbrainDO>, factNodes, factEdges, { nowIso });
    // Nobody to ask after the chat: leave out mentions we can't place rather
    // than guess, and keep each one (with its links) as a "which one?" queue card.
    const unclearIds = new Set(reused.unclear.map((u) => u.mentionId));
    if (unclearIds.size > 0) {
      console.log(JSON.stringify({ message: "entity unclear, kept for the tidy queue", unclear: reused.unclear }));
      const picks: TidyPayload[] = [];
      // Names for the other end of each link, so the card can say where the mention came from.
      const labels = new Map(reused.nodes.map((n) => [n.id, n.label] as const));
      for (const u of reused.unclear) {
        const mention = reused.nodes.find((n) => n.id === u.mentionId);
        if (!mention) continue;
        const edges = reused.edges.filter((e) => e.source_id === u.mentionId || e.target_id === u.mentionId);
        for (const e of edges) {
          for (const id of [e.source_id, e.target_id]) {
            if (!labels.has(id)) labels.set(id, (await this.getNodeById(id))?.label ?? "");
          }
        }
        const context = pickMatchContext(edges, (id) => (id === u.mentionId ? u.label : labels.get(id) || undefined));
        picks.push({
          kind: "pick_match",
          label: u.label,
          type: u.type,
          sourceId: opts.sourceId,
          candidates: u.candidates,
          mention,
          edges,
          ...(context ? { context } : {}),
        });
      }
      if (picks.length > 0) await this.enqueueTidyItems(picks, nowIso);
      reused.nodes = reused.nodes.filter((n) => !unclearIds.has(n.id));
      reused.edges = reused.edges.filter((e) => !unclearIds.has(e.source_id) && !unclearIds.has(e.target_id));
    }
    const remembered = await planRemember(this, reused.nodes, reused.edges, { untrusted: false });
    if (remembered.quiet.nodes.length > 0 || remembered.quiet.edges.length > 0) {
      await this.commitMutationWithUndo(
        { nodes: remembered.quiet.nodes, edges: remembered.quiet.edges, sourceMsgId: opts.sourceId },
        "Remembered from your chat",
        resolveAppName(this.env)
      );
    }

    // Things agreed in chat that nobody added.
    const existingCal = await this.listCalendarEvents({ includeCancelled: false });
    const proposed = this.proposedItemKeysSync();
    const askedCal = this.askedCalendarAppointmentsSync();
    const calKey = (title: string, start: string) => `${normalizeTodoTitle(title)}|${start.slice(0, 10)}`;
    const calOps: CalendarProposalOp[] = [];
    const { timezone } = await this.getHouseholdConfig();
    const householdTz = timezone || this.env.DEFAULT_TIMEZONE || "Europe/London";
    const datedTodos = this.ctx.storage.sql
      .exec<{ title: string; due_date: string }>(
        "SELECT title, due_date FROM todos WHERE status IN ('open', 'done') AND due_date IS NOT NULL"
      )
      .toArray();
    const addCal = (op: CalendarProposalOp) => {
      if (op.op !== "upsert") return;
      const day = op.start_at.slice(0, 10);
      // The summariser writes local times; everything saved from chat is UTC.
      if (!op.all_day) {
        const tz = op.timezone || householdTz;
        op.start_at = localDateTimeToUtcIso(op.start_at, tz) ?? op.start_at;
        if (op.end_at) op.end_at = localDateTimeToUtcIso(op.end_at, tz) ?? op.end_at;
      }
      if (datedTodos.some((t) => t.due_date === day && todoStandsForEvent(t.title, op.title))) return;
      if (proposed.calendar.has(calKey(op.title, op.start_at))) return;
      if (calOps.some((o) => o.op === "upsert" && calKey(o.title, o.start_at) === calKey(op.title, op.start_at))) return;
      const dup = findMatchingCalendarEvent(
        { id: op.id, kind: op.kind, title: op.title, start_at: op.start_at, all_day: op.all_day, rrule: op.rrule },
        existingCal
      );
      const mine = { title: op.title, start_at: op.start_at, location: op.location ?? null, rrule: op.rrule ?? null, people: firstNamesOf(op.links) };
      // Same title the same day but clearly for someone else (a sibling's slot) is not a duplicate.
      const forSomeoneElse =
        !!dup &&
        mine.people.length > 0 &&
        firstNamesOf(dup.links).length > 0 &&
        !sharePeople(mine, { title: dup.title, start_at: dup.start_at, people: firstNamesOf(dup.links) });
      if (dup && !forSomeoneElse) return;
      // Nobody is in the chat to ask: anything that could be the same booking
      // as one already on the calendar or already asked about (another day,
      // another person) is left alone rather than asked a second time.
      // A sibling's slot the same day or the same person's next session is a real booking: still ask.
      const quiet = (other: AppointmentLike) => looksLikeSameAppointment(mine, other) && lookAlikeKind(mine, other) !== "distinct";
      if (
        existingCal.some((e) => quiet({ title: e.title, start_at: e.start_at, location: e.location, rrule: e.rrule, people: firstNamesOf(e.links) })) ||
        askedCal.some(quiet)
      ) {
        console.log(JSON.stringify({ message: "wrap-up: same appointment already on the calendar or asked; not asking again", title: op.title, start_at: op.start_at }));
        return;
      }
      calOps.push(op);
    };
    for (const raw of consolidated.missedCalendarItems ?? []) {
      const converted = geminiOpToCalendarProposalOp(raw);
      if (converted.ok) addCal(converted.op);
    }
    for (const n of consolidated.durableFacts) {
      if (n.type !== "Event" && n.type !== "Routine") continue;
      const props = attributesToRecord(n.attributes);
      const startAt = props.start_time || props.start_at || props.date || props.next_due;
      if (!startAt) continue;
      addCal({
        op: "upsert",
        id: normalizeCanonicalCalendarId(n.id, n.label),
        kind: n.type === "Routine" ? "routine" : "event",
        title: n.label,
        start_at: startAt,
        end_at: props.end_time || props.end_at || null,
        all_day: /^\d{4}-\d{2}-\d{2}$/.test(startAt.trim()),
        rrule: props.rrule || null,
        location: props.location || null,
      });
    }

    const todoOps: TodoProposalOp[] = [];
    const addTodo = (op: TodoProposalOp) => {
      if (op.op !== "upsert") return;
      const key = normalizeTodoTitle(op.title);
      if (proposed.todo.has(key) || todoOps.some((o) => o.op === "upsert" && normalizeTodoTitle(o.title) === key)) return;
      if (this.findDuplicateTodoSync({ id: op.id, title: op.title, assignee_person_id: op.assignee_person_id ?? null })) return;
      todoOps.push(op);
    };
    for (const raw of consolidated.missedTodoItems ?? []) {
      const converted = geminiOpToTodoProposalOp(raw);
      if (converted.ok) addTodo(converted.op);
    }
    for (const n of consolidated.durableFacts) {
      if (n.type === "Task") addTodo({ op: "upsert", title: n.label });
    }

    let staged: StagedAction | undefined;
    const hasHeld = remembered.held.nodes.length > 0 || remembered.held.edges.length > 0;
    if (opts.quiet) {
      if (hasHeld) {
        const labels = new Map(reused.nodes.map((n) => [n.id, n.label] as const));
        await this.enqueueTidyItems(
          [
            {
              kind: "save_money",
              summary: describeHeldMoney(remembered.held, (id) => labels.get(id) ?? id),
              nodes: remembered.held.nodes,
              edges: remembered.held.edges,
            },
          ],
          nowIso
        );
      }
    } else if (calOps.length > 0 || todoOps.length > 0 || hasHeld) {
      const config = await this.getHouseholdConfig();
      const tz = config.timezone || this.env.DEFAULT_TIMEZONE || "Europe/London";
      const lines: string[] = [];
      if (calOps.length > 0 || todoOps.length > 0) {
        lines.push("From your chat: shall I add these?");
        for (const op of calOps) if (op.op === "upsert") lines.push(`• ${op.title} — ${op.start_at}`);
        for (const op of todoOps) if (op.op === "upsert") lines.push(`• To-do: ${op.title}`);
      }
      if (hasHeld) {
        const labels = new Map(reused.nodes.map((n) => [n.id, n.label] as const));
        const money = describeHeldMoney(remembered.held, (id) => labels.get(id) ?? id);
        lines.push(...(lines.length > 0 ? ["", ...money.split("\n")] : money.split("\n")));
      }
      staged = await this.stageAction(proposedBy, {
        summary: humaniseDates(lines.join("\n"), nowIso, tz),
        stakes: "high",
        reason: "Spotted while wrapping up a conversation",
        nodes: remembered.held.nodes,
        edges: remembered.held.edges,
        ...(calOps.length > 0 ? { calendarProposals: calOps } : {}),
        ...(todoOps.length > 0 ? { todoProposals: todoOps } : {}),
        sourceMessageId: opts.sourceId,
        ...(opts.senderId ? { senderId: opts.senderId } : {}),
        ...(opts.senderName ? { senderName: opts.senderName } : {}),
      });
    }

    const linksAdded = await this.linkKnownEntitiesEverywhere(nowIso);
    return { factsSaved: remembered.quiet.nodes.length, ...(staged ? { staged } : {}), linksAdded };
  }

  /** Calendar entries any card has asked about (pending, ignored or confirmed), for the same-appointment check. */
  private askedCalendarAppointmentsSync(): AppointmentLike[] {
    const out: AppointmentLike[] = [];
    const rows = this.ctx.storage.sql
      .exec<StagedActionRow>(
        "SELECT id, proposed_by, payload, status, created_at FROM staged_actions WHERE status IN ('pending', 'ignored', 'confirmed') ORDER BY created_at DESC LIMIT 300"
      )
      .toArray();
    for (const row of rows) {
      for (const op of parseStagedActionRow(row).payload.calendarProposals ?? []) {
        if (op.op !== "upsert") continue;
        out.push({ title: op.title, start_at: op.start_at, location: op.location ?? null, rrule: op.rrule ?? null, people: firstNamesOf(op.links) });
      }
    }
    return out;
  }

  /** Calendar ("title|date") and TODO ("title") keys already proposed or ignored, so they're never asked twice. */
  private proposedItemKeysSync(): { calendar: Set<string>; todo: Set<string> } {
    const calendar = new Set<string>();
    const todo = new Set<string>();
    const rows = this.ctx.storage.sql
      .exec<StagedActionRow>(
        "SELECT id, proposed_by, payload, status, created_at FROM staged_actions WHERE status IN ('pending', 'ignored') ORDER BY created_at DESC LIMIT 300"
      )
      .toArray();
    for (const row of rows) {
      const payload = parseStagedActionRow(row).payload;
      for (const op of payload.calendarProposals ?? []) {
        if (op.op === "upsert") calendar.add(`${normalizeTodoTitle(op.title)}|${op.start_at.slice(0, 10)}`);
      }
      for (const op of payload.todoProposals ?? []) {
        if (op.op === "upsert") todo.add(normalizeTodoTitle(op.title));
      }
    }
    return { calendar, todo };
  }

  /**
   * Links every live calendar entry and open TODO to the known people, pets,
   * places and organisations it names (additive, tagged auto). Cheap and
   * deterministic, so it runs after every wrap-up and tidy-up: a person or
   * place learned today joins up with everything already on the calendar.
   */
  async linkKnownEntitiesEverywhere(nowIso = new Date().toISOString()): Promise<number> {
    const known = await this.listLinkableEntities();
    if (known.length === 0) return 0;
    const fromDay = new Date((Date.parse(nowIso) || Date.now()) - 86_400_000).toISOString().slice(0, 10);
    let added = 0;

    const events = (await this.listCalendarEvents({ includeCancelled: false })).filter(
      (e) => !!e.rrule || (e.end_at ?? e.start_at).slice(0, 10) >= fromDay
    );
    const linkedEvents = linkKnownEntities(
      events.map((e) => ({
        op: "upsert",
        id: e.id,
        title: e.title,
        notes: e.notes,
        location: e.location,
        links: e.links.map((l) => ({ node_id: l.node_id, relation: l.relation })),
      })),
      known,
      "calendar"
    );
    for (const [i, op] of linkedEvents.ops.entries()) {
      const before = events[i]!.links.length;
      for (const link of (op.links ?? []).slice(before)) {
        this.ctx.storage.sql.exec(
          "INSERT OR IGNORE INTO calendar_links (event_id, node_id, relation, props) VALUES (?, ?, ?, ?)",
          events[i]!.id,
          link.node_id,
          link.relation,
          JSON.stringify({ auto: true })
        );
        added++;
      }
    }

    const todos = await this.listTodos({ status: "open", limit: 500 });
    const linkedTodos = linkKnownEntities(
      todos.map((t) => ({
        op: "upsert",
        title: t.title,
        notes: t.notes,
        assignee_person_id: t.assignee_person_id,
        links: t.links.map((l) => ({ node_id: l.node_id, relation: l.relation })),
      })),
      known,
      "todo"
    );
    for (const [i, op] of linkedTodos.ops.entries()) {
      const before = todos[i]!.links.length;
      for (const link of (op.links ?? []).slice(before)) {
        this.ctx.storage.sql.exec(
          "INSERT OR IGNORE INTO todo_links (todo_id, node_id, relation, props) VALUES (?, ?, ?, ?)",
          todos[i]!.id,
          link.node_id,
          link.relation,
          JSON.stringify({ auto: true })
        );
        added++;
      }
    }
    return added;
  }

  /** Sends a Confirm card back to the chat a conversation happened in (Telegram only). */
  private async deliverCardToChat(staged: StagedAction, episode: { channel: string; thread_key: string }): Promise<void> {
    const outbound = episode.channel === "telegram" ? telegramAdapter : undefined;
    if (!outbound) return;
    const recipientId = episode.thread_key.split(":thread:")[0]!;
    try {
      await outbound.sendInteractiveButtons(
        recipientId,
        staged.payload.summary,
        [
          { id: `confirm:${staged.id}`, title: "Confirm" },
          { id: `ignore:${staged.id}`, title: "Ignore" },
        ],
        this.env
      );
    } catch (error) {
      console.error(
        JSON.stringify({
          message: "failed to deliver wrap-up card",
          channel: episode.channel,
          error: error instanceof Error ? error.message : String(error),
        })
      );
    }
  }

  /**
   * Multiplexed Durable Object alarm handler:
   * 1. Closes & consolidates idle open conversation episodes when due.
   * 2. Delivers the 07:30 AM daily briefing when due.
   * 3. Fills the tidy queue nightly (02:00 local) when due.
   * A leftover slot from the retired weekly hygiene run is just cleared.
   * Always reschedules the earliest remaining deadline.
   */
  async alarm(): Promise<void> {
    const nowMs = Date.now();
    const briefingMs =
      (await this.ctx.storage.get<number>(NEXT_BRIEFING_MS_KEY)) ?? null;
    const episodeCloseMs =
      (await this.ctx.storage.get<number>(NEXT_EPISODE_CLOSE_MS_KEY)) ?? null;
    const tidyMs =
      (await this.ctx.storage.get<number>(NEXT_TIDY_QUEUE_MS_KEY)) ?? null;
    const staleHygieneMs =
      (await this.ctx.storage.get<number>(NEXT_HYGIENE_MS_KEY)) ?? null;
    const reminderMs = this.getNextReminderFireMsSync();
    const backupSweepMs =
      (await this.ctx.storage.get<number>(NEXT_BACKUP_SWEEP_MS_KEY)) ?? null;

    let runBackupSweep = backupSweepMs !== null && nowMs >= backupSweepMs;
    let runEpisodeClose =
      episodeCloseMs !== null && nowMs >= episodeCloseMs;
    let runBriefing = briefingMs !== null && nowMs >= briefingMs;
    let runTidy = tidyMs !== null && nowMs >= tidyMs;
    let clearHygiene = staleHygieneMs !== null && nowMs >= staleHygieneMs;
    let runReminders = reminderMs !== null && nowMs >= reminderMs;

    // A stalled job is handled even when the stored sweep time was lost. This runs before the `try`
    // whose `finally` reschedules, so a throw is caught here and cannot skip that rescheduling.
    try {
      if (!runBackupSweep && backupJobs.listStalledJobs(this.ctx.storage.sql, nowMs).length > 0) {
        runBackupSweep = true;
      }
    } catch (err) {
      backupSweep.logSweepError("stalled check", err);
    }

    // Support manual `runDurableObjectAlarm()` invocations in tests where the
    // scheduled timestamp may still be in the future: execute the earliest due task.
    if (!runEpisodeClose && !runBriefing && !runTidy && !clearHygiene && !runReminders && !runBackupSweep) {
      const scheduled: Array<{
        kind: "episode" | "briefing" | "tidy" | "hygiene" | "reminders" | "backup";
        ms: number;
      }> = [];
      if (episodeCloseMs !== null) {
        scheduled.push({ kind: "episode", ms: episodeCloseMs });
      }
      if (briefingMs !== null) {
        scheduled.push({ kind: "briefing", ms: briefingMs });
      }
      if (tidyMs !== null) {
        scheduled.push({ kind: "tidy", ms: tidyMs });
      }
      if (staleHygieneMs !== null) {
        scheduled.push({ kind: "hygiene", ms: staleHygieneMs });
      }
      if (reminderMs !== null) {
        scheduled.push({ kind: "reminders", ms: reminderMs });
      }
      if (backupSweepMs !== null) {
        scheduled.push({ kind: "backup", ms: backupSweepMs });
      }
      scheduled.sort((a, b) => a.ms - b.ms);
      const earliest = scheduled[0]?.kind ?? "briefing";
      if (earliest === "episode") runEpisodeClose = true;
      else if (earliest === "tidy") runTidy = true;
      else if (earliest === "hygiene") clearHygiene = true;
      else if (earliest === "reminders") runReminders = true;
      else if (earliest === "backup") runBackupSweep = true;
      else runBriefing = true;
    }

    try {
      const paused = (await this.getGuardSettings()).paused;

      if (clearHygiene) {
        // The weekly Confirm-card run is retired: drop its slot, nothing else.
        await this.ctx.storage.delete(NEXT_HYGIENE_MS_KEY);
      }

      if (runBackupSweep) {
        await this.runBackupSweep(nowMs);
      }

      // A restore that is writing the household holds back briefings and reminders: they would read
      // (and send from) a half-written household. Their schedules stay as they are for next time.
      const restoring = this.isRestoreWriting();

      if (runReminders && !restoring) {
        await this.fireDueReminders(Math.max(nowMs, reminderMs ?? nowMs));
      }

      if (runEpisodeClose) {
        await this.ctx.storage.delete(NEXT_EPISODE_CLOSE_MS_KEY);
        if (!paused) {
          await this.consolidateIdleEpisodesInAlarm(
            new Date(Math.max(nowMs, episodeCloseMs ?? nowMs)).toISOString()
          );
        }
      }

      if (runBriefing) {
        const config = await this.getHouseholdConfig();
        if (restoring) {
          console.log(JSON.stringify({ message: "kinbrain daily briefing skipped (a restore is in progress)" }));
        } else if (config.briefingPrefs?.enabled === false) {
          console.log(
            JSON.stringify({
              message: "kinbrain daily briefing skipped (disabled by household settings)",
            })
          );
        } else {
          const targets = selectBriefingRecipients(config);
          console.log(
            JSON.stringify({
              message: "kinbrain daily briefing triggered",
              recipientCount: targets.length,
              totalConfiguredRecipients: config.recipients.length,
              timezone: config.timezone,
            })
          );

          for (const recipient of targets) {
            if (recipient.channel === "app" || recipient.channel === "telegram") {
              try {
                const personalBriefing = await this.buildDailyBriefing(
                  new Date().toISOString(),
                  { name: recipient.name, personId: recipient.personId },
                  { headsUp: "ai" }
                );
                await this.deliverDailyBriefing(recipient, personalBriefing);
              } catch (error) {
                console.error(
                  JSON.stringify({
                    message: "failed to deliver briefing to recipient",
                    channel: recipient.channel,
                    error: error instanceof Error ? error.message : String(error),
                  })
                );
              }
            }
          }
        }
      }

      if (runTidy && !paused) {
        try {
          await this.runNightlyTidyQueue(nowMs);
        } catch (error) {
          console.error(
            JSON.stringify({
              message: "nightly tidy queue failed",
              error: error instanceof Error ? error.message : String(error),
            })
          );
        }
      }
    } finally {
      if (runBriefing || briefingMs === null) {
        await this.scheduleNextBriefing(Date.now() + 60_000);
      }
      if (runTidy || tidyMs === null) {
        await this.scheduleNextTidyQueue(Date.now() + 60_000);
      }
      await this.syncNextAlarm();
    }
  }

  private async consolidateIdleEpisodesInAlarm(nowIso: string): Promise<void> {
    const idleEpisodes = await this.getOpenIdleEpisodes(
      nowIso,
      DEFAULT_EPISODE_IDLE_GAP_MS
    );
    if (idleEpisodes.length === 0) return;

    const storedAiConfig = await this.getStoredAiConfig();
    const hasApiKey = Boolean(
      storedAiConfig?.encryptedApiKey ||
        storedAiConfig?.provider === "ollama" ||
        (await resolveSecret(this.env.GOOGLE_GENERATIVE_AI_API_KEY))
    );
    const context = await this.getPreInterceptContext(nowIso);
    const existingSummaries = await this.getMemorySummaries(5);
    const existingProfile = await this.getProfile("household");

    for (const ep of idleEpisodes) {
      const messages = await this.getEpisodeMessages(ep.id, 60);
      if (messages.length === 0) {
        await this.closeEpisode(ep.id, {
          title: "Empty Session",
          summary: "",
          topics: [],
        });
        continue;
      }

      if (!hasApiKey) {
        await this.closeEpisode(ep.id, {
          title: "Conversation Episode",
          summary: messages
            .slice(0, 4)
            .map((m) => `${m.sender_name}: ${m.text}`)
            .join(" | ")
            .slice(0, 400),
          topics: [],
        });
        continue;
      }

      try {
        const consolidated = await defaultConversationSummarizer.consolidate(
          {
            existingSummaries,
            messages,
            context,
            existingHouseholdProfile: existingProfile?.content,
            storedAiConfig,
          },
          this.env
        );
        await this.closeEpisode(ep.id, {
          title: consolidated.title,
          summary: consolidated.summary,
          topics: consolidated.topics,
        });
        const wrapped = await this.applyConsolidation(consolidated, {
          sourceId: ep.id,
          nowIso,
          proposedBy: "episode-consolidator",
        });
        if (wrapped.staged) await this.deliverCardToChat(wrapped.staged, ep);
      } catch (error) {
        console.error(
          JSON.stringify({
            message: "alarm episode consolidation failed; closing with fallback",
            episodeId: ep.id,
            error: error instanceof Error ? error.message : String(error),
          })
        );
        await this.closeEpisode(ep.id, {
          title: "Conversation Episode",
          summary: messages
            .slice(0, 4)
            .map((m) => `${m.sender_name}: ${m.text}`)
            .join(" | ")
            .slice(0, 400),
          topics: [],
        });
      }
    }
  }
}

function parseNodeRow(row: NodeRow): GraphNode {
  return {
    id: row.id,
    type: row.type as NodeType,
    label: row.label,
    props: safeJsonParse<NodeProps>(row.props, {}),
    source_msg_id: row.source_msg_id,
    updated_at: row.updated_at,
  };
}

function parseEdgeRow(row: EdgeRow): GraphEdge {
  return {
    source_id: row.source_id,
    target_id: row.target_id,
    relation: row.relation as EdgeRelation,
    props: safeJsonParse<NodeProps>(row.props, {}),
  };
}

/**
 * Selects which recipients receive the daily briefing, deduplicating per person
 * and honouring `config.primaryChannels[personId]` ("app" | "telegram" | "none").
 * Defaults to `"app"` when a person has an in-app chat registered and no explicit
 * preference is set. Group chats (Telegram negative chat IDs) and unlinked
 * recipients (no `personId`) pass through unchanged.
 */
export function selectBriefingRecipients(
  config: Pick<HouseholdConfig, "recipients" | "primaryChannels">
): HouseholdConfig["recipients"] {
  const out: HouseholdConfig["recipients"] = [];
  const byPerson = new Map<string, HouseholdConfig["recipients"]>();

  for (const r of config.recipients) {
    const isGroup = r.channel === "telegram" && r.recipientId.startsWith("-");
    const rawPersonId = r.personId?.trim();
    if (isGroup || !rawPersonId) {
      out.push(r);
      continue;
    }
    const normPersonId = normalizeCanonicalNodeId(rawPersonId, "Person");
    const list = byPerson.get(normPersonId) ?? [];
    list.push(r);
    byPerson.set(normPersonId, list);
  }

  for (const [personId, recs] of byPerson) {
    const pref = config.primaryChannels?.[personId];
    if (pref === "none") continue;
    if (pref) {
      const matched = recs.find((r) => r.channel === pref);
      if (matched) {
        out.push(matched);
        continue;
      }
    }
    const appRec = recs.find((r) => r.channel === "app");
    if (appRec) {
      out.push(appRec);
      continue;
    }
    if (recs[0]) out.push(recs[0]);
  }

  return out;
}

/**
 * Selects delivery target(s) for a proactive reminder across in-app Chat and Telegram.
 * - `recipientPersonId === null`: household-wide recipients via `selectBriefingRecipients`
 *   (deduplicated per person, defaulting to `"app"`, respecting `"none"`).
 * - `recipientPersonId` set: that person's preferred recipient (`primaryChannels[personId]`,
 *   defaulting to `"app"` when registered, respecting `"none"`).
 */
export function selectReminderRecipients(
  config: Pick<HouseholdConfig, "recipients" | "primaryChannels">,
  recipientPersonId: string | null
): HouseholdConfig["recipients"] {
  const deliverable = {
    recipients: config.recipients.filter(
      (r) => r.channel === "app" || r.channel === "telegram"
    ),
    primaryChannels: config.primaryChannels,
  };
  if (!recipientPersonId) {
    return selectBriefingRecipients(deliverable);
  }
  const targetNorm = normalizeCanonicalNodeId(recipientPersonId, "Person");
  const pref = config.primaryChannels?.[targetNorm];
  if (pref === "none") return [];

  const matches = deliverable.recipients.filter((r) => {
    const isGroup = r.channel === "telegram" && r.recipientId.startsWith("-");
    if (isGroup || !r.personId?.trim()) return false;
    return normalizeCanonicalNodeId(r.personId.trim(), "Person") === targetNorm;
  });
  if (matches.length === 0) return [];
  if (pref) {
    const preferred = matches.find((r) => r.channel === pref);
    if (preferred) return [preferred];
  }
  const appRec = matches.find((r) => r.channel === "app");
  if (appRec) return [appRec];
  return [matches[0]!];
}

function parseReminderRow(row: ReminderRow): ReminderItem {
  return {
    id: row.id,
    title: row.title,
    notes: row.notes,
    status: row.status as ReminderStatus,
    recipient_person_id: row.recipient_person_id,
    created_by_person_id: row.created_by_person_id,
    created_by: row.created_by,
    fire_at: row.fire_at,
    fire_at_ms: Number(row.fire_at_ms),
    local_time: row.local_time,
    timezone: row.timezone,
    rrule: row.rrule,
    recurrence_start_date: row.recurrence_start_date,
    snoozed_until: row.snoozed_until,
    snooze_count: Number(row.snooze_count ?? 0),
    last_fired_at: row.last_fired_at,
    source_msg_id: row.source_msg_id,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function parseStagedActionRow(row: StagedActionRow): StagedAction {
  return {
    id: row.id,
    proposed_by: row.proposed_by,
    payload: safeJsonParse<StagedActionPayload>(row.payload, {
      summary: "",
      stakes: "high",
      reason: "",
      nodes: [],
      edges: [],
    }),
    status: row.status as StagedActionStatus,
    created_at: row.created_at,
  };
}

function parseConversationMessageRow(
  row: ConversationMessageRow
): ConversationMessage {
  return {
    id: row.id,
    channel: row.channel,
    sender_id: row.sender_id,
    sender_name: row.sender_name,
    role: row.role === "assistant" ? "assistant" : "user",
    text: row.text,
    created_at: row.created_at,
    summarized: row.summarized === 1,
    episode_id: row.episode_id ?? null,
    reply_to_msg_id: row.reply_to_msg_id ?? null,
  };
}

function parseEpisodeRow(row: EpisodeRow): Episode {
  return {
    id: row.id,
    channel: row.channel,
    thread_key: row.thread_key,
    status: row.status === "closed" ? "closed" : "open",
    title: row.title,
    summary: row.summary,
    topics: safeJsonParse<string[]>(row.topics, []),
    message_count: row.message_count,
    started_at: row.started_at,
    last_activity_at: row.last_activity_at,
    closed_at: row.closed_at,
  };
}

/**
 * Converts a natural-language search string into a safe SQLite FTS5 prefix
 * query joined with `OR` (`"token1"* OR "token2"*`) so `bm25()` ranks multi-term
 * matches highest while still returning partial matches (e.g. `"Martin visit day"`
 * still finds `person:martin-webb`).
 */
function buildFts5Query(raw: string): string {
  const stopWords = new Set([
    "the",
    "and",
    "for",
    "with",
    "from",
    "that",
    "this",
    "what",
    "when",
    "where",
    "who",
    "how",
    "are",
    "was",
    "were",
    "our",
    "your",
    "about",
    "into",
  ]);
  const allTokens = raw
    .replace(/[^a-zA-Z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((t) => t.length >= 2);
  const meaningful = allTokens.filter((t) => !stopWords.has(t.toLowerCase()));
  const tokens = (meaningful.length > 0 ? meaningful : allTokens).slice(0, 8);
  if (tokens.length === 0) return "";
  return tokens.map((t) => `"${t}"*`).join(" OR ");
}

function parseMemorySummaryRow(row: MemorySummaryRow): MemorySummary {
  return {
    id: row.id,
    summary: row.summary,
    message_count: row.message_count,
    from_ts: row.from_ts,
    to_ts: row.to_ts,
    created_at: row.created_at,
  };
}

function parseProfileRow(row: ProfileRow): LivingProfile {
  return {
    key: row.key,
    content: row.content,
    version: row.version,
    updated_at: row.updated_at,
    updated_by: row.updated_by,
  };
}

function parsePlaybookRow(row: PlaybookRow): HouseholdPlaybook {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    triggers: safeJsonParse<string[]>(row.triggers, []),
    content: row.content,
    version: row.version,
    use_count: row.use_count,
    updated_at: row.updated_at,
    updated_by: row.updated_by,
  };
}

function parseAuditLogRow(row: AuditLogRow): AuditLogEntry {
  return {
    id: row.id,
    actor: row.actor,
    action: row.action,
    target: row.target,
    details: row.details,
    created_at: row.created_at,
  };
}

function parseCalendarEventRow(row: CalendarEventRow): CalendarEvent {
  return {
    id: row.id,
    uid: row.uid,
    kind: row.kind as CalendarKind,
    title: row.title,
    start_at: row.start_at,
    end_at: row.end_at,
    all_day: row.all_day === 1,
    timezone: row.timezone,
    rrule: row.rrule,
    exdates: safeJsonParse<string[]>(row.exdates, []),
    recurrence_parent_id: row.recurrence_parent_id,
    recurrence_instance_date: row.recurrence_instance_date,
    status: row.status as CalendarStatus,
    location: row.location,
    notes: row.notes,
    reminder_minutes: row.reminder_minutes,
    sequence: row.sequence,
    supersedes_id: row.supersedes_id,
    source_msg_id: row.source_msg_id,
    created_by: row.created_by,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function parseCalendarFeedTokenRow(
  row: CalendarFeedTokenRow
): CalendarFeedTokenRecord {
  return {
    token: row.token,
    familyId: row.family_id,
    label: row.label,
    ...(row.person_id ? { personId: row.person_id } : {}),
    ...(row.kinds ? { kinds: safeJsonParse<CalendarKind[]>(row.kinds, []) } : {}),
    createdBy: row.created_by,
    createdAt: row.created_at,
    revoked: row.revoked === 1,
    ...(row.revoked_at ? { revokedAt: row.revoked_at } : {}),
  };
}

function parseTodoRow(row: TodoRow): TodoItem {
  return {
    id: row.id,
    title: row.title,
    notes: row.notes,
    status: row.status as TodoStatus,
    assignee_person_id: row.assignee_person_id,
    created_by_person_id: row.created_by_person_id,
    created_by: row.created_by,
    priority: row.priority as TodoPriority,
    due_date: row.due_date,
    rrule: row.rrule,
    recurrence_start_date: row.recurrence_start_date,
    timezone: row.timezone,
    calendar_event_id: row.calendar_event_id,
    last_completed_at: row.last_completed_at,
    last_completed_by: row.last_completed_by,
    source_msg_id: row.source_msg_id,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

const SHOPPING_CATEGORY_SET = new Set<string>(SHOPPING_CATEGORIES);
const SHOPPING_CATEGORY_INDEX = new Map<ShoppingCategory, number>(
  SHOPPING_CATEGORIES.map((category, index) => [category, index])
);

function toValidShoppingCategory(
  raw: string | null | undefined
): ShoppingCategory | null {
  if (!raw) return null;
  const trimmed = raw.trim().toLowerCase();
  return SHOPPING_CATEGORY_SET.has(trimmed)
    ? (trimmed as ShoppingCategory)
    : null;
}

function parseShoppingItemRow(row: ShoppingItemRow): ShoppingItem {
  return {
    id: row.id,
    name: row.name,
    normalized_name: row.normalized_name,
    quantity: row.quantity,
    category: toValidShoppingCategory(row.category) ?? "other",
    notes: row.notes,
    status: row.status === "bought" ? "bought" : "open",
    added_by: row.added_by,
    bought_at: row.bought_at,
    bought_by: row.bought_by,
    source_msg_id: row.source_msg_id,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function parseShoppingHistoryRow(
  row: ShoppingHistoryRow
): ShoppingHistoryItem {
  return {
    normalized_name: row.normalized_name,
    display_name: row.display_name,
    category: toValidShoppingCategory(row.category) ?? "other",
    default_quantity: row.default_quantity,
    buy_count: row.buy_count,
    last_bought_at: row.last_bought_at,
  };
}

function sortOpenShoppingItems(items: ShoppingItem[]): ShoppingItem[] {
  return [...items].sort((a, b) => {
    const idxA = SHOPPING_CATEGORY_INDEX.get(a.category) ?? SHOPPING_CATEGORIES.length;
    const idxB = SHOPPING_CATEGORY_INDEX.get(b.category) ?? SHOPPING_CATEGORIES.length;
    if (idxA !== idxB) return idxA - idxB;
    return a.name.localeCompare(b.name, "en", { sensitivity: "base" });
  });
}

function containsShoppingPhraseOnWordBoundary(
  haystack: string,
  phrase: string
): boolean {
  return (
    haystack === phrase ||
    haystack.startsWith(`${phrase} `) ||
    haystack.endsWith(` ${phrase}`) ||
    haystack.includes(` ${phrase} `)
  );
}

function shoppingSingularPluralVariants(norm: string): string[] {
  const variants: string[] = [];
  if (norm.endsWith("ies") && norm.length > 4) {
    variants.push(`${norm.slice(0, -3)}y`);
  } else if (norm.endsWith("es") && norm.length > 3) {
    variants.push(norm.slice(0, -2));
    variants.push(norm.slice(0, -1));
  } else if (norm.endsWith("s") && norm.length > 2) {
    variants.push(norm.slice(0, -1));
  } else {
    variants.push(`${norm}s`);
    variants.push(`${norm}es`);
    if (norm.endsWith("y") && norm.length > 2) {
      variants.push(`${norm.slice(0, -1)}ies`);
    }
  }
  return variants;
}

function getLocalYmd(nowIso: string, timezone: string): string {
  const ms = Date.parse(nowIso);
  if (!Number.isFinite(ms)) {
    return nowIso.slice(0, 10);
  }
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone || "Europe/London",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date(ms));
    const map: Record<string, string> = {};
    for (const p of parts) {
      if (p.type !== "literal") map[p.type] = p.value;
    }
    if (map.year && map.month && map.day) {
      return `${map.year}-${map.month}-${map.day}`;
    }
  } catch {
    // Fall back to UTC prefix when timezone string is invalid
  }
  return new Date(ms).toISOString().slice(0, 10);
}

function normalizeTodoTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/['’`]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function todoExtractNumbers(str: string): string[] {
  return str.match(/\d+/g) ?? [];
}

function todoDiceSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;

  const bigramsA = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i++) {
    const bg = a.slice(i, i + 2);
    bigramsA.set(bg, (bigramsA.get(bg) ?? 0) + 1);
  }

  let matches = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const bg = b.slice(i, i + 2);
    const count = bigramsA.get(bg) ?? 0;
    if (count > 0) {
      matches++;
      bigramsA.set(bg, count - 1);
    }
  }

  return (2 * matches) / (a.length - 1 + (b.length - 1));
}

/**
 * When `start_at` is shifted without specifying a new `end_at`, preserves the
 * event's original duration (ms for timed events, day span for all-day events).
 */
export function shiftEndAtPreservingDuration(
  oldStart: string,
  oldEnd: string | null,
  newStart: string,
  nextAllDay: boolean
): string | null {
  if (!oldEnd) return null;
  if (newStart === oldStart) return oldEnd;

  if (nextAllDay) {
    const oldS = Date.parse(`${oldStart.slice(0, 10)}T00:00:00Z`);
    const oldE = Date.parse(`${oldEnd.slice(0, 10)}T00:00:00Z`);
    const newS = Date.parse(`${newStart.slice(0, 10)}T00:00:00Z`);
    if (
      Number.isFinite(oldS) &&
      Number.isFinite(oldE) &&
      Number.isFinite(newS) &&
      oldE >= oldS
    ) {
      const spanMs = oldE - oldS;
      return new Date(newS + spanMs).toISOString().slice(0, 10);
    }
    return null;
  }

  const oldSMs = Date.parse(oldStart);
  const oldEMs = Date.parse(oldEnd);
  const newSMs = Date.parse(newStart);
  if (
    Number.isFinite(oldSMs) &&
    Number.isFinite(oldEMs) &&
    Number.isFinite(newSMs) &&
    oldEMs > oldSMs
  ) {
    return new Date(newSMs + (oldEMs - oldSMs)).toISOString();
  }
  return null;
}

function safeJsonParse<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function getStringProp(
  props: NodeProps,
  key: string
): string | undefined {
  const value = props[key];
  return typeof value === "string" && value.trim().length > 0
    ? value
    : undefined;
}

function upsertRecipient(
  existing: HouseholdConfig["recipients"],
  incoming: HouseholdConfig["recipients"][number]
): HouseholdConfig["recipients"] {
  const index = existing.findIndex(
    (r) =>
      r.channel === incoming.channel && r.recipientId === incoming.recipientId
  );
  if (index === -1) {
    return [...existing, incoming];
  }
  const updated = [...existing];
  updated[index] = { ...existing[index], ...incoming };
  return updated;
}
