import { describe, expect, it } from "vitest";
import {
  EVAL_UPLOAD_PREFIX,
  encodeEvalRecipient,
  isEvalEnabled,
  isEvalFamilyId,
  parseEvalRecipient,
} from "../src/eval/guard";

describe("eval guard", () => {
  it("enables only for exactly '1'", () => {
    expect(isEvalEnabled({ EVAL_MODE: "1" })).toBe(true);
    expect(isEvalEnabled({ EVAL_MODE: "true" })).toBe(false);
    expect(isEvalEnabled({ EVAL_MODE: "0" })).toBe(false);
    expect(isEvalEnabled({})).toBe(false);
  });

  it("validates eval family ids", () => {
    expect(isEvalFamilyId("eval-r1-weekend")).toBe(true);
    for (const bad of ["fam-1", "eval-", "eval-../x", "EVAL-A"]) {
      expect(isEvalFamilyId(bad)).toBe(false);
    }
  });

  it("round-trips eval recipients", () => {
    expect(parseEvalRecipient(encodeEvalRecipient("eval-r1-x", "robin"))).toEqual({
      familyId: "eval-r1-x",
      memberKey: "robin",
    });
    expect(parseEvalRecipient("12345")).toBeNull();
    expect(parseEvalRecipient("fam-1~robin")).toBeNull();
    expect(parseEvalRecipient("eval-a~BAD KEY")).toBeNull();
  });

  it("exposes upload prefix", () => {
    expect(EVAL_UPLOAD_PREFIX).toBe("_eval_uploads");
  });
});
