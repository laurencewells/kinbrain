import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { EvalTurnRecord } from "../src/eval/types";
import { TurnTimeoutError, type EvalClient } from "./lib/client";
import type { Scenario, ScenarioResult } from "./lib/types";
import {
  SLOW_PRESET,
  TURN_GRACE_MS,
  appendProgress,
  computeBackoffMs,
  isInfraFailure,
  jobKey,
  loadProgress,
  parseArgs,
  runScenario,
  runWithBackoff,
  runWithCleanup,
  selectScenarios,
} from "./run";

const ctx = { now: new Date("2037-12-04T10:00:00Z"), tz: "Europe/London" };
const scenario: Scenario = {
  id: "t",
  category: "routing",
  description: "d",
  seed: () => ({ members: [{ key: "mum", name: "Mum", personId: "person:mum" }] }),
  turns: [{ from: "mum", text: "hi" }],
  checks: [],
  rubric: ["concise"],
};
const emptySnap = { calendar: [], todos: [], shopping: { open: [], bought: [] }, nodes: [], edges: [], stagedActions: [], turns: [] };

function fake(over: Record<string, unknown>): EvalClient {
  return {
    createFamily: vi.fn(async () => {}),
    send: vi.fn(async () => ({ messageId: "m1" })),
    act: vi.fn(async () => ({ messageId: "a1" })),
    snapshot: vi.fn(async () => emptySnap),
    deleteFamily: vi.fn(async () => {}),
    ...over,
  } as unknown as EvalClient;
}

