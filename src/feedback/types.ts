/** Mistake reports (👎): household-private records of something Kinbrain got wrong. */

export const MISTAKE_SOURCES = ["chat", "briefing", "app_chat", "app_event", "app_todo"] as const;
export type MistakeSource = (typeof MISTAKE_SOURCES)[number];

export const MISTAKE_REASONS = ["wrong_date", "wrong_person", "duplicate", "shouldnt_exist", "other"] as const;
export type MistakeReason = (typeof MISTAKE_REASONS)[number];

export type MistakeStatus = "open" | "reviewed";

export type MistakeTargetKind = "message" | "briefing" | "event" | "todo" | "episode";

export interface SnapshotMessage {
  id: string;
  role: "user" | "assistant";
  senderName: string;
  text: string;
  createdAt: string;
}

export interface SnapshotEvent {
  id: string;
  title: string;
  start_at: string;
  end_at: string | null;
  all_day: boolean;
  timezone: string;
  rrule: string | null;
  status: string;
  source_msg_id: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  /** Labels of people linked to the event (attending, assigned, about). */
  forPeople: string[];
  role: "target" | "touched" | "near_duplicate" | "briefing_window";
}

export interface SnapshotTodo {
  id: string;
  title: string;
  status: string;
  due_date: string | null;
  rrule: string | null;
  source_msg_id: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  assignee: string | null;
  role: "target" | "touched";
}

export interface MistakeSnapshot {
  takenAt: string;
  timezone: string;
  today: string;
  messages: SnapshotMessage[];
  briefing: { sentAt: string; text: string } | null;
  events: SnapshotEvent[];
  todos: SnapshotTodo[];
}

export interface MistakeReport {
  id: string;
  createdAt: string;
  reporterId: string;
  reporterName: string;
  source: MistakeSource;
  reason: MistakeReason | null;
  comment: string | null;
  targetKind: MistakeTargetKind | null;
  targetId: string | null;
  channelMsgId: string | null;
  status: MistakeStatus;
  snapshot: MistakeSnapshot;
}

export interface CreateMistakeInput {
  reporterId: string;
  reporterName: string;
  source: MistakeSource;
  reason?: MistakeReason | null;
  comment?: string | null;
  targetKind?: MistakeTargetKind | null;
  targetId?: string | null;
  channelMsgId?: string | null;
  /** Channel + channel sender id, used to find the reporter's conversation and last briefing. */
  channel?: string;
  senderId?: string;
}

export type CreateMistakeResult =
  | { ok: true; report: MistakeReport }
  | { ok: false; error: "rate_limited" };

export const MISTAKE_COMMENT_MAX = 2000;
export const MISTAKE_SNAPSHOT_MAX_BYTES = 65536;
export const MISTAKE_RATE_LIMIT_PER_HOUR = 20;
