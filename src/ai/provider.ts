import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import type { LanguageModel } from "ai";
import { resolveSecret, type KinbrainEnv } from "../env";
import { decryptSecret, resolveByokMasterKey } from "../security/cryptoBox";

export type AiProviderName =
  | "google"
  | "anthropic"
  | "openai"
  | "openrouter"
  | "ollama";

export type AiModelRole = "main" | "vision" | "background";

export interface StoredAiConfig {
  provider: AiProviderName;
  model: string;
  /** Optional model override on the same provider/endpoint for OCR, images & document reading. Omitted = same as main. */
  visionModel?: string;
  /** Optional model override on the same provider/endpoint for mundane background tasks (summaries, heads-up, gardener). Omitted = same as main. */
  backgroundModel?: string;
  encryptedApiKey?: string;
  keyHint?: string;
  baseUrl?: string;
  /** Extra request headers (JSON object) encrypted like the API key. Custom endpoints only. */
  encryptedHeaders?: string;
  /** Names of the encrypted headers, in the order they were saved. */
  headerNames?: string[];
  updatedAt: string;
  updatedBy: string;
}

export interface PublicAiConfig {
  provider: AiProviderName;
  model: string;
  /** Optional model override for OCR/vision. Omitted = same as main. */
  visionModel?: string;
  /** Optional model override for mundane background tasks. Omitted = same as main. */
  backgroundModel?: string;
  hasCustomKey: boolean;
  keyHint?: string;
  baseUrl?: string;
  /** Names of saved extra headers; values are never exposed. */
  headerNames?: string[];
  updatedAt?: string;
  updatedBy?: string;
}

export const DEFAULT_MODEL_BY_PROVIDER: Record<AiProviderName, string> = {
  google: "gemini-3.5-flash-lite",
  anthropic: "claude-sonnet-5-5",
  openai: "gpt-4.1-mini",
  openrouter: "google/gemini-2.5-flash",
  ollama: "llama3.2",
};

/**
 * Returns true when the household's active LLM provider natively accepts
 * raw Telegram `.ogg`/Opus audio attachments inline.
 * Non-audio BYOK providers (`anthropic`, `openai`, `openrouter`, `ollama`)
 * fall back to on-edge Cloudflare Workers AI (`@cf/openai/whisper`).
 */
export function providerSupportsInlineAudio(provider: AiProviderName): boolean {
  return provider === "google";
}

/**
 * Returns true when the household's active LLM provider natively accepts raw
 * `application/pdf` binary attachments inline (Google Gemini, Anthropic Claude,
 * and native api.openai.com). Custom OpenAI-compatible endpoints (Databricks,
 * OpenRouter, Ollama) reject `application/pdf` with 400 and get on-edge text
 * extraction via `unpdf` instead.
 */
export function providerSupportsInlinePdf(
  provider: AiProviderName,
  baseUrl?: string
): boolean {
  if (provider === "google" || provider === "anthropic") return true;
  if (provider === "openai" && !baseUrl?.trim()) return true;
  return false;
}

export const MAX_AI_HEADERS = 5;
const AI_HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/;
const AI_HEADER_VALUE_MAX = 1024;
/** Printable ASCII only: fetch refuses other bytes, which would break every later AI call. */
const AI_HEADER_VALUE = /^[ -~]+$/;
/** Headers the HTTP client owns; overriding them breaks every request. */
const RESERVED_AI_HEADERS = new Set(["content-type", "content-length", "host", "transfer-encoding"]);

/**
 * Extra headers only go to custom endpoints: OpenAI with a base URL,
 * OpenRouter and Ollama. Never Google, Anthropic or api.openai.com.
 */
export function providerAcceptsHeaders(provider: AiProviderName, baseUrl?: string): boolean {
  if (provider === "openrouter" || provider === "ollama") return true;
  return provider === "openai" && Boolean(baseUrl?.trim());
}

