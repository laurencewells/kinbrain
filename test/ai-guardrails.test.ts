import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { TelegramAdapter, telegramRoutingKey } from "../src/adapters/telegram";
import type { IncomingMessage, InteractiveButton } from "../src/adapters/types";
import type { KinbrainAgent } from "../src/ai/agent";
import type { TokenUsage } from "../src/ai/usage";
import type { KinbrainEnv } from "../src/env";
import {
  ALLOWANCE_WARNING,
  APP_HOURLY_LIMIT_ERROR,
  APP_TEXT_MAX_CHARS,
  DAILY_LIMIT_REPLY_APP,
  DAILY_LIMIT_REPLY_CHAT,
  PAUSED_REPLY,
  billableTokens,
  localDay,
  parseAllowance,
} from "../src/guard/allowance";
import type { EmailSender, OtpEmailParams } from "../src/email/resend";
import { createApp } from "../src/index";
import { processInboundEmail, processIncomingMessages } from "../src/interceptor";
import type { QueuedInboundEmailPayload } from "../src/email/ingest";
import { createOpsApp } from "../src/ops/index";
import { putPortalUser } from "../src/security/routing";

const testEnv: KinbrainEnv = env;

afterEach(async () => {
  await reset();
});

function usage(input: number, output: number, cached = 0): TokenUsage {
  return { calls: 1, inputTokens: input, cachedInputTokens: cached, outputTokens: output, reasoningTokens: 0 };
}

function stubFor(familyId: string) {
  return testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(familyId));
}

describe("allowance helpers", () => {
  it("counts input minus cached input plus output", () => {
    expect(billableTokens(usage(1000, 200, 600))).toBe(600);
    expect(billableTokens(usage(1000, 200))).toBe(1200);
  });

  it("uses the household's local date", () => {
    // 13:30 UTC on 10 Dec is already 11 Dec in Sydney (UTC+11).
    const ms = Date.parse("2037-12-10T13:30:00Z");
    expect(localDay(ms, "Australia/Sydney")).toBe("2037-12-11");
    expect(localDay(ms, "Europe/London")).toBe("2037-12-10");
  });

  it("treats unset, zero or junk as no limit", () => {
    expect(parseAllowance(undefined)).toBeNull();
    expect(parseAllowance("0")).toBeNull();
    expect(parseAllowance("abc")).toBeNull();
    expect(parseAllowance("50000")).toBe(50000);
  });
});

