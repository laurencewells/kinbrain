import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import type { KinbrainEnv } from "../src/env";
import type { MemoryConsolidationResult } from "../src/ai/memory";
import { describeTidyUp } from "../src/interceptor";

const testEnv: KinbrainEnv = env;

afterEach(async () => {
  await reset();
});

function stubFor(name: string) {
  return testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(name));
}

function consolidation(extra: Partial<MemoryConsolidationResult> = {}): MemoryConsolidationResult {
  return { summary: "Chat about swimming.", durableFacts: [], edges: [], ...extra };
}

describe("wrap-up after a conversation (applyConsolidation)", () => {
  it("reuses existing people, turns tasks into one card, and links the calendar to what it learned", async () => {
    const stub = stubFor("wrapup-basic");
    await stub.commitMutation({ nodes: [{ id: "person:leo", type: "Person", label: "Leo Taylor" }], edges: [] });
    await stub.applyCalendarProposalOps([
      { op: "upsert", id: "cal:swim", kind: "event", title: "Swimming with Dan Price", start_at: "2026-12-08T17:00:00Z" },
    ]);

    const result = await stub.applyConsolidation(
      consolidation({
        durableFacts: [
          { id: "person:leo-taylor", type: "Person", label: "Leo Taylor", attributes: [{ key: "age", value: "6" }] },
          { id: "person:dan-price", type: "Person", label: "Dan Price", attributes: [{ key: "role", value: "swimming coach" }] },
          { id: "task:goggles", type: "Task", label: "Buy Leo new goggles", attributes: [] },
        ],
        edges: [],
      }),
      { sourceId: "ep:1", nowIso: "2026-12-05T10:00:00Z" }
    );

    // "person:leo-taylor" is the existing Leo, not a second one.
    const people = (await stub.listNodes("Person", 50)).map((n) => n.id).sort();
    expect(people).toEqual(["person:dan-price", "person:leo"]);
    expect((await stub.getNodeById("person:leo"))?.props.age).toBe("6");
    // Tasks are never graph nodes: they come back as a to-do proposal.
    expect(await stub.getNodeById("task:goggles")).toBeNull();
    expect(result.staged?.payload.todoProposals).toEqual([{ op: "upsert", title: "Buy Leo new goggles" }]);
    expect(result.staged?.payload.summary).toContain("To-do: Buy Leo new goggles");
    // The new coach is linked to the swimming entry that names him.
    const swim = await stub.getCalendarEventById("cal:swim");
    expect(swim?.links.map((l) => `${l.relation} ${l.node_id}`)).toContain("ATTENDS person:dan-price");
    expect(result.linksAdded).toBeGreaterThan(0);
  });

  it("wrap-up drops an unclear Nadia but keeps the rest", async () => {
    const stub = stubFor("wrapup-unclear");
    await stub.commitMutation({
      nodes: [
        { id: "person:nadia-rowan", type: "Person", label: "Nadia Rowan" },
        { id: "person:nadia-smith", type: "Person", label: "Nadia Smith" },
      ],
      edges: [],
    });
    await stub.applyConsolidation(
      consolidation({
        durableFacts: [
          { id: "person:nadia", type: "Person", label: "Nadia", attributes: [] },
          { id: "pet:rex", type: "Pet", label: "Rex", attributes: [] },
        ],
        edges: [{ source_id: "person:nadia", target_id: "pet:rex", relation: "CARES_FOR", attributes: [] }],
      }),
      { sourceId: "ep:1", nowIso: "2026-12-05T10:00:00Z" }
    );
    expect((await stub.getNodeById("pet:rex"))?.label).toBe("Rex");
    expect((await stub.listNodes("Person", 50)).map((n) => n.id).sort()).toEqual(["person:nadia-rowan", "person:nadia-smith"]);
    expect((await stub.getGraphSnapshot()).edges.filter((e) => e.relation === "CARES_FOR")).toHaveLength(0);
  });

  it("never re-proposes what is already pending or was ignored", async () => {
    const stub = stubFor("wrapup-dedupe");
    const first = await stub.applyConsolidation(
      consolidation({ missedTodoItems: [{ op: "upsert", title: "Book the boiler service" }] as never }),
      { sourceId: "ep:1" }
    );
    expect(first.staged).toBeDefined();
    const again = await stub.applyConsolidation(
      consolidation({ missedTodoItems: [{ op: "upsert", title: "Book the boiler service" }] as never }),
      { sourceId: "ep:2" }
    );
    expect(again.staged).toBeUndefined();
    await stub.ignoreStagedAction(first.staged!.id);
    const third = await stub.applyConsolidation(
      consolidation({ missedTodoItems: [{ op: "upsert", title: "book the boiler service" }] as never }),
      { sourceId: "ep:3" }
    );
    expect(third.staged).toBeUndefined();
  });
});

