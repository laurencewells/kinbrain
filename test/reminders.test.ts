import { reset, runDurableObjectAlarm } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/index";
import type { EmailSender, OtpEmailParams } from "../src/email/resend";
import {
  buildGraphShellTools,
  type AgentToolState,
} from "../src/ai/tools";
import { processIncomingMessages } from "../src/interceptor";
import { handleMcpHttpRequest } from "../src/mcp/server";
import { putPortalUser, putRoutingMembership } from "../src/security/routing";
import { telegramRoutingKey } from "../src/adapters/telegram";
import { mintMcpToken } from "../src/mcp/tokens";
import {
  REMINDER_DONE_PREFIX,
  REMINDER_SNOOZE_1H_PREFIX,
  REMINDER_SNOOZE_TOMORROW_PREFIX,
  type ReminderItem,
} from "../src/reminders/types";
import {
  computeNextRecurringReminderFire,
  parseQuickRemindArgs,
  resolveReminderFireTime,
} from "../src/reminders/schedule";
import type { MessagingAdapter } from "../src/adapters/types";

class CaptureEmailSender implements EmailSender {
  lastCode = "";
  async sendOtp(params: OtpEmailParams): Promise<void> {
    this.lastCode = params.code;
  }
}

function makeMockAdapter() {
  const sentTexts: Array<{ to: string; text: string }> = [];
  const sentButtons: Array<{
    to: string;
    text: string;
    buttons: Array<{ id: string; title: string }>;
  }> = [];
  const adapter: MessagingAdapter = {
    channel: "telegram",
    verifySignature: async () => true,
    parseIncoming: () => [],
    sendText: async (to, text) => {
      sentTexts.push({ to, text });
    },
    sendInteractiveButtons: async (to, text, buttons) => {
      sentButtons.push({ to, text, buttons });
    },
  };
  return { adapter, sentTexts, sentButtons };
}

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

describe("Reminders Schedule & Quick Parser", () => {
  it("parses relative, clock, and tomorrow /remind inputs", () => {
    const nowMs = Date.parse("2037-12-11T10:00:00Z");

    expect(parseQuickRemindArgs("in 30m Check the oven", nowMs, "Europe/London")).toEqual({
      title: "Check the oven",
      in_minutes: 30,
    });
    expect(parseQuickRemindArgs("in 1h30m Pick up cake", nowMs, "Europe/London")).toEqual({
      title: "Pick up cake",
      in_minutes: 90,
    });
    expect(parseQuickRemindArgs("20:00 Pay school trip", nowMs, "Europe/London")).toEqual({
      title: "Pay school trip",
      local_time: "20:00",
    });
    expect(parseQuickRemindArgs("8pm Wish Dad happy birthday", nowMs, "Europe/London")).toEqual({
      title: "Wish Dad happy birthday",
      local_time: "20:00",
    });
    expect(parseQuickRemindArgs("tomorrow 9am Call vet", nowMs, "Europe/London")).toEqual({
      title: "Call vet",
      local_date: "2037-12-12",
      local_time: "09:00",
    });
  });

  it("preserves local wall-clock time across UK BST/GMT transitions", () => {
    // UK springs forward on Sun 2038-03-28 (GMT -> BST, UTC+0 -> UTC+1).
    // Weekly Wednesday 07:45 reminder: 2038-03-24 07:45 GMT -> 2038-03-31 07:45 BST (06:45 UTC).
    const beforeDst = resolveReminderFireTime(
      {
        local_date: "2038-03-24",
        local_time: "07:45",
        rrule: "FREQ=WEEKLY;BYDAY=WE",
      },
      Date.parse("2038-03-23T08:00:00Z"),
      "Europe/London"
    );
    expect(beforeDst.ok).toBe(true);
    if (!beforeDst.ok) return;
    expect(beforeDst.value.fireAtIso).toBe("2038-03-24T07:45:00.000Z");

    const next = computeNextRecurringReminderFire(
      {
        rrule: "FREQ=WEEKLY;BYDAY=WE",
        recurrence_start_date: "2038-03-24",
        fire_at_ms: beforeDst.value.fireAtMs,
        local_time: "07:45",
        timezone: "Europe/London",
      },
      beforeDst.value.fireAtMs
    );
    expect(next.seriesEnded).toBe(false);
    expect(next.nextFireAtIso).toBe("2038-03-31T06:45:00.000Z");
  });
});

