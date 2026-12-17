import {
  createExecutionContext,
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TelegramAdapter, telegramRoutingKey } from "../src/adapters/telegram";
import type { InteractiveButton } from "../src/adapters/types";
import type { KinbrainAgent, KinbrainAgentInput } from "../src/ai/agent";
import type { ConversationSummarizer } from "../src/ai/memory";
import type { KinbrainEnv } from "../src/env";
import { createApp } from "../src/index";

const testEnv: KinbrainEnv = env;
const SECRET = "test-telegram-secret";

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
  override async acknowledgeCallback(): Promise<void> {}
  override async sendTyping(): Promise<void> {}
}

function postUpdate(msg: Record<string, unknown>) {
  return new Request("https://kinbrain.test/webhook/telegram", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-telegram-bot-api-secret-token": SECRET,
    },
    body: JSON.stringify({ message: msg }),
  });
}

beforeEach(async () => {});

afterEach(async () => {
  await reset();
});

describe("Episode boundaries & lifecycle", () => {
  it("groups messages within 45 min into one episode, closes stale episode after idle gap, and supports reply_to_message", async () => {
    await testEnv.USER_ROUTING.put(telegramRoutingKey(3001), "family-ep");
    const adapter = new RecordingTelegramAdapter();
    const capturedInputs: KinbrainAgentInput[] = [];
    let summariesCreated = 0;

    const agent: KinbrainAgent = {
      async run(input) {
        capturedInputs.push(input);
        return {
          replyText: `Ack: ${input.text}`,
          stagedProposals: [],
          committedLowStakes: [],
          toolCallsUsed: [],
        };
      },
    };

    const summarizer: ConversationSummarizer = {
      async consolidate() {
        summariesCreated++;
        return {
          title: "Extension Inspection Chat",
          topics: ["extension", "building-control"],
          summary: "Robin discussed the building inspection with Simon Wardle.",
          durableFacts: [
            {
              id: "person:simon-wardle",
              type: "Person",
              label: "Simon Wardle",
              attributes: [{ key: "role", value: "Building Control Inspector" }],
            },
          ],
          edges: [],
        };
      },
    };

    const app = createApp({
      telegramAdapter: adapter,
      agent,
      summarizer,
      episodeIdleGapMs: 45 * 60 * 1000,
    });

    const t0 = 1796247600; // 2026-12-02T21:40:00Z
    // Turn 1
    const ctx1 = createExecutionContext();
    await app.fetch(
      postUpdate({
        message_id: 101,
        from: { id: 3001, first_name: "Robin" },
        chat: { id: 3001 },
        date: t0,
        text: "Simon came by for the inspection",
      }),
      testEnv,
      ctx1
    );
    await waitOnExecutionContext(ctx1);

    // Turn 2: 10 minutes later -> SAME episode
    const ctx2 = createExecutionContext();
    await app.fetch(
      postUpdate({
        message_id: 102,
        from: { id: 3001, first_name: "Robin" },
        chat: { id: 3001 },
        date: t0 + 10 * 60,
        text: "He said no contraventions",
      }),
      testEnv,
      ctx2
    );
    await waitOnExecutionContext(ctx2);

    expect(capturedInputs[0]!.workingMemory.activeEpisode.id).toBe(
      capturedInputs[1]!.workingMemory.activeEpisode.id
    );
    expect(capturedInputs[1]!.workingMemory.activeEpisodeMessages).toHaveLength(2);
    expect(summariesCreated).toBe(0);

    // Turn 3: 60 minutes after Turn 2 (> 45 min gap) replying directly to msg 101 -> NEW episode, old episode closed & consolidated!
    const ctx3 = createExecutionContext();
    await app.fetch(
      postUpdate({
        message_id: 103,
        from: { id: 3001, first_name: "Robin" },
        chat: { id: 3001 },
        date: t0 + 70 * 60,
        text: "What was his surname again?",
        reply_to_message: { message_id: 101 },
      }),
      testEnv,
      ctx3
    );
    await waitOnExecutionContext(ctx3);

    expect(summariesCreated).toBe(1);
    expect(capturedInputs[2]!.workingMemory.activeEpisode.id).not.toBe(
      capturedInputs[1]!.workingMemory.activeEpisode.id
    );
    // Active episode messages should NOT contain stale Turn 1/2 turns!
    expect(capturedInputs[2]!.workingMemory.activeEpisodeMessages).toHaveLength(0);
    // Last closed episode summary AND the directly replied-to message ARE provided!
    expect(capturedInputs[2]!.workingMemory.lastClosedEpisode?.title).toBe(
      "Extension Inspection Chat"
    );
    expect(capturedInputs[2]!.workingMemory.repliedMessage?.text).toBe(
      "Simon came by for the inspection"
    );
    // Brain-loaded Person from closed episode is now in the Person roster!
    expect(
      capturedInputs[2]!.workingMemory.people.map((p) => p.id)
    ).toContain("person:simon-wardle");
  });

  it("closes the active episode cleanly on /new and preserves multiplexed DO briefing alarm", async () => {
    await testEnv.USER_ROUTING.put(telegramRoutingKey(3002), "family-new-cmd");
    const adapter = new RecordingTelegramAdapter();
    const capturedInputs: KinbrainAgentInput[] = [];

    const agent: KinbrainAgent = {
      async run(input) {
        capturedInputs.push(input);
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
          title: "Weekend Groceries",
          topics: ["groceries"],
          summary: "Robin planned to pick up coffee and sourdough.",
          durableFacts: [],
          edges: [],
        };
      },
    };

    const app = createApp({ telegramAdapter: adapter, agent, summarizer });

    const t0 = 1796247600;
    const ctx1 = createExecutionContext();
    await app.fetch(
      postUpdate({
        message_id: 201,
        from: { id: 3002, first_name: "Robin" },
        chat: { id: 3002 },
        date: t0,
        text: "Need coffee and sourdough",
      }),
      testEnv,
      ctx1
    );
    await waitOnExecutionContext(ctx1);

    const ctx2 = createExecutionContext();
    await app.fetch(
      postUpdate({
        message_id: 202,
        from: { id: 3002, first_name: "Robin" },
        chat: { id: 3002 },
        date: t0 + 60,
        text: "/new",
      }),
      testEnv,
      ctx2
    );
    await waitOnExecutionContext(ctx2);

    expect(adapter.sentTexts[1]?.body).toContain('Archived previous episode "Weekend Groceries"');

    // Follow-up message lands in the fresh episode
    const ctx3 = createExecutionContext();
    await app.fetch(
      postUpdate({
        message_id: 203,
        from: { id: 3002, first_name: "Robin" },
        chat: { id: 3002 },
        date: t0 + 120,
        text: "Now about the car MOT",
      }),
      testEnv,
      ctx3
    );
    await waitOnExecutionContext(ctx3);

    expect(capturedInputs[1]!.workingMemory.activeEpisode.id).not.toBe(
      capturedInputs[0]!.workingMemory.activeEpisode.id
    );
    expect(capturedInputs[1]!.workingMemory.activeEpisodeMessages).toHaveLength(0);

    // Trigger multiplexed alarm (episode idle check) and verify briefing alarm remains scheduled!
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("family-new-cmd"));
    await stub.scheduleNextBriefing(Date.parse("2026-12-03T06:00:00Z"));
    await stub.scheduleEpisodeIdleCheck(Date.parse("2026-12-02T22:30:00Z"));

    const ran = await runDurableObjectAlarm(stub);
    expect(ran).toBe(true);

    const nextAlarm = await runInDurableObject(stub, async (_instance, state) => {
      return state.storage.getAlarm();
    });
    expect(nextAlarm).not.toBeNull();
  });
});
