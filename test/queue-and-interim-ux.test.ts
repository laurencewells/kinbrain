import {
  createExecutionContext,
  reset,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TelegramAdapter, telegramRoutingKey } from "../src/adapters/telegram";
import type { InteractiveButton } from "../src/adapters/types";
import type { KinbrainAgent } from "../src/ai/agent";
import type { KinbrainEnv } from "../src/env";
import {
  createApp,
  handleIncomingQueueBatch,
  type QueuedIncomingPayload,
} from "../src/index";
import { putRoutingMembership } from "../src/security/routing";

const testEnv: KinbrainEnv = env;
const SECRET = "test-telegram-secret";

class InterimRecordingTelegramAdapter extends TelegramAdapter {
  readonly sentTexts: Array<{ recipientId: string; body: string }> = [];
  readonly sentButtons: Array<{
    recipientId: string;
    body: string;
    buttons: InteractiveButton[];
  }> = [];
  readonly interimStatuses: Array<{
    recipientId: string;
    body: string;
    returnedId: string;
  }> = [];
  readonly updatedMessages: Array<{
    recipientId: string;
    sourceMessageId: string;
    newBody: string;
  }> = [];
  readonly deletedMessages: Array<{ recipientId: string; messageId: string }> =
    [];
  private nextId = 500;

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
  override async sendInterimStatus(
    recipientId: string,
    body: string
  ): Promise<string> {
    const id = String(this.nextId++);
    this.interimStatuses.push({ recipientId, body, returnedId: id });
    return id;
  }
  override async updateButtonMessage(
    recipientId: string,
    sourceMessageId: string,
    newBody: string
  ): Promise<void> {
    this.updatedMessages.push({ recipientId, sourceMessageId, newBody });
  }
  override async deleteMessage(
    recipientId: string,
    messageId: string
  ): Promise<void> {
    this.deletedMessages.push({ recipientId, messageId });
  }
  override async acknowledgeCallback(): Promise<void> {}
  override async sendTyping(): Promise<void> {}
}

function postTg(text: string, msgId: number) {
  return new Request("https://kinbrain.test/webhook/telegram", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-telegram-bot-api-secret-token": SECRET,
    },
    body: JSON.stringify({
      message: {
        message_id: msgId,
        from: { id: 8801, first_name: "Robin" },
        chat: { id: 8801, type: "private" },
        date: 2143449200 + msgId,
        text,
      },
    }),
  });
}

beforeEach(async () => {});

afterEach(async () => {
  await reset();
});

