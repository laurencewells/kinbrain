import {
  createExecutionContext,
  reset,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TelegramAdapter, telegramRoutingKey } from "../src/adapters/telegram";
import type { InteractiveButton } from "../src/adapters/types";
import type { KinbrainAgent } from "../src/ai/agent";
import { resolveLanguageModel } from "../src/ai/provider";
import type { KinbrainEnv } from "../src/env";
import { createApp } from "../src/index";
import {
  decryptSecret,
  encryptSecret,
  maskApiKey,
} from "../src/security/cryptoBox";
import { putRoutingMembership } from "../src/security/routing";
import {
  chunkTelegramText,
  formatTelegramHtml,
} from "../src/utils/telegramFormat";

const testEnv: KinbrainEnv = env;
const SECRET = "test-telegram-secret";
const ADMIN_TOKEN = "test-admin-token-byok";

class RecordingTelegramAdapter extends TelegramAdapter {
  readonly sentTexts: Array<{ recipientId: string; body: string }> = [];
  readonly sentButtons: Array<{
    recipientId: string;
    body: string;
    buttons: InteractiveButton[];
  }> = [];
  typingCount = 0;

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
  override async sendTyping(): Promise<void> {
    this.typingCount++;
  }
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

beforeEach(async () => {});

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

describe("Telegram formatting & chunking", () => {
  it("escapes unsafe HTML and formats headings, bold, italic, inline code, and fenced blocks", () => {
    const raw = [
      "# Morning Agenda",
      "Buy **oat milk** & *bananas* (<2 days).",
      "* Keep bullet intact",
      "Run `/today` anytime.",
      "```sql",
      "SELECT * FROM nodes WHERE label < 'Z';",
      "```",
    ].join("\n");

    const html = formatTelegramHtml(raw);
    expect(html).toContain("<b>Morning Agenda</b>");
    expect(html).toContain("<b>oat milk</b> &amp; <i>bananas</i> (&lt;2 days).");
    expect(html).toContain("* Keep bullet intact");
    expect(html).toContain("<code>/today</code>");
    expect(html).toContain(
      "<pre>SELECT * FROM nodes WHERE label &lt; 'Z';</pre>"
    );
  });

  it("splits long responses under Telegram's limit along paragraph boundaries", () => {
    const para = "A".repeat(1500);
    const longText = [para, para, para].join("\n\n");
    const chunks = chunkTelegramText(longText, 3500);

    expect(chunks.length).toBe(2);
    expect(chunks[0]!.length).toBeLessThanOrEqual(3500);
    expect(chunks[1]!.length).toBeLessThanOrEqual(3500);
    expect(chunks.join("\n\n")).toBe(longText);
  });

  it("TelegramAdapter sends HTML, falls back to plain text on 400, and sends typing indicator", async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        const url = String(input);
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<
          string,
          unknown
        >;
        calls.push({ url, body });

        // Simulate Telegram rejecting the first HTML sendMessage with 400
        if (url.endsWith("/sendMessage") && body.parse_mode === "HTML") {
          return new Response("Bad Request: can't parse entities", {
            status: 400,
          });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      });

    const adapter = new TelegramAdapter();
    const runEnv: KinbrainEnv = {
      ...testEnv,
      TELEGRAM_BOT_TOKEN: "123:fake-token",
    };

    await adapter.sendTyping("999", runEnv);
    await adapter.sendText("999", "Hello **Robin**", runEnv);

    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(calls[0]!.url).toContain("/sendChatAction");
    expect(calls[0]!.body).toEqual({ chat_id: "999", action: "typing" });

    expect(calls[1]!.url).toContain("/sendMessage");
    expect(calls[1]!.body.parse_mode).toBe("HTML");
    expect(calls[1]!.body.text).toBe("Hello <b>Robin</b>");

    // Plain-text fallback succeeded cleanly
    expect(calls[2]!.url).toContain("/sendMessage");
    expect(calls[2]!.body.parse_mode).toBeUndefined();
    expect(calls[2]!.body.text).toBe("Hello **Robin**");
  });
});