/** Checks an untrusted `headers` value from an admin request. */
export function validateAiHeaders(
  input: unknown
): { ok: true; headers: Record<string, string> } | { ok: false; error: string } {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { ok: false, error: "Extra headers must be a list of names and values." };
  }
  const entries = Object.entries(input as Record<string, unknown>);
  if (entries.length > MAX_AI_HEADERS) {
    return { ok: false, error: `At most ${MAX_AI_HEADERS} extra headers.` };
  }
  const seen = new Set<string>();
  const headers: Record<string, string> = {};
  for (const [name, value] of entries) {
    if (!AI_HEADER_NAME.test(name)) {
      return {
        ok: false,
        error: "Header names use only letters, numbers and dashes (up to 64).",
      };
    }
    const lower = name.toLowerCase();
    if (RESERVED_AI_HEADERS.has(lower)) {
      return { ok: false, error: `Header ${name} can't be set here.` };
    }
    if (seen.has(lower)) {
      return { ok: false, error: `Header ${name} is listed twice.` };
    }
    seen.add(lower);
    if (
      typeof value !== "string" ||
      value.length === 0 ||
      value.length > AI_HEADER_VALUE_MAX ||
      !AI_HEADER_VALUE.test(value)
    ) {
      return {
        ok: false,
        error: `Header ${name} needs a value of 1 to ${AI_HEADER_VALUE_MAX} plain characters (letters, digits, punctuation) on one line.`,
      };
    }
    headers[name] = value;
  }
  return { ok: true, headers };
}

const UNSUPPORTED_TOOL_SCHEMA_KEYS = new Set([
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "pattern",
  "$schema",
]);

function stripUnsupportedSchemaKeywords(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripUnsupportedSchemaKeywords);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (UNSUPPORTED_TOOL_SCHEMA_KEYS.has(k)) continue;
      out[k] = stripUnsupportedSchemaKeywords(v);
    }
    return out;
  }
  return value;
}

/**
 * Compatibility fetch wrapper for custom OpenAI-compatible gateways:
 * 1. Strips JSON Schema constraint keywords (e.g. `minLength`) from outbound
 *    tool schemas that strict gateways like Databricks Gemma 3 reject with 400
 *    (Zod still enforces all constraints locally at tool execution time).
 * 2. Flattens `message.content` arrays (`[{type:"reasoning"},{type:"text"}]`)
 *    returned by reasoning endpoints into a plain string for the AI SDK parser.
 */
export const flattenContentPartsFetch: typeof fetch = async (input, init) => {
  let nextInit = init;
  if (init?.body && typeof init.body === "string") {
    try {
      const reqJson = JSON.parse(init.body) as { tools?: Array<{ function?: { parameters?: unknown } }> };
      if (Array.isArray(reqJson.tools) && reqJson.tools.length > 0) {
        reqJson.tools = reqJson.tools.map((t) =>
          t?.function?.parameters
            ? {
                ...t,
                function: {
                  ...t.function,
                  parameters: stripUnsupportedSchemaKeywords(t.function.parameters),
                },
              }
            : t
        );
        nextInit = { ...init, body: JSON.stringify(reqJson) };
      }
    } catch {
      /* leave non-JSON bodies untouched */
    }
  }
  const response = await fetch(input, nextInit);
  if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) {
    return response;
  }
  const body = await response.text();
  let changed = false;
  let json: { choices?: Array<{ message?: { content?: unknown } }> } | undefined;
  try {
    json = JSON.parse(body);
    for (const choice of json?.choices ?? []) {
      const content = choice.message?.content;
      if (choice.message && Array.isArray(content)) {
        choice.message.content = content
          .filter((p): p is { type: "text"; text: string } =>
            p?.type === "text" && typeof p.text === "string"
          )
          .map((p) => p.text)
          .join("");
        changed = true;
      }
    }
  } catch {
    // Not JSON after all: hand the body back as it was.
  }
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return new Response(changed ? JSON.stringify(json) : body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
};

export interface ResolvedLanguageModel {
  model: LanguageModel;
  provider: AiProviderName;
  modelId: string;
  isCustomByok: boolean;
}

/**
 * Returns the effective model id for a given role (`main`, `vision`, `background`),
 * falling back to the household's main model when no override is configured.
 */
export function selectModelForRole(
  storedConfig: Pick<StoredAiConfig, "provider" | "model" | "visionModel" | "backgroundModel">,
  role: AiModelRole = "main"
): string {
  const override =
    role === "vision"
      ? storedConfig.visionModel?.trim()
      : role === "background"
        ? storedConfig.backgroundModel?.trim()
        : undefined;
  return (
    override ||
    storedConfig.model.trim() ||
    DEFAULT_MODEL_BY_PROVIDER[storedConfig.provider]
  );
}

/**
 * Resolves the Vercel AI SDK `LanguageModel` for a household:
 * - If the household saved an encrypted BYOK `StoredAiConfig`, decrypts their
 *   key via `cryptoBox` and instantiates the native provider adapter
 *   (`@ai-sdk/google`, `@ai-sdk/anthropic`, or `@ai-sdk/openai` for OpenAI /
 *   OpenRouter / Ollama / Cloudflare AI Gateway).
 * - Optional `role` (`"vision"` or `"background"`) selects `visionModel` or
 *   `backgroundModel` when configured, falling back to the main model ("same").
 * - Otherwise falls back cleanly to the Worker's default Gemini configuration.
 */
