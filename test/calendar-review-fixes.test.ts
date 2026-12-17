import { asSchema } from "ai";
import {
  createExecutionContext,
  reset,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TelegramAdapter, telegramRoutingKey } from "../src/adapters/telegram";
import type { InteractiveButton } from "../src/adapters/types";
import { MemoryConsolidationResultSchema } from "../src/ai/memory";
import { buildGraphShellTools, type AgentToolState } from "../src/ai/tools";
import { mintCalendarFeedToken } from "../src/calendar/feeds";
import { buildIcsFeed } from "../src/calendar/icsFeed";
import type { KinbrainEnv } from "../src/env";
import { createApp } from "../src/index";
import { createOpsApp } from "../src/ops/index";
import { putRoutingMembership } from "../src/security/routing";

const testEnv: KinbrainEnv = env;
const AUTH_HEADER = { Authorization: "Bearer test-verify-token" };
const TG_SECRET = "test-telegram-secret";

function findDisallowedKeys(obj: unknown, path = "$"): string[] {
  if (!obj || typeof obj !== "object") return [];
  if (Array.isArray(obj)) {
    return obj.flatMap((item, idx) => findDisallowedKeys(item, `${path}[${idx}]`));
  }
  const hits: string[] = [];
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (k === "propertyNames" || k === "const") {
      hits.push(`${path}.${k}`);
    }
    hits.push(...findDisallowedKeys(v, `${path}.${k}`));
  }
  return hits;
}

function makeState(): AgentToolState {
  return {
    stagedProposals: [],
    committedLowStakes: [],
    toolCallsUsed: [],
    multimodalDocReads: 0,
  };
}

class RecordingTelegramAdapter extends TelegramAdapter {
  readonly sentTexts: Array<{ recipientId: string; body: string }> = [];
  readonly sentButtons: Array<{
    recipientId: string;
    body: string;
    buttons: InteractiveButton[];
  }> = [];
  override async sendText(recipientId: string, body: string): Promise<void> {
    this.sentTexts.push({ recipientId, body });
  }
  override async sendInteractiveButtons(
    recipientId: string,
    body: string,
    buttons: InteractiveButton[]
  ): Promise<void> {
    this.sentButtons.push({ recipientId, body, buttons });
  }
  override async updateButtonMessage(): Promise<void> {}
  override async acknowledgeCallback(): Promise<void> {}
  override async sendTyping(): Promise<void> {}
}

beforeEach(async () => {});

afterEach(async () => {
  await reset();
});

