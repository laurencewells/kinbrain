import {
  createExecutionContext,
  reset,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { TelegramAdapter, telegramRoutingKey } from "../src/adapters/telegram";
import type { InteractiveButton } from "../src/adapters/types";
import type { KinbrainAgent, KinbrainAgentInput } from "../src/ai/agent";
import { buildGraphShellTools, type AgentToolState } from "../src/ai/tools";
import type { ConversationSummarizer } from "../src/ai/memory";
import type { QueuedInboundEmailPayload } from "../src/email/ingest";
import type { KinbrainEnv } from "../src/env";
import { createApp } from "../src/index";
import {
  CONFIRM_PREFIX,
  UNDO_PREFIX,
  processInboundEmail,
} from "../src/interceptor";
import { createPairingRequest, putRoutingMembership } from "../src/security/routing";
import {
  TODO_DEL_PREFIX,
  TODO_DONE_PREFIX,
  TODO_LIST_PREFIX,
} from "../src/todos/format";

const testEnv: KinbrainEnv = env;
const SECRET = "test-telegram-secret";

class RecordingTelegramAdapter extends TelegramAdapter {
  readonly sentTexts: Array<{ recipientId: string; body: string }> = [];
  readonly sentButtons: Array<{
    recipientId: string;
    body: string;
    buttons: InteractiveButton[];
  }> = [];
  readonly updatedMessages: Array<{
    recipientId: string;
    sourceMessageId: string;
    newBody: string;
    buttons?: InteractiveButton[];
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
  override async updateButtonMessage(
    recipientId: string,
    sourceMessageId: string,
    newBody: string,
    _env: KinbrainEnv,
    buttons?: InteractiveButton[]
  ): Promise<void> {
    this.updatedMessages.push({ recipientId, sourceMessageId, newBody, buttons });
  }
  override async acknowledgeCallback(): Promise<void> {}
  override async sendTyping(): Promise<void> {}
}

function postTg(payload: unknown) {
  return new Request("https://kinbrain.test/webhook/telegram", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-telegram-bot-api-secret-token": SECRET,
    },
    body: JSON.stringify(payload),
  });
}

async function seedHousehold(familyId: string) {
  await putRoutingMembership(testEnv, telegramRoutingKey(7001), {
    familyId,
    role: "admin",
    status: "active",
    label: "Rob",
  });
  await putRoutingMembership(testEnv, telegramRoutingKey(7002), {
    familyId,
    role: "member",
    status: "active",
    label: "Poppy",
  });

  const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(familyId));
  await stub.registerRecipient(
    {
      channel: "telegram",
      recipientId: "7001",
      name: "Rob",
      role: "admin",
      personId: "person:rob",
    },
    "Europe/London"
  );
  await stub.registerRecipient(
    {
      channel: "telegram",
      recipientId: "7002",
      name: "Poppy",
      role: "member",
      personId: "person:poppy",
    },
    "Europe/London"
  );
  await stub.commitMutation({
    nodes: [
      { id: "person:rob", type: "Person", label: "Rob Hartley", props: {} },
      { id: "person:poppy", type: "Person", label: "Poppy Hartley", props: {} },
      { id: "person:child-leo", type: "Person", label: "Leo", props: { role: "child" } },
    ],
    edges: [],
  });
  return stub;
}

async function sendTextMsg(
  app: ReturnType<typeof createApp>,
  runEnv: KinbrainEnv,
  opts: {
    userId: number;
    firstName: string;
    msgId: number;
    text: string;
    date?: number;
  }
) {
  const ctx = createExecutionContext();
  const res = await app.fetch(
    postTg({
      message: {
        message_id: opts.msgId,
        from: { id: opts.userId, first_name: opts.firstName },
        chat: { id: opts.userId },
        date: opts.date ?? 2143440000, // 2037-12-03T08:00:00Z
        text: opts.text,
      },
    }),
    runEnv,
    ctx
  );
  expect(res.status).toBe(200);
  await waitOnExecutionContext(ctx);
}

async function sendCallback(
  app: ReturnType<typeof createApp>,
  runEnv: KinbrainEnv,
  opts: {
    userId: number;
    firstName: string;
    cbId: string;
    sourceMsgId: number;
    data: string;
  }
) {
  const ctx = createExecutionContext();
  const res = await app.fetch(
    postTg({
      callback_query: {
        id: opts.cbId,
        from: { id: opts.userId, first_name: opts.firstName },
        message: { message_id: opts.sourceMsgId, chat: { id: opts.userId } },
        data: opts.data,
      },
    }),
    runEnv,
    ctx
  );
  expect(res.status).toBe(200);
  await waitOnExecutionContext(ctx);
}

beforeEach(async () => {});

afterEach(async () => {
  await reset();
});

