import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { generateText, jsonSchema, tool } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  providerAcceptsHeaders,
  resolveLanguageModel,
  validateAiHeaders,
  type StoredAiConfig,
} from "../src/ai/provider";
import type { KinbrainEnv } from "../src/env";
import { createApp } from "../src/index";
import { encryptSecret } from "../src/security/cryptoBox";
import { putPortalUser } from "../src/security/routing";
import { mobileSessionHeaders } from "./helpers/mobileSession";

const testEnv: KinbrainEnv = env;

beforeEach(async () => {});

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

describe("validateAiHeaders", () => {
  it("accepts a Databricks org header", () => {
    expect(validateAiHeaders({ "X-Databricks-Org-Id": "4337" })).toEqual({
      ok: true,
      headers: { "X-Databricks-Org-Id": "4337" },
    });
  });

  it.each([
    ["six headers", Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`X-H${n}`, "v"]))],
    ["a name with a space", { "Bad Name": "v" }],
    ["a value with a newline", { "X-A": "a\nb" }],
    ["a value with a carriage return", { "X-A": "a\rb" }],
    ["an empty value", { "X-A": "" }],
    ["a value over 1024 chars", { "X-A": "v".repeat(1025) }],
    ["a name over 64 chars", { ["X".repeat(65)]: "v" }],
    ["names differing only in case", { "X-A": "1", "x-a": "2" }],
    ["a non-string value", { "X-A": 5 }],
    ["an array", ["X-A"]],
    ["a string", "X-A: 1"],
    ["a zero-width space in a value", { "X-A": "4337​" }],
    ["a smart quote in a value", { "X-A": "“4337”" }],
    ["a tab in a value", { "X-A": "a	b" }],
    ["Content-Type", { "content-type": "text/plain" }],
    ["Content-Length", { "Content-Length": "1" }],
    ["Host", { Host: "evil.example" }],
    ["Transfer-Encoding", { "Transfer-Encoding": "chunked" }],
  ])("rejects %s", (_label, input) => {
    const result = validateAiHeaders(input);
    expect(result.ok).toBe(false);
  });
});

describe("providerAcceptsHeaders", () => {
  it("allows only custom endpoints", () => {
    expect(providerAcceptsHeaders("openai", "https://x")).toBe(true);
    expect(providerAcceptsHeaders("openai")).toBe(false);
    expect(providerAcceptsHeaders("openai", "  ")).toBe(false);
    expect(providerAcceptsHeaders("openrouter")).toBe(true);
    expect(providerAcceptsHeaders("ollama")).toBe(true);
    expect(providerAcceptsHeaders("anthropic", "https://x")).toBe(false);
    expect(providerAcceptsHeaders("google")).toBe(false);
  });
});