describe("run", () => {
  it("turn poll times out after ceiling and cleanup still runs", async () => {
    const client = fake({
      waitForTurn: vi.fn(async () => {
        throw new TurnTimeoutError("m1", 120000);
      }),
    });
    const { result } = await runWithCleanup(client, scenario, ctx, "eval-x-t-0");
    expect(result.error).toMatch(/timed out/);
    expect(result.codePass).toBe(false);
    expect(client.deleteFamily).toHaveBeenCalledTimes(1);
  });

  it("keeps polling a timed-out turn for the grace period before cleanup", async () => {
    const order: string[] = [];
    const waitForTurn = vi
      .fn()
      .mockImplementationOnce(async () => {
        order.push("poll1");
        throw new TurnTimeoutError("m1", 120000);
      })
      .mockImplementationOnce(async () => {
        order.push("grace");
        return { turnId: "m1", status: "done", startedAt: "", replies: [] };
      });
    const client = fake({
      waitForTurn,
      deleteFamily: vi.fn(async () => {
        order.push("delete");
      }),
    });
    const { result } = await runWithCleanup(client, scenario, ctx, "eval-x-t-0");
    expect(TURN_GRACE_MS).toBe(90_000);
    expect(waitForTurn).toHaveBeenCalledTimes(2);
    expect(waitForTurn.mock.calls[1]?.[2]).toEqual({ ceilingMs: TURN_GRACE_MS });
    expect(order).toEqual(["poll1", "grace", "delete"]);
    expect(result.error).toMatch(/timed out/);
    expect(result.codePass).toBe(false);
  });

  it("grace polling timing out too still proceeds to cleanup", async () => {
    const client = fake({
      waitForTurn: vi.fn(async () => {
        throw new TurnTimeoutError("m1", 1);
      }),
    });
    const { result } = await runWithCleanup(client, scenario, ctx, "eval-x-t-0", 0, 1);
    expect(client.waitForTurn).toHaveBeenCalledTimes(2);
    expect(result.error).toMatch(/timed out/);
    expect(client.deleteFamily).toHaveBeenCalledTimes(1);
  });

  it("snag reply without agent trace is classified as infra, not agent", async () => {
    const rec = {
      turnId: "m1",
      status: "done",
      startedAt: "",
      replies: [{ seq: 1, turnId: "m1", kind: "text", recipientId: "r", body: "Sorry, I hit a temporary snag processing that", createdAt: "" }],
    } as EvalTurnRecord;
    const client = fake({ waitForTurn: vi.fn(async () => rec) });
    const { result } = await runScenario(client, scenario, ctx, "eval-x-t-0");
    expect(result.codePass).toBe(false);
    expect(result.turns[0]?.error).toMatch(/^infra:/);
  });

  it("parses --model provider:model and rejects a bare model name", () => {
    expect(parseArgs([]).ai).toBeUndefined();
    expect(parseArgs(["--model", "anthropic:claude-haiku-5-5"]).ai).toEqual({ provider: "anthropic", model: "claude-haiku-5-5" });
    expect(() => parseArgs(["--model", "claude-haiku-5-5"])).toThrow(/provider:model/);
  });

  it("parses --concurrency with default 4 and floor 1", () => {
    expect(parseArgs([]).concurrency).toBe(4);
    expect(parseArgs(["--concurrency", "1"]).concurrency).toBe(1);
    expect(parseArgs(["--concurrency", "0"]).concurrency).toBe(1);
  });

  it("done turn without agent trace is an agent error", async () => {
    const rec = { turnId: "m1", status: "done", startedAt: "", replies: [] } as EvalTurnRecord;
    const client = fake({ waitForTurn: vi.fn(async () => rec) });
    const { result } = await runScenario(client, scenario, ctx, "eval-x-t-0");
    expect(result.codePass).toBe(false);
    expect(result.turns[0]?.error).toBe("no agent trace (agent error)");
  });

  it("confirms pending staged actions and snapshots before delete", async () => {
    const rec = {
      turnId: "m1",
      status: "done",
      startedAt: "",
      replies: [],
      agent: { toolCalls: [], stagedSummaries: [], committedSummaries: [], modelId: "mm", promptFingerprint: "ff" },
    } as unknown as EvalTurnRecord;
    const snap = { ...emptySnap, stagedActions: [{ id: "s1", status: "pending", summary: "", payload: {} }] };
    const client = fake({ waitForTurn: vi.fn(async () => rec), snapshot: vi.fn(async () => snap) });
    const s = { ...scenario, turns: [{ from: "mum", text: "hi", confirmStaged: "all" as const }] };
    const { result } = await runWithCleanup(client, s, ctx, "eval-x-t-0");
    expect(client.act).toHaveBeenCalledWith("eval-x-t-0", { from: "mum", stagedActionId: "s1", decision: "confirm" });
    expect(result.modelId).toBe("mm");
    expect(result.codePass).toBe(true);
    const order = (client.snapshot as ReturnType<typeof vi.fn>).mock.invocationCallOrder.at(-1)!;
    const del = (client.deleteFamily as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0]!;
    expect(order).toBeLessThan(del);
  });

  it("answerTidy all-yes answers every tidy card, picking the first option, until none are left", async () => {
    const rec = { turnId: "m1", status: "done", startedAt: "", replies: [], agent: { toolCalls: [], stagedSummaries: [], committedSummaries: [] } } as unknown as EvalTurnRecord;
    const pick = { id: "c1", kind: "merge_event", prompt: "p", input: "pick", options: [{ id: "duplicate", label: "A" }, { id: "canonical", label: "B" }] };
    const yesNo = { id: "c2", kind: "merge_person", prompt: "p", input: "yes_no", options: [{ id: "duplicate", label: "A" }] };
    const text = { id: "c3", kind: "gap_question", prompt: "p", input: "text" };
    const listTidyCards = vi
      .fn()
      .mockResolvedValueOnce([pick, yesNo, text])
      // The typed card could not be answered with a plain yes and comes back: it is not retried.
      .mockResolvedValueOnce([text])
      .mockResolvedValue([text]);
    const answerTidyCard = vi.fn(async (_f: string, id: string) =>
      id === "c3" ? { ok: false, status: 400 } : { ok: true, applied: "x" }
    );
    const client = fake({ waitForTurn: vi.fn(async () => rec), listTidyCards, answerTidyCard });
    const s = { ...scenario, turns: [{ from: "mum", text: "/tidy", answerTidy: "all-yes" as const }] };
    const { result } = await runWithCleanup(client, s, ctx, "eval-x-t-0");
    expect(answerTidyCard.mock.calls).toEqual([
      ["eval-x-t-0", "c1", { answer: "yes", value: "duplicate" }],
      ["eval-x-t-0", "c2", { answer: "yes" }],
      ["eval-x-t-0", "c3", { answer: "yes" }],
    ]);
    expect(listTidyCards).toHaveBeenCalledTimes(2);
    expect(result.codePass).toBe(true);
  });

  it("textFor builds the turn text from the run's clock and the review shows it", async () => {
    const rec = {
      turnId: "m1",
      status: "done",
      startedAt: "",
      replies: [],
      agent: { toolCalls: [], stagedSummaries: [], committedSummaries: [] },
    } as unknown as EvalTurnRecord;
    const client = fake({ waitForTurn: vi.fn(async () => rec) });
    const s = { ...scenario, turns: [{ from: "mum", textFor: (c: typeof ctx) => `on ${c.now.toISOString().slice(0, 10)}` }] };
    const { review } = await runScenario(client, s, ctx, "eval-x-t-0");
    expect(client.send).toHaveBeenCalledWith("eval-x-t-0", { from: "mum", text: "on 2037-12-04" });
    expect(review).toContain("on 2037-12-04");
  });
});

