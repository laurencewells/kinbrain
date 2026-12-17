import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { KinbrainAgent } from "../src/ai/agent";
import type { KinbrainEnv } from "../src/env";
import { createEvalAdapter } from "../src/eval/adapter";
import { encodeEvalRecipient } from "../src/eval/guard";
import type { EvalTurnRecord } from "../src/eval/types";
import { handleIncomingQueueBatch, type QueuedIncomingPayload } from "../src/index";
import { putRoutingMembership } from "../src/security/routing";

const testEnv: KinbrainEnv = env;

function stubFor(name: string) {
  return testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(name));
}

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

function makeMessage(familyId: string, messageId: string, text: string) {
  const senderId = encodeEvalRecipient(familyId, "robin");
  return {
    channel: "telegram" as const,
    messageId,
    senderId,
    routingKey: `telegram:${senderId}`,
    senderName: "Robin",
    timestamp: new Date().toISOString(),
    text,
  };
}

function makeBatch(familyId: string, messageId: string, text: string) {
  let acked = false;
  const batch = {
    queue: "kinbrain-incoming",
    messages: [
      {
        id: "q1",
        attempts: 1,
        body: {
          channel: "telegram",
          publicBaseUrl: "https://kinbrain.test",
          eval: { familyId },
          messages: [makeMessage(familyId, messageId, text)],
        } satisfies QueuedIncomingPayload,
        ack: () => {
          acked = true;
        },
        retry: () => {},
      },
    ],
  } as unknown as MessageBatch<QueuedIncomingPayload>;
  return { batch, wasAcked: () => acked };
}

async function seedFamily(familyId: string) {
  await putRoutingMembership(
    testEnv,
    `telegram:${encodeEvalRecipient(familyId, "robin")}`,
    { familyId, role: "admin", status: "active", label: "Robin" }
  );
  const stub = stubFor(familyId);
  await stub.evalInit(familyId);
  return stub;
}

describe("eval adapter", () => {
  it("sendText records to the family outbox", async () => {
    const stub = stubFor("eval-a1");
    await stub.evalInit("eval-a1");
    await stub.evalBeginTurn("t1");
    const adapter = createEvalAdapter();
    await adapter.sendText(encodeEvalRecipient("eval-a1", "robin"), "hello", testEnv);
    const turn = (await stub.evalGetTurn("t1")) as EvalTurnRecord | null;
    expect(turn?.replies.map((r) => ({ kind: r.kind, body: r.body }))).toEqual([
      { kind: "text", body: "hello" },
    ]);
  });

  it("sendText refuses non-eval recipients", async () => {
    const adapter = createEvalAdapter();
    await expect(adapter.sendText("123456", "x", testEnv)).rejects.toThrow();
  });

  it("downloadMedia refuses keys outside the family upload prefix", async () => {
    const adapter = createEvalAdapter();
    for (const key of [
      "eval-a1/other/x.pdf",
      "fam-1/_eval_uploads/x.pdf",
      "eval-a1/_eval_uploads/../x",
      "x.pdf",
    ]) {
      expect(await adapter.downloadMedia!(key, testEnv)).toBeNull();
    }
  });

  it("downloadMedia returns stashed bytes", async () => {
    await testEnv.MEDIA_BUCKET.put(
      "eval-a1/_eval_uploads/u1-note.txt",
      "hello file",
      { httpMetadata: { contentType: "text/plain" } }
    );
    const adapter = createEvalAdapter();
    const media = await adapter.downloadMedia!("eval-a1/_eval_uploads/u1-note.txt", testEnv);
    expect(media?.mimeType).toBe("text/plain");
    expect(media?.filename).toBe("note.txt");
    expect(new TextDecoder().decode(media!.data)).toBe("hello file");
  });
});

describe("eval queue branch", () => {
  it("queue consumer drops eval payload when EVAL_MODE is unset", async () => {
    const stub = await seedFamily("eval-a1");
    const { batch, wasAcked } = makeBatch("eval-a1", "m1", "hi");
    await handleIncomingQueueBatch(
      batch,
      { ...testEnv, EVAL_MODE: undefined } as KinbrainEnv,
      { agent: { run: async () => { throw new Error("must not run"); } } }
    );
    expect(wasAcked()).toBe(true);
    expect(await stub.evalGetTurn("m1")).toBeNull();
  });

  it("skips messages whose sender is not in the payload's eval family", async () => {
    const stub = await seedFamily("eval-a1");
    const { batch, wasAcked } = makeBatch("eval-a1", "m9", "hi");
    (batch.messages[0]!.body as { messages: Array<{ senderId: string }> }).messages[0]!.senderId = "123456";
    await handleIncomingQueueBatch(batch, testEnv, {
      agent: { run: async () => { throw new Error("must not run"); } },
    });
    expect(wasAcked()).toBe(true);
    expect(await stub.evalGetTurn("m9")).toBeNull();
  });

  it("finishes the turn and surfaces the pipeline snag reply when the agent throws", async () => {
    const stub = await seedFamily("eval-a1");
    const agent: KinbrainAgent = {
      async run() {
        throw new Error("agent exploded");
      },
    };
    const { batch, wasAcked } = makeBatch("eval-a1", "m2", "hi");
    await handleIncomingQueueBatch(batch, testEnv, { agent });
    expect(wasAcked()).toBe(true);
    const turn = (await stub.evalGetTurn("m2")) as EvalTurnRecord | null;
    // processIncomingMessages swallows per-message failures and replies with a
    // snag message, so the turn completes cleanly with that reply recorded.
    expect(turn?.status).toBe("done");
    expect(turn?.replies.some((r) => r.body.includes("temporary snag"))).toBe(true);
  });

  it("processes an eval DM end-to-end with a fake agent", async () => {
    const stub = await seedFamily("eval-a1");
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const agent: KinbrainAgent = {
      async run() {
        return {
          replyText: "Done",
          stagedProposals: [],
          committedLowStakes: [],
          toolCallsUsed: [],
          trace: {
            toolCalls: [],
            promptFingerprint: "fp-123",
            provider: "fake",
            modelId: "fake-model",
            steps: 1,
            finishReason: "stop",
            timedOut: false,
            elapsedMs: 5,
          },
        };
      },
    };
    const { batch, wasAcked } = makeBatch("eval-a1", "m3", "hello there");
    await handleIncomingQueueBatch(batch, testEnv, { agent });
    expect(wasAcked()).toBe(true);
    const turn = (await stub.evalGetTurn("m3")) as EvalTurnRecord | null;
    expect(turn?.status).toBe("done");
    expect(turn?.error).toBeUndefined();
    expect(turn?.replies.some((r) => r.kind === "text" && r.body.includes("Done"))).toBe(true);
    expect(turn?.agent?.promptFingerprint).toBe("fp-123");
    const telegramCalls = fetchSpy.mock.calls.filter((c) =>
      String(c[0] instanceof Request ? c[0].url : c[0]).includes("api.telegram.org")
    );
    expect(telegramCalls).toHaveLength(0);
  });
});