export async function resolveLanguageModel(
  env: KinbrainEnv,
  storedConfig?: StoredAiConfig | null,
  options?: { role?: AiModelRole }
): Promise<ResolvedLanguageModel> {
  if (storedConfig) {
    const modelId = selectModelForRole(storedConfig, options?.role ?? "main");

    let apiKey: string | undefined;
    if (storedConfig.encryptedApiKey) {
      const masterKey = await resolveByokMasterKey(env);
      if (!masterKey) {
        throw new Error("BYOK master encryption key is not configured.");
      }
      apiKey = await decryptSecret(storedConfig.encryptedApiKey, masterKey);
    }

    let headers: Record<string, string> | undefined;
    if (
      storedConfig.encryptedHeaders &&
      providerAcceptsHeaders(storedConfig.provider, storedConfig.baseUrl)
    ) {
      const masterKey = await resolveByokMasterKey(env);
      if (!masterKey) {
        throw new Error("BYOK master encryption key is not configured.");
      }
      headers = JSON.parse(
        await decryptSecret(storedConfig.encryptedHeaders, masterKey)
      ) as Record<string, string>;
    }
    const headerOption = headers ? { headers } : {};

    switch (storedConfig.provider) {
      case "google": {
        const finalKey =
          apiKey ?? (await resolveSecret(env.GOOGLE_GENERATIVE_AI_API_KEY));
        if (!finalKey) {
          throw new Error("Google API key is not configured.");
        }
        const google = createGoogleGenerativeAI({
          apiKey: finalKey,
          ...(storedConfig.baseUrl ? { baseURL: storedConfig.baseUrl } : {}),
        });
        return {
          model: google(modelId),
          provider: "google",
          modelId,
          isCustomByok: Boolean(apiKey),
        };
      }
      case "anthropic": {
        if (!apiKey) {
          throw new Error(
            "Anthropic BYOK requires a household API key configured in /admin."
          );
        }
        const anthropic = createAnthropic({
          apiKey,
          ...(storedConfig.baseUrl ? { baseURL: storedConfig.baseUrl } : {}),
        });
        return {
          model: anthropic(modelId),
          provider: "anthropic",
          modelId,
          isCustomByok: true,
        };
      }
      case "openai": {
        if (!apiKey) {
          throw new Error(
            "OpenAI BYOK requires a household API key configured in /admin."
          );
        }
        const openai = createOpenAI({
          apiKey,
          ...(storedConfig.baseUrl
            ? { baseURL: storedConfig.baseUrl, fetch: flattenContentPartsFetch }
            : {}),
          ...headerOption,
        });
        // Native OpenAI gets the Responses API; a custom base URL means an
        // OpenAI-compatible endpoint (e.g. Cloudflare Workers AI), which only
        // reliably speaks Chat Completions.
        return {
          model: storedConfig.baseUrl ? openai.chat(modelId) : openai(modelId),
          provider: "openai",
          modelId,
          isCustomByok: true,
        };
      }
      case "openrouter": {
        if (!apiKey) {
          throw new Error(
            "OpenRouter BYOK requires a household API key configured in /admin."
          );
        }
        const openrouter = createOpenAI({
          apiKey,
          baseURL: storedConfig.baseUrl || "https://openrouter.ai/api/v1",
          fetch: flattenContentPartsFetch,
          ...headerOption,
        });
        return {
          model: openrouter.chat(modelId),
          provider: "openrouter",
          modelId,
          isCustomByok: true,
        };
      }
      case "ollama": {
        const ollama = createOpenAI({
          apiKey: apiKey || "ollama",
          baseURL: storedConfig.baseUrl || "http://localhost:11434/v1",
          fetch: flattenContentPartsFetch,
          ...headerOption,
        });
        return {
          model: ollama.chat(modelId),
          provider: "ollama",
          modelId,
          isCustomByok: true,
        };
      }
    }
  }

  // Worker default: Google Gemini
  const defaultKey = await resolveSecret(env.GOOGLE_GENERATIVE_AI_API_KEY);
  if (!defaultKey) {
    throw new Error("GOOGLE_GENERATIVE_AI_API_KEY secret is not configured");
  }
  const defaultModel = env.GOOGLE_AI_MODEL || "gemini-3.5-flash-lite";
  const google = createGoogleGenerativeAI({ apiKey: defaultKey });
  return {
    model: google(defaultModel),
    provider: "google",
    modelId: defaultModel,
    isCustomByok: false,
  };
}
