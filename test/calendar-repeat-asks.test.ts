import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import type { KinbrainEnv } from "../src/env";
import type { StagedActionPayload } from "../src/graph/types";

/**
 * A date already on the calendar was asked about again in other words, and
 * tapping Confirm saved a second copy.
 */
const testEnv: KinbrainEnv = env;
const NOW = "2037-11-16T09:00:00Z";

afterEach(async () => {
  await reset();
});

const stubFor = (name: string) => testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(name));

const ev = (id: string, title: string, start: string, people: string[] = []) => ({
  op: "upsert" as const,
  id,
  kind: "event" as const,
  title,
  start_at: start,
  links: people.map((p) => ({ node_id: `person:${p}`, relation: "ATTENDS" as const })),
});

const card = (ops: ReturnType<typeof ev>[]): StagedActionPayload => ({
  summary: "Add to calendar",
  stakes: "high",
  reason: "test",
  nodes: [],
  edges: [],
  calendarProposals: ops,
});

const wrapUp = (stub: ReturnType<typeof stubFor>, items: unknown[]) =>
  stub.applyConsolidation(
    { summary: "Chat.", durableFacts: [], edges: [], missedCalendarItems: items } as never,
    { sourceId: "wrap", nowIso: NOW, proposedBy: "episode-consolidator" }
  );

describe("the wrap-up does not ask again about a saved date in other words", () => {
  for (const [saved, again] of [
    ["Piano Lesson 45mins (Robin Hale)", "Piano Lesson with Robin Hale"],
    ["Sparkle Maids Cleaning", "Sparkle Maids House Clean"],
    ["Sparkle Maids Cleaning", "Cleaners (Sparkle Maids)"],
  ] as const) {
    it(`"${again}" is "${saved}"`, async () => {
      const stub = stubFor(`wrap-${again}`);
      await stub.applyCalendarProposalOps([ev("cal:saved", saved, "2037-11-19T10:15:00.000Z")]);
      const res = await wrapUp(stub, [{ op: "upsert", kind: "event", title: again, start_at: "2037-11-19T10:15:00", timezone: "Europe/London" }]);
      expect(res.staged).toBeUndefined();
    });
  }

  it("nor about something already saved as a to-do for that day", async () => {
    const stub = stubFor("wrap-todo");
    await stub.applyTodoOps([{ op: "upsert", title: "Roofer visit (patch & seal flashing)", due_date: "2037-11-24" }], { actorName: "Viv" });
    const res = await wrapUp(stub, [{ op: "upsert", kind: "event", title: "Roofer - Patch and seal flashing", start_at: "2037-11-24T09:00:00", timezone: "Europe/London" }]);
    expect(res.staged).toBeUndefined();
  });

  // A job to do for or about an event is not the event: skipping these hid the event itself.
  for (const [todo, event] of [
    ["Order a cake for the Harbour Club quiz night", "Harbour Club Quiz Night"],
    ["Leave a key out for the Sparkle Maids cleaners", "Cleaners (Sparkle Maids)"],
    ["Pay Sparkle Maids cleaning", "Sparkle Maids Cleaning"],
    ["Call the dentist", "Dentist"],
  ] as const) {
    it(`still asks about "${event}" when the to-do is "${todo}"`, async () => {
      const stub = stubFor(`wrap-todo-${todo}`);
      await stub.applyTodoOps([{ op: "upsert", title: todo, due_date: "2037-12-18" }], { actorName: "Viv" });
      const res = await wrapUp(stub, [{ op: "upsert", kind: "event", title: event, start_at: "2037-12-18T19:00:00", timezone: "Europe/London" }]);
      expect(res.staged?.payload.calendarProposals?.map((o) => (o as { title: string }).title)).toEqual([event]);
    });
  }

  it("but not when the event only adds detail to the to-do", async () => {
    const stub = stubFor("wrap-todo-detail");
    await stub.applyTodoOps([{ op: "upsert", title: "Boiler service", due_date: "2037-12-18" }], { actorName: "Viv" });
    const res = await wrapUp(stub, [{ op: "upsert", kind: "event", title: "Boiler Service (Northfield Heating)", start_at: "2037-12-18T09:00:00", timezone: "Europe/London" }]);
    expect(res.staged).toBeUndefined();
  });

  it("still asks about a different booking at the same time", async () => {
    const stub = stubFor("wrap-different");
    await stub.applyCalendarProposalOps([ev("cal:a", "Hair Salon: Priya", "2037-11-23T09:00:00.000Z")]);
    const res = await wrapUp(stub, [{ op: "upsert", kind: "event", title: "Hair Salon: Omar", start_at: "2037-11-23T09:00:00", timezone: "Europe/London" }]);
    expect(res.staged).toBeDefined();
  });

  it("saves a summer time as UTC, like the chat does", async () => {
    const stub = stubFor("wrap-summer");
    const res = await wrapUp(stub, [{ op: "upsert", kind: "event", title: "Boiler service", start_at: "2038-06-08T10:00:00", timezone: "Europe/London" }]);
    expect((res.staged!.payload.calendarProposals![0] as { start_at: string }).start_at).toBe("2038-06-08T09:00:00.000Z");
  });
});

describe("confirming a card never saves a second copy", () => {
  it("when an older card for the same booking was already confirmed", async () => {
    const stub = stubFor("confirm-twice");
    const a = await stub.stageAction("Viv", card([ev("cal:cleaners-sparkle", "Cleaners (Sparkle Maids)", "2037-11-19T10:15:00.000Z")]));
    const b = await stub.stageAction("Alex", card([ev("cal:sparkle-cleaning", "Sparkle Maids Cleaning", "2037-11-19T10:15:00.000Z")]));
    await stub.confirmStagedAction(b.id);
    await stub.confirmStagedAction(a.id);
    const events = await stub.listCalendarEvents({ includeCancelled: false });
    expect(events.map((e) => e.title)).toEqual(["Sparkle Maids Cleaning"]);
  });

  it("but keeps two people's appointments and different bookings at the same time", async () => {
    const stub = stubFor("confirm-distinct");
    await stub.commitMutation({
      nodes: [
        { id: "person:viv", type: "Person", label: "Viv Hale" },
        { id: "person:alex", type: "Person", label: "Alex Hale" },
      ],
      edges: [],
    });
    await stub.applyCalendarProposalOps([
      ev("cal:dentist-viv", "Dentist", "2037-11-19T10:00:00.000Z", ["viv"]),
      ev("cal:priya", "Hair Salon: Priya", "2037-11-19T10:00:00.000Z"),
    ]);
    const c = await stub.stageAction(
      "Viv",
      card([
        ev("cal:dentist-alex", "Dentist", "2037-11-19T10:00:00.000Z", ["alex"]),
        ev("cal:omar", "Hair Salon: Omar", "2037-11-19T10:00:00.000Z"),
        ev("cal:dentist-viv-2", "Dentist", "2037-11-19T16:00:00.000Z", ["viv"]),
      ])
    );
    await stub.confirmStagedAction(c.id);
    expect(await stub.listCalendarEvents({ includeCancelled: false })).toHaveLength(5);
  });
});
