// Backup format constants and value codec. Shared with the Node converter:
// no Workers types and no Node `Buffer` in this file.

import { base64ToBytes, bytesToBase64 } from "./base64";

export const BACKUP_FORMAT = "kinbrain-backup";
export const BACKUP_FORMAT_VERSION = 1;

/** Tables carried in a backup, in the order the spec lists them. */
export const INCLUDED_TABLES: readonly string[] = [
  "nodes",
  "edges",
  "staged_actions",
  "episodes",
  "conversation_messages",
  "message_undo",
  "reminder_message_status",
  "memory_summaries",
  "profiles",
  "playbooks",
  "mutation_log",
  "audit_log",
  "mistake_reports",
  "sent_briefings",
  "ai_usage_daily",
  "staff_access_log",
  "calendar_events",
  "calendar_links",
  "todos",
  "todo_links",
  "todo_completions",
  "email_allowlist",
  "email_ingest_log",
  "graph_questions",
  "tidy_queue",
  "person_merges",
  "shopping_items",
  "shopping_history",
  "reminders",
];

/** Tables deliberately left out (secrets, device-bound, transient, eval-only, job bookkeeping). */
export const EXCLUDED_TABLES: readonly string[] = [
  "mcp_tokens",
  "calendar_feed_tokens",
  "push_subscriptions",
  "rate_limit_hits",
  "active_turns",
  "eval_turns",
  "eval_outbox",
  "backup_jobs",
  "backup_job_entries",
  "backup_job_objects",
];

/**
 * Durable Object storage keys that go into settings.json. A trailing `*`
 * means "any key with this prefix". `household_ai_config` is only ever
 * written through `redactSetting`.
 */
export const SETTINGS_ALLOW_LIST: readonly string[] = [
  "household_config", // includes the briefing hour, timezone and preferences
  "guard_settings",
  "custom_icon",
  "household_ai_config",
  "chatClearedAt:*",
];

/** Storage keys that are never exported. Anything on neither list is also left out. */
export const SETTINGS_DENY_LIST: readonly (string | RegExp)[] = [
  "r2_keyring",
  "support_grant",
  "guard_warned_day",
  "briefing:rejections", // rolling log of rejected briefing items: unclear value, left out
  "last_hygiene_report",
  /^eval_/,
  /^alarm_next_/,
  /^next_/,
  /^last_/,
  /^migrated_/,
  /^push_test_at:/, // device-bound cooldown
  /^open-questions:/, // 30-minute conversational state
];

export function isAllowedSetting(key: string): boolean {
  return SETTINGS_ALLOW_LIST.some((a) => (a.endsWith("*") ? key.startsWith(a.slice(0, -1)) : a === key));
}

export function isDeniedSetting(key: string): boolean {
  return SETTINGS_DENY_LIST.some((d) => (typeof d === "string" ? d === key : d.test(key)));
}

/** The AI config keeps its provider and models; every key, header and URL is dropped. */
export function redactSetting(key: string, value: unknown): unknown {
  if (key !== "household_ai_config") return value;
  if (value === null || typeof value !== "object") return {};
  const v = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const f of ["provider", "model", "visionModel", "backgroundModel"]) {
    if (v[f] !== undefined) out[f] = v[f];
  }
  return out;
}

export type SqlValue = string | number | null | ArrayBuffer;
export type JsonCell = string | number | null | { $base64: string };

export function encodeCell(v: SqlValue): JsonCell {
  if (v instanceof ArrayBuffer) {
    return { $base64: bytesToBase64(new Uint8Array(v)) };
  }
  return v;
}

export function decodeCell(j: unknown): SqlValue {
  if (j === null || typeof j === "string" || typeof j === "number") return j;
  if (
    typeof j === "object" &&
    !Array.isArray(j) &&
    Object.keys(j).length === 1 &&
    typeof (j as { $base64?: unknown }).$base64 === "string"
  ) {
    return base64ToBytes((j as { $base64: string }).$base64).buffer as ArrayBuffer;
  }
  throw new TypeError("not a backup cell value");
}

export interface BackupManifest {
  format: typeof BACKUP_FORMAT;
  format_version: number;
  app_version: string;
  created_at: string;
  created_by: string;
  source_household_id: string;
  snapshot_at: string;
  tables: { name: string; columns: string[]; row_count: number; sha256: string }[];
  documents: { count: number; total_bytes: number };
  complete: true;
}

export interface DocumentIndexEntry {
  doc_id: string;
  path: string | null;
  original_r2_key: string;
  mime_type: string | null;
  size_bytes: number;
  sha256: string | null;
  status: "ok" | "shredded";
}

export interface MemberRecord {
  email: string;
  role: "admin" | "member";
  personId?: string;
  label?: string;
  status: string;
}

export const ZIP_NAME_PATTERN =
  /^(manifest\.json|settings\.json|members\.json|tables\/[a-z_]+\.jsonl|documents\/index\.jsonl|documents\/[A-Za-z0-9_-]+\/[^/\\]+)$/;