describe("Final review regression tests (3 Critical + 4 Important)", () => {
  it("Critical #1: emits Gemini-safe JSON schemas with no propertyNames or const in propose_calendar_change and MemoryConsolidationResultSchema", async () => {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("rev-schema"));
    const tools = buildGraphShellTools({
      familyId: "rev-schema",
      stub,
      env: testEnv,
      messageId: "m-1",
      senderId: "u-1",
      senderName: "Robin",
      timestamp: "2026-12-03T09:00:00Z",
      approvalMode: "smart",
      state: makeState(),
    });

    const toolSchema = await asSchema(tools.propose_calendar_change.inputSchema).jsonSchema;
    const memSchema = await asSchema(MemoryConsolidationResultSchema).jsonSchema;

    expect(findDisallowedKeys(toolSchema)).toEqual([]);
    expect(findDisallowedKeys(memSchema)).toEqual([]);
  });

  it("Critical #2: emits Europe/London TZID wall-clock BST times, UTC Z DTSTAMP, DST-safe EXDATE, and preserves EXDATE on ordinal BYDAY", () => {
    const ics = buildIcsFeed({
      calendarName: "Hartley Family",
      timezone: "Europe/London",
      events: [
        {
          id: "cal:summer-football",
          uid: "cal:summer-football@kinbrain.local",
          kind: "event",
          title: "Summer Match",
          // 16:00 UTC in June = 17:00 BST in Europe/London
          start_at: "2026-06-18T16:00:00Z",
          end_at: "2026-06-18T17:00:00Z",
          all_day: false,
          timezone: "Europe/London",
          rrule: null,
          exdates: [],
          recurrence_parent_id: null,
          recurrence_instance_date: null,
          status: "confirmed",
          location: null,
          notes: null,
          reminder_minutes: null,
          sequence: 0,
          supersedes_id: null,
          source_msg_id: null,
          created_by: "Robin",
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z",
          links: [],
        },
        {
          id: "cal:winter-to-summer-routine",
          uid: "cal:winter-to-summer-routine@kinbrain.local",
          kind: "routine",
          title: "Thursday Club",
          // Starts in winter GMT: 17:00 UTC = 17:00 Europe/London
          start_at: "2026-01-08T17:00:00Z",
          end_at: "2026-01-08T18:00:00Z",
          all_day: false,
          timezone: "Europe/London",
          rrule: "FREQ=WEEKLY;BYDAY=TH",
          // Excluded summer BST date must still be 17:00 Europe/London
          exdates: ["2026-06-25"],
          recurrence_parent_id: null,
          recurrence_instance_date: null,
          status: "confirmed",
          location: null,
          notes: null,
          reminder_minutes: null,
          sequence: 0,
          supersedes_id: null,
          source_msg_id: null,
          created_by: "Robin",
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z",
          links: [],
        },
        {
          id: "cal:first-monday-meeting",
          uid: "cal:first-monday-meeting@kinbrain.local",
          kind: "routine",
          title: "PTA First Monday",
          start_at: "2026-01-05T19:00:00Z",
          end_at: "2026-01-05T20:00:00Z",
          all_day: false,
          timezone: "Europe/London",
          rrule: "FREQ=MONTHLY;BYDAY=1MO",
          exdates: ["2026-04-06"],
          recurrence_parent_id: null,
          recurrence_instance_date: null,
          status: "confirmed",
          location: null,
          notes: null,
          reminder_minutes: null,
          sequence: 0,
          supersedes_id: null,
          source_msg_id: null,
          created_by: "Robin",
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z",
          links: [],
        },
      ],
    });

    const unfolded = ics.replace(/\r?\n[ \t]/g, "");
    // RFC 5545 DTSTAMP must end with Z (UTC)
    expect(unfolded).toMatch(/DTSTAMP:\d{8}T\d{6}Z/);
    // Summer BST event must emit 17:00 Europe/London with TZID (not 16:00 floating!)
    expect(unfolded).toContain("DTSTART;TZID=Europe/London:20260618T170000");
    expect(unfolded).toContain("DTEND;TZID=Europe/London:20260618T180000");
    // Winter-started routine excluding a BST date keeps wall-clock 17:00 Europe/London
    expect(unfolded).toContain("EXDATE;TZID=Europe/London:20260625T170000");
    // Ordinal BYDAY=1MO preserves RRULE AND EXDATE
    expect(unfolded).toContain("RRULE:FREQ=MONTHLY;BYDAY=1MO");
    expect(unfolded).toContain("EXDATE;TZID=Europe/London:20260406T190000");
  });

  it("Critical #3: never leaks calfeed: tokens into GET /admin/api/directory memberships", async () => {
    await putRoutingMembership(testEnv, telegramRoutingKey(9901), {
      familyId: "rev-dir",
      role: "admin",
      status: "active",
      label: "Robin",
    });
    await mintCalendarFeedToken(testEnv, {
      familyId: "rev-dir",
      label: "Secret Feed",
      createdBy: "Robin",
    });

    const opsApp = createOpsApp();
    const res = await opsApp.fetch(
      new Request("https://ops.kinbrain.example.com/ops/api/overview", {
        headers: AUTH_HEADER,
      }),
      testEnv
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      memberships: Array<{ key: string }>;
    };
    expect(data.memberships.some((m) => m.key.startsWith("calfeed:"))).toBe(false);
    expect(data.memberships).toHaveLength(1);
  });

  it("Important #1: /calendar link mine fails closed when no Person matches and rejects invalid mode args", async () => {
    await putRoutingMembership(testEnv, telegramRoutingKey(9902), {
      familyId: "rev-mine",
      role: "member",
      status: "active",
      label: "UnknownGuest",
    });

    const adapter = new RecordingTelegramAdapter();
    const app = createApp({ telegramAdapter: adapter });

    // /calendar link mine with no matching Person node -> must NOT mint unscoped token
    const ctx1 = createExecutionContext();
    await app.fetch(
      new Request("https://kinbrain.test/webhook/telegram", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-telegram-bot-api-secret-token": TG_SECRET,
        },
        body: JSON.stringify({
          message: {
            message_id: 1,
            from: { id: 9902, first_name: "UnknownGuest" },
            chat: { id: 9902, type: "private" },
            date: 1796284800,
            text: "/calendar link mine",
          },
        }),
      }),
      testEnv,
      ctx1
    );
    await waitOnExecutionContext(ctx1);
    expect(adapter.sentTexts[0]?.body).not.toContain("/calendar/cal_");

    // /calendar link bogus -> must NOT mint token
    const ctx2 = createExecutionContext();
    await app.fetch(
      new Request("https://kinbrain.test/webhook/telegram", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-telegram-bot-api-secret-token": TG_SECRET,
        },
        body: JSON.stringify({
          message: {
            message_id: 2,
            from: { id: 9902, first_name: "UnknownGuest" },
            chat: { id: 9902, type: "private" },
            date: 1796284810,
            text: "/calendar link nodeadlines",
          },
        }),
      }),
      testEnv,
      ctx2
    );
    await waitOnExecutionContext(ctx2);
    expect(adapter.sentTexts[1]?.body).not.toContain("/calendar/cal_");
  });

  it("Important #2 & #3: preserves duration on reschedule/PATCH without end_at, rejects PATCH recurrenceInstanceDate without start_at, and avoids POST same-title overwrite", async () => {
    const app = createApp();

    // Important #3: Two POSTs with same title and no explicit id must NOT overwrite each other
    const p1 = await app.fetch(
      new Request("https://kinbrain.test/admin/api/household/rev-crud/calendar", {
        method: "POST",
        headers: { ...AUTH_HEADER, "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "event",
          title: "Dentist",
          start_at: "2026-12-10T10:00:00Z",
          end_at: "2026-12-10T11:00:00Z",
        }),
      }),
      testEnv
    );
    const ev1 = ((await p1.json()) as { event: { id: string } }).event;

    const p2 = await app.fetch(
      new Request("https://kinbrain.test/admin/api/household/rev-crud/calendar", {
        method: "POST",
        headers: { ...AUTH_HEADER, "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "event",
          title: "Dentist",
          start_at: "2026-12-20T10:00:00Z",
          end_at: "2026-12-20T11:00:00Z",
        }),
      }),
      testEnv
    );
    const ev2 = ((await p2.json()) as { event: { id: string } }).event;
    expect(ev1.id).not.toBe(ev2.id);

    // Important #2a: PATCH start_at without end_at shifts end_at preserving 1h duration
    const patchRes = await app.fetch(
      new Request(
        `https://kinbrain.test/admin/api/household/rev-crud/calendar/${encodeURIComponent(ev1.id)}`,
        {
          method: "PATCH",
          headers: { ...AUTH_HEADER, "Content-Type": "application/json" },
          body: JSON.stringify({ start_at: "2026-12-11T14:00:00Z" }),
        }
      ),
      testEnv
    );
    const patched = ((await patchRes.json()) as {
      event: { start_at: string; end_at: string };
    }).event;
    expect(Date.parse(patched.end_at) - Date.parse(patched.start_at)).toBe(3600_000);

    // Important #2b: PATCH recurrenceInstanceDate without start_at returns 400
    const badPatch = await app.fetch(
      new Request(
        `https://kinbrain.test/admin/api/household/rev-crud/calendar/${encodeURIComponent(ev1.id)}`,
        {
          method: "PATCH",
          headers: { ...AUTH_HEADER, "Content-Type": "application/json" },
          body: JSON.stringify({ recurrenceInstanceDate: "2026-12-10" }),
        }
      ),
      testEnv
    );
    expect(badPatch.status).toBe(400);

    // Important #2c: DO reschedule op without end_at preserves original 1h duration
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("rev-crud"));
    await stub.applyCalendarProposalOps([
      {
        op: "reschedule",
        id: ev2.id,
        start_at: "2026-12-22T15:00:00Z",
      },
    ]);
    const moved = await stub.getCalendarEventById(ev2.id);
    expect(Date.parse(moved!.end_at!) - Date.parse(moved!.start_at)).toBe(3600_000);
  });

  it("Important #4: closes relaxed upsert-cancel bypass, rejects unknown target IDs, and checks recurring rrule overlaps across future weeks", async () => {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("rev-tools"));
    await stub.upsertCalendarEvent({
      id: "cal:existing-event",
      kind: "event",
      title: "School Concert",
      start_at: "2026-12-17T14:00:00Z",
      end_at: "2026-12-17T15:00:00Z",
    });

    const state = makeState();
    const tools = buildGraphShellTools({
      familyId: "rev-tools",
      stub,
      env: testEnv,
      messageId: "m-4",
      senderId: "u-1",
      senderName: "Robin",
      timestamp: "2026-12-03T09:00:00Z",
      approvalMode: "relaxed",
      state,
    });

    // 4a. upsert with status: 'cancelled' in relaxed mode MUST stage, not auto-commit!
    const cancelViaUpsert = (await tools.propose_calendar_change.execute!(
      {
        summary: "Update School Concert status",
        reason: "Mark cancelled",
        operations: [
          {
            op: "upsert",
            id: "cal:existing-event",
            kind: "event",
            title: "School Concert",
            start_at: "2026-12-17T14:00:00Z",
            end_at: "2026-12-17T15:00:00Z",
            status: "cancelled",
          },
        ],
      },
      { toolCallId: "tc-up-cancel", messages: [], context: {} }
    )) as { ok: boolean; status?: string };
    expect(cancelViaUpsert.status).toBe("pending_confirmation");
    expect((await stub.getCalendarEventById("cal:existing-event"))?.status).toBe("confirmed");

    // 4b. reschedule/cancel/skip_instance targeting nonexistent ID must return ok: false
    const badTarget = (await tools.propose_calendar_change.execute!(
      {
        summary: "Move nonexistent event",
        reason: "Typo",
        operations: [
          {
            op: "reschedule",
            id: "cal:does-not-exist",
            start_at: "2026-12-18T10:00:00Z",
          },
        ],
      },
      { toolCallId: "tc-missing", messages: [], context: {} }
    )) as { ok: boolean; error?: string };
    expect(badTarget.ok).toBe(false);

    // 4c. Recurring routine starting on free Dec 3 clashes with Dec 17 School Concert -> must detect overlap & stage!
    const recurringConflict = (await tools.propose_calendar_change.execute!(
      {
        summary: "Add Weekly Music Class Thursdays 2pm",
        reason: "New routine",
        operations: [
          {
            op: "upsert",
            id: "cal:music-class",
            kind: "routine",
            title: "Music Class",
            start_at: "2026-12-03T14:00:00Z",
            end_at: "2026-12-03T15:00:00Z",
            timezone: "Europe/London",
            rrule: "FREQ=WEEKLY;BYDAY=TH",
          },
        ],
      },
      { toolCallId: "tc-rec-ov", messages: [], context: {} }
    )) as { ok: boolean; status?: string; warnings?: string[] };
    expect(recurringConflict.status).toBe("pending_confirmation");
    expect(recurringConflict.warnings?.some((w) => w.includes("School Concert"))).toBe(true);
  });

  it("/summarize commits durable graph facts and stages missedCalendarItems with Confirm/Ignore buttons", async () => {
    await putRoutingMembership(testEnv, telegramRoutingKey(9903), {
      familyId: "rev-summarize",
      role: "admin",
      status: "active",
      label: "Robin",
    });

    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("rev-summarize"));
    await stub.recordMessage({
      id: "m-sum-1",
      channel: "telegram",
      senderId: "9903",
      senderName: "Robin",
      role: "user",
      text: "Our cat Whiskers needs vaccinations on Dec 19, and we bought a blue Volvo XC60.",
      createdAt: "2026-12-03T09:00:00Z",
    });

    const adapter = new RecordingTelegramAdapter();
    const app = createApp({
      telegramAdapter: adapter,
      summarizer: {
        async consolidate() {
          return {
            summary: "Robin shared Volvo XC60 details and Whiskers' Dec 19 vaccination.",
            durableFacts: [
              {
                id: "vehicle:volvo-xc60",
                type: "Vehicle",
                label: "Volvo XC60",
                attributes: [{ key: "color", value: "blue" }],
              },
            ],
            edges: [],
            missedCalendarItems: [
              {
                op: "upsert",
                id: "cal:whiskers-vax",
                kind: "deadline",
                title: "Whiskers Vaccinations Due",
                start_at: "2026-12-19",
                all_day: true,
              },
            ],
          };
        },
      },
    });

    const ctx = createExecutionContext();
    await app.fetch(
      new Request("https://kinbrain.test/webhook/telegram", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-telegram-bot-api-secret-token": TG_SECRET,
        },
        body: JSON.stringify({
          message: {
            message_id: 10,
            from: { id: 9903, first_name: "Robin" },
            chat: { id: 9903, type: "private" },
            date: 1796289000,
            text: "/summarize",
          },
        }),
      }),
      testEnv,
      ctx
    );
    await waitOnExecutionContext(ctx);

    // Durable graph node committed immediately
    expect(await stub.getNodeById("vehicle:volvo-xc60")).not.toBeNull();
    // Missed calendar item NOT auto-committed yet, but staged with Confirm/Ignore buttons
    expect(await stub.getCalendarEventById("cal:whiskers-vax")).toBeNull();
    expect(adapter.sentButtons).toHaveLength(1);
    expect(adapter.sentButtons[0]?.body).toContain("Whiskers Vaccinations Due");
    const confirmData = adapter.sentButtons[0]!.buttons[0]!.id;

    // Confirming commits it to calendar_events
    const ctxConfirm = createExecutionContext();
    await app.fetch(
      new Request("https://kinbrain.test/webhook/telegram", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-telegram-bot-api-secret-token": TG_SECRET,
        },
        body: JSON.stringify({
          callback_query: {
            id: "cb-sum-confirm",
            from: { id: 9903, first_name: "Robin" },
            message: { message_id: 11, chat: { id: 9903, type: "private" } },
            data: confirmData,
          },
        }),
      }),
      testEnv,
      ctxConfirm
    );
    await waitOnExecutionContext(ctxConfirm);

    const savedCal = await stub.getCalendarEventById("cal:whiskers-vax");
    expect(savedCal?.title).toBe("Whiskers Vaccinations Due");
    expect(savedCal?.kind).toBe("deadline");
  });
});
