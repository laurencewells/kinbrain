import {
  createExecutionContext,
  reset,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TelegramAdapter, telegramRoutingKey } from "../src/adapters/telegram";
import type { InteractiveButton } from "../src/adapters/types";
import {
  buildExtractionPrompt,
  type ExtractionInput,
  type GraphExtractor,
} from "../src/ai/extractor";
import type {
  ConversationSummarizer,
  MemoryConsolidationInput,
} from "../src/ai/memory";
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

function postText(chatId: number, messageId: number, text: string, date = 2143402800) {
  return new Request("https://kinbrain.test/webhook/telegram", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-telegram-bot-api-secret-token": SECRET,
    },
    body: JSON.stringify({
      message: {
        message_id: messageId,
        from: { id: chatId, first_name: "Robin" },
        chat: { id: chatId },
        date,
        text,
      },
    }),
  });
}

beforeEach(async () => {});

afterEach(async () => {
  await reset();
});

describe("Conversation memory (summarize & brain load)", () => {
  it("replies conversationally to questions/greetings, logs turns, and feeds prior turns into context", async () => {
    await testEnv.USER_ROUTING.put(telegramRoutingKey(2001), "family-chat");
    const adapter = new RecordingTelegramAdapter();
    const capturedInputs: ExtractionInput[] = [];

    const extractor: GraphExtractor = {
      async extract(input) {
        capturedInputs.push(input);
        if (input.text?.includes("milk")) {
          return {
            actionable: true,
            stakes: "low",
            reason: "Preference note",
            summary: "Added Oat Milk to the shopping list.",
            nodes: [
              {
                id: "person:robin",
                type: "Person",
                label: "Robin",
                attributes: [{ key: "milk_preference", value: "oat milk" }],
              },
            ],
            edges: [],
          };
        }
        return {
          actionable: false,
          stakes: "low",
          reason: "Household question",
          summary: "",
          reply: "You currently have Oat Milk on the shopping list!",
          nodes: [],
          edges: [],
        };
      },
    };

    const app = createApp({ telegramAdapter: adapter, extractor });
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("family-chat"));

    // Turn 1: add oat milk
    const ctx1 = createExecutionContext();
    await app.fetch(postText(2001, 10, "We need oat milk", 2143402800), testEnv, ctx1);
    await waitOnExecutionContext(ctx1);
    await stub.upsertShoppingItem({ name: "Oat Milk", nowIso: "2037-12-10T09:00:00Z" });

    // Turn 2: ask what's on the list (non-actionable question with conversational reply)
    const ctx2 = createExecutionContext();
    await app.fetch(postText(2001, 11, "What's on our shopping list?", 2143402860), testEnv, ctx2);
    await waitOnExecutionContext(ctx2);

    expect(adapter.sentTexts).toEqual([
      { recipientId: "2001", body: "Added Oat Milk to the shopping list." },
      { recipientId: "2001", body: "You currently have Oat Milk on the shopping list!" },
    ]);

    // Turn 2 saw Turn 1's shopping item AND prior user + assistant conversation turns.
    const turn2Input = capturedInputs[1]!;
    expect(turn2Input.context.recentItems?.map((i) => i.id)).toContain("shop:oat-milk");
    expect(turn2Input.context.recentMessages?.map((m) => m.role)).toEqual([
      "user",
      "assistant",
    ]);

    const prompt = buildExtractionPrompt(turn2Input);
    expect(prompt).toContain("Current shopping list items:");
    expect(prompt).toContain("Recent conversation history:");
    expect(prompt).toContain("We need oat milk");
  });

  it("supports /summarize command to consolidate turns and brain-load durable non-Event facts", async () => {
    await testEnv.USER_ROUTING.put(telegramRoutingKey(2002), "family-sum");
    const adapter = new RecordingTelegramAdapter();

    const extractor: GraphExtractor = {
      async extract() {
        return {
          actionable: false,
          stakes: "low",
          reason: "Casual mention",
          summary: "",
          reply: "Got it, I'll remember Viv prefers oat milk and is allergic to peanuts.",
          nodes: [],
          edges: [],
        };
      },
    };

    let consolidatedInput: MemoryConsolidationInput | undefined;
    const summarizer: ConversationSummarizer = {
      async consolidate(input) {
        consolidatedInput = input;
        return {
          summary: "Robin noted that Viv prefers oat milk and has a peanut allergy.",
          durableFacts: [
            {
              id: "person:viv",
              type: "Person",
              label: "Viv",
              attributes: [
                { key: "allergy", value: "peanuts" },
                { key: "milk_preference", value: "oat milk" },
              ],
            },
            // Unconfirmed Event should be filtered out by the safety guardrail!
            {
              id: "event:unconfirmed-party",
              type: "Event",
              label: "Unconfirmed Party",
              attributes: [],
            },
          ],
          edges: [],
        };
      },
    };

    const app = createApp({ telegramAdapter: adapter, extractor, summarizer });

    const ctx1 = createExecutionContext();
    await app.fetch(
      postText(2002, 20, "Remember Viv prefers oat milk and is allergic to peanuts", 2143402800),
      testEnv,
      ctx1
    );
    await waitOnExecutionContext(ctx1);

    const ctx2 = createExecutionContext();
    await app.fetch(postText(2002, 21, "/summarize", 2143402860), testEnv, ctx2);
    await waitOnExecutionContext(ctx2);

    expect(consolidatedInput?.messages).toHaveLength(2); // user + assistant
    expect(adapter.sentTexts[1]?.body).toContain("Memory updated (2 messages summarized, 1 durable fact(s) loaded)");

    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("family-sum"));
    const snapshot = await stub.getGraphSnapshot();
    expect(snapshot.memory_summaries).toHaveLength(1);
    expect(snapshot.memory_summaries?.[0]?.summary).toContain("peanut allergy");
    expect(snapshot.nodes.map((n) => n.id)).toEqual(["person:viv"]);
    expect(snapshot.nodes[0]?.props.allergy).toBe("peanuts");
    expect(snapshot.recent_messages?.every((m) => m.summarized)).toBe(true);
  });

  it("auto-consolidates memory once unsummarized turns reach the threshold and loads it into future prompts", async () => {
    await testEnv.USER_ROUTING.put(telegramRoutingKey(2003), "family-auto");
    const adapter = new RecordingTelegramAdapter();
    const capturedInputs: ExtractionInput[] = [];
    let consolidations = 0;

    const extractor: GraphExtractor = {
      async extract(input) {
        capturedInputs.push(input);
        return {
          actionable: false,
          stakes: "low",
          reason: "Chat",
          summary: "",
          reply: "Noted!",
          nodes: [],
          edges: [],
        };
      },
    };

    const summarizer: ConversationSummarizer = {
      async consolidate() {
        consolidations++;
        return {
          summary: "Family discussed weekend camping gear and boiler service.",
          durableFacts: [
            {
              id: "asset:home-boiler",
              type: "Asset",
              label: "Home Boiler",
              attributes: [{ key: "status", value: "needs annual service" }],
            },
          ],
          edges: [],
        };
      },
    };

    // Threshold 4 => after 2 user+assistant exchanges (4 messages), auto-consolidate!
    const app = createApp({
      telegramAdapter: adapter,
      extractor,
      summarizer,
      memoryConsolidationThreshold: 4,
    });

    const ctx1 = createExecutionContext();
    await app.fetch(postText(2003, 30, "Thinking about camping this weekend", 2143402800), testEnv, ctx1);
    await waitOnExecutionContext(ctx1);
    expect(consolidations).toBe(0);

    const ctx2 = createExecutionContext();
    await app.fetch(postText(2003, 31, "Also the boiler needs its annual service", 2143402860), testEnv, ctx2);
    await waitOnExecutionContext(ctx2);
    expect(consolidations).toBe(1);

    // Turn 3 should now receive the consolidated memory summary in context!
    const ctx3 = createExecutionContext();
    await app.fetch(postText(2003, 32, "What did we talk about earlier?", 2143402920), testEnv, ctx3);
    await waitOnExecutionContext(ctx3);

    const turn3Context = capturedInputs[2]!.context;
    expect(turn3Context.memorySummaries).toHaveLength(1);
    expect(turn3Context.memorySummaries?.[0]?.summary).toContain("boiler service");
  });
});