describe("household usage and allowance (KinbrainDO)", () => {
  const now = Date.parse("2037-12-10T12:00:00Z");

  it("records usage by day and source", async () => {
    const stub = stubFor("guard-record");
    await stub.recordAiUsage({ source: "telegram", usage: usage(1000, 100, 400), nowMs: now });
    await stub.recordAiUsage({ source: "telegram", usage: usage(500, 50), nowMs: now });
    await stub.recordAiUsage({ source: "email", usage: usage(300, 30), nowMs: now });
    const report = await stub.getAiUsageReport({ nowMs: now, defaultDailyAllowance: null, days: 14 });
    expect(report.today).toEqual({ day: "2037-12-10", used: 700 + 550 + 330, allowance: null });
    const tg = report.days.find((d) => d.source === "telegram")!;
    expect(tg).toMatchObject({ day: "2037-12-10", calls: 2, inputTokens: 1500, cachedInputTokens: 400, outputTokens: 150 });
  });

  it("allows with no allowance, warns once at 80%, cuts off at 100%, and resets the next day", async () => {
    const stub = stubFor("guard-limits");
    expect(await stub.guardCheck({ nowMs: now, defaultDailyAllowance: null })).toMatchObject({ decision: "allow", warn: false });

    await stub.recordAiUsage({ source: "app", usage: usage(700, 100), nowMs: now }); // 800 of 1000
    const first = await stub.guardCheck({ nowMs: now, defaultDailyAllowance: 1000 });
    expect(first).toMatchObject({ decision: "allow", warn: true, usedToday: 800, allowance: 1000 });
    await stub.markAllowanceWarned(first.day);
    const second = await stub.guardCheck({ nowMs: now, defaultDailyAllowance: 1000 });
    expect(second).toMatchObject({ decision: "allow", warn: false });

    await stub.recordAiUsage({ source: "app", usage: usage(200, 0), nowMs: now }); // 1000
    expect(await stub.guardCheck({ nowMs: now, defaultDailyAllowance: 1000 })).toMatchObject({ decision: "daily_limit" });

    const tomorrow = now + 24 * 3600 * 1000;
    expect(await stub.guardCheck({ nowMs: tomorrow, defaultDailyAllowance: 1000 })).toMatchObject({
      decision: "allow",
      usedToday: 0,
    });
  });

  it("lets a household override win over the default, and pause it", async () => {
    const stub = stubFor("guard-settings");
    await stub.recordAiUsage({ source: "app", usage: usage(500, 0), nowMs: now });
    await stub.setGuardSettings({ dailyTokenAllowance: 400 });
    expect(await stub.guardCheck({ nowMs: now, defaultDailyAllowance: 100000 })).toMatchObject({
      decision: "daily_limit",
      allowance: 400,
    });
    await stub.setGuardSettings({ dailyTokenAllowance: null, paused: true });
    expect(await stub.getGuardSettings()).toEqual({ dailyTokenAllowance: null, paused: true });
    expect(await stub.guardCheck({ nowMs: now, defaultDailyAllowance: null })).toMatchObject({ decision: "paused" });
  });

  it("does not hold a household on its own AI key to the allowance", async () => {
    const stub = stubFor("guard-byok");
    const saved = await stub.setAiConfig({ provider: "openai", model: "gpt-test", apiKey: "sk-test-key-123456", updatedBy: "test" });
    expect(saved.ok).toBe(true);
    await stub.recordAiUsage({ source: "app", usage: usage(5000, 0), nowMs: now });
    expect(await stub.guardCheck({ nowMs: now, defaultDailyAllowance: 1000 })).toMatchObject({
      decision: "allow",
      exempt: true,
    });
  });
});

class RecordingTelegramAdapter extends TelegramAdapter {
  readonly sentTexts: string[] = [];
  override async sendText(_r: string, body: string): Promise<void> {
    this.sentTexts.push(body);
  }
  override async sendInteractiveButtons(_r: string, body: string, _b: InteractiveButton[]): Promise<void> {
    this.sentTexts.push(body);
  }
  override async acknowledgeCallback(): Promise<void> {}
  override async sendTyping(): Promise<void> {}
}

function meteredAgent(tokens: TokenUsage): KinbrainAgent & { calls: number } {
  const a = {
    calls: 0,
    async run() {
      a.calls++;
      return {
        replyText: "ok",
        stagedProposals: [],
        committedLowStakes: [],
        toolCallsUsed: [],
        trace: {
          toolCalls: [],
          promptFingerprint: "test",
          provider: "test",
          modelId: "test",
          steps: 1,
          finishReason: "stop",
          timedOut: false,
          elapsedMs: 1,
          usage: tokens,
        },
      };
    },
  };
  return a;
}

function tgMessage(text: string): IncomingMessage {
  return {
    channel: "telegram",
    messageId: `tg-${Math.random().toString(36).slice(2)}`,
    senderId: "5001",
    actorId: "5001",
    routingKey: telegramRoutingKey(5001),
    senderName: "Viv",
    timestamp: new Date().toISOString(),
    text,
  };
}

