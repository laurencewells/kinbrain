import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { buildGraphShellTools, type AgentToolState } from "../src/ai/tools";
import { looksLikeSameAppointment } from "../src/calendar/sameAppointment";
import type { KinbrainEnv } from "../src/env";
import type { StagedActionPayload } from "../src/graph/types";

/**
 * One appointment, one Confirm (2026-12-09): Rebecca's eye test was also
 * saved as "Rosie's Eye Test" on Monday after a second card asked again.
 */

const testEnv: KinbrainEnv = env;
const TOOL_CTX = { toolCallId: "tc", messages: [], context: {} };
const NOW = "2026-12-08T09:00:00Z";

afterEach(async () => {
  await reset();
});

const JESS = { title: "Adult Eye Test", start_at: "2026-12-10T14:20:00Z", location: "Specsavers Ashby de la Zouch", people: ["rebecca"] };
const LILY = { title: "Rosie's Eye Test", start_at: "2026-12-14T14:20:00Z", location: "Specsavers Ashby", people: ["rosie"] };

describe("looksLikeSameAppointment", () => {
  it("matches the eye test saved for two people on two days at one optician", () => {
    expect(looksLikeSameAppointment(JESS, LILY)).toBe(true);
  });
  it("leaves different places, far-apart days, repeats and different things alone", () => {
    expect(looksLikeSameAppointment(JESS, { ...LILY, location: "Boots Millbrook" })).toBe(false);
    expect(looksLikeSameAppointment(JESS, { ...LILY, start_at: "2026-12-28T14:20:00Z" })).toBe(false);
    expect(looksLikeSameAppointment(JESS, { ...LILY, rrule: "FREQ=WEEKLY" })).toBe(false);
    expect(looksLikeSameAppointment(JESS, { ...LILY, title: "Contact lens fitting" })).toBe(false);
    // Without a place on both, the titles must match word for word.
    expect(looksLikeSameAppointment({ ...JESS, location: null }, { ...LILY, location: null })).toBe(true);
    expect(looksLikeSameAppointment({ ...JESS, title: "Dentist", location: null }, { ...LILY, title: "Dentist checkup", location: null })).toBe(false);
  });
});

async function seed(name: string) {
  const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(name));
  await stub.commitMutation({
    nodes: [
      { id: "person:matthew", type: "Person", label: "Matthew Kendall" },
      { id: "person:rebecca", type: "Person", label: "Rebecca Kendall" },
      { id: "person:rosie", type: "Person", label: "Rosie Kendall" },
    ],
    edges: [{ source_id: "person:rebecca", target_id: "person:rosie", relation: "PARENT_OF" }],
  });
  await stub.registerRecipient({ channel: "telegram", recipientId: "u-1", name: "Matthew", role: "admin", personId: "person:matthew" });
  return stub;
}

const eyeOp = (who: "rebecca" | "rosie", start: string, title = who === "rosie" ? "Rosie's Eye Test" : "Adult Eye Test") => ({
  op: "upsert" as const,
  id: `cal:eye-${who}`,
  kind: "event" as const,
  title,
  start_at: start,
  end_at: start.replace("T14:20", "T14:50"),
  location: "Specsavers Ashby de la Zouch",
  links: [{ node_id: `person:${who}`, relation: "ATTENDS" as const }],
});

const card = (ops: ReturnType<typeof eyeOp>[], extra: Partial<StagedActionPayload> = {}): StagedActionPayload => ({
  summary: "Eye test",
  stakes: "high",
  reason: "test",
  nodes: [],
  edges: [],
  calendarProposals: ops,
  ...extra,
});

