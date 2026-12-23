import {
  createExecutionContext,
  reset,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TelegramAdapter, telegramRoutingKey } from "../src/adapters/telegram";
import type { IncomingMessage } from "../src/adapters/types";
import {
  computePromptFingerprint,
  extractToolTrace,
  safeComputePromptFingerprint,
  type KinbrainAgent,
  type KinbrainAgentResult,
} from "../src/ai/agent";
import type { KinbrainEnv } from "../src/env";
import { createApp } from "../src/index";
import { putRoutingMembership } from "../src/security/routing";

const testEnv: KinbrainEnv = env;
const SECRET = "test-telegram-secret";

beforeEach(async () => {});

afterEach(async () => {
  await reset();
});

describe("extractToolTrace", () => {
  it("flattens tool calls across steps with step index", () => {
    const trace = extractToolTrace([
      { toolCalls: [{ toolName: "list_calendar", input: { from: "2037-12-05" } }] },
      { toolCalls: [{ toolName: "propose_calendar_change", input: { summary: "x" } }] },
    ]);
    expect(trace).toEqual([
      { step: 0, name: "list_calendar", args: { from: "2037-12-05" } },
      { step: 1, name: "propose_calendar_change", args: { summary: "x" } },
    ]);
  });
});

describe("computePromptFingerprint", () => {
  it("is stable, order-independent, 12 chars, and sensitive to inputs", async () => {
    const a = await computePromptFingerprint("S", {
      b: { description: "B" },
      a: { description: "A" },
    });
    const b = await computePromptFingerprint("S", {
      a: { description: "A" },
      b: { description: "B" },
    });
    expect(a).toBe(b);
    expect(a).toHaveLength(12);
    expect(a).toMatch(/^[0-9a-f]{12}$/);
    const tools = { a: { description: "A" }, b: { description: "B" } };
    expect(await computePromptFingerprint("S2", tools)).not.toBe(a);
    expect(await computePromptFingerprint("S", tools, "hints")).not.toBe(a);
  });
});

describe("safeComputePromptFingerprint", () => {
  it("returns 'unknown' instead of throwing when fingerprinting fails", async () => {
    const tools = {
      bad: {
        get description(): string {
          throw new Error("boom");
        },
      },
    };
    expect(await safeComputePromptFingerprint("S", tools)).toBe("unknown");
    expect(await safeComputePromptFingerprint("S", { a: { description: "A" } })).toHaveLength(12);
  });
});

class HookAdapter extends TelegramAdapter {
  readonly hookCalls: Array<{ message: IncomingMessage; result: KinbrainAgentResult }> =
    [];
  override async sendText(): Promise<void> {}
  override async sendInteractiveButtons(): Promise<void> {}
  override async acknowledgeCallback(): Promise<void> {}
  override async sendTyping(): Promise<void> {}
  async onAgentResult(
    message: IncomingMessage,
    result: KinbrainAgentResult
  ): Promise<void> {
    this.hookCalls.push({ message, result });
  }
}

describe("onAgentResult adapter hook", () => {
  it("is called once with the message and agent result trace", async () => {
    const familyId = "family-trace-hook";
    await putRoutingMembership(testEnv, telegramRoutingKey(7001), {
      familyId,
      role: "admin",
      status: "active",
      label: "Rob",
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

    const trace = {
      toolCalls: [{ step: 0, name: "list_calendar", args: { from: "2037-12-05" } }],
      promptFingerprint: "abcdef123456",
      provider: "test",
      modelId: "fake",
      steps: 1,
      finishReason: "stop",
      timedOut: false,
      elapsedMs: 5,
    };
    const agent: KinbrainAgent = {
      async run() {
        return {
          replyText: "Hi",
          stagedProposals: [],
          committedLowStakes: [],
          toolCallsUsed: ["list_calendar"],
          trace,
        };
      },
    };
    const adapter = new HookAdapter();
    const app = createApp({ telegramAdapter: adapter, agent });
    const runEnv: KinbrainEnv = { ...testEnv, TELEGRAM_WEBHOOK_SECRET: SECRET };
    const ctx = createExecutionContext();
    const res = await app.fetch(
      new Request("https://kinbrain.test/webhook/telegram", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-telegram-bot-api-secret-token": SECRET,
        },
        body: JSON.stringify({
          message: {
            message_id: 4242,
            from: { id: 7001, first_name: "Rob" },
            chat: { id: 7001 },
            date: 2143440000,
            text: "What is on the calendar?",
          },
        }),
      }),
      runEnv,
      ctx
    );
    expect(res.status).toBe(200);
    await waitOnExecutionContext(ctx);

    expect(adapter.hookCalls).toHaveLength(1);
    const call = adapter.hookCalls[0]!;
    expect(call.message.messageId).toBe("4242");
    expect(call.result.trace?.promptFingerprint).toBe("abcdef123456");
  });
});
