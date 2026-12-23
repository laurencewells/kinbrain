import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { buildGraphShellTools, type AgentToolState } from "../src/ai/tools";
import type { KinbrainEnv } from "../src/env";

const testEnv: KinbrainEnv = env;

function makeState(): AgentToolState {
  return {
    stagedProposals: [],
    committedLowStakes: [],
    toolCallsUsed: [],
    multimodalDocReads: 0,
  };
}

afterEach(async () => {
  await reset();
});

describe("Calendar agent tools, safety/undo guardrails & calendar-backed briefings", () => {
  it("exposes list_calendar and check_availability tools that expand routines and detect overlaps", async () => {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("cal-agent-1"));
    await stub.commitMutation({
      nodes: [{ id: "person:leo", type: "Person", label: "Leo" }],
      edges: [],
    });
    await stub.upsertCalendarEvent({
      id: "cal:football",
      kind: "routine",
      title: "Football Practice",
      start_at: "2037-12-03T17:00:00Z",
      end_at: "2037-12-03T18:00:00Z",
      timezone: "Europe/London",
      rrule: "FREQ=WEEKLY;BYDAY=TH",
      links: [{ node_id: "person:leo", relation: "ATTENDS" }],
    });

    const state = makeState();
    const tools = buildGraphShellTools({
      familyId: "cal-agent-1",
      stub,
      env: testEnv,
      messageId: "m-1",
      senderId: "u-1",
      senderName: "Robin",
      timestamp: "2037-12-03T09:00:00Z",
      approvalMode: "smart",
      state,
    });

    const listRes = (await tools.list_calendar.execute!(
      { from: "2037-12-01", to: "2037-12-18" },
      { toolCallId: "tc-lc", messages: [], context: {} }
    )) as unknown as { count: number; occurrences: Array<{ id: string; when: string }> };
    expect(listRes.count).toBe(3);

    const availRes = (await tools.check_availability.execute!(
      { startAt: "2037-12-10T17:30:00Z", endAt: "2037-12-10T18:30:00Z" },
      { toolCallId: "tc-av", messages: [], context: {} }
    )) as unknown as { available: boolean; conflicts: Array<{ id: string; when: string; repeats: string }> };
    expect(availRes.available).toBe(false);
    expect(availRes.conflicts[0]).toMatchObject({ id: "cal:football", when: "Thu 2037-12-10 17:00-18:00", repeats: "weekly Thu" });
  });

  it("stages propose_calendar_change in smart mode with Old->New diffs and overlap warnings, and commits on Confirm", async () => {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("cal-agent-2"));
    await stub.commitMutation({
      nodes: [
        { id: "person:leo", type: "Person", label: "Leo" },
        { id: "person:robin", type: "Person", label: "Robin" },
      ],
      edges: [],
    });
    await stub.upsertCalendarEvent({
      id: "cal:dentist",
      kind: "event",
      title: "Dentist",
      start_at: "2037-12-10T10:00:00Z",
      end_at: "2037-12-10T11:00:00Z",
      timezone: "Europe/London",
    });
    await stub.upsertCalendarEvent({
      id: "cal:vet",
      kind: "event",
      title: "Vet Checkup",
      start_at: "2037-12-10T14:00:00Z",
      end_at: "2037-12-10T15:00:00Z",
      timezone: "Europe/London",
    });

    const state = makeState();
    const tools = buildGraphShellTools({
      familyId: "cal-agent-2",
      stub,
      env: testEnv,
      messageId: "m-2",
      senderId: "u-1",
      senderName: "Robin",
      timestamp: "2037-12-03T09:00:00Z",
      approvalMode: "smart",
      state,
    });

    // Reschedule Dentist into Vet's slot -> should include Old -> New diff AND overlap warning
    const res = (await tools.propose_calendar_change.execute!(
      {
        summary: "Move Dentist to 14:30",
        reason: "Clinic asked to move",
        operations: [
          {
            op: "reschedule",
            id: "cal:dentist",
            start_at: "2037-12-10T14:30:00Z",
            end_at: "2037-12-10T15:30:00Z",
          },
        ],
      },
      { toolCallId: "tc-resched", messages: [], context: {} }
    )) as { ok: boolean; status: string; actionId?: string; warnings?: string[] };

    expect(res.ok).toBe(true);
    expect(res.status).toBe("pending_confirmation");
    expect(state.stagedProposals).toHaveLength(1);
    const stagedSummary = state.stagedProposals[0]!.summary;
    expect(stagedSummary).toContain("2037-12-10T10:00:00Z");
    expect(stagedSummary).toContain("2037-12-10T14:30:00Z");
    expect(stagedSummary).toContain("Vet Checkup");

    // Confirm commits the reschedule
    await stub.confirmStagedAction(res.actionId!);
    const updated = await stub.getCalendarEventById("cal:dentist");
    expect(updated?.start_at).toBe("2037-12-10T14:30:00Z");
  });

  it("in relaxed mode auto-commits clean events with Undo, while still staging cancellations, supersedes, overlaps, and Account writes", async () => {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("cal-agent-3"));
    await stub.commitMutation({
      nodes: [{ id: "person:robin", type: "Person", label: "Robin" }],
      edges: [],
    });

    const state = makeState();
    const tools = buildGraphShellTools({
      familyId: "cal-agent-3",
      stub,
      env: testEnv,
      messageId: "m-3",
      senderId: "u-1",
      senderName: "Robin",
      timestamp: "2037-12-03T09:00:00Z",
      approvalMode: "relaxed",
      state,
    });

    // 1. Clean non-conflicting creation -> auto-commits with mutationId
    const clean = (await tools.propose_calendar_change.execute!(
      {
        summary: "Added Coffee Catchup",
        reason: "New social plan",
        operations: [
          {
            op: "upsert",
            id: "cal:coffee",
            kind: "event",
            title: "Coffee Catchup",
            start_at: "2037-12-15T10:00:00Z",
            end_at: "2037-12-15T11:00:00Z",
          },
        ],
      },
      { toolCallId: "tc-rel-1", messages: [], context: {} }
    )) as { ok: boolean; status: string; mutationId?: string };

    expect(clean.ok).toBe(true);
    expect(clean.status).toBe("committed");
    expect(clean.mutationId).toBeTruthy();
    expect(await stub.getCalendarEventById("cal:coffee")).not.toBeNull();

    // 2. Overlapping slot in relaxed mode -> STILL staged!
    const overlap = (await tools.propose_calendar_change.execute!(
      {
        summary: "Book Haircut at 10:30",
        reason: "Appointment",
        operations: [
          {
            op: "upsert",
            id: "cal:haircut",
            kind: "event",
            title: "Haircut",
            start_at: "2037-12-15T10:30:00Z",
            end_at: "2037-12-15T11:30:00Z",
          },
        ],
      },
      { toolCallId: "tc-rel-2", messages: [], context: {} }
    )) as { ok: boolean; status: string };
    expect(overlap.status).toBe("pending_confirmation");
    expect(await stub.getCalendarEventById("cal:haircut")).toBeNull();

    // 3. Cancellation in relaxed mode -> STILL staged!
    const cancel = (await tools.propose_calendar_change.execute!(
      {
        summary: "Cancel Coffee Catchup",
        reason: "User cancelled",
        operations: [{ op: "cancel", id: "cal:coffee", reason: "Sick" }],
      },
      { toolCallId: "tc-rel-3", messages: [], context: {} }
    )) as { ok: boolean; status: string };
    expect(cancel.status).toBe("pending_confirmation");
    expect((await stub.getCalendarEventById("cal:coffee"))?.status).toBe("confirmed");

    // 4. supersedes_id in relaxed mode -> STILL staged!
    const sup = (await tools.propose_calendar_change.execute!(
      {
        summary: "Replace Coffee with Lunch",
        reason: "Replacement",
        operations: [
          {
            op: "upsert",
            id: "cal:lunch",
            kind: "event",
            title: "Lunch",
            start_at: "2037-12-16T12:00:00Z",
            end_at: "2037-12-16T13:00:00Z",
            supersedes_id: "cal:coffee",
          },
        ],
      },
      { toolCallId: "tc-rel-4", messages: [], context: {} }
    )) as { ok: boolean; status: string };
    expect(sup.status).toBe("pending_confirmation");

    // 5. Bundled Account node in relaxed mode -> STILL staged!
    const bundledAccount = (await tools.propose_calendar_change.execute!(
      {
        summary: "Add Insurance Renewal deadline",
        reason: "Renewal",
        operations: [
          {
            op: "upsert",
            id: "cal:ins-renewal",
            kind: "deadline",
            title: "Home Insurance Renewal",
            start_at: "2037-12-20",
            all_day: true,
          },
        ],
        nodes: [
          {
            id: "account:home-ins",
            type: "Account",
            label: "Home Insurance",
            attributes: [{ key: "amount", value: "£450" }],
          },
        ],
      },
      { toolCallId: "tc-rel-5", messages: [], context: {} }
    )) as { ok: boolean; status: string };
    expect(bundledAccount.status).toBe("pending_confirmation");

    // Undo reverses the clean auto-commit
    const undone = await stub.undoMutation(clean.mutationId!, "robin");
    expect(undone.status).toBe("undone");
    expect(await stub.getCalendarEventById("cal:coffee")).toBeNull();
  });

  it("auto-converts stray Event/Routine nodes in propose_high_stakes into calendarProposals", async () => {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("cal-agent-4"));
    await stub.commitMutation({
      nodes: [{ id: "person:leo", type: "Person", label: "Leo" }],
      edges: [],
    });

    const state = makeState();
    const tools = buildGraphShellTools({
      familyId: "cal-agent-4",
      stub,
      env: testEnv,
      messageId: "m-4",
      senderId: "u-1",
      senderName: "Robin",
      timestamp: "2037-12-03T09:00:00Z",
      approvalMode: "smart",
      state,
    });

    const res = (await tools.propose_high_stakes.execute!(
      {
        summary: "Book Leo Swimming Lesson",
        reason: "Schedule event",
        nodes: [
          {
            id: "event:swimming-2037-12-12",
            type: "Event",
            label: "Swimming Lesson",
            attributes: [
              { key: "start_time", value: "2037-12-12T09:00:00Z" },
              { key: "location", value: "Leisure Centre" },
            ],
          },
          {
            id: "asset:goggles",
            type: "Asset",
            label: "Goggles",
            attributes: [],
          },
        ],
        edges: [
          {
            source_id: "person:leo",
            target_id: "event:swimming-2037-12-12",
            relation: "ATTENDS",
            attributes: [],
          },
          {
            source_id: "event:swimming-2037-12-12",
            target_id: "asset:goggles",
            relation: "REQUIRES",
            attributes: [],
          },
        ],
      },
      { toolCallId: "tc-stray", messages: [], context: {} }
    )) as { ok: boolean; actionId?: string };

    expect(res.ok).toBe(true);
    const stagedPayload = state.stagedProposals[0]!.staged.payload;
    // Event node was converted out of nodes into calendarProposals!
    expect(stagedPayload.nodes.some((n) => n.type === "Event")).toBe(false);
    expect(stagedPayload.nodes.some((n) => n.id === "asset:goggles")).toBe(true);
    expect(stagedPayload.calendarProposals).toHaveLength(1);

    await stub.confirmStagedAction(res.actionId!);
    const cal = await stub.getCalendarEventById("cal:swimming-2037-12-12");
    expect(cal?.title).toBe("Swimming Lesson");
    expect(cal?.links.some((l) => l.node_id === "person:leo" && l.relation === "ATTENDS")).toBe(true);
    expect(cal?.links.some((l) => l.node_id === "asset:goggles" && l.relation === "REQUIRES")).toBe(true);
    expect(await stub.getNodeById("event:swimming-2037-12-12")).toBeNull();
  });

  it("builds personalized daily briefings directly from calendar_events and calendar_links", async () => {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("cal-agent-5"));
    await stub.commitMutation({
      nodes: [
        { id: "person:robin", type: "Person", label: "Robin Hartley" },
        { id: "person:leo", type: "Person", label: "Leo" },
        { id: "item:shin-pads", type: "Item", label: "Shin Pads" },
        {
          id: "doc:club-flyer",
          type: "Document",
          label: "Club Flyer",
          props: { filename: "club-flyer.pdf" },
        },
        { id: "vehicle:volvo-xc60", type: "Vehicle", label: "Volvo XC60" },
      ],
      edges: [],
    });

    await stub.upsertCalendarEvent({
      id: "cal:football-routine",
      kind: "routine",
      title: "Football Practice",
      start_at: "2037-12-03T17:00:00Z",
      end_at: "2037-12-03T18:00:00Z",
      timezone: "Europe/London",
      rrule: "FREQ=WEEKLY;BYDAY=TH",
      links: [
        { node_id: "person:robin", relation: "DRIVES_TO" },
        { node_id: "person:leo", relation: "ATTENDS" },
        { node_id: "item:shin-pads", relation: "REQUIRES" },
        { node_id: "doc:club-flyer", relation: "PROVES" },
      ],
    });

    await stub.upsertCalendarEvent({
      id: "cal:volvo-mot",
      kind: "deadline",
      title: "MOT Due",
      start_at: "2037-12-15",
      all_day: true,
      timezone: "Europe/London",
      links: [{ node_id: "vehicle:volvo-xc60", relation: "ABOUT" }],
    });

    // 2037-12-03 is a Thursday
    const briefing = await stub.buildDailyBriefing("2037-12-03T07:30:00Z", {
      name: "Robin",
    });

    expect(briefing).toContain("Morning Robin, it's");
    expect(briefing).toContain("Football Practice");
    expect(briefing).toContain("you're driving");
    expect(briefing).toContain("bring Shin Pads");
    expect(briefing).toContain("from club-flyer.pdf");
    expect(briefing).toContain("Volvo XC60");
    expect(briefing).toContain("MOT Due");
    expect(briefing).toContain("Tue 15 Dec");
    expect(briefing).toContain("Thursday 3 December");
    expect(briefing).not.toMatch(/\d{4}-\d{2}-\d{2}/);

    // Agents (MCP) get exact ISO dates instead.
    const iso = await stub.buildDailyBriefing(
      "2037-12-03T07:30:00Z",
      { name: "Robin" },
      { dates: "iso" }
    );
    expect(iso).toContain("2037-12-15");
  });
});
