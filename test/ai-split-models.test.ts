import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runVisionOcrPrepass } from "../src/ai/agent";
import {
  resolveLanguageModel,
  selectModelForRole,
  type StoredAiConfig,
} from "../src/ai/provider";
import { emptyUsage } from "../src/ai/usage";
import type { KinbrainEnv } from "../src/env";
import { createApp } from "../src/index";
import type { ParsedFileResult } from "../src/skills/types";

const baseEnv: KinbrainEnv = env;

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

function makeEnv(extra: Partial<KinbrainEnv> = {}): KinbrainEnv {
  return {
    ...baseEnv,
    ADMIN_API_TOKEN: "split-admin-token",
    ...extra,
  } as unknown as KinbrainEnv;
}

describe("selectModelForRole and resolveLanguageModel roles", () => {
  const cfg: StoredAiConfig = {
    provider: "openai",
    model: "system.ai.qwen35-122b-a10b",
    visionModel: "system.ai.gemma-3-12b",
    backgroundModel: "system.ai.gemma-3-12b",
    baseUrl: "https://dbc.example.com/ai-gateway/mlflow/v1",
    updatedAt: "2026-12-09T00:00:00Z",
    updatedBy: "admin",
  };

  it("picks main, vision, and background overrides and falls back to main when omitted", () => {
    expect(selectModelForRole(cfg, "main")).toBe("system.ai.qwen35-122b-a10b");
    expect(selectModelForRole(cfg, "vision")).toBe("system.ai.gemma-3-12b");
    expect(selectModelForRole(cfg, "background")).toBe("system.ai.gemma-3-12b");

    const sameOnly = { provider: "openai" as const, model: "gpt-4.1-mini" };
    expect(selectModelForRole(sameOnly, "vision")).toBe("gpt-4.1-mini");
    expect(selectModelForRole(sameOnly, "background")).toBe("gpt-4.1-mini");
  });

  it("resolveLanguageModel returns the role-specific modelId on the same provider", async () => {
    const e = makeEnv();
    const stub = e.KINBRAIN_DO.get(e.KINBRAIN_DO.idFromName("split-role-fam"));
    const saved = await stub.setAiConfig({
      provider: "openai",
      model: "system.ai.qwen35-122b-a10b",
      visionModel: "system.ai.gemma-3-12b",
      backgroundModel: "system.ai.gemma-3-4b",
      apiKey: "dapi-secret-key",
      baseUrl: "https://dbc.example.com/ai-gateway/mlflow/v1",
      headers: { "X-Databricks-Org-Id": "1234567890123456" },
      updatedBy: "admin",
    });
    expect(saved.ok).toBe(true);
    const stored = await stub.getStoredAiConfig();

    const mainRes = await resolveLanguageModel(e, stored);
    const visionRes = await resolveLanguageModel(e, stored, { role: "vision" });
    const bgRes = await resolveLanguageModel(e, stored, { role: "background" });

    expect(mainRes.modelId).toBe("system.ai.qwen35-122b-a10b");
    expect(visionRes.modelId).toBe("system.ai.gemma-3-12b");
    expect(bgRes.modelId).toBe("system.ai.gemma-3-4b");
  });
});

describe("KinbrainDO setAiConfig visionModel and backgroundModel lifecycle", () => {
  it("saves, preserves on model edit, resets to same on empty/null, and drops on provider switch", async () => {
    const e = makeEnv();
    const stub = e.KINBRAIN_DO.get(e.KINBRAIN_DO.idFromName("split-lifecycle-fam"));

    const r1 = await stub.setAiConfig({
      provider: "openai",
      model: "system.ai.qwen35-122b-a10b",
      visionModel: "system.ai.gemma-3-12b",
      backgroundModel: "system.ai.gemma-3-12b",
      apiKey: "dapi-123",
      baseUrl: "https://dbc.example.com/ai-gateway/mlflow/v1",
      updatedBy: "admin",
    });
    expect(r1.ok).toBe(true);
    if (r1.ok) {
      expect(r1.config.visionModel).toBe("system.ai.gemma-3-12b");
      expect(r1.config.backgroundModel).toBe("system.ai.gemma-3-12b");
    }

    // Editing main model without passing overrides keeps them.
    const r2 = await stub.setAiConfig({
      provider: "openai",
      model: "system.ai.llama-4-maverick",
      baseUrl: "https://dbc.example.com/ai-gateway/mlflow/v1",
      updatedBy: "admin",
    });
    expect(r2.ok).toBe(true);
    if (r2.ok) {
      expect(r2.config.visionModel).toBe("system.ai.gemma-3-12b");
      expect(r2.config.backgroundModel).toBe("system.ai.gemma-3-12b");
    }

    // Passing "" or null resets to "same as main" (omitted).
    const r3 = await stub.setAiConfig({
      provider: "openai",
      model: "system.ai.llama-4-maverick",
      visionModel: "",
      backgroundModel: null,
      baseUrl: "https://dbc.example.com/ai-gateway/mlflow/v1",
      updatedBy: "admin",
    });
    expect(r3.ok).toBe(true);
    if (r3.ok) {
      expect(r3.config.visionModel).toBeUndefined();
      expect(r3.config.backgroundModel).toBeUndefined();
    }

    // Re-set and switch provider -> overrides dropped.
    await stub.setAiConfig({
      provider: "openai",
      model: "system.ai.qwen35-122b-a10b",
      visionModel: "system.ai.gemma-3-12b",
      baseUrl: "https://dbc.example.com/ai-gateway/mlflow/v1",
      updatedBy: "admin",
    });
    const r4 = await stub.setAiConfig({
      provider: "google",
      model: "gemini-3.5-flash-lite",
      updatedBy: "admin",
    });
    expect(r4.ok).toBe(true);
    if (r4.ok) {
      expect(r4.config.visionModel).toBeUndefined();
      expect(r4.config.backgroundModel).toBeUndefined();
    }
  });

  it("admin API accepts visionModel and backgroundModel", async () => {
    const e = makeEnv();
    const app = createApp({ disableQueue: true });
    const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
    const res = await app.fetch(
      new Request("https://kinbrain.test/admin/api/household/split-api-fam/ai-config", {
        method: "POST",
        headers: {
          Authorization: "Bearer split-admin-token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          provider: "openai",
          model: "system.ai.qwen35-122b-a10b",
          visionModel: "system.ai.gemma-3-12b",
          backgroundModel: "system.ai.gemma-3-12b",
          apiKey: "dapi-key-1234",
          baseUrl: "https://dbc.example.com/ai-gateway/mlflow/v1",
        }),
      }),
      e,
      ctx
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; config: { visionModel?: string; backgroundModel?: string } };
    expect(body.ok).toBe(true);
    expect(body.config.visionModel).toBe("system.ai.gemma-3-12b");
    expect(body.config.backgroundModel).toBe("system.ai.gemma-3-12b");
  });
});