describe("only one Confirm per appointment", () => {
  it("a second card for the same booking (another person, another day) points at the first", async () => {
    const stub = await seed("once-replace");
    const first = await stub.stageAction("Matthew", card([eyeOp("rebecca", "2026-12-10T14:20:00Z")]));
    const second = await stub.stageAction("Matthew", card([eyeOp("rosie", "2026-12-14T14:20:00Z")]));
    // Another person on another day: both stay, and the new card says the other is waiting.
    const pending = await stub.listPendingStagedActions(10);
    expect(pending.map((p) => p.id).sort()).toEqual([first.id, second.id].sort());
    expect(second.payload.summary).toContain("Also waiting for your OK: Adult Eye Test on 2026-12-10 for Rebecca");
  });

  it("never silently drops a sibling's booking at the same place on the same day", async () => {
    const stub = await seed("once-siblings");
    const dentist = (who: "rebecca" | "rosie", start: string) => ({ ...eyeOp(who, start, "Dentist"), id: `cal:dentist-${who}`, location: "Smile Dental" });
    const becca = await stub.stageAction("Matthew", card([dentist("rebecca", "2026-12-10T10:00:00Z")]));
    const rosie = await stub.stageAction("Matthew", card([dentist("rosie", "2026-12-10T10:30:00Z")]));
    const pending = await stub.listPendingStagedActions(10);
    expect(pending.map((p) => p.id).sort()).toEqual([becca.id, rosie.id].sort());
    expect(rosie.payload.summary).toContain("Also waiting for your OK: Dentist on 2026-12-10 for Rebecca");
  });

  it("a same-day correction for the same person replaces the earlier card, and says so", async () => {
    const stub = await seed("once-correction");
    const first = await stub.stageAction("Matthew", card([eyeOp("rebecca", "2026-12-10T14:20:00Z")]));
    const fixed = await stub.stageAction("Matthew", card([eyeOp("rebecca", "2026-12-10T15:20:00Z")]));
    expect((await stub.listPendingStagedActions(10)).map((p) => p.id)).toEqual([fixed.id]);
    expect(fixed.payload.summary).toContain("Replaces the earlier card for Adult Eye Test on 2026-12-10");
    expect((await stub.confirmStagedAction(first.id)).status).toBe("already_resolved");
  });

  it("keeps two sessions for the same person on different days, with a note", async () => {
    const stub = await seed("once-sessions");
    const physio = (start: string) => ({ ...eyeOp("rebecca", start, "Physio"), id: `cal:physio-${start.slice(0, 10)}`, location: "Ashby Physio" });
    const mon = await stub.stageAction("Matthew", card([physio("2026-12-14T09:00:00Z")]));
    const thu = await stub.stageAction("Matthew", card([physio("2026-12-17T09:00:00Z")]));
    expect((await stub.listPendingStagedActions(10)).map((p) => p.id).sort()).toEqual([mon.id, thu.id].sort());
    expect(thu.payload.summary).toContain("Also waiting for your OK: Physio on 2026-12-14 for Rebecca");
  });

  it("the wrap-up still asks about a sibling's slot the same day, and a second session another day", async () => {
    const stub = await seed("once-wrapup-real");
    await stub.applyCalendarProposalOps([{ ...eyeOp("rebecca", "2026-12-10T10:00:00Z", "Dentist"), id: "cal:dentist-becca", location: "Smile Dental" }]);
    const res = await stub.applyConsolidation(
      {
        summary: "Booked the dentist.",
        durableFacts: [],
        edges: [],
        missedCalendarItems: [
          { op: "upsert", id: "cal:dentist-rosie", kind: "event", title: "Dentist", start_at: "2026-12-10T10:30:00Z", location: "Smile Dental", links: [{ node_id: "person:rosie", relation: "ATTENDS" }] },
          { op: "upsert", id: "cal:dentist-becca-2", kind: "event", title: "Dentist", start_at: "2026-12-15T10:00:00Z", location: "Smile Dental", links: [{ node_id: "person:rebecca", relation: "ATTENDS" }] },
        ],
      } as never,
      { sourceId: "wrap-3", nowIso: NOW, proposedBy: "episode-consolidator" }
    );
    expect(res.staged?.payload.calendarProposals?.map((o) => o.id).sort()).toEqual(["cal:dentist-becca-2", "cal:dentist-rosie"]);
  });

  it("keeps an older card that also carries a to-do, and different appointments", async () => {
    const stub = await seed("once-keep");
    const withTodo = await stub.stageAction(
      "Matthew",
      card([eyeOp("rebecca", "2026-12-10T14:20:00Z")], { todoProposals: [{ op: "upsert", title: "Find glasses prescription" }] })
    );
    const dentist = await stub.stageAction("Matthew", card([{ ...eyeOp("rebecca", "2026-12-11T09:00:00Z", "Dentist"), id: "cal:dentist", location: "Smile Dental" }]));
    await stub.stageAction("Matthew", card([eyeOp("rosie", "2026-12-14T14:20:00Z")]));
    const ids = (await stub.listPendingStagedActions(10)).map((p) => p.id);
    expect(ids).toContain(withTodo.id);
    expect(ids).toContain(dentist.id);
    expect(ids).toHaveLength(3);
  });

  it("the wrap-up never asks again about a booking already on the calendar, on another day or for another person", async () => {
    const stub = await seed("once-wrapup");
    await stub.applyCalendarProposalOps([eyeOp("rebecca", "2026-12-10T14:20:00Z")]);
    const res = await stub.applyConsolidation(
      {
        summary: "Talked about eye tests.",
        durableFacts: [],
        edges: [],
        missedCalendarItems: [
          { op: "upsert", id: "cal:rosie-eye", kind: "event", title: "Rosie's Eye Test", start_at: "2026-12-14T14:20:00Z", location: "Specsavers Ashby" },
        ],
      } as never,
      { sourceId: "wrap-1", nowIso: NOW, proposedBy: "episode-consolidator" }
    );
    expect(res.staged).toBeUndefined();
    expect(await stub.listPendingStagedActions(10)).toHaveLength(0);
  });

  it("the wrap-up never asks again about a booking a card already asked about", async () => {
    const stub = await seed("once-wrapup-card");
    await stub.stageAction("Matthew", card([eyeOp("rebecca", "2026-12-10T14:20:00Z")]));
    const res = await stub.applyConsolidation(
      {
        summary: "Talked about eye tests.",
        durableFacts: [],
        edges: [],
        missedCalendarItems: [
          { op: "upsert", id: "cal:eye-test", kind: "event", title: "Eye Test", start_at: "2026-12-14T14:20:00Z", location: "Specsavers" },
        ],
      } as never,
      { sourceId: "wrap-2", nowIso: NOW, proposedBy: "episode-consolidator" }
    );
    expect(res.staged).toBeUndefined();
    expect(await stub.listPendingStagedActions(10)).toHaveLength(1);
  });

  it("the agent's new entry that looks like an existing booking goes back once to check who and when", async () => {
    const stub = await seed("once-agent");
    await stub.applyCalendarProposalOps([eyeOp("rebecca", "2026-12-10T14:20:00Z")]);
    const state: AgentToolState = { stagedProposals: [], committedLowStakes: [], toolCallsUsed: [], multimodalDocReads: 0 };
    const tools = buildGraphShellTools({
      familyId: "once-agent",
      stub,
      env: testEnv,
      messageId: "m-1",
      senderId: "u-1",
      senderName: "Matthew",
      timestamp: NOW,
      approvalMode: "smart",
      state,
      userText: "Specsavers confirmed the eye test for Monday 14 Dec at 2:20pm",
    });
    const args = { summary: "Eye test", reason: "Booking confirmation", operations: [eyeOp("rosie", "2026-12-14T14:20:00Z")], nodes: [], edges: [] };
    const first = (await tools.propose_calendar_change.execute!(args as never, TOOL_CTX)) as { ok: boolean; error?: string };
    expect(first.ok).toBe(false);
    expect(first.error).toContain("already on the calendar on 2026-12-10");
    expect(first.error).toContain("for rebecca");
    expect(first.error).toContain("cal:eye-rebecca");
    expect(state.stagedProposals).toHaveLength(0);
    // A clearly separate second booking can still be insisted on.
    const insisted = (await tools.propose_calendar_change.execute!(args as never, TOOL_CTX)) as { ok: boolean };
    expect(insisted.ok).toBe(true);
  });

  it("the agent doesn't question a sibling's slot the same day", async () => {
    const stub = await seed("once-agent-sibling");
    await stub.applyCalendarProposalOps([{ ...eyeOp("rebecca", "2026-12-10T10:00:00Z", "Dentist"), id: "cal:dentist-becca", location: "Smile Dental" }]);
    const state: AgentToolState = { stagedProposals: [], committedLowStakes: [], toolCallsUsed: [], multimodalDocReads: 0 };
    const tools = buildGraphShellTools({
      familyId: "once-agent-sibling",
      stub,
      env: testEnv,
      messageId: "m-2",
      senderId: "u-1",
      senderName: "Matthew",
      timestamp: NOW,
      approvalMode: "smart",
      state,
      userText: "Rosie's dentist is straight after Rebecca's, 10:30 Thursday",
    });
    const args = {
      summary: "Dentist",
      reason: "Booking",
      operations: [{ ...eyeOp("rosie", "2026-12-10T10:30:00Z", "Dentist"), id: "cal:dentist-rosie", location: "Smile Dental" }],
      nodes: [],
      edges: [],
    };
    const res = (await tools.propose_calendar_change.execute!(args as never, TOOL_CTX)) as { ok: boolean; error?: string };
    expect(res.error ?? "").not.toContain("looks like the same booking");
  });
});