describe("Telegram chat guard", () => {
  it("records usage, warns at 80%, then stops calling the AI at the limit", async () => {
    await testEnv.USER_ROUTING.put(telegramRoutingKey(5001), "family-guard-tg");
    const limited: KinbrainEnv = { ...testEnv, AI_DAILY_TOKEN_ALLOWANCE: "1000" };
    const adapter = new RecordingTelegramAdapter();
    const agent = meteredAgent(usage(850, 0));

    await processIncomingMessages([tgMessage("what's on today?")], limited, { adapter, agent, interimDelayMs: 60_000 });
    expect(agent.calls).toBe(1);
    expect(adapter.sentTexts.at(-1)).toBe("ok");

    await processIncomingMessages([tgMessage("and tomorrow?")], limited, { adapter, agent, interimDelayMs: 60_000 });
    expect(agent.calls).toBe(2);
    expect(adapter.sentTexts.at(-1)).toBe(`ok\n\n${ALLOWANCE_WARNING}`);

    await processIncomingMessages([tgMessage("one more")], limited, { adapter, agent, interimDelayMs: 60_000 });
    expect(agent.calls).toBe(2);
    expect(adapter.sentTexts.at(-1)).toBe(DAILY_LIMIT_REPLY_CHAT);

    const report = await stubFor("family-guard-tg").getAiUsageReport({
      nowMs: Date.now(),
      defaultDailyAllowance: 1000,
      days: 1,
    });
    expect(report.today.used).toBe(1700);
  });

  it("tells a paused household and never calls the AI", async () => {
    await testEnv.USER_ROUTING.put(telegramRoutingKey(5001), "family-guard-paused");
    await stubFor("family-guard-paused").setGuardSettings({ paused: true });
    const adapter = new RecordingTelegramAdapter();
    const agent = meteredAgent(usage(10, 10));
    await processIncomingMessages([tgMessage("hello")], testEnv, { adapter, agent, interimDelayMs: 60_000 });
    expect(agent.calls).toBe(0);
    expect(adapter.sentTexts).toEqual([PAUSED_REPLY]);
  });

  it("still answers /today without the AI when over the limit", async () => {
    await testEnv.USER_ROUTING.put(telegramRoutingKey(5001), "family-guard-cmd");
    await stubFor("family-guard-cmd").recordAiUsage({ source: "telegram", usage: usage(5000, 0), nowMs: Date.now() });
    const limited: KinbrainEnv = { ...testEnv, AI_DAILY_TOKEN_ALLOWANCE: "1000" };
    const adapter = new RecordingTelegramAdapter();
    const agent = meteredAgent(usage(10, 10));
    await processIncomingMessages([tgMessage("/today")], limited, { adapter, agent, interimDelayMs: 60_000 });
    expect(agent.calls).toBe(0);
    expect(adapter.sentTexts.length).toBeGreaterThan(0);
    expect(adapter.sentTexts).not.toContain(DAILY_LIMIT_REPLY_CHAT);
    // Zero-AI fallback: the briefing voice writer must never have been invoked.
    expect((await stubFor("family-guard-cmd").listBriefingRejections()).length).toBe(0);
  });

  it("closes /new without calling the AI summarizer when paused or over the limit", async () => {
    await testEnv.USER_ROUTING.put(telegramRoutingKey(5001), "family-guard-new");
    const stub = stubFor("family-guard-new");
    const ep = await stub.resolveEpisode({
      channel: "telegram",
      senderId: "5001",
      timestampIso: new Date().toISOString(),
    });
    await stub.recordMessage({
      id: "m-prior",
      channel: "telegram",
      senderId: "5001",
      senderName: "Viv",
      role: "user",
      text: "Hello from earlier",
      createdAt: new Date().toISOString(),
      episodeId: ep.episode.id,
    });
    await stub.setGuardSettings({ paused: true });

    let summarizerCalls = 0;
    const adapter = new RecordingTelegramAdapter();
    await processIncomingMessages([tgMessage("/new")], testEnv, {
      adapter,
      interimDelayMs: 60_000,
      summarizer: {
        async consolidate() {
          summarizerCalls++;
          throw new Error("summarizer must not be called when paused");
        },
      },
    });
    expect(summarizerCalls).toBe(0);
    expect(adapter.sentTexts.length).toBe(1);
  });
});