describe("runVisionOcrPrepass", () => {
  const sampleImageFile: ParsedFileResult = {
    skillName: "image-vision",
    documentNodeId: "doc:flyer-1",
    documentLabel: "flyer.png",
    documentProps: {
      filename: "flyer.png",
      mime_type: "image/png",
      size_bytes: "4",
      parse_status: "multimodal_ready",
      parser_skill: "image-vision",
    },
    extractionHints: "Inspect image",
    multimodalAttachment: {
      data: new Uint8Array([137, 80, 78, 71]),
      mediaType: "image/png",
      filename: "flyer.png",
    },
  };

  it("is a no-op when visionModel is unset or equals mainModelId", async () => {
    const e = makeEnv();
    const out1 = await runVisionOcrPrepass(sampleImageFile, null, "gemini-3.5-flash-lite", e);
    expect(out1).toBe(sampleImageFile);

    const sameCfg: StoredAiConfig = {
      provider: "openai",
      model: "system.ai.gemma-3-12b",
      visionModel: "system.ai.gemma-3-12b",
      updatedAt: "2026-12-09T00:00:00Z",
      updatedBy: "admin",
    };
    const out2 = await runVisionOcrPrepass(sampleImageFile, sameCfg, "system.ai.gemma-3-12b", e);
    expect(out2).toBe(sampleImageFile);
  });

  it("extracts text via visionModel, strips multimodalAttachment, and records usage", async () => {
    const e = makeEnv();
    const stub = e.KINBRAIN_DO.get(e.KINBRAIN_DO.idFromName("split-ocr-fam"));
    await stub.setAiConfig({
      provider: "openai",
      model: "system.ai.qwen35-122b-a10b",
      visionModel: "system.ai.gemma-3-12b",
      apiKey: "dapi-secret-key",
      baseUrl: "https://dbc.example.com/ai-gateway/mlflow/v1",
      headers: { "X-Databricks-Org-Id": "1234567890123456" },
      updatedBy: "admin",
    });
    const stored = await stub.getStoredAiConfig();

    let seenModel = "";
    let seenOrgHeader = "";
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as { model?: string };
      seenModel = parsed.model ?? "";
      seenOrgHeader = new Headers(init?.headers).get("x-databricks-org-id") ?? "";
      return new Response(
        JSON.stringify({
          id: "chatcmpl-1",
          object: "chat.completion",
          created: 1700000000,
          model: "gemma-3-12b-it-060225",
          choices: [
            {
              index: 0,
              finish_reason: "stop",
              message: {
                role: "assistant",
                content: "School Cake Sale: Friday 12 Dec at 3:15pm in the main hall.",
              },
            },
          ],
          usage: { prompt_tokens: 120, completion_tokens: 18, total_tokens: 138 },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    });

    const usage = emptyUsage();
    const out = await runVisionOcrPrepass(
      sampleImageFile,
      stored,
      "system.ai.qwen35-122b-a10b",
      e,
      usage
    );

    expect(seenModel).toBe("system.ai.gemma-3-12b");
    expect(seenOrgHeader).toBe("1234567890123456");
    expect(out.multimodalAttachment).toBeUndefined();
    expect(out.extractedText).toContain("School Cake Sale");
    expect(out.documentProps.parse_status).toBe("ocr_extracted");
    expect(out.documentProps.ocr_model).toBe("system.ai.gemma-3-12b");
    expect(usage.calls).toBe(1);
    expect(usage.inputTokens).toBe(120);
  });

  it("falls back to original parsedFile if the vision model fails", async () => {
    const e = makeEnv();
    const stub = e.KINBRAIN_DO.get(e.KINBRAIN_DO.idFromName("split-ocr-fallback-fam"));
    await stub.setAiConfig({
      provider: "openai",
      model: "system.ai.qwen35-122b-a10b",
      visionModel: "system.ai.gemma-3-12b",
      apiKey: "dapi-secret-key",
      baseUrl: "https://dbc.example.com/ai-gateway/mlflow/v1",
      updatedBy: "admin",
    });
    const stored = await stub.getStoredAiConfig();

    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: { message: "boom" } }), {
        status: 500,
        headers: { "content-type": "application/json" },
      })
    );

    const out = await runVisionOcrPrepass(
      sampleImageFile,
      stored,
      "system.ai.qwen35-122b-a10b",
      e
    );
    expect(out).toBe(sampleImageFile);
  });
});