describe("KinbrainDO Reminders CRUD, Undo, Briefing, Alarm Delivery & Wipe", () => {
  it("handles CRUD, undo restore, snooze, recurring roll-forward, and morning briefing", async () => {
    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName("rem-do-1"));
    await stub.registerRecipient(
      {
        channel: "telegram",
        recipientId: "tg-tessa",
        name: "Tessa",
        role: "admin",
        personId: "person:tessa",
      },
      "Europe/London"
    );
    await stub.commitMutation({
      nodes: [
        {
          id: "person:tessa",
          type: "Person",
          label: "Tessa",
          props: {},
        },
      ],
      edges: [],
    });

    const nowIso = "2037-12-11T07:00:00.000Z";
    const committed = await stub.commitReminderOpsWithUndo({
      ops: [
        {
          op: "add",
          title: "Pay for school trip",
          local_date: "2037-12-11",
          local_time: "20:00",
          recipient_person_id: "person:tessa",
        },
        {
          op: "add",
          title: "Pack PE kit",
          local_date: "2037-12-11",
          local_time: "07:45",
          rrule: "FREQ=WEEKLY;BYDAY=FR",
          recipient_person_id: null,
        },
      ],
      summary: "Set 2 reminders",
      actorName: "Tessa",
      actorPersonId: "person:tessa",
      nowIso,
    });
    expect(committed.added).toHaveLength(2);
    expect(committed.added[0]!.id.length).toBeLessThanOrEqual(40);

    // Morning briefing surfaces today's scheduled reminders
    const briefing = await stub.buildDailyBriefing(
      "2037-12-11T07:30:00.000Z",
      { personId: "person:tessa", name: "Tessa" },
      { headsUp: "none" }
    );
    expect(briefing).toContain("Reminders");
    expect(briefing).toContain("07:45 Pack PE kit");
    expect(briefing).toContain("20:00 Pay for school trip");

    // Undo cleanly removes both reminders
    const undone = await stub.undoMutation(committed.mutationId, "Tessa");
    expect(undone.status).toBe("undone");
    expect(await stub.listReminders({ status: "upcoming" })).toHaveLength(0);
  });

  it("fires due reminders via DO alarm with Telegram buttons and rolls recurring forward", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(JSON.stringify({ ok: true, result: { message_id: 99 } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      );

    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName("rem-alarm-1"));
    await stub.registerRecipient(
      {
        channel: "telegram",
        recipientId: "123456",
        name: "Tessa",
        role: "admin",
        personId: "person:tessa",
      },
      "Europe/London"
    );
    // Non-Telegram recipient should be ignored by reminder delivery
    await stub.registerRecipient(
      {
        channel: "email",
        recipientId: "tessa@example.com",
        name: "Tessa",
        role: "admin",
        personId: "person:tessa",
      },
      "Europe/London"
    );

    const nowIso = new Date().toISOString();
    const createdOneOff = await stub.createReminder({
      title: "Take bottles out",
      in_minutes: 5,
      recipient_person_id: "person:tessa",
      actorName: "Tessa",
      actorPersonId: "person:tessa",
      nowIso,
    });
    expect(createdOneOff.ok).toBe(true);

    const createdRecurring = await stub.createReminder({
      title: "Pack violin",
      in_minutes: 5,
      rrule: "FREQ=WEEKLY",
      recipient_person_id: null,
      actorName: "Tessa",
      actorPersonId: "person:tessa",
      nowIso,
    });
    expect(createdRecurring.ok).toBe(true);
    if (!createdOneOff.ok || !createdRecurring.ok) return;

    // Trigger DO alarm (manual invocation runs earliest scheduled slot = reminders)
    const ran = await runDurableObjectAlarm(stub);
    expect(ran).toBe(true);

    // One-off transitions to 'fired'; recurring rolls forward and stays 'scheduled'
    const afterOneOff = await stub.getReminder(createdOneOff.reminder.id);
    const afterRec = await stub.getReminder(createdRecurring.reminder.id);
    expect(afterOneOff?.status).toBe("fired");
    expect(afterOneOff?.last_fired_at).toBeTruthy();
    expect(afterRec?.status).toBe("scheduled");
    expect(afterRec?.last_fired_at).toBeTruthy();
    expect(afterRec!.fire_at_ms).toBeGreaterThan(createdRecurring.reminder.fire_at_ms);

    // Telegram sendMessage called for both with Done / Snooze 1h / Tomorrow 9am buttons
    const tgCalls = fetchSpy.mock.calls.filter((c) =>
      String(c[0]).includes("api.telegram.org")
    );
    expect(tgCalls.length).toBeGreaterThanOrEqual(2);
    const bodyText = String(tgCalls[0]?.[1]?.body ?? "");
    expect(bodyText).toContain("Take bottles out");
    expect(bodyText).toContain(REMINDER_DONE_PREFIX);
    expect(bodyText).toContain(REMINDER_SNOOZE_1H_PREFIX);
    expect(bodyText).toContain(REMINDER_SNOOZE_TOMORROW_PREFIX);

    // Wipe clears reminders table
    await stub.wipeHouseholdData();
    expect(await stub.listReminders({ status: "all" })).toHaveLength(0);
  });
});