describe("BYOK AES-256-GCM encryption & multi-provider resolver", () => {
  it("encrypts and decrypts secrets with random IVs and rejects wrong master keys", async () => {
    const secret = "sk-ant-api03-super-secret-value-98765";
    const c1 = await encryptSecret(secret, "master-key-alpha");
    const c2 = await encryptSecret(secret, "master-key-alpha");

    expect(c1).not.toBe(c2);
    expect(c1.startsWith("v1:")).toBe(true);
    expect(c1).not.toContain(secret);

    const decrypted = await decryptSecret(c1, "master-key-alpha");
    expect(decrypted).toBe(secret);

    await expect(decryptSecret(c1, "wrong-master-key")).rejects.toThrow();

    expect(maskApiKey(secret)).toBe("sk-a…8765");
    expect(maskApiKey("short")).toBe("••••");
  });

  it("stores encrypted BYOK config in KinbrainDO, never exposes plaintext, and resolves all providers", async () => {
    const runEnv: KinbrainEnv = {
      ...testEnv,
      BYOK_ENCRYPTION_KEY: "test-byok-master-key-32bytes!",
      GOOGLE_GENERATIVE_AI_API_KEY: "default-google-key",
    };

    const app = createApp();
    const adminEnv: KinbrainEnv = { ...runEnv, ADMIN_API_TOKEN: ADMIN_TOKEN };

    // Save Anthropic BYOK config via Admin API
    const postRes = await app.fetch(
      new Request("https://kinbrain.test/admin/api/household/byokfam/ai-config", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${ADMIN_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          provider: "anthropic",
          model: "claude-sonnet-4-5",
          apiKey: "sk-ant-test-key-12345678",
        }),
      }),
      adminEnv
    );
    expect(postRes.status).toBe(200);
    const postBody = (await postRes.json()) as {
      ok: boolean;
      config: {
        provider: string;
        model: string;
        hasCustomKey: boolean;
        keyHint?: string;
      };
    };
    expect(postBody.ok).toBe(true);
    expect(postBody.config.provider).toBe("anthropic");
    expect(postBody.config.hasCustomKey).toBe(true);
    expect(postBody.config.keyHint).toBe("sk-a…5678");
    expect(JSON.stringify(postBody)).not.toContain("sk-ant-test-key-12345678");

    // Inspect household via Admin API — ai_config present, raw key absent
    const getRes = await app.fetch(
      new Request("https://kinbrain.test/admin/api/household/byokfam", {
        headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
      }),
      adminEnv
    );
    expect(getRes.status).toBe(200);
    const householdJson = await getRes.text();
    expect(householdJson).toContain('"provider":"anthropic"');
    expect(householdJson).toContain('"keyHint":"sk-a…5678"');
    expect(householdJson).not.toContain("sk-ant-test-key-12345678");

    // Check DO stored ciphertext directly and resolve LanguageModel across providers
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("byokfam"));
    const stored = await stub.getStoredAiConfig();
    expect(stored?.encryptedApiKey?.startsWith("v1:")).toBe(true);
    expect(stored?.encryptedApiKey).not.toContain("sk-ant-test-key-12345678");

    // Re-test direct DO + resolveLanguageModel with matching env
    const directStub = testEnv.KINBRAIN_DO.get(
      testEnv.KINBRAIN_DO.idFromName("byokdirect")
    );
    const encryptedKey = await encryptSecret(
      "sk-openai-direct-9999",
      "test-byok-master-key-32bytes!"
    );
    const openaiModel = await resolveLanguageModel(runEnv, {
      provider: "openai",
      model: "gpt-4.1-mini",
      encryptedApiKey: encryptedKey,
      updatedAt: new Date().toISOString(),
      updatedBy: "admin",
    });
    expect(openaiModel.provider).toBe("openai");
    expect(openaiModel.modelId).toBe("gpt-4.1-mini");
    expect(openaiModel.isCustomByok).toBe(true);

    const openrouterModel = await resolveLanguageModel(runEnv, {
      provider: "openrouter",
      model: "anthropic/claude-3.7-sonnet",
      encryptedApiKey: encryptedKey,
      updatedAt: new Date().toISOString(),
      updatedBy: "admin",
    });
    expect(openrouterModel.provider).toBe("openrouter");

    const ollamaModel = await resolveLanguageModel(runEnv, {
      provider: "ollama",
      model: "llama3.2",
      baseUrl: "https://ollama.example.com/v1",
      updatedAt: new Date().toISOString(),
      updatedBy: "admin",
    });
    expect(ollamaModel.provider).toBe("ollama");

    // OpenAI-compatible endpoints (Cloudflare Workers AI, OpenRouter, Ollama) only reliably
    // speak Chat Completions; the SDK's default `openai(id)` targets the Responses API.
    const sdkProviderOf = (m: { model: unknown }) =>
      (m.model as { provider: string }).provider;
    expect(sdkProviderOf(openaiModel)).toBe("openai.responses");
    expect(sdkProviderOf(openrouterModel)).toMatch(/\.chat$/);
    expect(sdkProviderOf(ollamaModel)).toMatch(/\.chat$/);

    const workersAiModel = await resolveLanguageModel(runEnv, {
      provider: "openai",
      model: "@cf/qwen/qwen3.8-27b",
      encryptedApiKey: encryptedKey,
      baseUrl: "https://api.cloudflare.com/client/v4/accounts/acct123/ai/v1",
      updatedAt: new Date().toISOString(),
      updatedBy: "admin",
    });
    expect(workersAiModel.modelId).toBe("@cf/qwen/qwen3.8-27b");
    expect(sdkProviderOf(workersAiModel)).toMatch(/\.chat$/);

    const fallbackDefault = await resolveLanguageModel(runEnv, null);
    expect(fallbackDefault.provider).toBe("google");
    expect(fallbackDefault.isCustomByok).toBe(false);

    // Switching provider without new key clears old provider's key instead of leaking it
    await directStub.setAiConfig({
      provider: "anthropic",
      apiKey: "sk-ant-secret-1111",
      updatedBy: "admin",
    });
    const switched = await directStub.setAiConfig({
      provider: "openai",
      model: "gpt-4.1-mini",
      updatedBy: "admin",
    });
    expect(switched.ok).toBe(true);
    if (switched.ok) {
      expect(switched.config.hasCustomKey).toBe(false);
    }

    // DELETE resets back to default
    const delRes = await app.fetch(
      new Request("https://kinbrain.test/admin/api/household/byokfam/ai-config", {
        method: "DELETE",
        headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
      }),
      adminEnv
    );
    expect(delRes.status).toBe(200);
    const delBody = (await delRes.json()) as {
      ok: boolean;
      config: { provider: string; hasCustomKey: boolean };
    };
    expect(delBody.config.provider).toBe("google");
    expect(delBody.config.hasCustomKey).toBe(false);
  });
});

