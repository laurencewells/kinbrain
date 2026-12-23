import { env, runDurableObjectAlarm } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { KinbrainEnv } from "../src/env";
import { buildGraphShellTools, type AgentToolState } from "../src/ai/tools";
import { createApp } from "../src/index";
import { processIncomingMessages } from "../src/interceptor";
import { telegramRoutingKey } from "../src/adapters/telegram";
import type { MessagingAdapter, InteractiveButton } from "../src/adapters/types";
import { computeNextWeeklyLocalTimeMs } from "../src/utils/time";

describe("Automated Graph Hygiene in KinbrainDO (alarm, staged merges/archives & briefings)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("computes the next Sunday 09:00 Europe/London timestamp strictly after nowMs", () => {
    // 2037-12-03 is a Thursday (UTC)
    const thuMs = Date.parse("2037-12-03T11:00:00.000Z");
    const nextSunMs = computeNextWeeklyLocalTimeMs(
      thuMs,
      0, // Sunday
      9,
      0,
      "Europe/London"
    );
    expect(nextSunMs).toBe(Date.parse("2037-12-06T09:00:00.000Z"));

    // If already past Sunday 09:00, advances to next Sunday
    const sunAfternoonMs = Date.parse("2037-12-06T10:00:00.000Z");
    const followingSunMs = computeNextWeeklyLocalTimeMs(
      sunAfternoonMs,
      0,
      9,
      0,
      "Europe/London"
    );
    expect(followingSunMs).toBe(Date.parse("2037-12-13T09:00:00.000Z"));
  });

  it("stages duplicate merge & expired event archive actions, applies them on Confirm, and suppresses ignored pairs", async () => {
    const id = env.KINBRAIN_DO.idFromName("family-hygiene-staged");
    const stub = env.KINBRAIN_DO.get(id);

    await stub.commitMutation({
      nodes: [
        { id: "person:dave", type: "Person", label: "Dave", props: { note: "met Tuesday" } },
        {
          id: "person:dave-the-plumber",
          type: "Person",
          label: "Dave the Plumber",
          props: { phone: "07700900123" },
        },
        { id: "org:sainsburys", type: "Organization", label: "Sainsburys", props: {} },
        { id: "org:sainsbury-s", type: "Organization", label: "Sainsbury's", props: { kind: "grocer" } },
        { id: "asset:boiler", type: "Asset", label: "Worcester Boiler", props: {} },
        {
          id: "event:old-bbq",
          type: "Event",
          label: "Summer BBQ",
          props: { date: "2037-08-15" },
        },
      ],
      edges: [
        {
          source_id: "asset:boiler",
          target_id: "person:dave",
          relation: "SERVICED_BY",
          props: {},
        },
      ],
    });

    const firstRun = await stub.runGraphHygiene({
      nowIso: "2037-12-03T09:00:00.000Z",
    });

    expect(firstRun.report.duplicateMerges).toHaveLength(2);
    expect(firstRun.report.expiredEvents).toHaveLength(1);
    // 2 merge cards + 1 archive card
    expect(firstRun.stagedActions).toHaveLength(3);

    // Re-running immediately should stage 0 new actions because all are already pending.
    const secondRun = await stub.runGraphHygiene({
      nowIso: "2037-12-03T09:05:00.000Z",
    });
    expect(secondRun.stagedActions).toHaveLength(0);

    // Confirm the Dave merge action
    const daveAction = firstRun.stagedActions.find((a) =>
      a.payload.mergeProposals?.some((m) => m.duplicateId === "person:dave")
    );
    expect(daveAction).toBeDefined();
    const confirmedMerge = await stub.confirmStagedAction(daveAction!.id);
    expect(confirmedMerge.status).toBe("confirmed");

    // Confirm the expired Event archive action
    const archiveAction = firstRun.stagedActions.find(
      (a) => (a.payload.archiveNodeIds?.length ?? 0) > 0
    );
    expect(archiveAction).toBeDefined();
    const confirmedArchive = await stub.confirmStagedAction(archiveAction!.id);
    expect(confirmedArchive.status).toBe("confirmed");

    // Ignore the Sainsbury's merge action
    const sainsburysAction = firstRun.stagedActions.find((a) =>
      a.payload.mergeProposals?.some((m) => m.duplicateId === "org:sainsburys")
    );
    expect(sainsburysAction).toBeDefined();
    const ignoredMerge = await stub.ignoreStagedAction(sainsburysAction!.id);
    expect(ignoredMerge.status).toBe("ignored");

    // Verify graph state: person:dave merged into person:dave-the-plumber with repointed edge & merged props
    const snapshot = await stub.getGraphSnapshot();
    expect(snapshot.nodes.find((n) => n.id === "person:dave")).toBeUndefined();
    const mergedDave = snapshot.nodes.find((n) => n.id === "person:dave-the-plumber");
    expect(mergedDave?.props).toMatchObject({
      phone: "07700900123",
      note: "met Tuesday",
    });
    expect(
      snapshot.edges.some(
        (e) =>
          e.source_id === "asset:boiler" &&
          e.target_id === "person:dave-the-plumber" &&
          e.relation === "SERVICED_BY"
      )
    ).toBe(true);

    // Verify old-bbq was archived (not deleted)
    const archivedBbq = snapshot.nodes.find((n) => n.id === "event:old-bbq");
    expect(archivedBbq?.props.archived).toBe(true);

    // Re-running after confirm/ignore should NOT re-propose ignored Sainsbury's pair or archived event
    const thirdRun = await stub.runGraphHygiene({
      nowIso: "2037-12-10T09:00:00.000Z",
    });
    expect(thirdRun.report.duplicateMerges).toHaveLength(0);
    expect(thirdRun.report.expiredEvents).toHaveLength(0);
    expect(thirdRun.stagedActions).toHaveLength(0);
  });

  it("surfaces overdue tasks and expiring asset warranties in buildDailyBriefing", async () => {
    const id = env.KINBRAIN_DO.idFromName("family-hygiene-briefing");
    const stub = env.KINBRAIN_DO.get(id);

    await stub.commitMutation({
      nodes: [
        {
          id: "task:boiler-service",
          type: "Task",
          label: "Book annual boiler service",
          props: { due_date: "2037-11-28", status: "open" },
        },
        {
          id: "asset:dishwasher",
          type: "Asset",
          label: "Bosch Dishwasher",
          props: { warranty_expires: "2037-12-18" },
        },
      ],
      edges: [],
    });

    const briefing = await stub.buildDailyBriefing("2037-12-03T07:30:00.000Z");
    expect(briefing).toContain("\nOverdue\n");
    expect(briefing).toContain("Book annual boiler service");
    expect(briefing).toContain("Bosch Dishwasher");
    expect(briefing).toContain("Fri 18 Dec");
  });

  it("the nightly alarm puts hygiene findings in the tidy queue and sends no chat cards", async () => {
    const id = env.KINBRAIN_DO.idFromName("family-hygiene-alarm");
    const stub = env.KINBRAIN_DO.get(id);

    await stub.registerRecipient(
      { channel: "telegram", recipientId: "111", name: "Admin Dad", role: "admin" },
      "Europe/London"
    );
    await stub.registerRecipient(
      { channel: "telegram", recipientId: "222", name: "Child Leo", role: "child" },
      "Europe/London"
    );

    await stub.commitMutation({
      nodes: [
        { id: "person:dave", type: "Person", label: "Dave", props: {} },
        {
          id: "person:dave-plumber",
          type: "Person",
          label: "Dave the Plumber",
          props: { trade: "plumber" },
        },
      ],
      edges: [],
    });

    // Schedule the nightly run in the past so the alarm runs it without the briefing.
    await stub.scheduleNextTidyQueue(Date.now() - 8 * 24 * 60 * 60 * 1000);

    const sentTelegramCalls: Array<{ chat_id?: string; text?: string }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("api.telegram.org") && init?.body) {
        sentTelegramCalls.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ ok: true, result: { message_id: 42 } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      // The gardener's model call fails; the run carries on without it.
      return new Response("{}", { status: 400 });
    });

    await runDurableObjectAlarm(stub);

    // Nobody is messaged; the duplicate waits in the tidy queue instead.
    expect(sentTelegramCalls).toEqual([]);
    expect(await stub.listPendingStagedActions(10)).toEqual([]);
    const cards = await stub.listTidyCards();
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ kind: "merge_person", prompt: "Are these the same person?" });
    expect(cards[0]!.options?.map((o) => o.label).sort()).toEqual(["Dave", "Dave the Plumber"]);
  });

  it("supports admin /hygiene slash command (zero AI tokens) and /admin/api/household/:id/hygiene endpoints", async () => {
    const familyId = "family-hygiene-cmd-api";
    const testEnv = {
      ...env,
      ADMIN_API_TOKEN: "hygiene-secret-token",
    } as KinbrainEnv;

    await testEnv.USER_ROUTING.put(
      telegramRoutingKey(7001),
      JSON.stringify({ familyId, role: "admin", status: "active" })
    );
    await testEnv.USER_ROUTING.put(
      telegramRoutingKey(7002),
      JSON.stringify({ familyId, role: "member", status: "active" })
    );

    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(familyId));
    await stub.commitMutation({
      nodes: [
        { id: "person:dave", type: "Person", label: "Dave", props: {} },
        {
          id: "person:dave-plumber",
          type: "Person",
          label: "Dave the Plumber",
          props: { trade: "plumber" },
        },
        {
          id: "task:overdue",
          type: "Task",
          label: "Fix garden gate",
          props: { due_date: "2015-11-20", status: "open" },
        },
      ],
      edges: [],
    });

    // 1. Admin API GET preview (read-only)
    const app = createApp();
    const previewRes = await app.fetch(
      new Request(`https://kinbrain.test/admin/api/household/${familyId}/hygiene`, {
        headers: { Authorization: "Bearer hygiene-secret-token" },
      }),
      testEnv
    );
    expect(previewRes.status).toBe(200);
    const previewBody = (await previewRes.json()) as {
      report: { duplicateMerges: unknown[]; overdueTasks: unknown[] };
    };
    expect(previewBody.report.duplicateMerges).toHaveLength(1);
    expect(previewBody.report.overdueTasks).toHaveLength(1);

    // 2. Non-admin /hygiene is rejected
    const sentTexts: Array<{ to: string; body: string }> = [];
    const sentButtons: Array<{
      to: string;
      body: string;
      buttons: InteractiveButton[];
    }> = [];
    const adapter: MessagingAdapter = {
      channel: "telegram",
      async verifySignature() {
        return true;
      },
      parseIncoming() {
        return [];
      },
      async sendText(to, body) {
        sentTexts.push({ to, body });
      },
      async sendInteractiveButtons(to, body, buttons) {
        sentButtons.push({ to, body, buttons });
      },
    };

    await processIncomingMessages(
      [
        {
          channel: "telegram",
          messageId: "m-member",
          senderId: "7002",
          routingKey: telegramRoutingKey(7002),
          senderName: "Member",
          timestamp: "2037-12-03T10:00:00.000Z",
          text: "/hygiene",
        },
      ],
      testEnv,
      { adapter }
    );
    expect(sentTexts[0]?.body.toLowerCase()).toContain("disabled in chat");
    expect(sentButtons).toHaveLength(0);

    // 3. Admin API POST /hygiene/run stages merges (and second run is idempotent)
    const runRes1 = await app.fetch(
      new Request(
        `https://kinbrain.test/admin/api/household/${familyId}/hygiene/run`,
        {
          method: "POST",
          headers: { Authorization: "Bearer hygiene-secret-token" },
        }
      ),
      testEnv
    );
    expect(runRes1.status).toBe(200);
    const runBody1 = (await runRes1.json()) as { ok: boolean; stagedCount: number };
    expect(runBody1.ok).toBe(true);
    expect(runBody1.stagedCount).toBe(1);

    // 4. Admin API POST /hygiene/run is idempotent after staging
    const runRes = await app.fetch(
      new Request(
        `https://kinbrain.test/admin/api/household/${familyId}/hygiene/run`,
        {
          method: "POST",
          headers: { Authorization: "Bearer hygiene-secret-token" },
        }
      ),
      testEnv
    );
    expect(runRes.status).toBe(200);
    const runBody = (await runRes.json()) as { ok: boolean; stagedCount: number };
    expect(runBody.ok).toBe(true);
    expect(runBody.stagedCount).toBe(0);
  });

  it("prevents duplicate calendar events in propose_calendar_change and merges existing calendar duplicates via hygiene", async () => {
    const familyId = "family-hygiene-cal-dedup";
    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName(familyId));

    // Seed an existing all-day event and a separate timed event
    await stub.upsertCalendarEvent({
      id: "cal:leo-swimming-2037-12-12",
      kind: "event",
      title: "Leo Swimming",
      start_at: "2037-12-12T10:00:00Z",
      end_at: "2037-12-12T11:00:00Z",
      all_day: false,
      location: "Leisure Centre",
    });

    const state: AgentToolState = {
      stagedProposals: [],
      committedLowStakes: [],
      toolCallsUsed: [],
      multimodalDocReads: 0,
    };
    const tools = buildGraphShellTools({
      familyId,
      stub,
      env,
      senderId: "7001",
      senderName: "Dad",
      messageId: "msg-dup-1",
      timestamp: "2037-12-03T10:00:00.000Z",
      approvalMode: "smart",
      state,
    });

    // 1. Exact/near-identical duplicate with a slightly different title ("Swimming" vs "Leo Swimming")
    //    and no new details -> returns already_exists and stages NOTHING!
    const dupResult = (await tools.propose_calendar_change.execute!(
      {
        summary: "Add Leo's swimming on Dec 12",
        reason: "User mentioned swimming",
        operations: [
          {
            op: "upsert",
            kind: "event",
            title: "Swimming",
            start_at: "2037-12-12T10:00:00Z",
          },
        ],
      },
      { toolCallId: "tc-1", messages: [], context: {} }
    )) as { ok: boolean; status: string; existingEventId?: string };

    expect(dupResult.ok).toBe(true);
    expect(dupResult.status).toBe("already_exists");
    expect(dupResult.existingEventId).toBe("cal:leo-swimming-2037-12-12");
    expect(state.stagedProposals).toHaveLength(0);

    // 2. Same event with NEW details (e.g. notes) -> retargets existing cal: ID instead of creating a duplicate!
    const enrichResult = (await tools.propose_calendar_change.execute!(
      {
        summary: "Add goggles note to swimming",
        reason: "User added kit reminder",
        operations: [
          {
            op: "upsert",
            kind: "event",
            title: "Swimming Lesson",
            start_at: "2037-12-12T10:00:00Z",
            notes: "Bring spare goggles",
          },
        ],
      },
      { toolCallId: "tc-2", messages: [], context: {} }
    )) as { ok: boolean; status: string; actionId?: string };

    expect(enrichResult.ok).toBe(true);
    expect(enrichResult.status).toBe("pending_confirmation");
    expect(state.stagedProposals).toHaveLength(1);
    expect(state.stagedProposals[0]!.summary).toContain("cal:leo-swimming-2037-12-12");

    // Confirming updates the EXISTING event in place rather than creating a 2nd row!
    await stub.confirmStagedAction(enrichResult.actionId!);
    const afterEnrich = await stub.listCalendarEvents({ includeCancelled: false });
    expect(afterEnrich).toHaveLength(1);
    expect(afterEnrich[0]!.id).toBe("cal:leo-swimming-2037-12-12");
    expect(afterEnrich[0]!.notes).toBe("Bring spare goggles");

    // 3. Pre-existing calendar duplicates in SQLite are caught & merged by runGraphHygiene()
    await stub.upsertCalendarEvent({
      id: "cal:dentist-allday-2037-12-15",
      kind: "event",
      title: "Dentist",
      start_at: "2037-12-15",
      all_day: true,
      notes: "Remember NHS card",
    });
    await stub.upsertCalendarEvent({
      id: "cal:dentist-appointment-2037-12-15",
      kind: "event",
      title: "Dentist Appointment",
      start_at: "2037-12-15T14:00:00Z",
      end_at: "2037-12-15T14:45:00Z",
      all_day: false,
      location: "High St Dental",
    });

    const hygiene = await stub.runGraphHygiene({
      nowIso: "2037-12-03T09:00:00.000Z",
    });
    expect(hygiene.report.duplicateCalendarEvents).toHaveLength(1);
    const calMergeAction = hygiene.stagedActions.find(
      (a) => (a.payload.calendarMergeProposals?.length ?? 0) > 0
    );
    expect(calMergeAction).toBeDefined();

    await stub.confirmStagedAction(calMergeAction!.id);
    const afterMerge = await stub.listCalendarEvents({ includeCancelled: false });
    const dentistEvents = afterMerge.filter((e) => e.start_at.startsWith("2037-12-15"));
    expect(dentistEvents).toHaveLength(1);
    expect(dentistEvents[0]!.id).toBe("cal:dentist-appointment-2037-12-15");
    // Duplicate's non-empty notes were preserved onto the canonical event!
    expect(dentistEvents[0]!.notes).toBe("Remember NHS card");
  });

  it("surfaces overdue and report-only duplicate TODOs in hygiene without staging merge cards or duplicating them in buildDailyBriefing", async () => {
    const familyId = "family-hygiene-todos-do";
    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName(familyId));

    await stub.commitMutation({
      nodes: [
        { id: "person:rob", type: "Person", label: "Rob", props: {} },
        { id: "person:poppy", type: "Person", label: "Poppy", props: {} },
      ],
      edges: [],
    });

    await stub.applyTodoOps(
      [
        {
          op: "upsert",
          id: "todo:rob-overdue-tax",
          title: "File self assessment",
          assignee_person_id: "person:rob",
          due_date: "2037-11-30",
        },
        {
          op: "upsert",
          id: "todo:take-bottles-out",
          title: "Take bottles out",
          assignee_person_id: "person:rob",
        },
        {
          op: "upsert",
          id: "todo:take-the-bottles-out",
          title: "Take the bottles out",
          assignee_person_id: "person:rob",
        },
        {
          op: "upsert",
          id: "todo:rob-passport",
          title: "Pack passport",
          assignee_person_id: "person:rob",
        },
        {
          op: "upsert",
          id: "todo:poppy-passport",
          title: "Pack passport",
          assignee_person_id: "person:poppy",
        },
      ],
      {
        actorName: "Rob",
        actorPersonId: "person:rob",
        nowIso: "2037-12-01T09:00:00.000Z",
      }
    );

    const { report, stagedActions } = await stub.runGraphHygiene({
      nowIso: "2037-12-03T09:00:00.000Z",
    });

    expect(report.overdueTasks).toHaveLength(1);
    expect(report.overdueTasks[0]).toMatchObject({
      nodeId: "todo:rob-overdue-tax",
      label: "File self assessment",
      dueDate: "2037-11-30",
      daysOverdue: 3,
      assignee: "Rob",
    });

    expect(report.duplicateTodos).toHaveLength(1);
    expect(report.duplicateTodos[0]!.assigneeLabel).toBe("Rob");
    // Report-only: zero staged merge cards for duplicate TODOs
    expect(stagedActions).toHaveLength(0);

    // Daily briefing renders overdue TODO under Your TODOs, NOT under Legacy Overdue Tasks
    const briefing = await stub.buildDailyBriefing("2037-12-03T07:30:00.000Z", {
      name: "Rob",
      personId: "person:rob",
    });
    expect(briefing).toContain("\nTo do\n");
    expect(briefing).toContain("File self assessment (due Mon 30 Nov, 3 days overdue)");
    expect(briefing).not.toContain("\nOverdue\n");
  });
});
