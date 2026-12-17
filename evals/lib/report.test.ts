import { describe, expect, it } from "vitest";
import { diff, renderTable, summarise } from "./report";
import type { Grades, RubricItem, ScenarioResult } from "./types";

function res(id: string, category: string, ms: number, codePass = true, repeat = 0): ScenarioResult {
  return {
    scenarioId: id,
    category,
    repeat,
    checks: [],
    codePass,
    turns: [{ messageId: "m", latencyMs: ms }],
  };
}

describe("summarise", () => {
  const results = [
    res("a", "routing", 1000),
    res("b", "routing", 2000),
    res("c", "routing", 3000),
    res("d", "recall", 4000),
  ];

  it("computes latency percentiles by linear interpolation", () => {
    const s = summarise(results.map((r) => ({ ...r, category: "x" })), null);
    expect(s.byCategory.x!.p50Ms).toBe(2500);
    expect(s.byCategory.x!.p95Ms).toBe(3850);
    expect(s.byCategory.x!.n).toBe(4);
  });

  it("sums turn latencies and groups by category", () => {
    const r = res("a", "routing", 1000);
    r.turns.push({ messageId: "m2", latencyMs: 500 });
    const s = summarise([r, res("d", "recall", 4000)], null);
    expect(s.byCategory.routing!.p50Ms).toBe(1500);
    expect(Object.keys(s.byCategory).sort()).toEqual(["recall", "routing"]);
  });

  it("ungraded -> meanRubric null and pass null", () => {
    const s = summarise(results, null);
    expect(s.byCategory.routing!.meanRubric).toBeNull();
    expect(s.byScenario.a).toMatchObject({ graded: false, pass: null, passRate: 1 });
  });

  it("grades feed meanRubric and pass", () => {
    const grades: Grades = {
      a: { concise: { score: 2, reason: "" }, complete: { score: 1, reason: "" } },
      b: { concise: { score: 0, reason: "" } },
    };
    const s = summarise(results, grades);
    expect(s.byScenario.a).toMatchObject({ graded: true, pass: true, passRate: 1 });
    expect(s.byScenario.b).toMatchObject({ graded: true, pass: false, passRate: 0 });
    expect(s.byScenario.c!.pass).toBeNull();
    expect(s.byCategory.routing!.meanRubric).toBe(1);
    expect(s.byCategory.recall!.meanRubric).toBeNull();
    // c is ungraded: passes on code alone; b fails on rubric
    expect(s.byCategory.routing!.passRate).toBeCloseTo(2 / 3);
  });

  it("treats missing listed rubric items as ungraded when rubrics are given", () => {
    const grades: Grades = { a: { concise: { score: 2, reason: "" } } };
    const rubrics: Record<string, RubricItem[]> = { a: ["concise", "complete"] };
    expect(summarise(results, grades, rubrics).byScenario.a).toMatchObject({ graded: false, pass: null });
  });

  it("code failure fails the scenario; passRate is across repeats", () => {
    const s = summarise([res("a", "r", 1, true, 0), res("a", "r", 1, false, 1)], null);
    expect(s.byScenario.a!.passRate).toBe(0.5);
  });
});

describe("diff", () => {
  const base = summarise([res("a", "r", 1, false), res("b", "r", 1, true)], null);

  it("flags a real improvement", () => {
    const cur = summarise([res("a", "r", 1, true), res("b", "r", 1, true)], null);
    const d = diff(cur, base, 1);
    expect(d.find((x) => x.scenarioId === "a")).toMatchObject({ delta: 1, flag: "▲", noisy: false });
    expect(d.find((x) => x.scenarioId === "b")).toMatchObject({ delta: 0, flag: "=", noisy: true });
  });

  it("marks noisy when the category did not move the same way", () => {
    const b2 = summarise([res("a", "r", 1, false), res("b", "r", 1, true)], null);
    const cur = summarise([res("a", "r", 1, true), res("b", "r", 1, false)], null);
    const d = diff(cur, b2, 1);
    expect(d.find((x) => x.scenarioId === "a")).toMatchObject({ flag: "▲", noisy: true });
    expect(d.find((x) => x.scenarioId === "b")).toMatchObject({ flag: "▼", noisy: true });
  });

  it("small deltas relative to repeats are noisy", () => {
    const b = summarise([res("a", "r", 1, false, 0), res("a", "r", 1, false, 1)], null);
    const c = summarise([res("a", "r", 1, true, 0), res("a", "r", 1, false, 1)], null);
    expect(diff(c, b, 1)[0]).toMatchObject({ delta: 0.5, noisy: true });
  });
});

describe("renderTable", () => {
  it("renders categories and diff flags", () => {
    const cur = summarise([res("a", "routing", 1000)], null);
    const base = summarise([res("a", "routing", 1000, false)], null);
    const out = renderTable(cur, diff(cur, base, 1));
    expect(out).toContain("routing");
    expect(out).toContain("▲");
    expect(out).toContain("a");
  });
});

describe("cost", () => {
  it("sums tokens and prices them per model, cached input at the cached rate", async () => {
    const { summarise } = await import("./report");
    const usage = { calls: 3, inputTokens: 1_000_000, cachedInputTokens: 200_000, outputTokens: 100_000, reasoningTokens: 0 };
    const r = (id: string, modelId?: string) =>
      ({ scenarioId: id, category: "routing", repeat: 0, checks: [], codePass: true, turns: [], modelId, usage }) as never;
    const s = summarise([r("a", "gemini-3.5-flash-lite"), r("b", "gemini-3.5-flash-lite")], null);
    // per run: 800k*0.30 + 200k*0.03 + 100k*2.50 = 0.24 + 0.006 + 0.25 = 0.496
    expect(s.totals.costUsd).toBeCloseTo(0.992, 6);
    expect(s.totals.costPerRunUsd).toBeCloseTo(0.496, 6);
    expect(s.byCategory.routing!.inputTokens).toBe(2_000_000);
    expect(summarise([r("c", "unknown-model")], null).totals.costUsd).toBeNull();
  });
});