describe("tidy-up", () => {
  it("silent mode archives old event nodes, expires stale cards and links entries, with no cards", async () => {
    const stub = stubFor("tidy-silent");
    await stub.commitMutation({
      nodes: [
        { id: "person:poppy", type: "Person", label: "Poppy Taylor" },
        { id: "person:lilly", type: "Person", label: "Lilly Taylor" },
        { id: "event:old-bbq", type: "Event", label: "Summer BBQ", props: { date: "2026-08-15" } },
      ],
      edges: [],
    });
    await stub.applyTodoOps([{ op: "upsert", id: "todo:form", title: "Sign Poppy's trip form" }], { actorName: "Test" });
    const past = await stub.stageAction("agent", {
      summary: "Add dentist",
      stakes: "high",
      reason: "test",
      nodes: [],
      edges: [],
      calendarProposals: [{ op: "upsert", id: "cal:dentist", kind: "event", title: "Dentist", start_at: "2026-11-01T09:00:00Z" }],
    });

    const result = await stub.tidyUp({ nowIso: "2026-12-05T10:00:00Z", mode: "silent", gardener: false });
    expect(result.stagedActions).toHaveLength(0);
    expect(result.archived).toBe(1);
    expect(result.expired).toBe(1);
    expect((await stub.getNodeById("event:old-bbq"))?.props.archived).toBe(true);
    expect((await stub.listPendingStagedActions(10)).map((a) => a.id)).not.toContain(past.id);
    const todo = await stub.getTodoById("todo:form");
    expect(todo?.links.map((l) => l.node_id)).toContain("person:poppy");
  });

  it("moves legacy Task nodes into TODOs and hides them from the briefing", async () => {
    const stub = stubFor("tidy-legacy-tasks");
    await stub.commitMutation({
      nodes: [
        { id: "person:poppy", type: "Person", label: "Poppy" },
        { id: "org:st-marys", type: "Organization", label: "St Mary's" },
        { id: "task:pe-kit", type: "Task", label: "Name Poppy's PE kit", props: { due_date: "2026-12-01", notes: "iron-on labels" } },
        { id: "task:old", type: "Task", label: "Book flu jab", props: { status: "done" } },
      ],
      edges: [
        { source_id: "task:pe-kit", target_id: "person:poppy", relation: "ASSIGNED_TO" },
        { source_id: "task:pe-kit", target_id: "org:st-marys", relation: "RELATED_TO" },
      ],
    });

    const result = await stub.tidyUp({ nowIso: "2026-12-05T10:00:00Z", mode: "silent", gardener: false });
    expect(result.tasksMoved).toBe(1);
    const todo = await stub.getTodoById("todo:pe-kit");
    expect(todo).toMatchObject({ title: "Name Poppy's PE kit", due_date: "2026-12-01", assignee_person_id: "person:poppy", status: "open", notes: "iron-on labels" });
    expect(todo?.links.map((l) => l.node_id)).toContain("org:st-marys");
    expect((await stub.getNodeById("task:pe-kit"))?.props).toMatchObject({ archived: true, moved_to: "todo:pe-kit" });
    expect((await stub.getNodeById("task:old"))?.props.archived).toBe(true);
    expect(await stub.getTodoById("todo:old")).toBeNull();

    const briefing = await stub.buildDailyBriefing("2026-12-05T07:30:00Z", { name: "Robin" }, { headsUp: "none" });
    expect(briefing).not.toMatch(/Other Open Tasks|Overdue Tasks:[\s\S]*task:/);

    const again = await stub.tidyUp({ nowIso: "2026-12-06T10:00:00Z", mode: "silent", gardener: false });
    expect(again.tasksMoved).toBe(0);
  });

  it("cards mode asks about duplicates in plain words, caps the cards and respects Ignore", async () => {
    const stub = stubFor("tidy-cards");
    await stub.commitMutation({
      nodes: [
        { id: "person:dave", type: "Person", label: "Dave" },
        { id: "person:dave-the-plumber", type: "Person", label: "Dave the Plumber" },
        { id: "org:sainsburys", type: "Organization", label: "Sainsburys" },
        { id: "org:sainsbury-s", type: "Organization", label: "Sainsbury's" },
      ],
      edges: [],
    });
    const first = await stub.tidyUp({ nowIso: "2026-12-05T10:00:00Z", mode: "cards", gardener: false, maxCards: 1 });
    expect(first.stagedActions).toHaveLength(1);
    expect(first.stagedActions[0]!.payload.summary).toMatch(/^Are ".+" and ".+" the same (person|organisation)\?/);
    expect(first.stagedActions[0]!.payload.summary).not.toMatch(/graph|person:|org:/);

    await stub.ignoreStagedAction(first.stagedActions[0]!.id);
    const second = await stub.tidyUp({ nowIso: "2026-12-05T11:00:00Z", mode: "cards", gardener: false, maxCards: 3 });
    expect(second.stagedActions).toHaveLength(1);
    const asked = (a: { payload: { mergeProposals?: Array<{ duplicateId: string }> } }) => a.payload.mergeProposals?.[0]?.duplicateId;
    expect(asked(second.stagedActions[0]!)).not.toBe(asked(first.stagedActions[0]!));
  });

  it("describes what it did without graph words", () => {
    const text = describeTidyUp({
      linksAdded: 3,
      archived: 1,
      expired: 0,
      learned: { nodes: 2, edges: 1 },
      questions: ["What is the dentist practice called?"],
      stagedActions: [{}],
    });
    expect(text).toContain("joined up the people, places and details");
    expect(text).toContain("connected 3 entries in your calendar and to-dos");
    expect(text).toContain("What is the dentist practice called?");
    expect(text).toContain("Just need you to check:");
    expect(text).not.toMatch(/graph|node/i);
  });
});