describe("selectScenarios", () => {
  const base = { ...scenario, id: "a", category: "graph" as const };
  const long = { ...scenario, id: "long-memory-v1", category: "long-memory" as const, onDemand: true };
  it("leaves on-demand scenarios out of the default run and category runs of other names", () => {
    expect(selectScenarios([base, long]).map((s) => s.id)).toEqual(["a"]);
    expect(selectScenarios([base, long], "graph").map((s) => s.id)).toEqual(["a"]);
  });
  it("runs them when named by id or category", () => {
    expect(selectScenarios([base, long], "long-memory").map((s) => s.id)).toEqual(["long-memory-v1"]);
    expect(selectScenarios([base, long], "long-memory-v1").map((s) => s.id)).toEqual(["long-memory-v1"]);
  });
});

describe("slow overnight eval helpers", () => {
  it("parses --slow preset and allows explicit overrides", () => {
    const slow = parseArgs(["--slow"]);
    expect(slow.concurrency).toBe(SLOW_PRESET.concurrency);
    expect(slow.paceMs).toBe(SLOW_PRESET.paceMs);
    expect(slow.maxRetries).toBe(SLOW_PRESET.maxRetries);
    expect(slow.backoffMs).toBe(SLOW_PRESET.backoffMs);
    expect(slow.maxBackoffMs).toBe(SLOW_PRESET.maxBackoffMs);
    expect(slow.maxConsecutiveInfra).toBe(SLOW_PRESET.maxConsecutiveInfra);

    const overridden = parseArgs([
      "--slow",
      "--concurrency", "2",
      "--pace-ms", "1500",
      "--max-retries", "4",
      "--backoff-ms", "5000",
      "--max-backoff-ms", "60000",
      "--max-consecutive-infra", "5",
      "--resume", "20371209-010000",
    ]);
    expect(overridden.concurrency).toBe(2);
    expect(overridden.paceMs).toBe(1500);
    expect(overridden.maxRetries).toBe(4);
    expect(overridden.backoffMs).toBe(5000);
    expect(overridden.maxBackoffMs).toBe(60000);
    expect(overridden.maxConsecutiveInfra).toBe(5);
    expect(overridden.resume).toBe("20371209-010000");
  });

  it("classifies infra failures vs agent/check failures accurately", () => {
    const baseRes: ScenarioResult = {
      scenarioId: "s1",
      category: "routing",
      repeat: 0,
      checks: [],
      codePass: false,
      turns: [],
    };
    expect(isInfraFailure({ ...baseRes, codePass: true })).toBe(false);
    expect(isInfraFailure({ ...baseRes, turns: [{ messageId: "m1", latencyMs: 10, error: "no agent trace (agent error)" }] })).toBe(false);
    expect(isInfraFailure({ ...baseRes, turns: [{ messageId: "m1", latencyMs: 10, error: "infra: pipeline snag reply (likely LLM provider quota/rate limit)" }] })).toBe(true);
    expect(isInfraFailure({ ...baseRes, error: "turn m1 timed out after 120000ms" })).toBe(true);
    expect(isInfraFailure({ ...baseRes, error: "HTTP 429 Too Many Requests" })).toBe(true);
  });

  it("computes exponential backoff with jitter and respects maxMs cap", () => {
    expect(computeBackoffMs(1, 1000, 10_000, () => 0.5)).toBe(1000);
    expect(computeBackoffMs(2, 1000, 10_000, () => 0.5)).toBe(2000);
    expect(computeBackoffMs(3, 1000, 10_000, () => 0.5)).toBe(4000);
    expect(computeBackoffMs(6, 1000, 10_000, () => 0.5)).toBe(10_000);
    expect(computeBackoffMs(1, 1000, 10_000, () => 0)).toBe(800);
    expect(computeBackoffMs(1, 1000, 10_000, () => 1)).toBe(1200);
  });

  it("retries only infra failures with exponential backoff and stops on non-infra failures", async () => {
    const delays: number[] = [];
    const attempts: number[] = [];
    const mk = (overrides: Partial<ScenarioResult>) => ({
      result: { scenarioId: "s1", category: "routing", repeat: 0, checks: [], codePass: false, turns: [], ...overrides },
      review: "rev",
    });

    const recovered = await runWithBackoff(
      async (attempt) => {
        attempts.push(attempt);
        if (attempt < 2) {
          return mk({ turns: [{ messageId: "m1", latencyMs: 5, error: "infra: pipeline snag reply" }] });
        }
        return mk({ codePass: true });
      },
      {
        maxRetries: 4,
        backoffMs: 1000,
        maxBackoffMs: 10_000,
        rand: () => 0.5,
        sleep: async (ms) => { delays.push(ms); },
      }
    );
    expect(recovered.result.codePass).toBe(true);
    expect(attempts).toEqual([0, 1, 2]);
    expect(delays).toEqual([1000, 2000]);

    const logicAttempts: number[] = [];
    const logicFail = await runWithBackoff(
      async (attempt) => {
        logicAttempts.push(attempt);
        return mk({ codePass: false, checks: [{ name: "c", pass: false, detail: "wrong" }] });
      },
      { maxRetries: 4, backoffMs: 1000, maxBackoffMs: 10_000, sleep: async () => {} }
    );
    expect(logicFail.result.codePass).toBe(false);
    expect(logicAttempts).toEqual([0]);
  });

  it("loadProgress skips settled jobs and retries prior infra failures", () => {
    const dir = mkdtempSync(join(tmpdir(), "kinbrain-eval-prog-"));
    try {
      const p = join(dir, "progress.jsonl");
      appendProgress(p, {
        result: { scenarioId: "a", category: "routing", repeat: 0, checks: [], codePass: true, turns: [] },
        review: "ok",
      });
      appendProgress(p, {
        result: { scenarioId: "b", category: "routing", repeat: 0, checks: [], codePass: false, turns: [], error: "HTTP 429 rate limit" },
        review: "snag",
      });
      appendProgress(p, {
        result: { scenarioId: "c", category: "routing", repeat: 0, checks: [{ name: "x", pass: false, detail: "bad" }], codePass: false, turns: [] },
        review: "fail",
      });
      const loaded = loadProgress(p);
      expect(loaded.has(jobKey("a", 0))).toBe(true);
      expect(loaded.has(jobKey("b", 0))).toBe(false);
      expect(loaded.has(jobKey("c", 0))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