describe("KinbrainDO AI headers", () => {
  it("encrypts header values, exposes only names, keeps them on a model edit, clears and drops them", async () => {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("hdrfam"));
    const saved = await stub.setAiConfig({
      provider: "openai",
      model: "custom-ai-qwen35-122b-a10b",
      apiKey: "dapi-secret-key-1824",
      baseUrl: "https://dbc.example.com/ai-gateway/mlflow/v1",
      headers: { "X-Databricks-Org-Id": "1234567890123456" },
      updatedBy: "admin",
    });
    expect(saved.ok).toBe(true);

    const stored = await stub.getStoredAiConfig();
    expect(stored?.encryptedHeaders?.startsWith("v1:")).toBe(true);
    expect(stored?.encryptedHeaders).not.toContain("1234567890123456");
    expect(stored?.headerNames).toEqual(["X-Databricks-Org-Id"]);

    const pub = await stub.getPublicAiConfig();
    expect(pub.headerNames).toEqual(["X-Databricks-Org-Id"]);
    expect(JSON.stringify(pub)).not.toContain("1234567890123456");

    const audit = JSON.stringify(await stub.getAuditLog());
    expect(audit).toContain("headers=1");
    expect(audit).not.toContain("1234567890123456");
    expect(audit).not.toContain("X-Databricks-Org-Id");

    // Editing only the model (no headers field) keeps them.
    await stub.setAiConfig({
      provider: "openai",
      model: "another-model",
      baseUrl: "https://dbc.example.com/ai-gateway/mlflow/v1",
      updatedBy: "admin",
    });
    const afterModelEdit = await stub.getStoredAiConfig();
    expect(afterModelEdit?.headerNames).toEqual(["X-Databricks-Org-Id"]);
    expect(afterModelEdit?.encryptedHeaders).toBe(stored?.encryptedHeaders);
    expect(afterModelEdit?.encryptedApiKey).toBe(stored?.encryptedApiKey);

    // {} clears.
    await stub.setAiConfig({
      provider: "openai",
      model: "another-model",
      baseUrl: "https://dbc.example.com/ai-gateway/mlflow/v1",
      headers: {},
      updatedBy: "admin",
    });
    const cleared = await stub.getStoredAiConfig();
    expect(cleared?.encryptedHeaders).toBeUndefined();
    expect(cleared?.headerNames).toBeUndefined();
    expect((await stub.getPublicAiConfig()).headerNames).toBeUndefined();

    // Provider change drops them.
    await stub.setAiConfig({
      provider: "openrouter",
      apiKey: "sk-or-key-1",
      headers: { "X-A": "1" },
      updatedBy: "admin",
    });
    await stub.setAiConfig({ provider: "google", updatedBy: "admin" });
    const switched = await stub.getStoredAiConfig();
    expect(switched?.encryptedHeaders).toBeUndefined();
    expect(switched?.headerNames).toBeUndefined();
  });

  it("drops stored headers when the base URL is removed from an OpenAI config", async () => {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("hdrfam2"));
    await stub.setAiConfig({
      provider: "openai",
      apiKey: "sk-1",
      baseUrl: "https://x/v1",
      headers: { "X-A": "1" },
      updatedBy: "admin",
    });
    await stub.setAiConfig({ provider: "openai", updatedBy: "admin" });
    const stored = await stub.getStoredAiConfig();
    expect(stored?.encryptedHeaders).toBeUndefined();
    expect(stored?.headerNames).toBeUndefined();
  });

  it("rejects headers on a provider that does not take them", async () => {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("hdrfam3"));
    const res = await stub.setAiConfig({
      provider: "anthropic",
      apiKey: "sk-ant-1",
      headers: { "X-A": "1" },
      updatedBy: "admin",
    });
    expect(res.ok).toBe(false);
  });
});

describe("POST /api/mobile/ai-config headers", () => {
  it("400s on bad headers, saves good ones, and never returns values", async () => {
    await putPortalUser(testEnv, { email: "robin@example.com", familyId: "hdrroute", role: "admin" });
    const headers = await mobileSessionHeaders(testEnv, "robin@example.com");
    const app = createApp();
    const post = (body: unknown) =>
      app.fetch(
        new Request("https://kinbrain.example.com/api/mobile/ai-config", {
          method: "POST",
          headers,
          body: JSON.stringify(body),
        }),
        testEnv
      );

    const wrongProvider = await post({ provider: "anthropic", apiKey: "k", headers: { "X-A": "1" } });
    expect(wrongProvider.status).toBe(400);
    expect(((await wrongProvider.json()) as { error: string }).error).toBe(
      "Extra headers only work with a custom endpoint (a base URL, OpenRouter or Ollama)."
    );

    const dupes = await post({
      provider: "openai",
      baseUrl: "https://x/v1",
      apiKey: "k",
      headers: { "X-A": "1", "x-a": "2" },
    });
    expect(dupes.status).toBe(400);

    const ok = await post({
      provider: "openai",
      baseUrl: "https://x/v1",
      apiKey: "k",
      headers: { "X-A": "secret-val" },
    });
    expect(ok.status).toBe(200);
    const okText = await ok.text();
    expect(okText).not.toContain("secret-val");
    expect((JSON.parse(okText) as { config: { headerNames: string[] } }).config.headerNames).toEqual(["X-A"]);

    const me = await app.fetch(new Request("https://kinbrain.example.com/api/mobile/me", { headers }), testEnv);
    expect(me.status).toBe(200);
    expect(await me.text()).not.toContain("secret-val");
  });
});

