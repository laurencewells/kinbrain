import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import type { KinbrainEnv } from "../src/env";
import type { IncomingMessage, MessagingAdapter } from "../src/adapters/types";
import type { KinbrainAgent, KinbrainAgentInput, KinbrainAgentResult } from "../src/ai/agent";
import {
  activeTurnKey,
  shouldSuppressSupersededReply,
  shouldTrackSupersede,
} from "../src/debounce";
import { processIncomingMessages } from "../src/interceptor";

const testEnv: KinbrainEnv = env;

afterEach(async () => {
  await reset();
});

function msg(overrides: Partial<IncomingMessage> = {}): IncomingMessage {
  return {
    channel: "telegram",
    messageId: "tg.1",
    senderId: "447700900002",
    routingKey: "telegram:447700900002",
    senderName: "Nadia",
    timestamp: "2037-12-06T10:00:00.000Z",
    text: "Swimming is moved",
    ...overrides,
  };
}

describe("mid-flight supersede helpers", () => {
  it("tracks plain conversational text turns but never commands, buttons, or media", () => {
    expect(shouldTrackSupersede(msg())).toBe(true);
    expect(shouldTrackSupersede(msg({ text: "/today" }))).toBe(false);
    expect(
      shouldTrackSupersede(msg({ buttonReply: { id: "confirm:1", title: "Confirm" } }))
    ).toBe(false);
    expect(
      shouldTrackSupersede(
        msg({ media: { mediaId: "m1", kind: "document", filename: "letter.pdf" } })
      )
    ).toBe(false);
    expect(shouldTrackSupersede(msg({ text: "   " }))).toBe(false);
  });

  it("only suppresses a superseded reply when no mutations were committed or staged", () => {
    expect(
      shouldSuppressSupersededReply({ committedLowStakes: [], stagedProposals: [] })
    ).toBe(true);
    expect(
      shouldSuppressSupersededReply({
        committedLowStakes: [{ summary: "Added milk", nodeCount: 1 }],
        stagedProposals: [],
      })
    ).toBe(false);
  });

  it("isolates turn keys by sender and group actor", () => {
    expect(activeTurnKey(msg({ senderId: "+441" }))).not.toBe(
      activeTurnKey(msg({ senderId: "+442" }))
    );
    expect(activeTurnKey(msg({ actorId: "a1" }))).not.toBe(
      activeTurnKey(msg({ actorId: "a2" }))
    );
  });
});