describe("Cloudflare Queue consumer & interim status UX", () => {
  it("processes queued Telegram batches via handleIncomingQueueBatch with extended timeout and acks", async () => {
    await putRoutingMembership(testEnv, telegramRoutingKey(8801), {
      familyId: "queue-fam",
      role: "admin",
      status: "active",
      label: "Robin",
    });

    const adapter = new InterimRecordingTelegramAdapter();
    let seenTimeoutMs: number | undefined;
    const agent: KinbrainAgent = {
      async run(input) {
        seenTimeoutMs = input.agentTimeoutMs;
        return {
          replyText: "Processed cleanly via Queue!",
          stagedProposals: [],
          committedLowStakes: [],
          toolCallsUsed: [],
        };
      },
    };

    let acked = false;
    const batch = {
      queue: "kinbrain-incoming",
      messages: [
        {
          id: "q-1",
          timestamp: new Date(),
          attempts: 1,
          body: {
            channel: "telegram",
            publicBaseUrl: "https://kinbrain.test",
            messages: [
              {
                channel: "telegram",
                messageId: "101",
                senderId: "8801",
                actorId: "8801",
                routingKey: telegramRoutingKey(8801),
                senderName: "Robin",
                timestamp: "2037-12-03T10:30:00Z",
                text: "What's on our calendar?",
              },
            ],
          } satisfies QueuedIncomingPayload,
          ack() {
            acked = true;
          },
          retry() {},
        },
      ],
      ackAll() {},
      retryAll() {},
    } as unknown as MessageBatch<QueuedIncomingPayload>;

    await handleIncomingQueueBatch(batch, testEnv, {
      telegramAdapter: adapter,
      agent,
    });

    expect(acked).toBe(true);
    expect(seenTimeoutMs).toBeGreaterThanOrEqual(60_000);
    expect(adapter.sentTexts).toEqual([
      { recipientId: "8801", body: "Processed cleanly via Queue!" },
    ]);
  });

  it("sends an interim status message on slow turns and replaces it in place with the final answer (and skips it on fast turns)", async () => {
    await putRoutingMembership(testEnv, telegramRoutingKey(8801), {
      familyId: "interim-fam",
      role: "admin",
      status: "active",
      label: "Robin",
    });

    const adapter = new InterimRecordingTelegramAdapter();
    let delayMs = 90;
    let shouldStage = false;

    const agent: KinbrainAgent = {
      async run(input) {
        if (delayMs > 0) {
          await new Promise((r) => setTimeout(r, delayMs));
        }
        if (shouldStage) {
          const staged = await input.stub.stageAction("Robin", {
            summary: "Add Dentist on Friday?",
            stakes: "high",
            reason: "Calendar event",
            nodes: [],
            edges: [],
          });
          return {
            replyText: "",
            stagedProposals: [{ staged, summary: "Add Dentist on Friday?" }],
            committedLowStakes: [],
            toolCallsUsed: [],
          };
        }
        return {
          replyText: "All done — here is your full answer!",
          stagedProposals: [],
          committedLowStakes: [],
          toolCallsUsed: [],
        };
      },
    };

    const app = createApp({
      telegramAdapter: adapter,
      agent,
      interimDelayMs: 30,
    });

    // 1. Slow plain-text turn -> sends interim message, then edits it in place!
    const ctx1 = createExecutionContext();
    await app.fetch(postTg("Slow question", 1), testEnv, ctx1);
    await waitOnExecutionContext(ctx1);

    expect(adapter.interimStatuses).toHaveLength(1);
    expect(adapter.updatedMessages).toHaveLength(1);
    expect(adapter.updatedMessages[0]).toEqual({
      recipientId: "8801",
      sourceMessageId: adapter.interimStatuses[0]!.returnedId,
      newBody: "All done — here is your full answer!",
    });
    expect(adapter.sentTexts).toHaveLength(0);

    // 2. Slow turn that stages Confirm/Ignore -> deletes interim placeholder and sends buttons!
    shouldStage = true;
    const ctx2 = createExecutionContext();
    await app.fetch(postTg("Book dentist", 2), testEnv, ctx2);
    await waitOnExecutionContext(ctx2);

    expect(adapter.interimStatuses).toHaveLength(2);
    expect(adapter.deletedMessages).toEqual([
      { recipientId: "8801", messageId: adapter.interimStatuses[1]!.returnedId },
    ]);
    expect(adapter.sentButtons).toHaveLength(1);
    expect(adapter.sentButtons[0]?.body).toContain("Add Dentist on Friday?");

    // 3. Fast turn (< 30ms) -> NO interim message at all!
    shouldStage = false;
    delayMs = 0;
    const ctx3 = createExecutionContext();
    await app.fetch(postTg("Quick hello", 3), testEnv, ctx3);
    await waitOnExecutionContext(ctx3);

    expect(adapter.interimStatuses).toHaveLength(2); // unchanged!
    expect(adapter.sentTexts).toHaveLength(1);
  });

  it("shows an interim summarizing status on slow /summarize and /new and replaces it in place", async () => {
    await putRoutingMembership(testEnv, telegramRoutingKey(8801), {
      familyId: "interim-sum-fam",
      role: "admin",
      status: "active",
      label: "Robin",
    });

    const stub = testEnv.KINBRAIN_DO.get(
      testEnv.KINBRAIN_DO.idFromName("interim-sum-fam")
    );
    await stub.recordMessage({
      id: "m-s1",
      channel: "telegram",
      senderId: "8801",
      senderName: "Robin",
      role: "user",
      text: "We decided to visit Cornwall in December.",
      createdAt: "2037-12-03T10:00:00Z",
    });

    const adapter = new InterimRecordingTelegramAdapter();
    const app = createApp({
      telegramAdapter: adapter,
      interimDelayMs: 25,
      summarizer: {
        async consolidate() {
          await new Promise((r) => setTimeout(r, 80));
          return {
            title: "Cornwall Plans",
            topics: ["travel"],
            summary: "Decided on a Cornwall trip in December.",
            durableFacts: [],
            edges: [],
          };
        },
      },
    });

    // 1. Slow /summarize -> sends interim status, then edits it in place with summary
    const ctx1 = createExecutionContext();
    await app.fetch(postTg("/summarize", 10), testEnv, ctx1);
    await waitOnExecutionContext(ctx1);

    expect(adapter.interimStatuses).toHaveLength(1);
    expect(adapter.interimStatuses[0]?.body).toContain("Summarizing");
    expect(adapter.updatedMessages).toHaveLength(1);
    expect(adapter.updatedMessages[0]?.sourceMessageId).toBe(
      adapter.interimStatuses[0]!.returnedId
    );
    expect(adapter.updatedMessages[0]?.newBody).toContain(
      "Decided on a Cornwall trip in December."
    );
    expect(adapter.sentTexts).toHaveLength(0);

    // 2. Seed an active episode message and run slow /new -> sends interim status & edits in place
    const ep = await stub.resolveEpisode({
      channel: "telegram",
      senderId: "8801",
      timestampIso: "2037-12-03T10:10:00Z",
    });
    await stub.recordMessage({
      id: "m-s2",
      channel: "telegram",
      senderId: "8801",
      senderName: "Robin",
      role: "user",
      text: "Also book the ferry.",
      createdAt: "2037-12-03T10:10:01Z",
      episodeId: ep.episode.id,
    });

    const ctx2 = createExecutionContext();
    await app.fetch(postTg("/new", 11), testEnv, ctx2);
    await waitOnExecutionContext(ctx2);

    expect(adapter.interimStatuses).toHaveLength(2);
    expect(adapter.updatedMessages).toHaveLength(2);
    expect(adapter.updatedMessages[1]?.sourceMessageId).toBe(
      adapter.interimStatuses[1]!.returnedId
    );
    expect(adapter.updatedMessages[1]?.newBody).toContain("Cornwall Plans");
  });
});