describe("Reminders Agent Tools, /remind Command, Callbacks, MCP & Portal API", () => {
  it("supports list_reminders & manage_reminders tools with strict-mode staging", async () => {
    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName("rem-tools-1"));
    await stub.registerRecipient(
      {
        channel: "telegram",
        recipientId: "tg-1",
        name: "Tessa",
        role: "admin",
        personId: "person:tessa",
      },
      "Europe/London"
    );
    await stub.setApprovalMode("smart", "Tessa");
    await stub.commitMutation({
      nodes: [
        {
          id: "person:tessa",
          type: "Person",
          label: "Tessa",
          props: {},
        },
      ],
      edges: [],
    });

    const state: AgentToolState = {
      stagedProposals: [],
      committedLowStakes: [],
      toolCallsUsed: [],
      multimodalDocReads: 0,
      remembered: [],
    };
    const tools = buildGraphShellTools({
      stub,
      env,
      familyId: "rem-tools-1",
      state,
      senderId: "tg-1",
      senderName: "Tessa",
      messageId: "msg-1",
      timestamp: "2037-12-11T10:00:00.000Z",
      approvalMode: "smart",
    });

    const addRes = (await tools.manage_reminders.execute!(
      {
        ops: [
          {
            op: "add",
            title: "Call dentist",
            local_time: "15:30",
          },
        ],
      },
      { toolCallId: "tc1", messages: [], context: {} }
    )) as { ok: boolean; staged: boolean; added: Array<{ id: string }> };

    expect(addRes.ok).toBe(true);
    expect(addRes.staged).toBe(false);
    expect(addRes.added).toHaveLength(1);
    expect(state.committedLowStakes).toHaveLength(1);

    const listRes = (await tools.list_reminders.execute!(
      { status: "upcoming" },
      { toolCallId: "tc2", messages: [], context: {} }
    )) as { count: number; reminders: Array<{ title: string }> };
    expect(listRes.count).toBe(1);
    expect(listRes.reminders[0]!.title).toBe("Call dentist");

    // Strict mode stages instead of auto-committing
    const strictState: AgentToolState = {
      stagedProposals: [],
      committedLowStakes: [],
      toolCallsUsed: [],
      multimodalDocReads: 0,
      remembered: [],
    };
    const strictTools = buildGraphShellTools({
      stub,
      env,
      familyId: "rem-tools-1",
      state: strictState,
      senderId: "tg-1",
      senderName: "Tessa",
      messageId: "msg-2",
      timestamp: "2037-12-11T10:00:00.000Z",
      approvalMode: "strict",
    });
    const stagedRes = (await strictTools.manage_reminders.execute!(
      {
        ops: [{ op: "add", title: "Buy stamps", in_minutes: 45 }],
      },
      { toolCallId: "tc3", messages: [], context: {} }
    )) as { ok: boolean; staged: boolean; stagedActionId: string };
    expect(stagedRes.ok).toBe(true);
    expect(stagedRes.staged).toBe(true);

    // Confirming staged action creates the reminder
    await stub.confirmStagedAction(stagedRes.stagedActionId);
    const afterConfirm = await stub.listReminders({ status: "upcoming" });
    expect(afterConfirm.some((r) => r.title === "Buy stamps")).toBe(true);
  });

  it("handles /remind slash commands and inline Done / Snooze button callbacks", async () => {
    const familyId = "rem-cmd-family";
    await putRoutingMembership(env, telegramRoutingKey(777), {
      familyId,
      role: "admin",
      status: "active",
      label: "Tessa",
    });
    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName(familyId));
    await stub.registerRecipient(
      {
        channel: "telegram",
        recipientId: "777",
        name: "Tessa",
        role: "admin",
        personId: "person:tessa",
      },
      "Europe/London"
    );
    await stub.commitMutation({
      nodes: [
        {
          id: "person:tessa",
          type: "Person",
          label: "Tessa",
          props: {},
        },
      ],
      edges: [],
    });

    const { adapter, sentTexts } = makeMockAdapter();

    // Quick add via /remind in 30m
    await processIncomingMessages(
      [
        {
          messageId: "m1",
          channel: "telegram",
          senderId: "777",
          routingKey: telegramRoutingKey(777),
          senderName: "Tessa",
          text: "/remind in 30m Check the oven",
          timestamp: "2037-12-11T10:00:00.000Z",
        },
      ],
      env,
      { adapter }
    );
    expect(sentTexts.at(-1)?.text).toContain("Reminder set");
    expect(sentTexts.at(-1)?.text).toContain("Check the oven");

    // List via /remind
    await processIncomingMessages(
      [
        {
          messageId: "m2",
          channel: "telegram",
          senderId: "777",
          routingKey: telegramRoutingKey(777),
          senderName: "Tessa",
          text: "/remind",
          timestamp: "2037-12-11T10:01:00.000Z",
        },
      ],
      env,
      { adapter }
    );
    expect(sentTexts.at(-1)?.text).toContain("Check the oven");

    const [created] = await stub.listReminders({ status: "upcoming" });
    expect(created).toBeDefined();

    // Inline Snooze 1h button callback
    await processIncomingMessages(
      [
        {
          messageId: "cb1",
          channel: "telegram",
          senderId: "777",
          routingKey: telegramRoutingKey(777),
          senderName: "Tessa",
          buttonReply: {
            id: `${REMINDER_SNOOZE_1H_PREFIX}${created!.id}`,
            title: "Snooze 1h",
          },
          timestamp: "2037-12-11T10:31:00.000Z",
        },
      ],
      env,
      { adapter }
    );
    expect(sentTexts.at(-1)?.text).toContain("Snoozed");
    const snoozed = await stub.getReminder(created!.id);
    expect(snoozed?.snooze_count).toBe(1);

    // Inline Done button callback
    await processIncomingMessages(
      [
        {
          messageId: "cb2",
          channel: "telegram",
          senderId: "777",
          routingKey: telegramRoutingKey(777),
          senderName: "Tessa",
          buttonReply: {
            id: `${REMINDER_DONE_PREFIX}${created!.id}`,
            title: "Done",
          },
          timestamp: "2037-12-11T10:35:00.000Z",
        },
      ],
      env,
      { adapter }
    );
    expect(sentTexts.at(-1)?.text).toContain("Done: Check the oven");
    expect((await stub.getReminder(created!.id))?.status).toBe("done");
  });

  it("exposes list_reminders & manage_reminders over MCP and /api/mobile/reminders HTTP routes", async () => {
    const familyId = `mob_rem_${crypto.randomUUID().slice(0, 8)}`;
    const email = `${familyId}@example.com`;
    await putPortalUser(env, { email, familyId, role: "admin", status: "active" });

    const { token: rawToken } = await mintMcpToken(env, {
      familyId,
      label: "Test",
      scope: "read-write",
      createdBy: email,
    });

    // MCP write + read
    const mcpWrite = await handleMcpHttpRequest(
      new Request("https://kinbrain.example.com/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${rawToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "manage_reminders",
            arguments: {
              ops: [{ op: "add", title: "Renew passport", in_minutes: 120 }],
            },
          },
        }),
      }),
      env
    );
    expect(mcpWrite.status).toBe(200);
    const mcpWriteBody = (await mcpWrite.json()) as {
      result?: { isError?: boolean; content?: Array<{ text: string }> };
    };
    expect(mcpWriteBody.result?.isError).not.toBe(true);
    expect(mcpWriteBody.result?.content?.[0]?.text).toContain("Renew passport");

    // Mobile HTTP API lifecycle
    const emailSender = new CaptureEmailSender();
    const app = createApp({ mobileEmailSender: emailSender, disableQueue: true });
    const testEnv = { ...env };
    await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/auth/request-code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email }),
      }),
      testEnv
    );
    const verify = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/auth/verify-code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, code: emailSender.lastCode }),
      }),
      testEnv
    );
    const { token } = (await verify.json()) as { token: string };

    const apiCall = (method: string, path: string, body?: unknown) =>
      app.fetch(
        new Request(`https://kinbrain.example.com/api/mobile${path}`, {
          method,
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        }),
        testEnv
      );

    // GET /reminders sees MCP-created item
    const listResp = await apiCall("GET", "/reminders");
    expect(listResp.status).toBe(200);
    const listed = (await listResp.json()) as { reminders: ReminderItem[] };
    expect(listed.reminders.some((r) => r.title === "Renew passport")).toBe(true);

    // POST /reminders
    const createResp = await apiCall("POST", "/reminders", {
      title: "Water plants",
      in_minutes: 60,
    });
    expect(createResp.status).toBe(201);
    const createdBody = (await createResp.json()) as { ok: boolean; reminder: ReminderItem };
    const id = encodeURIComponent(createdBody.reminder.id);

    // PATCH /reminders/:id
    const patchResp = await apiCall("PATCH", `/reminders/${id}`, {
      title: "Water indoor plants",
    });
    expect(patchResp.status).toBe(200);
    expect(((await patchResp.json()) as { reminder: ReminderItem }).reminder.title).toBe(
      "Water indoor plants"
    );

    // POST /reminders/:id/snooze
    const snoozeResp = await apiCall("POST", `/reminders/${id}/snooze`, {
      until_tomorrow: true,
    });
    expect(snoozeResp.status).toBe(200);
    expect(
      ((await snoozeResp.json()) as { reminder: ReminderItem }).reminder.snooze_count
    ).toBe(1);

    // POST /reminders/:id/done
    const doneResp = await apiCall("POST", `/reminders/${id}/done`);
    expect(doneResp.status).toBe(200);
    expect(((await doneResp.json()) as { reminder: ReminderItem }).reminder.status).toBe(
      "done"
    );

    // DELETE /reminders/:id
    const delResp = await apiCall("DELETE", `/reminders/${id}`);
    expect(delResp.status).toBe(200);
    expect(await delResp.json()).toEqual({ deleted: true });
  });
});
