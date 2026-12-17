import { describe, expect, it } from "vitest";
import { addUsage, emptyUsage } from "../src/ai/usage";

describe("addUsage", () => {
  it("sums tokens and calls, treating missing fields as zero", () => {
    const acc = emptyUsage();
    addUsage(
      acc,
      {
        inputTokens: 1000,
        outputTokens: 200,
        inputTokenDetails: { noCacheTokens: 600, cacheReadTokens: 400, cacheWriteTokens: undefined },
        outputTokenDetails: { textTokens: 150, reasoningTokens: 50 },
      },
      3
    );
    addUsage(acc, { inputTokens: 10, outputTokens: undefined });
    addUsage(acc, undefined);
    expect(acc).toEqual({ calls: 5, inputTokens: 1010, cachedInputTokens: 400, outputTokens: 200, reasoningTokens: 50 });
  });
});