describe("Telegram /today, /help, /ai slash commands and typing indicator", () => {
  it("serves /today, /help, /ai, /ai reset at zero AI tokens and triggers typing on regular messages", async () => {
    await putRoutingMembership(testEnv, telegramRoutingKey("77777"), {
      familyId: "uxfam",
      role: "admin",
      status: "active",
    });

    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("uxfam"));
    await stub.commitMutation({
      nodes: [
        { id: "person:robin", type: "Person", label: "Robin", props: {} },
      ],
      edges: [],
    });
    await stub.upsertCalendarEvent({
      id: "cal:piano-2026-12-03",
      kind: "event",
      title: "Piano Lesson",
      start_at: "2026-12-03T16:00:00Z",
      links: [{ node_id: "person:robin", relation: "DRIVES_TO" }],
    });

    await stub.setAiConfig({
      provider: "openrouter",
      model: "google/gemini-2.5-flash",
      apiKey: "sk-or-v1-secret-998877",
      updatedBy: "Robin",
    });

    let agentCalls = 0;
    const fakeAgent: KinbrainAgent = {
      async run() {
        agentCalls++;
        return {
          replyText: "All sorted!",
          committedLowStakes: [],
          stagedProposals: [],
          toolCallsUsed: [],
        };
      },
    };

    const adapter = new RecordingTelegramAdapter();
    const app = createApp({ telegramAdapter: adapter, agent: fakeAgent });
    const runEnv: KinbrainEnv = { ...testEnv, TELEGRAM_WEBHOOK_SECRET: SECRET };

    const sendCmd = async (msgId: number, text: string) => {
      const ctx = createExecutionContext();
      const res = await app.fetch(
        postTg({
          message: {
            message_id: msgId,
            from: { id: 77777, first_name: "Robin" },
            chat: { id: 77777 },
            date: 1796284800, // 2026-12-03
            text,
          },
        }),
        runEnv,
        ctx
      );
      expect(res.status).toBe(200);
      await waitOnExecutionContext(ctx);
    };

    await sendCmd(1, "/today");
    expect(adapter.sentTexts.at(-1)?.body).toContain("Morning Robin, it's");
    expect(adapter.sentTexts.at(-1)?.body).toContain("Piano Lesson");
    expect(adapter.sentTexts.at(-1)?.body).toContain("you're driving");

    await sendCmd(2, "/help");
    expect(adapter.sentTexts.at(-1)?.body).toContain("/today");
    expect(adapter.sentTexts.at(-1)?.body).toContain("/admin");

    await sendCmd(3, "/ai");
    expect(adapter.sentTexts.at(-1)?.body.toLowerCase()).toContain("disabled in chat");

    await sendCmd(4, "/ai reset");
    expect(adapter.sentTexts.at(-1)?.body.toLowerCase()).toContain("disabled in chat");
    // BYOK config MUST NOT be reset from Telegram chat
    expect((await stub.getPublicAiConfig()).hasCustomKey).toBe(true);

    // Zero LLM calls and zero typing indicators for slash commands
    expect(agentCalls).toBe(0);
    expect(adapter.typingCount).toBe(0);

    // Regular message triggers typing indicator and invokes agent
    await sendCmd(5, "What's on the kinbrain?");
    expect(agentCalls).toBe(1);
    expect(adapter.typingCount).toBe(1);
    expect(adapter.sentTexts.at(-1)?.body).toBe("All sorted!");
  });
});
