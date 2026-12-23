import { describe, expect, it } from "vitest";
import { NOT_FOUND_REPLY, emptyReplyFallback } from "../src/ai/agent";

const base = { toolCallsUsed: [] as string[], staged: 0, committed: 0, hasFile: false, timedOut: false };

describe("empty agent reply after only looking things up", () => {
  it("says it doesn't know instead of a generic error", () => {
    expect(emptyReplyFallback({ ...base, toolCallsUsed: ["search_brain", "get_neighbors", "query_sql"] })).toBe(NOT_FOUND_REPLY);
    expect(NOT_FOUND_REPLY).toMatch(/couldn't find/i);
  });

  it("leaves every other case to the existing fallbacks", () => {
    expect(emptyReplyFallback(base)).toBe("");
    expect(emptyReplyFallback({ ...base, toolCallsUsed: ["search_brain", "remember"] })).toBe("");
    expect(emptyReplyFallback({ ...base, toolCallsUsed: ["search_brain"], staged: 1 })).toBe("");
    expect(emptyReplyFallback({ ...base, toolCallsUsed: ["search_brain"], committed: 1 })).toBe("");
    expect(emptyReplyFallback({ ...base, toolCallsUsed: ["read_document"], hasFile: true })).toBe("");
    expect(emptyReplyFallback({ ...base, toolCallsUsed: ["search_brain"], timedOut: true })).toBe("");
  });
});
