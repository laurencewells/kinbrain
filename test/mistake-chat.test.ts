import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { TelegramAdapter, telegramRoutingKey } from "../src/adapters/telegram";
import type { IncomingMessage, InteractiveButton } from "../src/adapters/types";
import type { KinbrainAgent } from "../src/ai/agent";
import type { KinbrainEnv } from "../src/env";
import { parseThumbsDown } from "../src/feedback/chat";
import { processIncomingMessages } from "../src/interceptor";

const testEnv: KinbrainEnv = env;

afterEach(async () => {
  await reset();
});

class RecordingTelegramAdapter extends TelegramAdapter {
  readonly sentTexts: Array<{ recipientId: string; body: string }> = [];
  override async sendText(recipientId: string, body: string): Promise<void> {
    this.sentTexts.push({ recipientId, body });
  }
  override async sendInteractiveButtons(recipientId: string, body: string, _b: InteractiveButton[]): Promise<void> {
    this.sentTexts.push({ recipientId, body });
  }
  override async acknowledgeCallback(): Promise<void> {}
  override async sendTyping(): Promise<void> {}
}

function countingAgent(): KinbrainAgent & { calls: number } {
  const a = {
    calls: 0,
    async run() {
      a.calls++;
      return { replyText: "ok", stagedProposals: [], committedLowStakes: [], toolCallsUsed: [] };
    },
  };
  return a;
}

function tgMessage(text: string, over: Partial<IncomingMessage> = {}): IncomingMessage {
  return {
    channel: "telegram",
    messageId: `tg-${Math.random().toString(36).slice(2)}`,
    senderId: "4001",
    actorId: "4001",
    routingKey: telegramRoutingKey(4001),
    senderName: "Viv",
    timestamp: new Date().toISOString(),
    text,
    ...over,
  };
}

describe("parseThumbsDown", () => {
  it("takes a leading 👎 (any skin tone) and the rest as the comment", () => {
    expect(parseThumbsDown("👎 wrong day")).toEqual({ comment: "wrong day" });
    expect(parseThumbsDown("  👎🏽  ")).toEqual({ comment: null });
    expect(parseThumbsDown("👎️that's Tilly's")).toEqual({ comment: "that's Tilly's" });
  });
  it("ignores a 👎 that isn't at the start", () => {
    expect(parseThumbsDown("I'd 👎 that")).toBeNull();
    expect(parseThumbsDown(undefined)).toBeNull();
    expect(parseThumbsDown("👍")).toBeNull();
  });
});

describe("👎 in chat", () => {
  it("records a report with the comment, replies, and never reaches the agent", async () => {
    await testEnv.USER_ROUTING.put(telegramRoutingKey(4001), "family-thumbs");
    const adapter = new RecordingTelegramAdapter();
    const agent = countingAgent();
    await processIncomingMessages([tgMessage("👎 that's Tilly's not mine")], testEnv, { adapter, agent });
    expect(agent.calls).toBe(0);
    expect(adapter.sentTexts.map((t) => t.body)).toEqual(["Thanks — noted for review."]);
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("family-thumbs"));
    const [report] = await stub.listMistakeReports();
    expect(report?.comment).toBe("that's Tilly's not mine");
    expect(report?.source).toBe("chat");
    expect(report?.snapshot.messages.some((m) => m.text.includes("👎"))).toBe(false);
  });

  it("targets the briefing when it was the last thing Kinbrain sent", async () => {
    await testEnv.USER_ROUTING.put(telegramRoutingKey(4001), "family-thumbs-b");
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("family-thumbs-b"));
    await stub.recordSentBriefing("4001", "Morning Viv! Hearing test Thu 9am", new Date().toISOString());
    const adapter = new RecordingTelegramAdapter();
    await processIncomingMessages([tgMessage("👎", { replyToMessageId: "555" })], testEnv, { adapter, agent: countingAgent() });
    const [report] = await stub.listMistakeReports();
    expect(report?.source).toBe("briefing");
    expect(report?.channelMsgId).toBe("555");
    expect(report?.comment).toBeNull();
    expect(report?.snapshot.briefing?.text).toBe("Morning Viv! Hearing test Thu 9am");
  });

  it("ignores a 👎 from an unrouted sender", async () => {
    const adapter = new RecordingTelegramAdapter();
    const agent = countingAgent();
    await processIncomingMessages([tgMessage("👎 nope", { routingKey: telegramRoutingKey(9999), senderId: "9999", actorId: "9999" })], testEnv, { adapter, agent });
    expect(adapter.sentTexts).toEqual([]);
    expect(agent.calls).toBe(0);
  });
});

describe("👎 targeting and captions", () => {
  it("a 👎 with a photo is a report and never reaches the agent", async () => {
    await testEnv.USER_ROUTING.put(telegramRoutingKey(4001), "family-thumbs-media");
    const adapter = new RecordingTelegramAdapter();
    const agent = countingAgent();
    await processIncomingMessages(
      [tgMessage("👎 see screenshot", { media: { kind: "image", mediaId: "file-1", mimeType: "image/jpeg" } as IncomingMessage["media"] })],
      testEnv,
      { adapter, agent }
    );
    expect(agent.calls).toBe(0);
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("family-thumbs-media"));
    expect((await stub.listMistakeReports())[0]?.comment).toBe("see screenshot");
  });

  it("a 👎 quoting something other than the briefing is a chat report, even after a briefing", async () => {
    await testEnv.USER_ROUTING.put(telegramRoutingKey(4001), "family-thumbs-q");
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("family-thumbs-q"));
    await stub.recordSentBriefing("4001", "Morning", new Date().toISOString(), "900");
    const adapter = new RecordingTelegramAdapter();
    await processIncomingMessages([tgMessage("👎", { replyToMessageId: "812" })], testEnv, { adapter, agent: countingAgent() });
    await processIncomingMessages([tgMessage("👎", { replyToMessageId: "900" })], testEnv, { adapter, agent: countingAgent() });
    const [second, first] = await stub.listMistakeReports();
    expect(first?.source).toBe("chat");
    expect(second?.source).toBe("briefing");
  });
});
