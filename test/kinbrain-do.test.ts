import {
  evictDurableObject,
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { computeNextLocalTimeMs } from "../src/utils/time";

afterEach(async () => {
  await reset();
});

describe("KinbrainDO SQLite graph & isolation", () => {
  it("persists nodes and edges across DO eviction and isolates households", async () => {
    const familyA = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName("family-alpha"));
    const familyB = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName("family-beta"));

    const commitRes = await familyA.commitMutation({
      nodes: [
        {
          id: "person:maya",
          type: "Person",
          label: "Maya",
          props: { role: "child", age: 8 },
        },
        {
          id: "event:soccer-2026-12-10",
          type: "Event",
          label: "Soccer Practice",
          props: { start_time: "2026-12-10T16:30:00Z", location: "West Park" },
        },
      ],
      edges: [
        {
          source_id: "person:maya",
          target_id: "event:soccer-2026-12-10",
          relation: "ATTENDS",
          props: { gear: "cleats" },
        },
      ],
      sourceMsgId: "wamid.test-1",
    });

    expect(commitRes).toEqual({ nodesUpserted: 2, edgesUpserted: 1 });

    // Merge update on canonical Person ID preserves existing properties.
    await familyA.commitMutation({
      nodes: [
        {
          id: "person:maya",
          type: "Person",
          label: "Maya",
          props: { jersey: "14" },
        },
      ],
      edges: [],
    });

    // Evict DO instance to prove persistence comes from SQLite, not memory.
    await evictDurableObject(familyA);

    const snapshotA = await familyA.getGraphSnapshot();
    expect(snapshotA.nodes).toHaveLength(2);
    const maya = snapshotA.nodes.find((n) => n.id === "person:maya");
    expect(maya?.props).toEqual({ role: "child", age: 8, jersey: "14" });
    expect(maya?.source_msg_id).toBe("wamid.test-1");
    expect(snapshotA.edges).toEqual([
      {
        source_id: "person:maya",
        target_id: "event:soccer-2026-12-10",
        relation: "ATTENDS",
        props: { gear: "cleats" },
      },
    ]);

    // Verify household isolation.
    const snapshotB = await familyB.getGraphSnapshot();
    expect(snapshotB.nodes).toHaveLength(0);
    expect(snapshotB.edges).toHaveLength(0);
  });

  it("filters pre-intercept context to Person nodes and upcoming Events", async () => {
    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName("family-context"));

    await stub.commitMutation({
      nodes: [
        { id: "person:alex", type: "Person", label: "Alex", props: {} },
        {
          id: "event:past",
          type: "Event",
          label: "Old Appointment",
          props: { date: "2026-01-01" },
        },
        {
          id: "event:future",
          type: "Event",
          label: "Dentist",
          props: { start_time: "2026-12-20T09:00:00Z" },
        },
        { id: "item:eggs", type: "Item", label: "Eggs", props: {} },
      ],
      edges: [],
    });

    const ctx = await stub.getPreInterceptContext("2026-12-02T12:00:00Z");
    expect(ctx.people.map((p) => p.id)).toEqual(["person:alex"]);
    expect(ctx.upcomingEvents.map((e) => e.id)).toEqual(["event:future"]);
  });

  it("stages high-stakes actions and handles Confirm vs Ignore transitions", async () => {
    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName("family-staging"));

    const stagedConfirm = await stub.stageAction("Jordan", {
      summary: "Move Maya's piano lesson to Thursday 4pm",
      stakes: "high",
      reason: "Schedule change for child",
      nodes: [
        {
          id: "event:piano-2026-12-04",
          type: "Event",
          label: "Piano Lesson",
          props: { start_time: "2026-12-04T16:00:00Z" },
        },
      ],
      edges: [],
      sourceMessageId: "wamid.stage-1",
    });

    // Graph must NOT be mutated while pending.
    let snapshot = await stub.getGraphSnapshot();
    expect(snapshot.nodes).toHaveLength(0);
    expect(snapshot.staged_actions).toHaveLength(1);
    expect(snapshot.staged_actions[0]?.status).toBe("pending");

    // Confirm commits atomically.
    const confirmed = await stub.confirmStagedAction(stagedConfirm.id);
    expect(confirmed.status).toBe("confirmed");

    // Second confirm is idempotent / already_resolved.
    const repeat = await stub.confirmStagedAction(stagedConfirm.id);
    expect(repeat.status).toBe("already_resolved");

    snapshot = await stub.getGraphSnapshot();
    expect(snapshot.nodes).toHaveLength(1);
    expect(snapshot.nodes[0]?.id).toBe("event:piano-2026-12-04");
    expect(snapshot.staged_actions[0]?.status).toBe("confirmed");

    // Ignore leaves graph untouched.
    const stagedIgnore = await stub.stageAction("Jordan", {
      summary: "Buy $900 trampoline",
      stakes: "high",
      reason: "Large purchase",
      nodes: [
        {
          id: "asset:trampoline",
          type: "Asset",
          label: "Trampoline",
          props: { amount: "$900" },
        },
      ],
      edges: [],
    });

    const ignored = await stub.ignoreStagedAction(stagedIgnore.id);
    expect(ignored.status).toBe("ignored");

    snapshot = await stub.getGraphSnapshot();
    expect(snapshot.nodes).toHaveLength(1);
    expect(
      snapshot.staged_actions.find((a) => a.id === stagedIgnore.id)?.status
    ).toBe("ignored");
  });

  it("schedules and executes the 07:30 AM daily briefing alarm and reschedules", async () => {
    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName("family-alarm"));

    await stub.upsertShoppingItem({
      name: "Bananas",
      quantity: "1 bunch",
    });

    await stub.upsertCalendarEvent({
      id: "cal:school-play",
      kind: "event",
      title: "School Play",
      start_at: "2026-12-03T18:00:00Z",
    });

    const briefing = await stub.buildDailyBriefing("2026-12-02T07:30:00Z");
    expect(briefing).toContain("School Play");
    expect(briefing).toContain("Bananas");

    const scheduledMs = await stub.scheduleNextBriefing(
      Date.parse("2026-12-02T06:00:00Z")
    );
    expect(new Date(scheduledMs).toISOString()).toBe("2026-12-02T07:30:00.000Z");

    // Trigger alarm via Workers Vitest helper (no real recipients so no network call).
    const ran = await runDurableObjectAlarm(stub);
    expect(ran).toBe(true);

    // Verify alarm rescheduled for the next day.
    const nextAlarm = await runInDurableObject(stub, async (_instance, state) => {
      return state.storage.getAlarm();
    });
    expect(nextAlarm).not.toBeNull();
    expect(nextAlarm!).toBeGreaterThan(Date.now());
  });
});

describe("07:30 AM timezone scheduling", () => {
  it("rolls over to tomorrow when current time is past 07:30 local", () => {
    const now = Date.parse("2026-12-02T08:00:00Z");
    const next = computeNextLocalTimeMs(now, 7, 30, "UTC");
    expect(new Date(next).toISOString()).toBe("2026-12-03T07:30:00.000Z");
  });

  it("respects IANA timezone offsets", () => {
    // 2026-12-02 is EST (UTC-5): 07:30 America/New_York == 12:30 UTC
    const now = Date.parse("2026-12-02T11:00:00Z");
    const next = computeNextLocalTimeMs(now, 7, 30, "America/New_York");
    expect(new Date(next).toISOString()).toBe("2026-12-02T12:30:00.000Z");
  });
});