describe("resolveLanguageModel extra headers", () => {
  const MASTER = "test-byok-master-key-32bytes!";
  const runEnv = (): KinbrainEnv => ({ ...testEnv, BYOK_ENCRYPTION_KEY: MASTER });

  async function storedConfig(baseUrl?: string): Promise<StoredAiConfig> {
    return {
      provider: "openai",
      model: "custom-ai-qwen35-122b-a10b",
      encryptedApiKey: await encryptSecret("dapi-key", MASTER),
      encryptedHeaders: await encryptSecret(JSON.stringify({ "X-Databricks-Org-Id": "4337" }), MASTER),
      headerNames: ["X-Databricks-Org-Id"],
      ...(baseUrl ? { baseUrl } : {}),
      updatedAt: new Date().toISOString(),
      updatedBy: "admin",
    };
  }

  function spyFetch() {
    return vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(
        JSON.stringify({
          id: "c1",
          object: "chat.completion",
          created: 1,
          model: "m",
          choices: [{ index: 0, message: { role: "assistant", content: "hi" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    );
  }

  function sentHeaders(spy: ReturnType<typeof spyFetch>): Headers {
    const [input, init] = spy.mock.calls[0]!;
    return new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  }

  it("sends stored headers to a custom OpenAI endpoint", async () => {
    const spy = spyFetch();
    const { model } = await resolveLanguageModel(runEnv(), await storedConfig("https://dbc.example.com/v1"));
    await generateText({ model, prompt: "hi" });
    expect(spy).toHaveBeenCalled();
    expect(sentHeaders(spy).get("x-databricks-org-id")).toBe("4337");
  });

  it("does not send them to plain OpenAI", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response("{}", { status: 500, headers: { "content-type": "application/json" } })
    );
    const { model } = await resolveLanguageModel(runEnv(), await storedConfig());
    await generateText({ model, prompt: "hi", maxRetries: 0 }).catch(() => undefined);
    expect(spy).toHaveBeenCalled();
    expect(sentHeaders(spy).get("x-databricks-org-id")).toBeNull();
  });
});

describe("custom endpoints that answer with content parts (Databricks)", () => {
  const MASTER = "test-byok-master-key-32bytes!";

  function reply(content: unknown, toolCalls?: unknown) {
    return new Response(
      JSON.stringify({
        id: "c1",
        object: "chat.completion",
        created: 1,
        model: "qwen35-122b-a10b",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content, ...(toolCalls ? { tool_calls: toolCalls } : {}) },
            finish_reason: toolCalls ? "tool_calls" : "stop",
          },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  }

  async function model(baseUrl?: string) {
    return (
      await resolveLanguageModel({ ...testEnv, BYOK_ENCRYPTION_KEY: MASTER }, {
        provider: "openai",
        model: "databricks-qwen35-122b-a10b",
        encryptedApiKey: await encryptSecret("dapi-key", MASTER),
        ...(baseUrl ? { baseUrl } : {}),
        updatedAt: new Date().toISOString(),
        updatedBy: "admin",
      })
    ).model;
  }

  const parts = [
    { type: "reasoning", summary: [{ type: "summary_text", text: "The user wants OK." }] },
    { type: "text", text: "O" },
    { type: "text", text: "K" },
  ];

  it("keeps the text parts and drops the reasoning", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => reply(parts));
    const { text } = await generateText({
      model: await model("https://dbc.example.com/serving-endpoints"),
      prompt: "Say OK",
    });
    expect(text).toBe("OK");
  });

  it("still reads tool calls alongside content parts", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      reply([parts[0]], [{ id: "t1", type: "function", function: { name: "add", arguments: '{"a":1,"b":2}' } }])
    );
    const result = await generateText({
      model: await model("https://dbc.example.com/serving-endpoints"),
      prompt: "add",
      tools: {
        add: tool({
          description: "Add",
          inputSchema: jsonSchema<{ a: number; b: number }>({
            type: "object",
            properties: { a: { type: "number" }, b: { type: "number" } },
            required: ["a", "b"],
          }),
        }),
      },
    });
    expect(result.toolCalls.map((c) => c.toolName)).toEqual(["add"]);
  });

  it("leaves string content and error bodies alone", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => reply("plain"));
    const { text } = await generateText({
      model: await model("https://dbc.example.com/serving-endpoints"),
      prompt: "hi",
    });
    expect(text).toBe("plain");
  });
});