class CaptureEmailSender implements EmailSender {
  lastCode = "";
  async sendOtp(params: OtpEmailParams): Promise<void> {
    this.lastCode = params.code;
  }
}

async function appSession(familyId: string, agent: KinbrainAgent, extraEnv: Partial<KinbrainEnv> = {}) {
  const email = `${familyId}@example.com`;
  await putPortalUser(testEnv, { email, familyId, role: "admin", status: "active" });
  const emailSender = new CaptureEmailSender();
  const app = createApp({ mobileEmailSender: emailSender, agent, disableQueue: true });
  const e = { ...testEnv, ...extraEnv } as KinbrainEnv;
  const post = (path: string, body: unknown, token?: string) =>
    app.fetch(
      new Request(`https://kinbrain.example.com${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(body),
      }),
      e
    );
  await post("/api/mobile/auth/request-code", { email });
  const verified = (await (await post("/api/mobile/auth/verify-code", { email, code: emailSender.lastCode })).json()) as {
    token: string;
  };
  return {
    send: (text: string) => post("/api/mobile/chat/message", { text }, verified.token),
  };
}

describe("app chat guard", () => {
  it("records usage, warns at 80%, then replies without the AI at the limit", async () => {
    const agent = meteredAgent(usage(850, 0));
    const app = await appSession("family-guard-app", agent, { AI_DAILY_TOKEN_ALLOWANCE: "1000" });

    const r1 = await app.send("what's on?");
    expect(r1.status).toBe(200);
    expect(((await r1.json()) as { reply: string }).reply).toBe("ok");

    const r2 = await app.send("and tomorrow?");
    expect(((await r2.json()) as { reply: string }).reply).toBe(`ok\n\n${ALLOWANCE_WARNING}`);

    const r3 = await app.send("one more");
    expect(r3.status).toBe(200);
    expect(((await r3.json()) as { reply: string }).reply).toBe(DAILY_LIMIT_REPLY_APP);
    expect(agent.calls).toBe(2);
  });

  it("tells a paused household without calling the AI", async () => {
    const agent = meteredAgent(usage(10, 10));
    const app = await appSession("family-guard-app-paused", agent);
    await stubFor("family-guard-app-paused").setGuardSettings({ paused: true });
    const res = await app.send("hello");
    expect(((await res.json()) as { reply: string }).reply).toBe(PAUSED_REPLY);
    expect(agent.calls).toBe(0);
  });

  it("applies the household's hourly message cap", async () => {
    const agent = meteredAgent(usage(10, 10));
    const app = await appSession("family-guard-app-hourly", agent);
    const stub = stubFor("family-guard-app-hourly");
    for (let i = 0; i < 60; i++) await stub.checkRateLimit(Date.now());
    const res = await app.send("hello");
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: APP_HOURLY_LIMIT_ERROR });
    expect(agent.calls).toBe(0);
  });

  it("rejects very long messages", async () => {
    const agent = meteredAgent(usage(10, 10));
    const app = await appSession("family-guard-app-long", agent);
    const res = await app.send("x".repeat(APP_TEXT_MAX_CHARS + 1));
    expect(res.status).toBe(400);
    expect(agent.calls).toBe(0);
  });
});

describe("forwarded email guard", () => {
  function emailPayload(familyId: string, emailId: string): QueuedInboundEmailPayload {
    return {
      kind: "inbound_email",
      familyId,
      emailId,
      from: "office@school.example",
      to: "guard@kinbrain.test",
      subject: "Trip slip",
      messageId: `<${emailId}@school.example>`,
      receivedAt: "2037-12-03T09:00:00.000Z",
      bodyR2Key: `${familyId}/email/${emailId}.txt`,
      textPreview: "Please sign the trip slip.",
      attachments: [],
      publicBaseUrl: "https://kinbrain.test",
    };
  }

  it("skips the AI for a paused household but counts usage otherwise", async () => {
    const familyId = "family-guard-email";
    const stub = stubFor(familyId);
    const agent = meteredAgent(usage(300, 100));

    await stub.setGuardSettings({ paused: true });
    await processInboundEmail(emailPayload(familyId, "em-1"), testEnv, { agent });
    expect(agent.calls).toBe(0);

    await stub.setGuardSettings({ paused: false });
    await processInboundEmail(emailPayload(familyId, "em-2"), testEnv, { agent });
    expect(agent.calls).toBe(1);
    const report = await stub.getAiUsageReport({ nowMs: Date.now(), defaultDailyAllowance: null });
    expect(report.days.find((d) => d.source === "email")?.outputTokens).toBe(100);
  });
});

describe("forwarded email reply channel", () => {
  it("answers in the member's in-app chat, not Telegram, when they have both", async () => {
    const familyId = "family-email-app-reply";
    const stub = stubFor(familyId);
    await stub.commitMutation({
      nodes: [{ id: "person:robin", type: "Person", label: "Robin", props: { email: "robin@example.com" } }],
      edges: [],
    });
    await stub.registerRecipient({ channel: "telegram", recipientId: "111", name: "Robin", role: "admin", personId: "person:robin" });
    await stub.registerRecipient({ channel: "app", recipientId: "mobile:robin@example.com", name: "Robin", role: "admin", personId: "person:robin" });

    const telegramSends: string[] = [];
    const tg = {
      channel: "telegram",
      async verifySignature() { return true; },
      parseIncoming() { return []; },
      async sendText(to: string) { telegramSends.push(to); },
      async sendInteractiveButtons(to: string) { telegramSends.push(to); },
    } as unknown as TelegramAdapter;

    const payload: QueuedInboundEmailPayload = {
      kind: "inbound_email",
      familyId,
      emailId: "em-app-1",
      from: "Robin <robin@example.com>",
      to: "inbox@kinbrain.test",
      subject: "Dentist",
      messageId: "<em-app-1@example.com>",
      receivedAt: "2037-12-03T09:00:00.000Z",
      bodyR2Key: `${familyId}/email/em-app-1.txt`,
      textPreview: "Dentist on Friday.",
      attachments: [],
      publicBaseUrl: "https://kinbrain.test",
    };
    await processInboundEmail(payload, testEnv, { agent: meteredAgent(usage(1, 1)), telegramAdapter: tg });

    expect(telegramSends).toEqual([]);
    const thread = await stub.listThreadMessages("app", "mobile:robin@example.com", 20);
    const reply = thread.messages.find((m) => m.role === "assistant");
    expect(reply?.text).toContain("Email from Robin <robin@example.com>");
    expect(reply?.text).toContain("ok");
    expect(reply?.undo_mutation_id).toBeUndefined();
  });

  it("offers Undo on the app message for a change saved straight away, until it is undone", async () => {
    const familyId = "family-email-app-undo";
    const stub = stubFor(familyId);
    await stub.commitMutation({
      nodes: [{ id: "person:robin", type: "Person", label: "Robin", props: { email: "robin@example.com" } }],
      edges: [],
    });
    await stub.registerRecipient({ channel: "app", recipientId: "mobile:robin@example.com", name: "Robin", role: "admin", personId: "person:robin" });

    const agent: KinbrainAgent = {
      async run(input) {
        const committed = await input.stub.commitMutationWithUndo(
          { nodes: [{ id: "item:trip-slip", type: "Item", label: "Trip slip" }], edges: [] },
          "Saved the trip slip"
        );
        return {
          replyText: "Saved the trip slip.",
          stagedProposals: [],
          committedLowStakes: [{ summary: "Saved the trip slip", nodeCount: 1, mutationId: committed.mutationId }],
          toolCallsUsed: [],
        };
      },
    };

    await processInboundEmail(
      {
        kind: "inbound_email",
        familyId,
        emailId: "em-undo-1",
        from: "robin@example.com",
        to: "inbox@kinbrain.test",
        subject: "Trip slip",
        messageId: "<em-undo-1@example.com>",
        receivedAt: "2037-12-03T09:00:00.000Z",
        bodyR2Key: `${familyId}/email/em-undo-1.txt`,
        textPreview: "Trip slip attached.",
        attachments: [],
        publicBaseUrl: "https://kinbrain.test",
      },
      testEnv,
      { agent }
    );

    const before = await stub.listThreadMessages("app", "mobile:robin@example.com", 20);
    const reply = before.messages.find((m) => m.role === "assistant")!;
    expect(reply.undo_mutation_id).toBeTruthy();
    expect(reply.undo_summary).toBe("Saved the trip slip");

    expect((await stub.undoMutation(reply.undo_mutation_id!)).status).toBe("undone");
    const after = await stub.listThreadMessages("app", "mobile:robin@example.com", 20);
    expect(after.messages.find((m) => m.id === reply.id)?.undo_mutation_id).toBeUndefined();
  });
});

describe("ops usage and guard endpoints", () => {
  const base = "https://ops.kinbrain.example.com/ops/api/households/family-guard-ops";
  const auth = { Authorization: "Bearer test-verify-token", "Content-Type": "application/json" };

  it("needs auth, reports usage and sets limits", async () => {
    const ops = createOpsApp();
    expect((await ops.fetch(new Request(`${base}/usage`), testEnv)).status).toBe(401);

    await stubFor("family-guard-ops").recordAiUsage({ source: "telegram", usage: usage(400, 100), nowMs: Date.now() });

    const bad = await ops.fetch(
      new Request(`${base}/guard`, { method: "POST", headers: auth, body: JSON.stringify({ paused: "yes" }) }),
      testEnv
    );
    expect(bad.status).toBe(400);

    const set = await ops.fetch(
      new Request(`${base}/guard`, {
        method: "POST",
        headers: auth,
        body: JSON.stringify({ dailyTokenAllowance: 2000, paused: true }),
      }),
      testEnv
    );
    expect(set.status).toBe(200);

    const res = await ops.fetch(new Request(`${base}/usage`, { headers: auth }), testEnv);
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      today: { used: number; allowance: number | null };
      settings: { paused: boolean; dailyTokenAllowance: number | null };
    };
    expect(data.today).toMatchObject({ used: 500, allowance: 2000 });
    expect(data.settings).toEqual({ paused: true, dailyTokenAllowance: 2000 });
  });
});

describe("allowance overrides", () => {
  it("lets ops give one household no limit even with a Worker default", async () => {
    const stub = stubFor("family-guard-unlimited");
    await stub.recordAiUsage({ source: "telegram", usage: usage(5000, 0), nowMs: Date.now() });
    expect((await stub.guardCheck({ nowMs: Date.now(), defaultDailyAllowance: 1000 })).decision).toBe("daily_limit");
    await stub.setGuardSettings({ dailyTokenAllowance: 0 });
    const check = await stub.guardCheck({ nowMs: Date.now(), defaultDailyAllowance: 1000 });
    expect(check).toMatchObject({ decision: "allow", allowance: null });
    await stub.setGuardSettings({ dailyTokenAllowance: null });
    expect((await stub.guardCheck({ nowMs: Date.now(), defaultDailyAllowance: 1000 })).decision).toBe("daily_limit");
  });

  it("keeps offering the heads-up until it has been sent", async () => {
    const stub = stubFor("family-guard-warn-retry");
    await stub.recordAiUsage({ source: "telegram", usage: usage(850, 0), nowMs: Date.now() });
    const first = await stub.guardCheck({ nowMs: Date.now(), defaultDailyAllowance: 1000 });
    expect(first.warn).toBe(true);
    expect((await stub.guardCheck({ nowMs: Date.now(), defaultDailyAllowance: 1000 })).warn).toBe(true);
    await stub.markAllowanceWarned(first.day);
    expect((await stub.guardCheck({ nowMs: Date.now(), defaultDailyAllowance: 1000 })).warn).toBe(false);
  });
});