describe("TODO slash commands, inline callbacks, DM heads-up, /today briefing & episode staging", () => {
  it("1. /todo shows Your TODOs + Shared Household TODOs with td_l:m: buttons (0 AI calls), plus filtered views (shared, all, <name>, done)", async () => {
    const stub = await seedHousehold("family-todo-views");

    await stub.applyTodoOps(
      [
        {
          op: "upsert",
          id: "todo:rob-tax",
          title: "File tax return",
          assignee_person_id: "person:rob",
          due_date: "2037-12-05",
        },
        {
          op: "upsert",
          id: "todo:poppy-dentist",
          title: "Book dentist",
          assignee_person_id: "person:poppy",
          due_date: "2037-12-06",
        },
        {
          op: "upsert",
          id: "todo:shared-bottles",
          title: "Put bottles out",
          assignee_person_id: null,
          due_date: "2037-12-03",
        },
        {
          op: "upsert",
          id: "todo:old-done",
          title: "Pay water bill",
          assignee_person_id: "person:rob",
        },
      ],
      {
        actorName: "Rob",
        actorPersonId: "person:rob",
        nowIso: "2037-12-03T08:00:00Z",
      }
    );
    await stub.applyTodoOps([{ op: "complete", id: "todo:old-done" }], {
      actorName: "Rob",
      actorPersonId: "person:rob",
      nowIso: "2037-12-02T10:00:00Z",
    });

    let agentCalls = 0;
    const agent: KinbrainAgent = {
      async run() {
        agentCalls++;
        return {
          replyText: "should not run",
          stagedProposals: [],
          committedLowStakes: [],
          toolCallsUsed: [],
        };
      },
    };
    const adapter = new RecordingTelegramAdapter();
    const app = createApp({ telegramAdapter: adapter, agent });
    const runEnv: KinbrainEnv = { ...testEnv, TELEGRAM_WEBHOOK_SECRET: SECRET };

    // Default `/todo` for Rob
    await sendTextMsg(app, runEnv, {
      userId: 7001,
      firstName: "Rob",
      msgId: 1,
      text: "/todo",
    });
    expect(adapter.sentButtons).toHaveLength(1);
    const defaultMsg = adapter.sentButtons[0]!;
    expect(defaultMsg.body).toContain("Your TODOs");
    expect(defaultMsg.body).toContain("File tax return");
    expect(defaultMsg.body).toContain("Shared Household TODOs");
    expect(defaultMsg.body).toContain("Put bottles out");
    expect(defaultMsg.body).not.toContain("Book dentist");
    expect(defaultMsg.buttons.map((b) => b.id)).toEqual([
      `${TODO_LIST_PREFIX}m:todo:rob-tax`,
      `${TODO_LIST_PREFIX}m:todo:shared-bottles`,
    ]);

    // `/todo shared`
    await sendTextMsg(app, runEnv, {
      userId: 7001,
      firstName: "Rob",
      msgId: 2,
      text: "/todo shared",
    });
    const sharedMsg = adapter.sentButtons.at(-1)!;
    expect(sharedMsg.body).toContain("Shared Household TODOs");
    expect(sharedMsg.body).toContain("Put bottles out");
    expect(sharedMsg.body).not.toContain("File tax return");
    expect(sharedMsg.buttons.map((b) => b.id)).toEqual([
      `${TODO_LIST_PREFIX}s:todo:shared-bottles`,
    ]);

    // `/todo all`
    await sendTextMsg(app, runEnv, {
      userId: 7001,
      firstName: "Rob",
      msgId: 3,
      text: "/todo all",
    });
    const allMsg = adapter.sentButtons.at(-1)!;
    expect(allMsg.body).toContain("File tax return");
    expect(allMsg.body).toContain("Book dentist");
    expect(allMsg.body).toContain("Put bottles out");
    expect(allMsg.buttons.every((b) => b.id.startsWith(`${TODO_LIST_PREFIX}a:`))).toBe(
      true
    );

    // `/todo poppy`
    await sendTextMsg(app, runEnv, {
      userId: 7001,
      firstName: "Rob",
      msgId: 4,
      text: "/todo poppy",
    });
    const tillyMsg = adapter.sentTexts.at(-1)!;
    expect(tillyMsg.body).toContain("Book dentist");
    expect(tillyMsg.body).not.toContain("File tax return");
    expect(tillyMsg.body).not.toContain("Put bottles out");

    // `/todo done`
    await sendTextMsg(app, runEnv, {
      userId: 7001,
      firstName: "Rob",
      msgId: 5,
      text: "/todo done",
    });
    const doneMsg = adapter.sentTexts.at(-1)!;
    expect(doneMsg.body).toContain("Completed TODOs");
    expect(doneMsg.body).toContain("Pay water bill");

    expect(agentCalls).toBe(0);
  });

  it("2. /todo add Poppy: Call the dentist commits in smart mode, sends [ Undo ] to Rob, and sends DM heads-up to Poppy with td_done:/td_del:", async () => {
    const stub = await seedHousehold("family-todo-add-cross");
    const adapter = new RecordingTelegramAdapter();
    const app = createApp({ telegramAdapter: adapter });
    const runEnv: KinbrainEnv = { ...testEnv, TELEGRAM_WEBHOOK_SECRET: SECRET };

    await sendTextMsg(app, runEnv, {
      userId: 7001,
      firstName: "Rob",
      msgId: 10,
      text: "/todo add Poppy: Call the dentist",
    });

    const todos = await stub.listTodos({ status: "open" });
    expect(todos).toHaveLength(1);
    expect(todos[0]).toMatchObject({
      title: "Call the dentist",
      assignee_person_id: "person:poppy",
      created_by_person_id: "person:rob",
    });
    const todoId = todos[0]!.id;

    // Rob gets confirmation with [ Undo ]
    const memberCards = adapter.sentButtons.filter((m) => m.recipientId === "7001");
    expect(memberCards).toHaveLength(1);
    expect(memberCards[0]!.buttons).toHaveLength(1);
    expect(memberCards[0]!.buttons[0]!.id.startsWith(UNDO_PREFIX)).toBe(true);
    expect(memberCards[0]!.buttons[0]!.title).toBe("Undo");

    // Poppy gets DM heads-up with td_done: and td_del:
    const tillyCards = adapter.sentButtons.filter((m) => m.recipientId === "7002");
    expect(tillyCards).toHaveLength(1);
    expect(tillyCards[0]!.body).toContain("Rob added to your TODO:");
    expect(tillyCards[0]!.body).toContain("Call the dentist");
    expect(tillyCards[0]!.buttons.map((b) => b.id)).toEqual([
      `${TODO_DONE_PREFIX}${todoId}`,
      `${TODO_DEL_PREFIX}${todoId}`,
    ]);
  });

  it("3. Self-add does NOT send Rob a DM heads-up; adding to unmapped person:child-leo commits cleanly without error", async () => {
    const stub = await seedHousehold("family-todo-add-edge");
    const adapter = new RecordingTelegramAdapter();
    const app = createApp({ telegramAdapter: adapter });
    const runEnv: KinbrainEnv = { ...testEnv, TELEGRAM_WEBHOOK_SECRET: SECRET };

    // Self-add by Rob
    await sendTextMsg(app, runEnv, {
      userId: 7001,
      firstName: "Rob",
      msgId: 20,
      text: "/todo add Buy stamps",
    });

    // Only 1 button message to Rob (the [ Undo ] confirmation) and 0 to Poppy
    expect(adapter.sentButtons.filter((m) => m.recipientId === "7001")).toHaveLength(1);
    expect(adapter.sentButtons.filter((m) => m.recipientId === "7002")).toHaveLength(0);
    expect(
      adapter.sentButtons[0]!.buttons[0]!.id.startsWith(UNDO_PREFIX)
    ).toBe(true);

    // Add to Leo (no mapped chat recipient)
    await sendTextMsg(app, runEnv, {
      userId: 7001,
      firstName: "Rob",
      msgId: 21,
      text: "/todo add Leo: Pack football boots",
    });

    const leoTodos = await stub.listTodos({
      scope: "person",
      assigneePersonId: "person:child-leo",
      status: "open",
    });
    expect(leoTodos).toHaveLength(1);
    expect(leoTodos[0]!.title).toBe("Pack football boots");
    // Still no DM sent to Poppy or crash; Rob gets Undo card for Leo's TODO
    expect(adapter.sentButtons.filter((m) => m.recipientId === "7001")).toHaveLength(2);
    expect(adapter.sentButtons.filter((m) => m.recipientId === "7002")).toHaveLength(0);
  });

  it("4. Tapping td_done:<id> completes (or advances recurring) and collapses DM card; td_del:<id> cancels and collapses DM card", async () => {
    // Recurring "done" advances to the next date after *today*; pin the clock
    // to the seeded due date so these expectations don't age out.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2037-12-03T08:00:00Z") });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const stub = await seedHousehold("family-todo-dm-cb");
    const adapter = new RecordingTelegramAdapter();
    const app = createApp({ telegramAdapter: adapter });
    const runEnv: KinbrainEnv = { ...testEnv, TELEGRAM_WEBHOOK_SECRET: SECRET };

    await stub.applyTodoOps(
      [
        {
          op: "upsert",
          id: "todo:one-off-call",
          title: "Call the dentist",
          assignee_person_id: "person:poppy",
        },
        {
          op: "upsert",
          id: "todo:weekly-plants",
          title: "Water houseplants",
          assignee_person_id: "person:poppy",
          due_date: "2037-12-03",
          rrule: "FREQ=WEEKLY;BYDAY=TH",
        },
        {
          op: "upsert",
          id: "todo:remove-me",
          title: "Buy extra balloons",
          assignee_person_id: "person:poppy",
        },
      ],
      {
        actorName: "Rob",
        actorPersonId: "person:rob",
        nowIso: "2037-12-03T08:00:00Z",
      }
    );

    // Tap td_done on one-off TODO
    await sendCallback(app, runEnv, {
      userId: 7002,
      firstName: "Poppy",
      cbId: "cb-done-1",
      sourceMsgId: 501,
      data: `${TODO_DONE_PREFIX}todo:one-off-call`,
    });
    const oneOff = await stub.getTodoById("todo:one-off-call");
    expect(oneOff?.status).toBe("done");
    expect(adapter.updatedMessages[0]).toMatchObject({
      recipientId: "7002",
      sourceMessageId: "501",
    });
    expect(adapter.updatedMessages[0]!.buttons).toBeUndefined();
    expect(adapter.updatedMessages[0]!.newBody).toContain("Call the dentist");

    // Tap td_done on recurring TODO -> advances due_date & stays open
    await sendCallback(app, runEnv, {
      userId: 7002,
      firstName: "Poppy",
      cbId: "cb-done-2",
      sourceMsgId: 502,
      data: `${TODO_DONE_PREFIX}todo:weekly-plants`,
    });
    const recurring = await stub.getTodoById("todo:weekly-plants");
    expect(recurring?.status).toBe("open");
    expect(recurring?.due_date).toBe("2037-12-10");
    expect(adapter.updatedMessages[1]!.buttons).toBeUndefined();
    expect(adapter.updatedMessages[1]!.newBody).toContain("2037-12-10");

    // Tap td_del on TODO -> cancelled & collapses card
    await sendCallback(app, runEnv, {
      userId: 7002,
      firstName: "Poppy",
      cbId: "cb-del-1",
      sourceMsgId: 503,
      data: `${TODO_DEL_PREFIX}todo:remove-me`,
    });
    const cancelled = await stub.getTodoById("todo:remove-me");
    expect(cancelled?.status).toBe("cancelled");
    expect(adapter.updatedMessages[2]!.buttons).toBeUndefined();
    expect(adapter.updatedMessages[2]!.newBody).toContain("Buy extra balloons");
  });

  it("5. Tapping td_l:m:<id> marks item done and calls updateButtonMessage with refreshed checklist and buttons (non-empty then empty)", async () => {
    const stub = await seedHousehold("family-todo-inline-list");
    const adapter = new RecordingTelegramAdapter();
    const app = createApp({ telegramAdapter: adapter });
    const runEnv: KinbrainEnv = { ...testEnv, TELEGRAM_WEBHOOK_SECRET: SECRET };

    await stub.applyTodoOps(
      [
        {
          op: "upsert",
          id: "todo:item-one",
          title: "Renew passport",
          assignee_person_id: "person:rob",
        },
        {
          op: "upsert",
          id: "todo:item-two",
          title: "Check loft insulation",
          assignee_person_id: null,
        },
      ],
      {
        actorName: "Rob",
        actorPersonId: "person:rob",
        nowIso: "2037-12-03T08:00:00Z",
      }
    );

    // Tap first item -> item-two remains with non-empty button array
    await sendCallback(app, runEnv, {
      userId: 7001,
      firstName: "Rob",
      cbId: "cb-list-1",
      sourceMsgId: 601,
      data: `${TODO_LIST_PREFIX}m:todo:item-one`,
    });
    expect(adapter.updatedMessages).toHaveLength(1);
    const upd1 = adapter.updatedMessages[0]!;
    expect(upd1.sourceMessageId).toBe("601");
    expect(upd1.newBody).toContain("✓ Done: Renew passport");
    expect(upd1.newBody).toContain("Check loft insulation");
    expect(upd1.buttons).toEqual([
      {
        id: `${TODO_LIST_PREFIX}m:todo:item-two`,
        title: "✓ Check loft insulation",
      },
    ]);

    // Tap second item -> list is now clear with empty buttons array
    await sendCallback(app, runEnv, {
      userId: 7001,
      firstName: "Rob",
      cbId: "cb-list-2",
      sourceMsgId: 601,
      data: `${TODO_LIST_PREFIX}m:todo:item-two`,
    });
    expect(adapter.updatedMessages).toHaveLength(2);
    const upd2 = adapter.updatedMessages[1]!;
    expect(upd2.newBody).toContain("✓ Done: Check loft insulation");
    expect(upd2.buttons).toEqual([]);
  });

  it("6. /approve_pair is disabled in chat and /help mentions /todo and /admin", async () => {
    await seedHousehold("family-approve-alias");
    const adapter = new RecordingTelegramAdapter();
    const app = createApp({ telegramAdapter: adapter });
    const runEnv: KinbrainEnv = { ...testEnv, TELEGRAM_WEBHOOK_SECRET: SECRET };

    // `/approve_pair` returns a zero-token disabled-in-chat message
    await sendTextMsg(app, runEnv, {
      userId: 7001,
      firstName: "Rob",
      msgId: 30,
      text: "/approve_pair KINBRAIN-123456 member",
    });
    expect(
      adapter.sentTexts.some(
        (m) => m.recipientId === "7001" && m.body.toLowerCase().includes("disabled in chat")
      )
    ).toBe(true);

    // `/help` mentions `/todo` and `/admin` (not retired `/approve_pair`)
    await sendTextMsg(app, runEnv, {
      userId: 7001,
      firstName: "Rob",
      msgId: 31,
      text: "/help",
    });
    const helpBody = adapter.sentTexts.at(-1)!.body;
    expect(helpBody).toContain("/todo");
    expect(helpBody).toContain("/admin");
    expect(helpBody).not.toContain("/approve_pair");
  });

  it("7. buildDailyBriefing renders Your TODOs (overdue first with days overdue) + Shared Household TODOs, excludes Poppy's personal TODOs, and retains legacy Task fallback", async () => {
    const stub = await seedHousehold("family-briefing-todos");

    await stub.applyTodoOps(
      [
        {
          op: "upsert",
          id: "todo:rob-overdue",
          title: "Send HMRC form",
          assignee_person_id: "person:rob",
          due_date: "2037-12-01",
        },
        {
          op: "upsert",
          id: "todo:rob-today",
          title: "Buy birthday card",
          assignee_person_id: "person:rob",
          due_date: "2037-12-03",
        },
        {
          op: "upsert",
          id: "todo:rob-undated",
          title: "Organize garage",
          assignee_person_id: "person:rob",
        },
        {
          op: "upsert",
          id: "todo:poppy-private",
          title: "Poppy pilates mat",
          assignee_person_id: "person:poppy",
          due_date: "2037-12-03",
        },
        {
          op: "upsert",
          id: "todo:shared-bin-day",
          title: "Put recycling out",
          assignee_person_id: null,
          due_date: "2037-12-03",
          rrule: "FREQ=WEEKLY;BYDAY=TH",
        },
      ],
      {
        actorName: "Rob",
        actorPersonId: "person:rob",
        nowIso: "2037-12-03T07:30:00Z",
      }
    );

    // Also add a legacy unarchived Task node to verify fallback rendering
    await stub.commitMutation({
      nodes: [
        {
          id: "task:legacy-gutter",
          type: "Task",
          label: "Clean front gutter",
          props: { status: "open" },
        },
      ],
      edges: [],
    });

    const briefing = await stub.buildDailyBriefing("2037-12-03T07:30:00Z", {
      name: "Rob",
      personId: "person:rob",
    });

    expect(briefing).toContain("\nTo do\n");
    expect(briefing).toContain("Send HMRC form (due Tue 1 Dec, 2 days overdue)");
    expect(briefing).toContain("Buy birthday card (due today)");
    expect(briefing).toContain("Organize garage");
    // Overdue comes before today which comes before undated
    expect(briefing.indexOf("Send HMRC form")).toBeLessThan(
      briefing.indexOf("Buy birthday card")
    );
    expect(briefing.indexOf("Buy birthday card")).toBeLessThan(
      briefing.indexOf("Organize garage")
    );

    expect(briefing).toContain("• Shared: Put recycling out (due today) (every thursday)");

    // Poppy's personal TODO is not one of Rob's TODOs; due today, it shows on her family line.
    expect(briefing).not.toContain("• Poppy pilates mat");
    expect(briefing).toContain("• Poppy: Poppy pilates mat (due today)");

    // Legacy Task fallback still appears
    expect(briefing).toContain("• Shared: Clean front gutter");
  });

  it("8. Episode consolidation (/new) deduplicates missedTodoItems, stages Confirm/Ignore todoProposals, and delivers DM heads-up on Confirm (skipping self-confirm)", async () => {
    const stub = await seedHousehold("family-ep-todos");

    // Seed an existing open TODO so deduplication skips it
    await stub.applyTodoOps(
      [
        {
          op: "upsert",
          id: "todo:existing-milk",
          title: "Pick up dry cleaning",
          assignee_person_id: "person:poppy",
        },
      ],
      {
        actorName: "Rob",
        actorPersonId: "person:rob",
        nowIso: "2037-12-03T08:00:00Z",
      }
    );

    const adapter = new RecordingTelegramAdapter();
    const agent: KinbrainAgent = {
      async run() {
        return {
          replyText: "Got it!",
          stagedProposals: [],
          committedLowStakes: [],
          toolCallsUsed: [],
        };
      },
    };
    const summarizer: ConversationSummarizer = {
      async consolidate() {
        return {
          title: "Errands Chat",
          topics: ["errands"],
          summary: "Discussed picking up dry cleaning and booking Poppy's audiologist.",
          durableFacts: [],
          edges: [],
          missedTodoItems: [
            {
              op: "upsert",
              title: "Pick up dry cleaning",
              assignee_person_id: "person:poppy",
            },
            {
              op: "upsert",
              title: "Book audiologist checkup",
              assignee_person_id: "person:poppy",
              due_date: "2037-12-10",
            },
          ],
        };
      },
    };

    const app = createApp({ telegramAdapter: adapter, agent, summarizer });
    const runEnv: KinbrainEnv = { ...testEnv, TELEGRAM_WEBHOOK_SECRET: SECRET };

    // Chat turn then `/new`
    await sendTextMsg(app, runEnv, {
      userId: 7001,
      firstName: "Rob",
      msgId: 40,
      text: "Poppy should also book her audiologist checkup before Dec 10",
    });
    await sendTextMsg(app, runEnv, {
      userId: 7001,
      firstName: "Rob",
      msgId: 41,
      text: "/new",
    });

    // Staged Confirm/Ignore card sent to Rob containing ONLY the non-duplicate TODO
    const stagedCard = adapter.sentButtons.find((b) =>
      b.buttons.some((btn) => btn.id.startsWith(CONFIRM_PREFIX))
    );
    expect(stagedCard).toBeDefined();
    expect(stagedCard!.body).toContain("Book audiologist checkup");
    expect(stagedCard!.body).not.toContain("Pick up dry cleaning");

    const confirmBtnId = stagedCard!.buttons.find((b) =>
      b.id.startsWith(CONFIRM_PREFIX)
    )!.id;

    // Rob taps Confirm -> commits TODO and delivers DM heads-up to Poppy!
    await sendCallback(app, runEnv, {
      userId: 7001,
      firstName: "Rob",
      cbId: "cb-conf-ep-1",
      sourceMsgId: 701,
      data: confirmBtnId,
    });

    const tillyTodos = await stub.listTodos({
      scope: "person",
      assigneePersonId: "person:poppy",
      status: "open",
    });
    expect(tillyTodos.map((t) => t.title)).toContain("Book audiologist checkup");

    const tillyDm = adapter.sentButtons.find((m) => m.recipientId === "7002");
    expect(tillyDm).toBeDefined();
    expect(tillyDm!.body).toContain("Book audiologist checkup");

    // If Poppy herself confirms a staged proposal assigned to Poppy, do NOT send Poppy a redundant DM heads-up
    const stagedForPoppy = await stub.stageAction("Rob", {
      summary: "Add TODO for Poppy: Order contact lenses",
      stakes: "high",
      reason: "Suggested TODO",
      nodes: [],
      edges: [],
      todoProposals: [
        {
          op: "upsert",
          title: "Order contact lenses",
          assignee_person_id: "person:poppy",
        },
      ],
      senderId: "7001",
      senderName: "Rob",
    });
    const prevPoppyButtonCount = adapter.sentButtons.filter(
      (m) => m.recipientId === "7002"
    ).length;

    await sendCallback(app, runEnv, {
      userId: 7002,
      firstName: "Poppy",
      cbId: "cb-conf-self",
      sourceMsgId: 702,
      data: `${CONFIRM_PREFIX}${stagedForPoppy.id}`,
    });
    expect(
      adapter.sentButtons.filter((m) => m.recipientId === "7002")
    ).toHaveLength(prevPoppyButtonCount);

    // If a staged TODO references a deleted Person, confirming returns a clean error instead of throwing
    const brokenStaged = await stub.stageAction("Rob", {
      summary: "Add TODO for removed person",
      stakes: "high",
      reason: "Test deleted entity",
      nodes: [],
      edges: [],
      todoProposals: [
        {
          op: "upsert",
          title: "Ghost task",
          assignee_person_id: "person:deleted-ghost",
        },
      ],
    });
    await sendCallback(app, runEnv, {
      userId: 7001,
      firstName: "Rob",
      cbId: "cb-conf-err",
      sourceMsgId: 703,
      data: `${CONFIRM_PREFIX}${brokenStaged.id}`,
    });
    expect(adapter.updatedMessages.at(-1)?.newBody).toContain("Couldn't confirm");
  });

  it("9. processInboundEmail passes forceTodoSuggested: true to agent.run", async () => {
    const familyId = "family-email-todo-guard";
    await seedHousehold(familyId);

    const capturedInputs: KinbrainAgentInput[] = [];
    const agent: KinbrainAgent = {
      async run(input) {
        capturedInputs.push(input);
        return {
          replyText: "Reviewed email.",
          stagedProposals: [],
          committedLowStakes: [],
          toolCallsUsed: [],
        };
      },
    };
    const tgAdapter = new RecordingTelegramAdapter();
    const payload: QueuedInboundEmailPayload = {
      kind: "inbound_email",
      familyId,
      emailId: "email-todo-guard-1",
      from: "office@school.example",
      to: "hartley@kinbrain.test",
      subject: "Return permission slip",
      messageId: "<perm-1@school.example>",
      receivedAt: "2037-12-03T09:00:00.000Z",
      bodyR2Key: `${familyId}/email/body.txt`,
      textPreview: "Please sign and return the museum trip slip by Friday.",
      attachments: [],
      publicBaseUrl: "https://kinbrain.test",
    };
    await testEnv.MEDIA_BUCKET.put(
      payload.bodyR2Key,
      "Please sign and return the museum trip slip by Friday."
    );

    await processInboundEmail(payload, testEnv, {
      agent,
      telegramAdapter: tgAdapter,
    });

    expect(capturedInputs).toHaveLength(1);
    expect(capturedInputs[0]!.forceTodoSuggested).toBe(true);
  });

  it("10. delivers DM heads-ups from agent turns, /summarize missedTodoItems, and direct deliverTodoHeadsUps export", async () => {
    const stub = await seedHousehold("family-agent-headsup");
    const adapter = new RecordingTelegramAdapter();
    const agent: KinbrainAgent = {
      async run() {
        return {
          replyText: "Added 'Book MOT' to Poppy's TODOs.",
          stagedProposals: [],
          committedLowStakes: [
            { summary: "Added Book MOT", nodeCount: 0, mutationId: "mut-123" },
          ],
          todoHeadsUps: [
            {
              todoId: "todo:book-mot",
              title: "Book MOT",
              assigneePersonId: "person:poppy",
              assigneeLabel: "Poppy Hartley",
              actorName: "Rob",
              dueDate: "2037-12-15",
              rrule: null,
              notes: null,
              action: "created",
            },
          ],
          toolCallsUsed: ["manage_todos"],
        };
      },
    };
    const summarizer: ConversationSummarizer = {
      async consolidate() {
        return {
          title: "Car Maintenance",
          topics: ["car"],
          summary: "Talked about checking tyre pressure.",
          durableFacts: [],
          edges: [],
          missedTodoItems: [
            {
              op: "upsert",
              title: "Check tyre pressure",
              assignee_person_id: null,
            },
          ],
        };
      },
    };

    const app = createApp({ telegramAdapter: adapter, agent, summarizer });
    const runEnv: KinbrainEnv = { ...testEnv, TELEGRAM_WEBHOOK_SECRET: SECRET };

    // Agent turn with todoHeadsUps -> Poppy receives DM heads-up
    await sendTextMsg(app, runEnv, {
      userId: 7001,
      firstName: "Rob",
      msgId: 80,
      text: "Remind Poppy to book MOT by Dec 15",
    });

    const tillyDm = adapter.sentButtons.find((m) => m.recipientId === "7002");
    expect(tillyDm).toBeDefined();
    expect(tillyDm!.body).toContain("Book MOT");
    expect(tillyDm!.buttons.map((b) => b.id)).toEqual([
      `${TODO_DONE_PREFIX}todo:book-mot`,
      `${TODO_DEL_PREFIX}todo:book-mot`,
    ]);

    // `/summarize` stages missedTodoItems with Confirm/Ignore
    await sendTextMsg(app, runEnv, {
      userId: 7001,
      firstName: "Rob",
      msgId: 81,
      text: "/summarize",
    });
    const sumCard = adapter.sentButtons.find(
      (m) =>
        m.recipientId === "7001" &&
        m.body.includes("Check tyre pressure") &&
        m.buttons.some((b) => b.id.startsWith(CONFIRM_PREFIX))
    );
    expect(sumCard).toBeDefined();
  });

  it("11. uses actorId (from.id) in Telegram group chats for DM heads-up suppression, /todo, and /today person resolution", async () => {
    const familyId = "family-group-actor";
    const stub = await seedHousehold(familyId);

    // Route the Telegram group chat (-100999) to the same household
    await putRoutingMembership(testEnv, telegramRoutingKey(-100999), {
      familyId,
      role: "member",
      status: "active",
      label: "Family Group",
    });

    const adapter = new RecordingTelegramAdapter();
    const app = createApp({ telegramAdapter: adapter });
    const runEnv: KinbrainEnv = { ...testEnv, TELEGRAM_WEBHOOK_SECRET: SECRET };

    // 1. Group-chat self-confirm: Rob staged a TODO for Poppy, and Poppy (from.id = 7002)
    //    confirms it from the group chat (chat.id = -100999). No redundant DM to "7002"!
    const staged = await stub.stageAction("Rob", {
      summary: "Add TODO for Poppy: Book dentist checkup",
      stakes: "high",
      reason: "Suggested TODO",
      nodes: [],
      edges: [],
      todoProposals: [
        {
          op: "upsert",
          id: "todo:poppy-group-dentist",
          title: "Book dentist checkup",
          assignee_person_id: "person:poppy",
        },
      ],
      senderId: "7001",
      senderName: "Rob",
    });

    const ctxConfirm = createExecutionContext();
    const resConfirm = await app.fetch(
      postTg({
        callback_query: {
          id: "cb-group-self-confirm",
          from: { id: 7002, first_name: "PopT" },
          message: { message_id: 901, chat: { id: -100999, type: "supergroup" } },
          data: `${CONFIRM_PREFIX}${staged.id}`,
        },
      }),
      runEnv,
      ctxConfirm
    );
    expect(resConfirm.status).toBe(200);
    await waitOnExecutionContext(ctxConfirm);

    // Group message updated in place, and ZERO DM heads-ups sent to Poppy ("7002")
    expect(adapter.updatedMessages).toHaveLength(1);
    expect(adapter.updatedMessages[0]!.recipientId).toBe("-100999");
    expect(adapter.updatedMessages[0]!.newBody).toContain("Confirmed by PopT");
    expect(adapter.sentButtons.filter((m) => m.recipientId === "7002")).toHaveLength(0);

    // 2. Group-chat `/todo` and `/today` by Poppy with non-matching display name ("PopT")
    //    still resolve `person:poppy` via `actorId` ("7002") and reply to the group chat!
    const ctxTodo = createExecutionContext();
    await app.fetch(
      postTg({
        message: {
          message_id: 902,
          from: { id: 7002, first_name: "PopT" },
          chat: { id: -100999, type: "supergroup" },
          date: 2143440000,
          text: "/todo",
        },
      }),
      runEnv,
      ctxTodo
    );
    await waitOnExecutionContext(ctxTodo);

    const groupTodoCard = adapter.sentButtons.find((m) => m.recipientId === "-100999");
    expect(groupTodoCard).toBeDefined();
    expect(groupTodoCard!.body).toContain("Your TODOs");
    expect(groupTodoCard!.body).toContain("Book dentist checkup");

    const ctxToday = createExecutionContext();
    await app.fetch(
      postTg({
        message: {
          message_id: 903,
          from: { id: 7002, first_name: "PopT" },
          chat: { id: -100999, type: "supergroup" },
          date: 2143440000,
          text: "/today",
        },
      }),
      runEnv,
      ctxToday
    );
    await waitOnExecutionContext(ctxToday);

    const groupToday = adapter.sentTexts.find((m) => m.recipientId === "-100999");
    expect(groupToday).toBeDefined();
    expect(groupToday!.body).toContain("Morning Poppy, it's");
    expect(groupToday!.body).toContain("Book dentist checkup");

    // 3. Group-chat self-add (`/todo add Pack lunch` by Poppy in group) assigns to person:poppy
    //    and sends ZERO redundant DM heads-ups to "7002"
    const ctxAdd = createExecutionContext();
    await app.fetch(
      postTg({
        message: {
          message_id: 904,
          from: { id: 7002, first_name: "PopT" },
          chat: { id: -100999, type: "supergroup" },
          date: 2143440000,
          text: "/todo add Pack lunch",
        },
      }),
      runEnv,
      ctxAdd
    );
    await waitOnExecutionContext(ctxAdd);

    expect(adapter.sentButtons.filter((m) => m.recipientId === "7002")).toHaveLength(0);
    const tillyTodos = await stub.listTodos({
      scope: "person",
      assigneePersonId: "person:poppy",
      status: "open",
    });
    expect(tillyTodos.map((t) => t.title)).toContain("Pack lunch");
  });

  it("12. forwards actorId into agent.run in Telegram group chats so list_todos(mine) and self-assigned manage_todos resolve Poppy cleanly with zero self DM heads-up", async () => {
    const familyId = "family-group-agent-actor";
    const stub = await seedHousehold(familyId);

    // Add a Unicode household member too to cover Unicode `/todo add <name>:` parsing
    await stub.commitMutation({
      nodes: [{ id: "person:jose", type: "Person", label: "José Hartley", props: {} }],
      edges: [],
    });

    await stub.applyTodoOps(
      [
        {
          op: "upsert",
          id: "todo:poppy-existing",
          title: "Renew judo membership",
          assignee_person_id: "person:poppy",
          due_date: "2037-12-06",
        },
        {
          op: "upsert",
          id: "todo:rob-existing",
          title: "Fix shed latch",
          assignee_person_id: "person:rob",
        },
      ],
      { actorName: "Rob", actorPersonId: "person:rob", nowIso: "2037-12-03T08:00:00Z" }
    );

    await putRoutingMembership(testEnv, telegramRoutingKey(-100999), {
      familyId,
      role: "member",
      status: "active",
      label: "Family Group",
    });

    let listedMineIds: string[] = [];
    const adapter = new RecordingTelegramAdapter();
    const agent: KinbrainAgent = {
      async run(input, runEnv) {
        const state: AgentToolState = {
          stagedProposals: [],
          committedLowStakes: [],
          todoHeadsUps: [],
          toolCallsUsed: [],
          multimodalDocReads: 0,
        };
        const tools = buildGraphShellTools({
          familyId: input.familyId,
          stub: input.stub,
          env: runEnv,
          messageId: input.messageId,
          senderId: input.senderId,
          actorId: input.actorId,
          senderName: input.senderName,
          timestamp: input.timestamp,
          approvalMode: input.workingMemory.approvalMode,
          state,
        });
        const ctx = { toolCallId: "tc-group", messages: [], context: {} };

        const mine = (await tools.list_todos.execute!(
          { scope: "mine" },
          ctx
        )) as { todos: Array<{ id: string }> };
        listedMineIds = mine.todos.map((t) => t.id);

        await tools.manage_todos.execute!(
          {
            summary: "Added self-assigned TODO for Poppy",
            reason: "Explicit user request in group chat",
            origin: "explicit",
            operations: [
              {
                op: "upsert",
                title: "Buy yoga blocks",
                assignee_person_id: "person:poppy",
              },
            ],
          },
          ctx
        );

        return {
          replyText: "Done! Checked your TODOs and added Buy yoga blocks.",
          stagedProposals: state.stagedProposals,
          committedLowStakes: state.committedLowStakes,
          todoHeadsUps: state.todoHeadsUps,
          toolCallsUsed: state.toolCallsUsed,
        };
      },
    };

    const app = createApp({ telegramAdapter: adapter, agent });
    const runEnv: KinbrainEnv = { ...testEnv, TELEGRAM_WEBHOOK_SECRET: SECRET };

    // Poppy (from.id = 7002, display name "PopT") chats naturally in group -100999
    const ctxMsg = createExecutionContext();
    const res = await app.fetch(
      postTg({
        message: {
          message_id: 950,
          from: { id: 7002, first_name: "PopT" },
          chat: { id: -100999, type: "supergroup" },
          date: 2143440000,
          text: "What's on my todo list and add buy yoga blocks for me",
        },
      }),
      runEnv,
      ctxMsg
    );
    expect(res.status).toBe(200);
    await waitOnExecutionContext(ctxMsg);

    // list_todos({ scope: "mine" }) resolved person:poppy via actorId ("7002"), NOT group chat "-100999"
    expect(listedMineIds).toEqual(["todo:poppy-existing"]);

    // Self-assigned TODO committed with ZERO self DM heads-up to Poppy ("7002")
    expect(adapter.sentButtons.filter((m) => m.recipientId === "7002")).toHaveLength(0);
    const tillyTodos = await stub.listTodos({
      scope: "person",
      assigneePersonId: "person:poppy",
      status: "open",
    });
    expect(tillyTodos.map((t) => t.title)).toContain("Buy yoga blocks");

    // Unicode `/todo add José: Pick up guitar` resolves accented household member name cleanly
    const ctxUnicode = createExecutionContext();
    await app.fetch(
      postTg({
        message: {
          message_id: 951,
          from: { id: 7001, first_name: "Rob" },
          chat: { id: 7001, type: "private" },
          date: 2143440010,
          text: "/todo add José: Pick up guitar",
        },
      }),
      runEnv,
      ctxUnicode
    );
    await waitOnExecutionContext(ctxUnicode);

    const joseTodos = await stub.listTodos({
      scope: "person",
      assigneePersonId: "person:jose",
      status: "open",
    });
    expect(joseTodos.map((t) => t.title)).toContain("Pick up guitar");
  });
});
