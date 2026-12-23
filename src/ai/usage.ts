import type { LanguageModelUsage } from "ai";

/** Token usage summed across every LLM call made for one agent turn. */
export interface TokenUsage {
  calls: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
}

export function emptyUsage(): TokenUsage {
  return { calls: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningTokens: 0 };
}

/** Adds one SDK usage report (possibly multi-step) into acc. Missing fields count as 0. */
export function addUsage(
  acc: TokenUsage,
  usage: Partial<LanguageModelUsage> | undefined,
  calls = 1
): TokenUsage {
  acc.calls += calls;
  if (!usage) return acc;
  acc.inputTokens += usage.inputTokens ?? 0;
  acc.cachedInputTokens += usage.inputTokenDetails?.cacheReadTokens ?? 0;
  acc.outputTokens += usage.outputTokens ?? 0;
  acc.reasoningTokens += usage.outputTokenDetails?.reasoningTokens ?? 0;
  return acc;
}
