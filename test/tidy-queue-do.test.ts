import { reset, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import type { TidyPayload } from "../src/graph/tidyQueue";

afterEach(async () => {
  await reset();
});

let n = 0;
function stub() {
  return env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName(`tidy-${++n}`));
}

const person = (dup: string, canon: string): TidyPayload => ({
  kind: "merge_person",
  duplicateId: dup,
  duplicateLabel: dup,
  canonicalId: canon,
  canonicalLabel: canon,
  nodeType: "Person",
});

async function seedPeople(s: ReturnType<typeof stub>) {
  await s.commitMutation({
    nodes: [
      { id: "person:a", type: "Person", label: "Tilly" },
      { id: "person:b", type: "Person", label: "Tilly" },
      { id: "person:c", type: "Person", label: "Viv" },
    ],
    edges: [],
  });
}

describe("tidy queue in the household DO", () => {
  it("enqueues once", async () => {
    const s = stub();
    await seedPeople(s);
    expect(await s.enqueueTidyItems([person("person:a", "person:b")])).toEqual({ added: 1 });
    expect(await s.enqueueTidyItems([person("person:b", "person:a")])).toEqual({ added: 0 });
    expect((await s.tidySummary()).waiting).toBe(1);
  });

  it("No is permanent", async () => {
    const s = stub();
    await seedPeople(s);
    await s.enqueueTidyItems([person("person:a", "person:b")]);
    await (runInDurableObject as any)(s, async (inst: any) => {
      inst.ctx.storage.sql.exec("UPDATE tidy_queue SET status = 'no'");
    });
    expect(await s.enqueueTidyItems([person("person:a", "person:b")])).toEqual({ added: 0 });
    expect((await s.tidySummary()).waiting).toBe(0);
  });

  it("No suppresses hygiene", async () => {
    const s = stub();
    await seedPeople(s);
    const pairOf = (r: any) => [r.duplicateId, r.canonicalId].sort().join("|");
    const before: any = await s.previewGraphHygiene();
    const had = before.duplicateMerges.some(
      (m: any) => pairOf(m) === "person:a|person:b"
    );
    expect(had).toBe(true);
    await s.enqueueTidyItems([person("person:a", "person:b")]);
    await (runInDurableObject as any)(s, async (inst: any) => {
      inst.ctx.storage.sql.exec("UPDATE tidy_queue SET status = 'no'");
    });
    const after: any = await s.previewGraphHygiene();
    expect(
      after.duplicateMerges.some((m: any) => pairOf(m) === "person:a|person:b")
    ).toBe(false);
  });

  it("goes stale on read when a node is gone", async () => {
    const s = stub();
    await seedPeople(s);
    await s.enqueueTidyItems([person("person:a", "person:b")]);
    await s.mergeNodes("person:a", "person:c");
    expect(await s.listTidyCards()).toEqual([]);
    const status = await (runInDurableObject as any)(s, async (inst: any) =>
      inst.ctx.storage.sql.exec("SELECT status FROM tidy_queue").one().status
    );
    expect(status).toBe("stale");
  });

  it("pick_match ages out after 30 days", async () => {
    const s = stub();
    await seedPeople(s);
    const now = "2037-12-10T12:00:00.000Z";
    await s.enqueueTidyItems(
      [
        {
          kind: "pick_match",
          label: "Tilly",
          type: "Person",
          sourceId: "person:c",
          candidates: [{ id: "person:a", label: "Tilly" }],
          mention: {},
          edges: [],
        },
      ],
      "2037-11-09T12:00:00.000Z"
    );
    expect(await s.listTidyCards({ nowIso: now })).toEqual([]);
    const status = await (runInDurableObject as any)(s, async (inst: any) =>
      inst.ctx.storage.sql.exec("SELECT status FROM tidy_queue").one().status
    );
    expect(status).toBe("stale");
  });

  it("a gap question that was dismissed or closed elsewhere goes stale", async () => {
    const s = stub();
    await (runInDurableObject as any)(s, async (inst: any) => {
      for (const [id, status] of [["gq:open", "asked"], ["gq:gone", "dismissed"]]) {
        inst.ctx.storage.sql.exec(
          "INSERT INTO graph_questions (id, dedupe_key, question, status, created_at) VALUES (?, ?, ?, ?, ?)",
          id, id, `Question ${id}?`, status, "2037-12-01T09:00:00.000Z"
        );
      }
    });
    await s.enqueueTidyItems([
      { kind: "gap_question", questionId: "gq:open", question: "Question gq:open?" },
      { kind: "gap_question", questionId: "gq:gone", question: "Question gq:gone?" },
    ]);
    const cards = await s.listTidyCards();
    expect(cards.map((c) => c.prompt)).toEqual(["Question gq:open?"]);
  });

  it("returns at most 10 cards of 12, in band order", async () => {
    const s = stub();
    const nodes: any[] = [];
    const items: TidyPayload[] = [];
    for (let i = 0; i < 12; i++) {
      nodes.push({ id: `thing:${i}a`, type: "Item", label: `A${i}` });
      nodes.push({ id: `thing:${i}b`, type: "Item", label: `B${i}` });
      items.push({
        kind: "merge_other",
        duplicateId: `thing:${i}a`,
        duplicateLabel: `A${i}`,
        canonicalId: `thing:${i}b`,
        canonicalLabel: `B${i}`,
        nodeType: "Item",
      });
    }
    nodes.push({ id: "person:p1", type: "Person", label: "P1" });
    nodes.push({ id: "person:p2", type: "Person", label: "P2" });
    await s.commitMutation({ nodes, edges: [] });
    await s.enqueueTidyItems(items);
    await s.enqueueTidyItems([person("person:p1", "person:p2")]);
    expect((await s.tidySummary()).waiting).toBe(13);
    const cards = await s.listTidyCards();
    expect(cards).toHaveLength(10);
    expect(cards[0]!.kind).toBe("merge_person");
    expect(cards[0]!.prompt).toBe("Are these the same person?");
  });
});
