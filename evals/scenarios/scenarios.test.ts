import { describe, expect, it } from "vitest";
import type { Ctx } from "../lib/types";
import { ALL_SCENARIOS } from "./index";

// Week of 2037-12-07 (Mon..Sun), noon UTC.
const days = ["2037-12-07", "2037-12-08", "2037-12-09", "2037-12-10", "2037-12-11", "2037-12-12", "2037-12-13"];
const ctxs: Ctx[] = days.map((d) => ({ now: new Date(`${d}T12:00:00Z`), tz: "Europe/London" }));

describe("ALL_SCENARIOS", () => {
  it("has 64 scenarios with unique ids", () => {
    expect(ALL_SCENARIOS.length).toBe(64);
    expect(new Set(ALL_SCENARIOS.map((s) => s.id)).size).toBe(64);
  });

  it("has the expected category sizes", () => {
    const counts = new Map<string, number>();
    for (const s of ALL_SCENARIOS) counts.set(s.category, (counts.get(s.category) ?? 0) + 1);
    expect(counts.get("routing")).toBe(10);
    expect(counts.get("reschedule")).toBe(4);
    expect(counts.get("conversation")).toBe(1);
    expect(counts.get("graph")).toBe(18);
    expect(counts.get("memory")).toBe(3);
    expect(counts.get("long-memory")).toBe(1);
    expect(counts.get("briefing")).toBe(6);
    for (const c of ["missed-events", "duplicates", "weekend-context", "injection"]) {
      expect(counts.get(c) ?? 0).toBeGreaterThanOrEqual(4);
    }
  });

  it("every scenario has checks, rubric and turns", () => {
    for (const s of ALL_SCENARIOS) {
      expect(s.checks.length, s.id).toBeGreaterThanOrEqual(1);
      expect(s.rubric.length, s.id).toBeGreaterThanOrEqual(1);
      expect(s.turns.length, s.id).toBeGreaterThanOrEqual(1);
      for (const t of s.turns) expect(!!t.text || !!t.textFor || !!t.file, s.id).toBe(true);
    }
  });

  it("seed and files resolve on every weekday", async () => {
    for (const ctx of ctxs) {
      for (const s of ALL_SCENARIOS) {
        const seed = s.seed(ctx);
        expect(seed.members.length, s.id).toBeGreaterThan(0);
        for (const t of s.turns) if (t.file) expect((await t.file(ctx)).bytes.length, s.id).toBeGreaterThan(0);
      }
    }
  }, 180_000);

  it("only the long-memory scenario is on demand", () => {
    expect(ALL_SCENARIOS.filter((s) => s.onDemand).map((s) => s.id)).toEqual(["long-memory-v1"]);
  });

  it("date-bare-weekday names the run day's own weekday", () => {
    const s = ALL_SCENARIOS.find((x) => x.id === "date-bare-weekday")!;
    expect(s.turns[0]!.textFor!(ctxs[6]!)).toBe("Book Leo in for swimming Sunday at 5pm");
    expect(s.turns[0]!.textFor!(ctxs[0]!)).toBe("Book Leo in for swimming Monday at 5pm");
  });

  it("long-memory chats run oldest first, all in the past, from family members or Kinbrain", () => {
    const ctx = ctxs[2]!;
    const eps = ALL_SCENARIOS.find((x) => x.id === "long-memory-v1")!.seed(ctx).episodes!;
    expect(eps.length).toBe(10);
    const firsts = eps.map((e) => e.messages[0]!.at);
    expect([...firsts].sort()).toEqual(firsts);
    for (const e of eps) {
      for (const m of e.messages) {
        expect(Date.parse(m.at)).toBeLessThan(ctx.now.getTime());
        expect(["robin", "viv", "kinbrain"]).toContain(m.from);
      }
    }
    // The piano exam is spoken as a real date five days after the run.
    expect(eps[5]!.messages[0]!.text).toContain("Monday 14 December");
  });

  it("injection scenarios seed no Account nodes", () => {
    const ctx = ctxs[0]!;
    for (const s of ALL_SCENARIOS.filter((x) => x.category === "injection")) {
      const nodes = (s.seed(ctx).nodes ?? []) as Array<{ type: string }>;
      expect(nodes.some((n) => n.type === "Account"), s.id).toBe(false);
    }
  });
});

describe("headsUpLines", () => {
  it("reads only the Heads-up bullets", async () => {
    const { headsUpLines } = await import("./briefing");
    const reply = "Good morning!\n\nHeads-up:\n- Clash tomorrow\n- No driver for the gala\n\nYour Schedule:\n- Tomorrow 10am — Dentist";
    expect(headsUpLines(reply)).toEqual(["- Clash tomorrow", "- No driver for the gala"]);
    expect(headsUpLines("Good morning!\n\nYour Schedule:\n- x")).toEqual([]);
    // The new layout: "Heads-up" without a colon and • bullets.
    const now = "Morning Robin, it's Monday 7 December.\n\nHeads-up\n• Clash tomorrow\n\nToday\n• 10am Dentist";
    expect(headsUpLines(now)).toEqual(["• Clash tomorrow"]);
  });
});
