import type { KinbrainAgentResult } from "../ai/agent";
import type { ShoppingCategory } from "../shopping/types";

export interface EvalOutboxEntry {
  seq: number;
  turnId: string | null;
  kind: "text" | "buttons" | "interim" | "edit" | "delete";
  recipientId: string;
  body: string;
  buttons?: Array<{ id: string; title: string }>;
  createdAt: string;
}

export interface EvalTurnRecord {
  turnId: string;
  status: "pending" | "done";
  error?: string;
  startedAt: string;
  finishedAt?: string;
  agent?: KinbrainAgentResult["trace"] & {
    stagedSummaries: string[];
    committedSummaries: string[];
  };
  replies: EvalOutboxEntry[];
}

export interface EvalSeedShoppingItem {
  name: string;
  quantity?: string;
  category?: ShoppingCategory;
  notes?: string;
  status?: "open" | "bought";
}

export interface EvalSnapshot {
  calendar: unknown[];
  todos: unknown[];
  shopping: {
    open: unknown[];
    bought: unknown[];
  };
  nodes: unknown[];
  edges: unknown[];
  stagedActions: Array<{
    id: string;
    status: string;
    summary: string;
    payload: unknown;
  }>;
  turns: EvalTurnRecord[];
  /** Tidy queue rows, every status (merge checks look here as well as at staged cards). */
  tidy?: Array<{ id: string; kind: string; status: string; payload: unknown }>;
}

export interface EvalSeed {
  familyId: string;
  members: Array<{
    key: string;
    name: string;
    personId: string;
    role?: "admin" | "member" | "child";
    /** Register a KV routing entry (can send messages). Default true; false = graph Person only, saving KV writes. */
    routable?: boolean;
  }>;
  approvalMode?: "strict" | "smart" | "relaxed";
  householdProfile?: string;
  nodes?: unknown[];
  edges?: unknown[];
  calendar?: unknown[];
  todos?: unknown[];
  shopping?: EvalSeedShoppingItem[];
  /**
   * Past conversations (long-memory evals). Each is loaded as one episode in
   * time order and wrapped up as Kinbrain would have done after it went idle;
   * then the tidy-up runs once. `from` is a member key, or "kinbrain" for
   * Kinbrain's own replies.
   */
  episodes?: EvalSeedEpisode[];
  /**
   * Run this family on a non-default model (model comparisons). Anthropic uses the
   * dev-only EVAL_ANTHROPIC_API_KEY secret; openai uses EVAL_OPENAI_API_KEY and
   * EVAL_OPENAI_BASE_URL (an OpenAI-compatible endpoint such as Databricks).
   */
  ai?: {
    provider: "google" | "anthropic" | "openai";
    model: string;
    visionModel?: string;
    backgroundModel?: string;
  };
}

export interface EvalSeedEpisode {
  messages: Array<{ from: string; text: string; at: string }>;
}

/** An episode message with its sender resolved (what the DO loads). */
export interface EvalEpisodeMessage {
  senderId: string;
  senderName: string;
  role: "user" | "assistant";
  text: string;
  at: string;
}