describe("zero-lag mid-flight supersede (KinbrainDO + interceptor)", () => {
  it("cancels Message 1's stale reply when Message 2 arrives while Message 1 is still thinking", async () => {
    await testEnv.USER_ROUTING.put(
      "telegram:447700900002",
      JSON.stringify({ familyId: "supersede-fam", role: "member", status: "active" })
    );

    const sentTexts: Array<{ recipientId: string; body: string }> = [];
    const adapter: MessagingAdapter = {
      channel: "telegram",
      verifySignature: async () => true,
      parseIncoming: () => [],
      sendTyping: async () => {},
      sendText: async (recipientId, body) => {
        sentTexts.push({ recipientId, body });
      },
      sendInteractiveButtons: async () => {},
    };

    const agentInputs: KinbrainAgentInput[] = [];
    let markM1Started!: () => void;
    const m1Started = new Promise<void>((r) => { markM1Started = r; });
    let releaseM1!: () => void;
    const m1CanFinish = new Promise<void>((r) => { releaseM1 = r; });

    const fakeAgent: KinbrainAgent = {
      run: async (input): Promise<KinbrainAgentResult> => {
        agentInputs.push(input);
        if (input.messageId === "wamid.1") {
          markM1Started();
          await m1CanFinish;
          return {
            replyText: "Moved to when?",
            stagedProposals: [],
            committedLowStakes: [],
            todoHeadsUps: [],
            toolCallsUsed: [],
          };
        }
        releaseM1();
        return {
          replyText: "Moved swimming to Thursdays at 5pm.",
          stagedProposals: [],
          committedLowStakes: [],
          todoHeadsUps: [],
          toolCallsUsed: [],
        };
      },
    };

    const m1 = msg({ messageId: "wamid.1", text: "Swimming is moved" });
    const m2 = msg({
      messageId: "wamid.2",
      timestamp: "2037-12-06T10:00:02.000Z",
      text: "to Thursdays at 5pm",
    });

    const p1 = processIncomingMessages([m1], testEnv, {
      adapter,
      agent: fakeAgent,
      interimDelayMs: 5_000,
    });
    await m1Started;
    const p2 = processIncomingMessages([m2], testEnv, {
      adapter,
      agent: fakeAgent,
      interimDelayMs: 5_000,
    });
    await Promise.all([p1, p2]);

    // Message 2 saw Message 1 already logged in the active episode.
    const m2Input = agentInputs.find((i) => i.messageId === "wamid.2");
    expect(
      m2Input?.workingMemory.activeEpisodeMessages.some((m) =>
        m.text.includes("Swimming is moved")
      )
    ).toBe(true);

    // Message 1's stale "Moved to when?" was silently cancelled; only Message 2 replied.
    expect(sentTexts).toHaveLength(1);
    expect(sentTexts[0]!.body).toBe("Moved swimming to Thursdays at 5pm.");
  });

  it("never suppresses Message 1 if it already committed a mutation before Message 2 arrived", async () => {
    await testEnv.USER_ROUTING.put(
      "telegram:447700900002",
      JSON.stringify({ familyId: "supersede-commit", role: "member", status: "active" })
    );

    const sentTexts: Array<{ recipientId: string; body: string }> = [];
    const adapter: MessagingAdapter = {
      channel: "telegram",
      verifySignature: async () => true,
      parseIncoming: () => [],
      sendTyping: async () => {},
      sendText: async (recipientId, body) => {
        sentTexts.push({ recipientId, body });
      },
      sendInteractiveButtons: async () => {},
    };

    let markM1Started!: () => void;
    const m1Started = new Promise<void>((r) => { markM1Started = r; });
    let releaseM1!: () => void;
    const m1CanFinish = new Promise<void>((r) => { releaseM1 = r; });

    const fakeAgent: KinbrainAgent = {
      run: async (input): Promise<KinbrainAgentResult> => {
        if (input.messageId === "wamid.1") {
          markM1Started();
          await m1CanFinish;
          return {
            replyText: "Added milk.",
            stagedProposals: [],
            committedLowStakes: [{ summary: "Added milk", nodeCount: 1 }],
            todoHeadsUps: [],
            toolCallsUsed: ["remember"],
          };
        }
        releaseM1();
        return {
          replyText: "Added eggs too.",
          stagedProposals: [],
          committedLowStakes: [],
          todoHeadsUps: [],
          toolCallsUsed: [],
        };
      },
    };

    const p1 = processIncomingMessages(
      [msg({ messageId: "wamid.1", text: "Add milk" })],
      testEnv,
      { adapter, agent: fakeAgent, interimDelayMs: 5_000 }
    );
    await m1Started;
    const p2 = processIncomingMessages(
      [msg({ messageId: "wamid.2", text: "and eggs", timestamp: "2037-12-06T10:00:02.000Z" })],
      testEnv,
      { adapter, agent: fakeAgent, interimDelayMs: 5_000 }
    );
    await Promise.all([p1, p2]);

    expect(sentTexts).toHaveLength(2);
    expect(sentTexts.map((t) => t.body)).toContain("Added milk.");
    expect(sentTexts.map((t) => t.body)).toContain("Added eggs too.");
  });

  it("keeps simultaneous messages from different household members independent", async () => {
    await testEnv.USER_ROUTING.put(
      "telegram:447700900001",
      JSON.stringify({ familyId: "supersede-sep", role: "admin", status: "active" })
    );
    await testEnv.USER_ROUTING.put(
      "telegram:447700900002",
      JSON.stringify({ familyId: "supersede-sep", role: "member", status: "active" })
    );

    const sentTexts: Array<{ recipientId: string; body: string }> = [];
    const adapter: MessagingAdapter = {
      channel: "telegram",
      verifySignature: async () => true,
      parseIncoming: () => [],
      sendTyping: async () => {},
      sendText: async (recipientId, body) => {
        sentTexts.push({ recipientId, body });
      },
      sendInteractiveButtons: async () => {},
    };

    const fakeAgent: KinbrainAgent = {
      run: async (input): Promise<KinbrainAgentResult> => {
        await new Promise((r) => setTimeout(r, 60));
        return {
          replyText: `OK ${input.senderName}`,
          stagedProposals: [],
          committedLowStakes: [],
          todoHeadsUps: [],
          toolCallsUsed: [],
        };
      },
    };

    await Promise.all([
      processIncomingMessages(
        [
          msg({
            messageId: "wamid.L1",
            senderId: "+447700900001",
            routingKey: "telegram:447700900001",
            senderName: "Robin",
            text: "Book MOT",
          }),
        ],
        testEnv,
        { adapter, agent: fakeAgent, interimDelayMs: 5_000 }
      ),
      processIncomingMessages(
        [
          msg({
            messageId: "wamid.J1",
            senderId: "+447700900002",
            routingKey: "telegram:447700900002",
            senderName: "Nadia",
            text: "Buy milk",
          }),
        ],
        testEnv,
        { adapter, agent: fakeAgent, interimDelayMs: 5_000 }
      ),
    ]);

    expect(sentTexts).toHaveLength(2);
    expect(sentTexts.map((t) => t.body).sort()).toEqual(["OK Nadia", "OK Robin"]);
  });
});
