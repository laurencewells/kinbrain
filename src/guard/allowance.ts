import type { ChannelType } from "../adapters/types";
import type { TokenUsage } from "../ai/usage";

/**
 * Daily AI allowance per household (see docs/superpowers/specs/2026-12-11-ai-guardrails-design.md).
 * The counters live in each household's KinbrainDO; these are the pure pieces.
 */

export type AiUsageSource = ChannelType | "app";

export interface GuardSettings {
  /** Household override; `null` = use the Worker default (`AI_DAILY_TOKEN_ALLOWANCE`), `0` = no limit. */
  dailyTokenAllowance: number | null;
  /** Ops pause: no AI at all for this household. */
  paused: boolean;
}

export interface GuardCheckResult {
  decision: "allow" | "daily_limit" | "paused";
  /** The household-local day (YYYY-MM-DD) the check counted against. */
  day: string;
  /** True once per day, the first time use reaches 80% of the allowance. */
  warn: boolean;
  usedToday: number;
  /** `null` = no limit. */
  allowance: number | null;
  /** Household uses its own AI key, so the allowance does not apply. */
  exempt: boolean;
}

export const WARN_FRACTION = 0.8;

export const DAILY_LIMIT_REPLY_CHAT =
  "You've used today's AI allowance, so I can't answer that one. I'll be back at midnight. " +
  "Meanwhile /today, /todo and /calendar still work, and so do the lists and calendar in the app.";

export const DAILY_LIMIT_REPLY_APP =
  "You've used today's AI allowance, so I can't answer that one. I'll be back at midnight. " +
  "Your calendar, to-dos and shopping list still work as normal.";

export const PAUSED_REPLY =
  "I'm paused for your household at the moment, so I can't answer messages. " +
  "Get in touch with us if you think that's a mistake.";

export const APP_HOURLY_LIMIT_ERROR =
  "You've sent a lot of messages in the last hour. Give it a few minutes and try again.";

/** Longest app chat message (Telegram caps at 4,096). */
export const APP_TEXT_MAX_CHARS = 4000;

export const ALLOWANCE_WARNING =
  "(Heads-up: you've used most of today's AI allowance. It resets at midnight.)";

/** Tokens that count toward the allowance: cached input is close to free, so it is left out. */
export function billableTokens(u: Pick<TokenUsage, "inputTokens" | "cachedInputTokens" | "outputTokens">): number {
  return Math.max(0, u.inputTokens - u.cachedInputTokens) + Math.max(0, u.outputTokens);
}

/** `YYYY-MM-DD` in the household's time zone. */
export function localDay(nowMs: number, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(nowMs));
  } catch {
    return new Date(nowMs).toISOString().slice(0, 10);
  }
}

/** Parses `AI_DAILY_TOKEN_ALLOWANCE`; unset, zero, negative or junk means no limit. */
export function parseAllowance(raw: string | undefined): number | null {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
}

/** Appends the 80% heads-up to a reply when the check asked for it. */
export function withAllowanceWarning(reply: string, check: Pick<GuardCheckResult, "warn">): string {
  return check.warn ? `${reply}\n\n${ALLOWANCE_WARNING}` : reply;
}

/** The allowance that applies: the household override (0 = no limit) or the Worker default. */
export function effectiveAllowance(override: number | null, defaultAllowance: number | null): number | null {
  if (override === 0) return null;
  return override ?? defaultAllowance;
}
