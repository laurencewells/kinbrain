/**
 * Gentle gap-filling questions (Principle P4: Fill In the Blanks Gently).
 *
 * The graph gardener spots missing facts (e.g. "What is the dentist practice
 * called?"). This module normalises questions for deduplication, enforces a
 * strict weekly anti-nagging budget, and formats a calm, zero-jargon check-in.
 */

export type GraphQuestionStatus = "pending" | "asked" | "answered" | "dismissed";

export interface GraphQuestionRecord {
  id: string;
  dedupe_key: string;
  question: string;
  status: GraphQuestionStatus;
  asked_to: string | null;
  asked_at: string | null;
  resolved_at: string | null;
  created_at: string;
}

export const DEFAULT_MAX_QUESTIONS_PER_WEEK = 2;
export const DEFAULT_MAX_QUESTIONS_PER_BATCH = 2;
export const QUESTION_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** Canonical deduplication key: case/punctuation/whitespace-insensitive. */
export function normalizeQuestionKey(question: string): string {
  return question
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Picks up to `maxPerBatch` pending questions without exceeding `maxPerWeek`
 * total questions asked in the rolling 7-day window. Preserves FIFO order.
 */
export function selectQuestionsToAsk(
  pending: readonly GraphQuestionRecord[],
  recentAskedCount: number,
  options?: { maxPerWeek?: number; maxPerBatch?: number }
): GraphQuestionRecord[] {
  const maxPerWeek = Math.max(0, options?.maxPerWeek ?? DEFAULT_MAX_QUESTIONS_PER_WEEK);
  const maxPerBatch = Math.max(0, options?.maxPerBatch ?? DEFAULT_MAX_QUESTIONS_PER_BATCH);
  const remaining = Math.max(0, maxPerWeek - Math.max(0, recentAskedCount));
  const limit = Math.min(remaining, maxPerBatch);
  if (limit === 0) return [];

  return [...pending]
    .filter((q) => q.status === "pending" && q.question.trim().length > 0)
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .slice(0, limit);
}

/** Calm, plain-English message for 1–2 gap-filling questions (never mentions graph/nodes/edges). */
export function formatGentleQuestionsMessage(
  questions: readonly Pick<GraphQuestionRecord, "question">[]
): string | null {
  const cleaned = questions
    .map((q) => q.question.trim())
    .filter((q) => q.length > 0);
  if (cleaned.length === 0) return null;

  if (cleaned.length === 1) {
    return [
      "Quick question so I can join a dot for you:",
      `• ${cleaned[0]}`,
      "",
      "(Just reply whenever — or ignore it and I won't ask again.)",
    ].join("\n");
  }

  return [
    "A couple of quick questions so I can fill in some blanks:",
    ...cleaned.map((q) => `• ${q}`),
    "",
    "(Reply to either whenever — or ignore them and I won't ask again.)",
  ].join("\n");
}
