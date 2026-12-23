import type { TokenUsage } from "../../src/ai/usage";

/** USD per 1M tokens. Check ai.google.dev/pricing (etc.) before relying on these for billing. */
export interface ModelPrice {
  input: number;
  cachedInput: number;
  output: number;
}

export const MODEL_PRICES: Record<string, ModelPrice> = {
  // Paid tier, standard (non-batch) rates, as published Dec 2037.
  "gemini-3.5-flash-lite": { input: 0.3, cachedInput: 0.03, output: 2.5 },
};

/** Cost in USD, or null when the model has no price entry. Cached input is billed at the cached rate. */
export function costUsd(usage: TokenUsage, modelId: string | undefined): number | null {
  const p = modelId ? MODEL_PRICES[modelId] : undefined;
  if (!p) return null;
  const uncached = Math.max(0, usage.inputTokens - usage.cachedInputTokens);
  return (uncached * p.input + usage.cachedInputTokens * p.cachedInput + usage.outputTokens * p.output) / 1_000_000;
}
