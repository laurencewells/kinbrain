import { securityHeaders } from "./security/headers";
import { handleJobsBatch, handleJobsDeadLetter, queueKind } from "./backup/runner";
import type { JobMessage } from "./backup/transport";
import { Hono } from "hono";
import { z } from "zod";
import { registerFamilyPortalRoutes } from "./portal/routes";
import type { EmailSender } from "./email/resend";
import type { IncomingMessage, MessagingAdapter } from "./adapters/types";
import { telegramAdapter } from "./adapters/telegram";
import type { KinbrainAgent } from "./ai/agent";
import type { GraphExtractor } from "./ai/extractor";
import type { ConversationSummarizer } from "./ai/memory";
import type { AiProviderName } from "./ai/provider";
import {
  mintCalendarFeedToken,
  narrowFeedFilter,
  parseKindsQueryParam,
  resolveCalendarFeedToken,
  revokeCalendarFeedToken,
} from "./calendar/feeds";
import { buildIcsFeed, computeCalendarEtag } from "./calendar/icsFeed";
import {
  CALENDAR_KINDS,
  CALENDAR_STATUSES,
  CalendarLinkInputSchema,
  normalizeCanonicalCalendarId,
  type CalendarProposalOp,
} from "./calendar/types";
import {
  MAX_RAW_EMAIL_BYTES,
  emailRoutingKey,
  normalizeEmailAddress,
  parseInboundMimeEmail,
  type QueuedEmailAttachmentRef,
  type QueuedInboundEmailPayload,
} from "./email/ingest";
import type { KinbrainEnv } from "./env";
import { shiftEndAtPreservingDuration } from "./KinbrainDO";
import type { ApprovalMode } from "./graph/types";
import {
  deliverTodoHeadsUps,
  processInboundEmail,
  processIncomingMessages,
} from "./interceptor";
import {
  TODO_PRIORITIES,
  TODO_STATUSES,
  TodoLinkInputSchema,
  type TodoStatus,
} from "./todos/types";
import { handleMcpHttpRequest } from "./mcp/server";
import {
  mintMcpToken,
  revokeAllMcpTokens,
  revokeMcpTokenByHashOrPrefix,
  type McpTokenScope,
} from "./mcp/tokens";
import {
  isCloudflareAccessConfigured,
  verifyAdminRequest,
} from "./security/cfAccess";
import {
  deleteAllFamilyR2Objects,
  putEncryptedHouseholdObject,
  reencryptHouseholdR2Objects,
} from "./security/r2Vault";
import {
  approvePairingCode,
  assertFamilyR2Key,
  createInviteCode,
  listEmailRoutesForFamily,
  listRoutingDirectory,
  parseRoutingValue,
  purgeFamilyKvEntries,
  putRoutingMembership,
  rejectPairingCode,
  resolveRoutingMembership,
  type MemberRole,
  type MemberStatus,
} from "./security/routing";
import type { FileParserSkill } from "./skills";

import { createEvalAdapter } from "./eval/adapter";
import { isEvalEnabled, isEvalFamilyId, parseEvalRecipient } from "./eval/guard";
import { resolveAppName } from "./brand";
import { registerEvalRoutes } from "./eval/routes";

export { KinbrainDO } from "./KinbrainDO";

export interface QueuedWebhookPayload {
  kind?: "webhook_messages";
  channel: "telegram";
  messages: IncomingMessage[];
  publicBaseUrl: string;
  /** Dev-only: route through the recording eval adapter (requires EVAL_MODE=1). */
  eval?: { familyId: string };
}

export type QueuedIncomingPayload =
  | QueuedWebhookPayload
  | QueuedInboundEmailPayload;

export interface AppDependencies {
  telegramAdapter?: MessagingAdapter & {
    acknowledgeCallback?(rawBody: string, env: KinbrainEnv): Promise<void>;
    syncBotCommands?(env: KinbrainEnv): Promise<{ ok: boolean; count: number }>;
  };
  agent?: KinbrainAgent;
  extractor?: GraphExtractor;
  fileSkills?: readonly FileParserSkill[];
  summarizer?: ConversationSummarizer;
  memoryConsolidationThreshold?: number;
  episodeIdleGapMs?: number;
  interimDelayMs?: number;
  /** Disable Cloudflare Queue handoff (used when custom in-memory deps are injected in tests). */
  disableQueue?: boolean;
  /** Optional mobile auth email sender override (for tests). */
  mobileEmailSender?: EmailSender;
  /** Optional clock override (for tests). */
  now?: () => number;
}

/**
 * Cloudflare Email Routing `email()` handler (One-Way Email Ingestion).
 *
 * Security & SMTP safety:
 * - Strictly deny-by-default: resolves household from envelope `message.to` via
 *   `USER_ROUTING` KV (`email:<addr>`), then checks envelope `message.from` against
 *   the household's `email_allowlist` in `KinbrainDO`. Unknown recipients and
 *   unapproved senders are silently dropped (zero bounce, zero AI calls).
 * - Never runs LLM calls inside `email()` (Cloudflare holds SMTP open): buffers
 *   MIME once, parses with `postal-mime`, archives body + attachments to private R2,
 *   enqueues to `INCOMING_QUEUE`, and returns immediately.
 */
export async function handleInboundEmail(
  message: ForwardableEmailMessage,
  env: KinbrainEnv,
  deps: AppDependencies = {}
): Promise<void> {
  const toAddr = normalizeEmailAddress(message.to);
  const fromAddr = normalizeEmailAddress(message.from);
  if (!toAddr || !fromAddr) {
    return;
  }

  // Resolve target household via explicit KV route `email:<recipient>`
  // (with plus-address base fallback `kinbrain+tag@domain` -> `kinbrain@domain`).
  let resolution = await resolveRoutingMembership(env, emailRoutingKey(toAddr));
  if (!resolution.allowed) {
    const plusIdx = toAddr.indexOf("+");
    const atIdx = toAddr.indexOf("@");
    if (plusIdx > 0 && plusIdx < atIdx) {
      const baseAddr = `${toAddr.slice(0, plusIdx)}${toAddr.slice(atIdx)}`;
      resolution = await resolveRoutingMembership(
        env,
        emailRoutingKey(baseAddr)
      );
    }
  }
  if (!resolution.allowed) {
    console.log(
      JSON.stringify({
        message: "inbound email dropped: unrouted recipient",
        to: toAddr,
      })
    );
    return;
  }

  const familyId = resolution.record.familyId;
  const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName(familyId));

  // Strict per-household sender allowlist check on trusted SMTP envelope `message.from`.
  const senderAllowed = await stub.isEmailSenderAllowed(fromAddr);
  if (!senderAllowed) {
    console.log(
      JSON.stringify({
        message: "inbound email dropped: sender not allowlisted",
        familyId,
        from: fromAddr,
      })
    );
    await stub
      .recordAudit("email-routing", "email_rejected_sender", fromAddr, toAddr)
      .catch(() => undefined);
    return;
  }

  if (message.rawSize > MAX_RAW_EMAIL_BYTES) {
    console.warn(
      JSON.stringify({
        message: "inbound email dropped: exceeds size limit",
        familyId,
        from: fromAddr,
        rawSize: message.rawSize,
      })
    );
    return;
  }

  // Buffer raw stream ONCE (single-use stream in Cloudflare Email Workers).
  const rawBuffer = await new Response(message.raw).arrayBuffer();
  const parsed = await parseInboundMimeEmail(rawBuffer);

  const emailId = crypto.randomUUID().slice(0, 12);
  const receivedAt = new Date().toISOString();
  const headerMessageId =
    parsed.messageId || message.headers.get("message-id")?.trim() || null;

  const claim = await stub.claimInboundEmail({
    id: emailId,
    messageId: headerMessageId,
    sender: fromAddr,
    recipient: toAddr,
    subject: parsed.subject,
    attachmentCount: parsed.attachments.length,
    receivedAt,
  });
  if (!claim.claimed) {
    console.log(
      JSON.stringify({
        message: "inbound email skipped: duplicate Message-ID",
        familyId,
        messageId: headerMessageId,
      })
    );
    return;
  }

  // Archive sanitized text body & attachments encrypted under isolated R2 prefix `${familyId}/email/${emailId}/...`.
  const bodyR2Key = `${familyId}/email/${emailId}/body.txt`;
  let bodyDekVersion: number | undefined;
  if (assertFamilyR2Key(bodyR2Key, familyId)) {
    const putBody = await putEncryptedHouseholdObject(env, {
      familyId,
      r2Key: bodyR2Key,
      data: parsed.text,
      actor: `email:${fromAddr}`,
    });
    bodyDekVersion = putBody.dekVersion;
  }

  const attachmentRefs: QueuedEmailAttachmentRef[] = [];
  for (let i = 0; i < parsed.attachments.length; i++) {
    const att = parsed.attachments[i]!;
    const attR2Key = `${familyId}/email/${emailId}/${i}-${att.filename}`;
    if (!assertFamilyR2Key(attR2Key, familyId)) continue;
    const putAtt = await putEncryptedHouseholdObject(env, {
      familyId,
      r2Key: attR2Key,
      data: att.data,
      actor: `email:${fromAddr}`,
    });
    attachmentRefs.push({
      filename: att.filename,
      mimeType: att.mimeType,
      sizeBytes: att.sizeBytes,
      r2Key: attR2Key,
      dekVersion: putAtt.dekVersion,
    });
  }

  const queuedPayload: QueuedInboundEmailPayload = {
    kind: "inbound_email",
    familyId,
    emailId,
    from: fromAddr,
    to: toAddr,
    subject: parsed.subject,
    receivedAt,
    messageId: headerMessageId,
    bodyR2Key,
    ...(bodyDekVersion ? { bodyDekVersion } : {}),
    textPreview: parsed.text.slice(0, 1_000),
    attachments: attachmentRefs,
    publicBaseUrl:
      env.PUBLIC_BASE_URL?.replace(/\/+$/, "") || "http://localhost:8787",
  };

  if (env.INCOMING_QUEUE && !deps.disableQueue) {
    await env.INCOMING_QUEUE.send(queuedPayload);
    return;
  }

  await processInboundEmail(queuedPayload, env, {
    telegramAdapter: deps.telegramAdapter,
    agent: deps.agent,
    fileSkills: deps.fileSkills,
  });
}

/**
 * Cloudflare Queue consumer for incoming Telegram messages and
 * One-Way Inbound Emails. Runs outside the 30s HTTP/SMTP cutoff so slow
 * multi-tool AI turns and PDF/image inspections complete reliably.
 */
export async function handleIncomingQueueBatch(
  batch: MessageBatch<QueuedIncomingPayload>,
  env: KinbrainEnv,
  deps: AppDependencies = {}
): Promise<void> {
  const tg = deps.telegramAdapter ?? telegramAdapter;

  for (const queueMsg of batch.messages) {
    try {
      const payload = queueMsg.body;
      if (payload?.kind === "inbound_email") {
        await processInboundEmail(payload, env, {
          telegramAdapter: tg,
          agent: deps.agent,
          fileSkills: deps.fileSkills,
          agentTimeoutMs: 75_000,
        });
      } else if (payload && "eval" in payload && payload.eval) {
        if (!isEvalEnabled(env) || !isEvalFamilyId(payload.eval.familyId)) {
          console.warn(
            JSON.stringify({ message: "eval payload dropped", queueId: queueMsg.id })
          );
        } else {
          const evalAdapter = createEvalAdapter();
          const stub = env.KINBRAIN_DO.get(
            env.KINBRAIN_DO.idFromName(payload.eval.familyId)
          );
          for (const message of payload.messages ?? []) {
            if (
              parseEvalRecipient(message.senderId)?.familyId !== payload.eval.familyId
            ) {
              console.warn(
                JSON.stringify({
                  message: "eval message skipped: sender not in eval family",
                  queueId: queueMsg.id,
                })
              );
              continue;
            }
            await stub.evalBeginTurn(message.messageId);
            try {
              await processIncomingMessages([message], env, {
                adapter: evalAdapter,
                agent: deps.agent,
                extractor: deps.extractor,
                fileSkills: deps.fileSkills,
                summarizer: deps.summarizer,
                memoryConsolidationThreshold: deps.memoryConsolidationThreshold,
                episodeIdleGapMs: deps.episodeIdleGapMs,
                publicBaseUrl: payload.publicBaseUrl,
                interimDelayMs: deps.interimDelayMs ?? 5_000,
                agentTimeoutMs: 75_000,
              });
              await stub.evalFinishTurn(message.messageId);
            } catch (error) {
              await stub.evalFinishTurn(
                message.messageId,
                error instanceof Error ? error.message : String(error)
              );
            }
          }
        }
      } else if (payload && "messages" in payload && payload.messages?.length > 0) {
        await processIncomingMessages(payload.messages, env, {
          adapter: tg,
          agent: deps.agent,
          extractor: deps.extractor,
          fileSkills: deps.fileSkills,
          summarizer: deps.summarizer,
          memoryConsolidationThreshold: deps.memoryConsolidationThreshold,
          episodeIdleGapMs: deps.episodeIdleGapMs,
          publicBaseUrl: payload.publicBaseUrl,
          interimDelayMs: deps.interimDelayMs ?? 5_000,
          agentTimeoutMs: 75_000,
        });
      }
      queueMsg.ack();
    } catch (error) {
      console.error(
        JSON.stringify({
          message: "incoming queue message failed",
          queueId: queueMsg.id,
          attempts: queueMsg.attempts,
          error: error instanceof Error ? error.message : String(error),
        })
      );
      queueMsg.ack();
    }
  }
}

export function createApp(deps: AppDependencies = {}) {
  const tgAdapter = deps.telegramAdapter ?? telegramAdapter;
  const hasInjectedRuntimeDeps = Boolean(
    deps.disableQueue ||
      deps.agent ||
      deps.extractor ||
      deps.summarizer ||
      deps.telegramAdapter ||
      deps.fileSkills
  );
  const app = new Hono<{ Bindings: KinbrainEnv }>();
  app.use("*", securityHeaders);

  app.onError((error, c) => {
    console.error(
      JSON.stringify({
        message: "unhandled worker error",
        path: c.req.path,
        method: c.req.method,
        error: error instanceof Error ? error.message : String(error),
      })
    );
    return c.json({ error: "Internal server error" }, 500);
  });

  app.get("/health", (c) => {
    return c.json({ ok: true, service: "kinbrain" });
  });

  // Authenticated MCP Streamable HTTP endpoint (per-household scoped Bearer tokens)
  app.post("/mcp", (c) =>
    handleMcpHttpRequest(c.req.raw, c.env, {
      telegramAdapter: tgAdapter,
    })
  );
  app.get("/mcp", (c) =>
    c.json(
      {
        error:
          "Method Not Allowed: send MCP JSON-RPC 2.0 requests via POST /mcp with Authorization: Bearer kinbrain_mcp_...",
      },
      405,
      { Allow: "POST" }
    )
  );

  // Live revocable RFC 5545 `.ics` subscription feed (Apple & Google Calendar).
  app.get("/calendar/:tokenFile", async (c) => {
    const tokenFile = c.req.param("tokenFile") ?? "";
    if (!tokenFile.endsWith(".ics")) {
      return c.text("Not Found", 404);
    }
    const token = tokenFile.slice(0, -4);
    const tokenRecord = await resolveCalendarFeedToken(c.env, token);
    if (!tokenRecord) {
      return c.text("Not Found", 404);
    }

    const queryKinds = parseKindsQueryParam(c.req.query("kind"));
    const queryPerson = c.req.query("person")?.trim() || undefined;
    const effective = narrowFeedFilter(tokenRecord, {
      personId: queryPerson,
      kinds: queryKinds,
    });

    const stub = c.env.KINBRAIN_DO.get(
      c.env.KINBRAIN_DO.idFromName(tokenRecord.familyId)
    );
    const version = await stub.getCalendarVersion();
    const scopeKey = `${tokenRecord.familyId}|${effective.personId ?? "*"}|${effective.kinds?.join(",") ?? "*"}`;
    const etag = computeCalendarEtag(version, scopeKey);

    if (c.req.header("if-none-match") === etag) {
      return new Response(null, {
        status: 304,
        headers: {
          ETag: etag,
          "Cache-Control": "private, max-age=300",
        },
      });
    }

    const [config, events] = await Promise.all([
      stub.getHouseholdConfig(),
      stub.listCalendarEvents({
        kinds: effective.kinds,
        personId: effective.personId,
        includeCancelled: false,
      }),
    ]);

    const ics = buildIcsFeed({
      calendarName: `${resolveAppName(c.env)} — ${tokenRecord.label}`,
      timezone: config.timezone || c.env.DEFAULT_TIMEZONE || "Europe/London",
      events,
    });

    return new Response(ics, {
      status: 200,
      headers: {
        "Content-Type": "text/calendar; charset=utf-8",
        "Content-Disposition": `inline; filename="kinbrain-${tokenRecord.familyId}.ics"`,
        ETag: etag,
        "Cache-Control": "private, max-age=300",
      },
    });
  });

  // Telegram Bot API webhook receiver (secret-token header verified).
  app.post("/webhook/telegram", async (c) => {
    const rawBody = await c.req.text();
    const isValid = await tgAdapter.verifySignature(c.req.raw, rawBody, c.env);
    if (!isValid) {
      console.error(
        JSON.stringify({ message: "telegram webhook secret verification failed" })
      );
      return c.json({ error: "Invalid secret token" }, 401);
    }

    const messages = tgAdapter.parseIncoming(rawBody);
    const publicBaseUrl = new URL(c.req.url).origin;
    const useQueue =
      !hasInjectedRuntimeDeps && Boolean(c.env.INCOMING_QUEUE) && messages.length > 0;

    if (useQueue) {
      await c.env.INCOMING_QUEUE.send({
        channel: "telegram",
        messages,
        publicBaseUrl,
      } satisfies QueuedIncomingPayload);
      c.executionCtx.waitUntil(
        Promise.resolve(tgAdapter.acknowledgeCallback?.(rawBody, c.env))
      );
    } else {
      c.executionCtx.waitUntil(
        Promise.all([
          tgAdapter.acknowledgeCallback?.(rawBody, c.env),
          messages.length > 0
            ? processIncomingMessages(messages, c.env, {
                adapter: tgAdapter,
                agent: deps.agent,
                extractor: deps.extractor,
                fileSkills: deps.fileSkills,
                summarizer: deps.summarizer,
                memoryConsolidationThreshold: deps.memoryConsolidationThreshold,
                episodeIdleGapMs: deps.episodeIdleGapMs,
                publicBaseUrl,
                interimDelayMs: deps.interimDelayMs,
              })
            : undefined,
        ])
      );
    }

    return c.json({ status: "ok", queued: messages.length }, 200);
  });

  // ---- Strictly Single-Tenant family routes (public pages, /app/* web build & /api/mobile/*) ----
  registerFamilyPortalRoutes(app, {
    emailSender: deps.mobileEmailSender,
    now: deps.now,
    agent: deps.agent,
    fileSkills: deps.fileSkills,
  });

  // Legacy /admin/* and /debug/* routes are disabled in production (when Cloudflare Access
  // is configured) because tenant-wide operations live exclusively on the separate `kinbrain-ops` Worker.
  // They are also off whenever LEGACY_ADMIN_ROUTES is not "true" (the hosted service keeps them
  // off so staff have no tool that reads household content), and every successful call that
  // names a household is written to that household's staff-access log.
  // The dev-only eval harness (/admin/api/eval/*, which checks EVAL_MODE itself) is exempt from
  // LEGACY_ADMIN_ROUTES but not from the Cloudflare Access rule.
  const legacyRoutesOff = async (env: KinbrainEnv, path = "") =>
    (env.LEGACY_ADMIN_ROUTES?.trim() !== "true" && !path.startsWith("/admin/api/eval/")) ||
    (await isCloudflareAccessConfigured(env));
  const logLegacyStaffCall = async (env: KinbrainEnv, familyId: string | undefined, method: string, label: string) => {
    if (!familyId) return;
    try {
      const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName(familyId));
      await stub.recordStaffAccess({ actor: "admin tools", action: `${method} ${label}` });
    } catch (err) {
      console.error("staff access log write failed", familyId, err);
    }
  };
  app.use("/admin/*", async (c, next) => {
    if (await legacyRoutesOff(c.env, new URL(c.req.url).pathname)) {
      return c.json({ error: "Not found" }, 404);
    }
    await next();
    const path = new URL(c.req.url).pathname;
    const match = /^\/admin\/api\/household\/([^/]+)(.*)$/.exec(path);
    if (match && c.res.status < 400 && match[2] !== "/security/wipe-household") {
      let familyId: string | undefined;
      try {
        familyId = decodeURIComponent(match[1]!);
      } catch {
        familyId = undefined;
      }
      await logLegacyStaffCall(c.env, familyId, c.req.method, match[2] || "/");
    }
  });
  app.use("/debug/*", async (c, next) => {
    if (await legacyRoutesOff(c.env)) {
      return c.json({ error: "Not found" }, 404);
    }
    // The debug routes name the household in the query string or the JSON body.
    let familyId = c.req.query("familyId")?.trim();
    if (!familyId && c.req.method !== "GET") {
      const body = (await c.req.raw.clone().json().catch(() => ({}))) as { familyId?: unknown };
      familyId = typeof body.familyId === "string" ? body.familyId.trim() : undefined;
    }
    await next();
    if (c.res.status < 400) {
      await logLegacyStaffCall(c.env, familyId, c.req.method, new URL(c.req.url).pathname);
    }
  });

  // ---- Dev-only eval harness API (/admin/api/eval/*, active only when EVAL_MODE === "1") ----
  registerEvalRoutes(app);

  // ---- Dev/Test-only legacy household API (disabled in prod) ----

  app.get("/admin/api/household/:familyId", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const familyId = c.req.param("familyId").trim();
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(familyId));
    const snapshot = await stub.getGraphSnapshot();
    const config = await stub.getHouseholdConfig();
    return c.json({ familyId, config, ...snapshot });
  });

  app.post("/admin/api/household/:familyId/mode", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const familyId = c.req.param("familyId").trim();
    const body = (await c.req.json().catch(() => ({}))) as {
      mode?: ApprovalMode;
    };
    if (
      body.mode !== "strict" &&
      body.mode !== "smart" &&
      body.mode !== "relaxed"
    ) {
      return c.json({ error: "mode must be 'strict', 'smart', or 'relaxed'" }, 400);
    }
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(familyId));
    const config = await stub.setApprovalMode(body.mode, auth.actor);
    return c.json({ ok: true, config });
  });

  app.post("/admin/api/household/:familyId/profile", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const familyId = c.req.param("familyId").trim();
    const body = (await c.req.json().catch(() => ({}))) as {
      key?: string;
      content?: string;
    };
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(familyId));
    const res = await stub.upsertProfile(
      body.key?.trim() || "household",
      body.content ?? "",
      auth.actor
    );
    return c.json(res, res.ok ? 200 : 400);
  });

  app.post("/admin/api/household/:familyId/ai-config", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const familyId = c.req.param("familyId").trim();
    const body = (await c.req.json().catch(() => ({}))) as {
      provider?: string;
      model?: string;
      visionModel?: string | null;
      backgroundModel?: string | null;
      apiKey?: string;
      baseUrl?: string;
    };
    const validProviders: ReadonlySet<string> = new Set([
      "google",
      "anthropic",
      "openai",
      "openrouter",
      "ollama",
    ]);
    if (!body.provider || !validProviders.has(body.provider)) {
      return c.json(
        {
          error:
            "provider must be one of: google, anthropic, openai, openrouter, ollama",
        },
        400
      );
    }

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(familyId));
    const res = await stub.setAiConfig({
      provider: body.provider as AiProviderName,
      model: body.model,
      ...(body.visionModel !== undefined ? { visionModel: body.visionModel } : {}),
      ...(body.backgroundModel !== undefined ? { backgroundModel: body.backgroundModel } : {}),
      apiKey: body.apiKey,
      baseUrl: body.baseUrl,
      updatedBy: auth.actor,
    });
    return c.json(res, res.ok ? 200 : 400);
  });

  app.delete("/admin/api/household/:familyId/ai-config", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const familyId = c.req.param("familyId").trim();
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(familyId));
    const config = await stub.clearAiConfig(auth.actor);
    return c.json({ ok: true, config });
  });

  app.get("/admin/api/household/:familyId/mcp/tokens", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const familyId = c.req.param("familyId").trim();
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(familyId));
    const tokens = await stub.listMcpTokens(false);
    const origin = new URL(c.req.url).origin;
    return c.json({
      familyId,
      endpointUrl: `${origin}/mcp`,
      tokens,
    });
  });

  app.post("/admin/api/household/:familyId/mcp/tokens", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const familyId = c.req.param("familyId").trim();
    const body = (await c.req.json().catch(() => ({}))) as {
      label?: string;
      scope?: string;
    };
    const scope: McpTokenScope =
      body.scope === "read-write" ? "read-write" : "read";
    const minted = await mintMcpToken(c.env, {
      familyId,
      label: body.label?.trim() || "MCP Client",
      scope,
      createdBy: auth.actor,
    });
    const origin = new URL(c.req.url).origin;
    const endpointUrl = `${origin}/mcp`;
    return c.json({
      ok: true,
      token: minted.token,
      record: minted.record,
      endpointUrl,
      clientConfig: {
        mcpServers: {
          kinbrain: {
            url: endpointUrl,
            headers: {
              Authorization: `Bearer ${minted.token}`,
            },
          },
        },
      },
    });
  });

  app.delete("/admin/api/household/:familyId/mcp/tokens", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const familyId = c.req.param("familyId").trim();
    const body = (await c.req.json().catch(() => ({}))) as {
      tokenHash?: string;
      tokenPrefix?: string;
      revokeAll?: boolean;
    };

    if (body.revokeAll) {
      const revokedCount = await revokeAllMcpTokens(
        c.env,
        familyId,
        auth.actor
      );
      return c.json({ ok: true, revokedCount });
    }

    const target = body.tokenHash?.trim() || body.tokenPrefix?.trim() || "";
    const result = await revokeMcpTokenByHashOrPrefix(
      c.env,
      familyId,
      target,
      auth.actor
    );
    return c.json({ ok: result.revoked, ...result }, result.revoked ? 200 : 404);
  });

  app.get("/admin/api/household/:familyId/email", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const familyId = c.req.param("familyId").trim();
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(familyId));
    const [inboundRoutes, allowlist, recentEmails] = await Promise.all([
      listEmailRoutesForFamily(c.env, familyId),
      stub.listEmailAllowlist(),
      stub.listRecentIngestedEmails(20),
    ]);
    return c.json({ familyId, inboundRoutes, allowlist, recentEmails });
  });

  app.post("/admin/api/household/:familyId/email/allowlist", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const familyId = c.req.param("familyId").trim();
    const body = (await c.req.json().catch(() => ({}))) as {
      pattern?: string;
      label?: string;
    };
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(familyId));
    const result = await stub.addEmailAllowlistEntry(
      body.pattern ?? "",
      auth.actor,
      body.label
    );
    return c.json(result, result.ok ? 200 : 400);
  });

  app.delete(
    "/admin/api/household/:familyId/email/allowlist/:pattern",
    async (c) => {
      const auth = await verifyAdminRequest(c.req.raw, c.env);
      if (!auth.ok) return c.json({ error: auth.error }, auth.status);

      const familyId = c.req.param("familyId").trim();
      const pattern = decodeURIComponent(c.req.param("pattern")).trim();
      const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(familyId));
      const result = await stub.removeEmailAllowlistEntry(pattern, auth.actor);
      return c.json(result, result.removed ? 200 : 404);
    }
  );

  app.post("/admin/api/household/:familyId/email/routes", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const familyId = c.req.param("familyId").trim();
    const body = (await c.req.json().catch(() => ({}))) as {
      address?: string;
      label?: string;
    };
    const normalized = normalizeEmailAddress(body.address);
    if (!normalized) {
      return c.json({ error: "Invalid inbound email address" }, 400);
    }

    const key = emailRoutingKey(normalized);
    await putRoutingMembership(c.env, key, {
      familyId,
      role: "member",
      status: "active",
      ...(body.label?.trim() ? { label: body.label.trim().slice(0, 80) } : {}),
      pairedAt: new Date().toISOString(),
      approvedBy: auth.actor,
    });
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(familyId));
    await stub.recordAudit(auth.actor, "email_route_add", normalized);
    return c.json({ ok: true, address: normalized, familyId });
  });

  app.delete(
    "/admin/api/household/:familyId/email/routes/:address",
    async (c) => {
      const auth = await verifyAdminRequest(c.req.raw, c.env);
      if (!auth.ok) return c.json({ error: auth.error }, auth.status);

      const familyId = c.req.param("familyId").trim();
      const normalized = normalizeEmailAddress(
        decodeURIComponent(c.req.param("address"))
      );
      if (!normalized) {
        return c.json({ error: "Invalid inbound email address" }, 400);
      }
      const key = emailRoutingKey(normalized);
      const existing = parseRoutingValue(await c.env.USER_ROUTING.get(key));
      if (!existing || existing.familyId !== familyId) {
        return c.json({ error: "Inbound email route not found" }, 404);
      }

      await c.env.USER_ROUTING.delete(key);
      const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(familyId));
      await stub.recordAudit(auth.actor, "email_route_remove", normalized);
      return c.json({ ok: true, deleted: true, address: normalized });
    }
  );

  app.get("/admin/api/household/:familyId/hygiene", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const familyId = c.req.param("familyId").trim();
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(familyId));
    const [report, lastReport] = await Promise.all([
      stub.previewGraphHygiene(),
      stub.getLastHygieneReport(),
    ]);
    return c.json({ familyId, report, lastReport });
  });

  app.post("/admin/api/household/:familyId/hygiene/run", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const familyId = c.req.param("familyId").trim();
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(familyId));
    const { report, stagedActions } = await stub.runGraphHygiene({
      proposedBy: auth.actor,
    });
    return c.json({
      ok: true,
      familyId,
      report,
      stagedCount: stagedActions.length,
      stagedActions,
    });
  });

  app.post("/admin/api/household/:familyId/merge", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const familyId = c.req.param("familyId").trim();
    const body = (await c.req.json().catch(() => ({}))) as {
      duplicateId?: string;
      canonicalId?: string;
    };
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(familyId));
    const result = await stub.mergeNodes(
      body.duplicateId?.trim() ?? "",
      body.canonicalId?.trim() ?? ""
    );
    if (result.merged) {
      await stub.recordAudit(
        auth.actor,
        "merge_nodes",
        body.canonicalId ?? null,
        `merged ${body.duplicateId}`
      );
    }
    return c.json(result, result.merged ? 200 : 400);
  });

  app.delete("/admin/api/household/:familyId/node/:nodeId", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const familyId = c.req.param("familyId").trim();
    const nodeId = decodeURIComponent(c.req.param("nodeId")).trim();
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(familyId));
    const result = await stub.deleteNode(nodeId);
    let r2Deleted = false;
    if (result.deleted) {
      if (result.r2Key && assertFamilyR2Key(result.r2Key, familyId)) {
        await c.env.MEDIA_BUCKET.delete(result.r2Key).catch(() => undefined);
        r2Deleted = true;
      }
      await stub.recordAudit(
        auth.actor,
        "delete_node",
        nodeId,
        r2Deleted ? `r2_deleted=${result.r2Key}` : undefined
      );
    }
    return c.json(
      { deleted: result.deleted, ...(result.r2Key ? { r2Deleted } : {}) },
      result.deleted ? 200 : 404
    );
  });

  // ---- Per-Household R2 Encryption Vault, Key Rotation, Crypto-Shredding & Wipe ----

  app.get("/admin/api/household/:familyId/security/vault", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const familyId = c.req.param("familyId").trim();
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(familyId));
    const status = await stub.getPublicVaultStatus();
    return c.json({ familyId, ...status });
  });

  app.post("/admin/api/household/:familyId/security/rotate-key", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const familyId = c.req.param("familyId").trim();
    const body = (await c.req.json().catch(() => ({}))) as {
      reencryptExisting?: boolean;
      pruneRetired?: boolean;
    };
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(familyId));
    const rotated = await stub.rotateHouseholdDek(auth.actor);

    let reencryptedCount = 0;
    let migratedCount = 0;
    let prunedVersions: number[] = [];
    if (body.reencryptExisting) {
      const res = await reencryptHouseholdR2Objects(c.env, {
        familyId,
        actor: auth.actor,
        pruneRetired: Boolean(body.pruneRetired),
      });
      reencryptedCount = res.reencryptedCount;
      migratedCount = res.migratedCount;
      prunedVersions = res.prunedVersions;
    }

    const vault = await stub.getPublicVaultStatus();
    return c.json({
      ok: true,
      familyId,
      activeVersion: rotated.activeVersion,
      retiredVersions: rotated.retiredVersions,
      fingerprint: rotated.fingerprint,
      reencryptedCount,
      migratedCount,
      prunedVersions,
      vault,
    });
  });

  app.post("/admin/api/household/:familyId/security/migrate-r2", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const familyId = c.req.param("familyId").trim();
    const body = (await c.req.json().catch(() => ({}))) as {
      pruneRetired?: boolean;
    };
    const res = await reencryptHouseholdR2Objects(c.env, {
      familyId,
      actor: auth.actor,
      pruneRetired: Boolean(body.pruneRetired),
    });
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(familyId));
    const vault = await stub.getPublicVaultStatus();
    return c.json({ ok: true, familyId, ...res, vault });
  });

  app.post("/admin/api/household/:familyId/security/shred-files", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const familyId = c.req.param("familyId").trim();
    const body = (await c.req.json().catch(() => ({}))) as { confirm?: string };
    const expectedConfirm = `SHRED ${familyId}`;
    if (body.confirm?.trim() !== expectedConfirm) {
      return c.json(
        {
          error: `Confirmation mismatch. Pass { "confirm": "${expectedConfirm}" } to permanently destroy this household's R2 keys and files.`,
        },
        400
      );
    }

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(familyId));
    // 1. Destroy DEKs first so all encrypted R2 blobs instantly become unrecoverable garbage.
    const { destroyedVersions, shreddedAt } =
      await stub.shredHouseholdKeyring(auth.actor);
    // 2. Best-effort deletion of R2 objects under `${familyId}/`.
    const deletedR2Objects = await deleteAllFamilyR2Objects(c.env, familyId);
    // 3. Mark Document nodes as shredded & strip r2_key references.
    const affectedDocuments = await stub.markDocumentsShredded(
      auth.actor,
      shreddedAt
    );
    await stub.recordAudit(
      auth.actor,
      "shred_r2_vault",
      familyId,
      `keys=${destroyedVersions.join(",") || "none"} r2Deleted=${deletedR2Objects} docs=${affectedDocuments}`
    );

    const vault = await stub.getPublicVaultStatus();
    return c.json({
      ok: true,
      familyId,
      destroyedKeyVersions: destroyedVersions,
      deletedR2Objects,
      affectedDocuments,
      shreddedAt,
      vault,
    });
  });

  app.post("/admin/api/household/:familyId/security/wipe-household", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const familyId = c.req.param("familyId").trim();
    const body = (await c.req.json().catch(() => ({}))) as { confirm?: string };
    const expectedConfirm = `WIPE ${familyId}`;
    if (body.confirm?.trim() !== expectedConfirm) {
      return c.json(
        {
          error: `Confirmation mismatch. Pass { "confirm": "${expectedConfirm}" } to permanently wipe this entire household.`,
        },
        400
      );
    }

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(familyId));
    // 1. Destroy DEKs + wipe all DO SQLite tables, storage keys, and alarms.
    const wiped = await stub.wipeHouseholdData();
    // 2. Delete all R2 objects under `${familyId}/`.
    const deletedR2Objects = await deleteAllFamilyR2Objects(c.env, familyId);
    // 3. Purge all USER_ROUTING KV keys belonging to this family.
    const deletedKvKeys = await purgeFamilyKvEntries(c.env, familyId, wiped.kvKeys);

    return c.json({
      ok: true,
      familyId,
      destroyedKeyVersions: wiped.destroyedVersions,
      tablesCleared: wiped.tablesCleared,
      deletedR2Objects,
      deletedKvKeys,
    });
  });

  // ---- Flutter-ready Household Calendar & .ics Feed API ----

  const CalendarCreateSchema = z.object({
    id: z.string().optional(),
    kind: z.enum(CALENDAR_KINDS).default("event"),
    title: z.string().min(1),
    start_at: z.string().min(4),
    end_at: z.string().nullable().optional(),
    all_day: z.boolean().optional(),
    timezone: z.string().optional(),
    rrule: z.string().nullable().optional(),
    exdates: z.array(z.string()).optional(),
    status: z.enum(CALENDAR_STATUSES).optional(),
    location: z.string().nullable().optional(),
    notes: z.string().nullable().optional(),
    reminder_minutes: z.number().int().min(0).nullable().optional(),
    supersedes_id: z.string().nullable().optional(),
    links: z.array(CalendarLinkInputSchema).optional(),
    replaceLinks: z.boolean().optional(),
  });

  const CalendarPatchSchema = z.object({
    kind: z.enum(CALENDAR_KINDS).optional(),
    title: z.string().min(1).optional(),
    start_at: z.string().min(4).optional(),
    end_at: z.string().nullable().optional(),
    all_day: z.boolean().optional(),
    timezone: z.string().optional(),
    rrule: z.string().nullable().optional(),
    exdates: z.array(z.string()).optional(),
    addExdate: z.string().optional(),
    recurrenceInstanceDate: z.string().optional(),
    status: z.enum(CALENDAR_STATUSES).optional(),
    location: z.string().nullable().optional(),
    notes: z.string().nullable().optional(),
    reminder_minutes: z.number().int().min(0).nullable().optional(),
    links: z.array(CalendarLinkInputSchema).optional(),
    replaceLinks: z.boolean().optional(),
  });

  const CalendarFeedMintSchema = z.object({
    label: z.string().min(1).max(80).optional(),
    personId: z.string().min(1).optional(),
    kinds: z.array(z.enum(CALENDAR_KINDS)).min(1).optional(),
  });

  app.get("/admin/api/household/:familyId/calendar", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const familyId = c.req.param("familyId").trim();
    const now = new Date();
    const from =
      c.req.query("from")?.trim() || now.toISOString().slice(0, 10);
    const to =
      c.req.query("to")?.trim() ||
      new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 10);
    const kinds = parseKindsQueryParam(c.req.query("kind"));
    const personId = c.req.query("personId")?.trim() || undefined;
    const includeCancelled = c.req.query("includeCancelled") === "true";

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(familyId));
    const [config, occurrences, items] = await Promise.all([
      stub.getHouseholdConfig(),
      stub.listCalendarOccurrences({
        from,
        to,
        kinds,
        personId,
        includeCancelled,
      }),
      stub.listCalendarEvents({ kinds, personId, includeCancelled }),
    ]);

    return c.json({
      familyId,
      timezone: config.timezone || c.env.DEFAULT_TIMEZONE || "Europe/London",
      from,
      to,
      occurrences,
      items,
    });
  });

  app.post("/admin/api/household/:familyId/calendar", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const familyId = c.req.param("familyId").trim();
    const rawBody = await c.req.json().catch(() => null);
    const parsed = CalendarCreateSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid calendar event payload", details: parsed.error.flatten() },
        400
      );
    }

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(familyId));
    const eventInput = parsed.data.id
      ? parsed.data
      : {
          ...parsed.data,
          id: `${normalizeCanonicalCalendarId(parsed.data.title)}-${parsed.data.start_at.slice(0, 10)}-${crypto.randomUUID().slice(0, 6)}`,
        };
    const saved = await stub.upsertCalendarEvent(eventInput, auth.actor);
    const hydrated = await stub.getCalendarEventById(saved.id);
    return c.json({ ok: true, event: hydrated ?? saved }, 201);
  });

  app.get("/admin/api/household/:familyId/calendar/feeds", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const familyId = c.req.param("familyId").trim();
    const origin = new URL(c.req.url).origin;
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(familyId));
    const feeds = await stub.listCalendarFeedTokens(false);
    return c.json({
      familyId,
      feeds: feeds.map((f) => ({
        ...f,
        subscribeUrl: `${origin}/calendar/${f.token}.ics`,
      })),
    });
  });

  app.post("/admin/api/household/:familyId/calendar/feeds", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const familyId = c.req.param("familyId").trim();
    const rawBody = await c.req.json().catch(() => ({}));
    const parsed = CalendarFeedMintSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid feed token payload", details: parsed.error.flatten() },
        400
      );
    }

    const feed = await mintCalendarFeedToken(c.env, {
      familyId,
      label: parsed.data.label ?? `${familyId} Family`,
      personId: parsed.data.personId,
      kinds: parsed.data.kinds,
      createdBy: auth.actor,
    });
    const origin = new URL(c.req.url).origin;
    return c.json(
      {
        ok: true,
        feed,
        subscribeUrl: `${origin}/calendar/${feed.token}.ics`,
      },
      201
    );
  });

  app.delete("/admin/api/household/:familyId/calendar/feeds", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const familyId = c.req.param("familyId").trim();
    const body = (await c.req.json().catch(() => ({}))) as { token?: string };
    const token = body.token?.trim() || c.req.query("token")?.trim() || "";
    if (!token) {
      return c.json({ error: "Missing required field: token" }, 400);
    }

    const revoked = await revokeCalendarFeedToken(
      c.env,
      token,
      familyId,
      auth.actor
    );
    return c.json({ ok: true, revoked }, revoked ? 200 : 404);
  });

  app.patch("/admin/api/household/:familyId/calendar/:eventId", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const familyId = c.req.param("familyId").trim();
    const eventId = decodeURIComponent(c.req.param("eventId")).trim();
    const rawBody = await c.req.json().catch(() => null);
    const parsed = CalendarPatchSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid calendar patch payload", details: parsed.error.flatten() },
        400
      );
    }

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(familyId));
    const existing = await stub.getCalendarEventById(eventId);
    if (!existing) {
      return c.json({ error: `Calendar event "${eventId}" not found` }, 404);
    }

    const data = parsed.data;
    if (data.recurrenceInstanceDate) {
      if (!data.start_at) {
        return c.json(
          { error: "start_at is required when rescheduling a recurrenceInstanceDate" },
          400
        );
      }
      const op: CalendarProposalOp = {
        op: "reschedule",
        id: existing.id,
        recurrenceInstanceDate: data.recurrenceInstanceDate,
        start_at: data.start_at,
        end_at: data.end_at,
        all_day: data.all_day,
        timezone: data.timezone,
        title: data.title,
        location: data.location,
        notes: data.notes,
        links: data.links,
      };
      const applied = await stub.applyCalendarProposalOps([op], {
        actor: auth.actor,
      });
      const targetId = applied.createdOrUpdated[0]?.id ?? existing.id;
      const hydrated = await stub.getCalendarEventById(targetId);
      return c.json({ ok: true, event: hydrated });
    }

    if (data.addExdate) {
      await stub.applyCalendarProposalOps(
        [
          {
            op: "skip_instance",
            id: existing.id,
            instanceDate: data.addExdate,
          },
        ],
        { actor: auth.actor }
      );
      const hydrated = await stub.getCalendarEventById(existing.id);
      return c.json({ ok: true, event: hydrated });
    }

    const nextStartAt = data.start_at ?? existing.start_at;
    const nextAllDay =
      data.all_day !== undefined
        ? data.all_day
        : data.start_at
          ? /^\d{4}-\d{2}-\d{2}$/.test(data.start_at.trim())
          : existing.all_day;
    const nextEndAt =
      data.end_at !== undefined
        ? data.end_at
        : data.start_at !== undefined
          ? shiftEndAtPreservingDuration(
              existing.start_at,
              existing.end_at,
              nextStartAt,
              nextAllDay
            )
          : existing.end_at;

    const saved = await stub.upsertCalendarEvent(
      {
        id: existing.id,
        kind: data.kind ?? existing.kind,
        title: data.title ?? existing.title,
        start_at: nextStartAt,
        end_at: nextEndAt,
        all_day: nextAllDay,
        timezone: data.timezone ?? existing.timezone,
        rrule: data.rrule !== undefined ? data.rrule : existing.rrule,
        exdates: data.exdates !== undefined ? data.exdates : existing.exdates,
        status: data.status ?? existing.status,
        location:
          data.location !== undefined ? data.location : existing.location,
        notes: data.notes !== undefined ? data.notes : existing.notes,
        reminder_minutes:
          data.reminder_minutes !== undefined
            ? data.reminder_minutes
            : existing.reminder_minutes,
        links: data.links,
        replaceLinks: data.replaceLinks,
      },
      auth.actor
    );
    const hydrated = await stub.getCalendarEventById(saved.id);
    return c.json({ ok: true, event: hydrated ?? saved });
  });

  app.delete("/admin/api/household/:familyId/calendar/:eventId", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const familyId = c.req.param("familyId").trim();
    const eventId = decodeURIComponent(c.req.param("eventId")).trim();
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(familyId));
    const deleted = await stub.deleteCalendarEvent(eventId, auth.actor);
    return c.json({ ok: true, deleted }, deleted ? 200 : 404);
  });

  // ---- Flutter-ready Household TODOs JSON API & Telegram Menu Sync ----

  const TodoCreateSchema = z.object({
    id: z.string().optional(),
    title: z.string().min(1),
    notes: z.string().nullable().optional(),
    status: z.enum(TODO_STATUSES).optional(),
    assignee_person_id: z.string().nullable().optional(),
    priority: z.enum(TODO_PRIORITIES).optional(),
    due_date: z.string().nullable().optional(),
    rrule: z.string().nullable().optional(),
    timezone: z.string().optional(),
    calendar_event_id: z.string().nullable().optional(),
    links: z.array(TodoLinkInputSchema).optional(),
    replaceLinks: z.boolean().optional(),
    notifyAssignee: z.boolean().optional(),
  });

  const TodoPatchSchema = z.object({
    title: z.string().min(1).optional(),
    notes: z.string().nullable().optional(),
    status: z.enum(TODO_STATUSES).optional(),
    assignee_person_id: z.string().nullable().optional(),
    priority: z.enum(TODO_PRIORITIES).optional(),
    due_date: z.string().nullable().optional(),
    rrule: z.string().nullable().optional(),
    timezone: z.string().optional(),
    calendar_event_id: z.string().nullable().optional(),
    links: z.array(TodoLinkInputSchema).optional(),
    replaceLinks: z.boolean().optional(),
    notifyAssignee: z.boolean().optional(),
  });

  const TodoActionReasonSchema = z.object({
    reason: z.string().optional(),
  });

  const TodoReopenSchema = z.object({
    due_date: z.string().nullable().optional(),
    reason: z.string().optional(),
  });

  const VALID_TODO_STATUS_FILTERS: ReadonlySet<string> = new Set([
    ...TODO_STATUSES,
    "all",
  ]);

  const localYmdForTimezone = (iso: string, timezone: string): string => {
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return iso.slice(0, 10);
    try {
      const parts = new Intl.DateTimeFormat("en-US", {
        timeZone: timezone || "Europe/London",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).formatToParts(new Date(ms));
      const map: Record<string, string> = {};
      for (const p of parts) {
        if (p.type !== "literal") map[p.type] = p.value;
      }
      if (map.year && map.month && map.day) {
        return `${map.year}-${map.month}-${map.day}`;
      }
    } catch {
      // Fallback to UTC prefix
    }
    return new Date(ms).toISOString().slice(0, 10);
  };

  const daysBetweenYmd = (a: string, b: string): number => {
    const msA = Date.parse(`${a.slice(0, 10)}T00:00:00Z`);
    const msB = Date.parse(`${b.slice(0, 10)}T00:00:00Z`);
    if (Number.isNaN(msA) || Number.isNaN(msB)) return 0;
    return Math.round((msB - msA) / 86_400_000);
  };

  const decodePathParam = (raw: string): string | null => {
    try {
      const decoded = decodeURIComponent(raw).trim();
      return decoded.length > 0 ? decoded : null;
    } catch {
      return null;
    }
  };

  app.get("/admin/api/household/:familyId/todos", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const familyId = c.req.param("familyId").trim();
    const rawStatus = c.req.query("status")?.trim();
    if (rawStatus && !VALID_TODO_STATUS_FILTERS.has(rawStatus)) {
      return c.json(
        { error: "status must be one of: open, done, cancelled, all" },
        400
      );
    }
    const status = (rawStatus || "open") as TodoStatus | "all";
    const assigneeParam =
      c.req.query("assignee")?.trim() || c.req.query("personId")?.trim() || "";
    const dueBefore = c.req.query("dueBefore")?.trim() || undefined;
    const overdueOnly = c.req.query("overdueOnly") === "true";
    const rawLimit = c.req.query("limit");
    const parsedLimit = rawLimit ? Number.parseInt(rawLimit, 10) : undefined;
    const limit =
      parsedLimit !== undefined && Number.isFinite(parsedLimit) && parsedLimit > 0
        ? Math.min(parsedLimit, 500)
        : undefined;

    let scope: "all" | "shared" | "person" = "all";
    let assigneePersonId: string | undefined;
    if (assigneeParam === "shared") {
      scope = "shared";
    } else if (assigneeParam && assigneeParam !== "all") {
      scope = "person";
      assigneePersonId = assigneeParam;
    }

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(familyId));
    const config = await stub.getHouseholdConfig();
    const timezone =
      config.timezone || c.env.DEFAULT_TIMEZONE || "Europe/London";
    const todayLocal = localYmdForTimezone(new Date().toISOString(), timezone);

    const todos = await stub.listTodos({
      scope,
      assigneePersonId,
      status,
      dueBefore,
      overdueOnly,
      todayLocal,
      limit,
    });

    const hydrated = todos.map((t) => {
      const overdue =
        t.status === "open" && Boolean(t.due_date && t.due_date < todayLocal);
      const days_overdue =
        overdue && t.due_date
          ? Math.max(1, daysBetweenYmd(t.due_date, todayLocal))
          : 0;
      return { ...t, overdue, days_overdue };
    });

    return c.json({
      familyId,
      timezone,
      todayLocal,
      count: hydrated.length,
      todos: hydrated,
    });
  });

  app.post("/admin/api/household/:familyId/todos", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const familyId = c.req.param("familyId").trim();
    const rawBody = await c.req.json().catch(() => null);
    const parsed = TodoCreateSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid TODO payload", details: parsed.error.flatten() },
        400
      );
    }

    const { notifyAssignee, ...fields } = parsed.data;
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(familyId));
    const res = await stub.applyTodoOps(
      [
        {
          op: "upsert",
          ...fields,
        },
      ],
      {
        actorName: auth.actor,
        deduplicate: false,
      }
    );

    if (!res.ok) {
      return c.json({ ok: false, error: res.error ?? "Failed to create TODO" }, 400);
    }

    if (res.headsUps.length > 0 && notifyAssignee !== false) {
      await deliverTodoHeadsUps(stub, res.headsUps, undefined, c.env, {
        telegram: tgAdapter,
      });
    }

    return c.json(
      { ok: true, todo: res.todos[0] ?? null, headsUps: res.headsUps },
      201
    );
  });

  app.patch("/admin/api/household/:familyId/todos/:todoId", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const familyId = c.req.param("familyId").trim();
    const todoId = decodePathParam(c.req.param("todoId"));
    if (!todoId) {
      return c.json({ error: "Invalid todoId encoding" }, 400);
    }
    const rawBody = await c.req.json().catch(() => null);
    const parsed = TodoPatchSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid TODO patch payload", details: parsed.error.flatten() },
        400
      );
    }

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(familyId));
    const existing = await stub.getTodoById(todoId);
    if (!existing) {
      return c.json({ error: `TODO "${todoId}" not found` }, 404);
    }

    const { notifyAssignee, ...data } = parsed.data;
    const res = await stub.applyTodoOps(
      [
        {
          op: "upsert",
          id: existing.id,
          title: data.title ?? existing.title,
          ...(data.notes !== undefined ? { notes: data.notes } : {}),
          ...(data.status !== undefined ? { status: data.status } : {}),
          ...(data.assignee_person_id !== undefined
            ? { assignee_person_id: data.assignee_person_id }
            : {}),
          ...(data.priority !== undefined ? { priority: data.priority } : {}),
          ...(data.due_date !== undefined ? { due_date: data.due_date } : {}),
          ...(data.rrule !== undefined ? { rrule: data.rrule } : {}),
          ...(data.timezone !== undefined ? { timezone: data.timezone } : {}),
          ...(data.calendar_event_id !== undefined
            ? { calendar_event_id: data.calendar_event_id }
            : {}),
          ...(data.links !== undefined ? { links: data.links } : {}),
          ...(data.replaceLinks !== undefined
            ? { replaceLinks: data.replaceLinks }
            : {}),
        },
      ],
      {
        actorName: auth.actor,
        deduplicate: false,
      }
    );

    if (!res.ok) {
      return c.json({ ok: false, error: res.error ?? "Failed to update TODO" }, 400);
    }

    if (res.headsUps.length > 0 && notifyAssignee !== false) {
      await deliverTodoHeadsUps(stub, res.headsUps, undefined, c.env, {
        telegram: tgAdapter,
      });
    }

    const hydrated = res.todos[0] ?? (await stub.getTodoById(existing.id));
    return c.json({ ok: true, todo: hydrated, headsUps: res.headsUps });
  });

  app.post("/admin/api/household/:familyId/todos/:todoId/complete", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const familyId = c.req.param("familyId").trim();
    const todoId = decodePathParam(c.req.param("todoId"));
    if (!todoId) {
      return c.json({ error: "Invalid todoId encoding" }, 400);
    }
    const rawBody = await c.req.json().catch(() => ({}));
    const parsed = TodoActionReasonSchema.safeParse(rawBody ?? {});
    if (!parsed.success) {
      return c.json(
        { error: "Invalid complete payload", details: parsed.error.flatten() },
        400
      );
    }

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(familyId));
    const existing = await stub.getTodoById(todoId);
    if (!existing) {
      return c.json({ error: `TODO "${todoId}" not found` }, 404);
    }

    const res = await stub.applyTodoOps(
      [
        {
          op: "complete",
          id: existing.id,
          ...(parsed.data.reason ? { reason: parsed.data.reason } : {}),
        },
      ],
      { actorName: auth.actor }
    );
    if (!res.ok) {
      return c.json({ ok: false, error: res.error ?? "Failed to complete TODO" }, 400);
    }

    const hydrated = res.todos[0] ?? (await stub.getTodoById(existing.id));
    return c.json({
      ok: true,
      todo: hydrated,
      completedSummaries: res.completedSummaries,
    });
  });

  app.post("/admin/api/household/:familyId/todos/:todoId/reopen", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const familyId = c.req.param("familyId").trim();
    const todoId = decodePathParam(c.req.param("todoId"));
    if (!todoId) {
      return c.json({ error: "Invalid todoId encoding" }, 400);
    }
    const rawBody = await c.req.json().catch(() => ({}));
    const parsed = TodoReopenSchema.safeParse(rawBody ?? {});
    if (!parsed.success) {
      return c.json(
        { error: "Invalid reopen payload", details: parsed.error.flatten() },
        400
      );
    }

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(familyId));
    const existing = await stub.getTodoById(todoId);
    if (!existing) {
      return c.json({ error: `TODO "${todoId}" not found` }, 404);
    }

    const res = await stub.applyTodoOps(
      [
        {
          op: "reopen",
          id: existing.id,
          ...(parsed.data.due_date !== undefined
            ? { due_date: parsed.data.due_date }
            : {}),
          ...(parsed.data.reason ? { reason: parsed.data.reason } : {}),
        },
      ],
      { actorName: auth.actor }
    );
    if (!res.ok) {
      return c.json({ ok: false, error: res.error ?? "Failed to reopen TODO" }, 400);
    }

    const hydrated = res.todos[0] ?? (await stub.getTodoById(existing.id));
    return c.json({ ok: true, todo: hydrated });
  });

  app.post("/admin/api/household/:familyId/todos/:todoId/skip", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const familyId = c.req.param("familyId").trim();
    const todoId = decodePathParam(c.req.param("todoId"));
    if (!todoId) {
      return c.json({ error: "Invalid todoId encoding" }, 400);
    }
    const rawBody = await c.req.json().catch(() => ({}));
    const parsed = TodoActionReasonSchema.safeParse(rawBody ?? {});
    if (!parsed.success) {
      return c.json(
        { error: "Invalid skip payload", details: parsed.error.flatten() },
        400
      );
    }

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(familyId));
    const existing = await stub.getTodoById(todoId);
    if (!existing) {
      return c.json({ error: `TODO "${todoId}" not found` }, 404);
    }

    const res = await stub.applyTodoOps(
      [
        {
          op: "skip",
          id: existing.id,
          ...(parsed.data.reason ? { reason: parsed.data.reason } : {}),
        },
      ],
      { actorName: auth.actor }
    );
    if (!res.ok) {
      return c.json({ ok: false, error: res.error ?? "Failed to skip TODO" }, 400);
    }

    const hydrated = res.todos[0] ?? (await stub.getTodoById(existing.id));
    return c.json({
      ok: true,
      todo: hydrated,
      completedSummaries: res.completedSummaries,
    });
  });

  app.delete("/admin/api/household/:familyId/todos/:todoId", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const familyId = c.req.param("familyId").trim();
    const todoId = decodePathParam(c.req.param("todoId"));
    if (!todoId) {
      return c.json({ error: "Invalid todoId encoding" }, 400);
    }
    const hard = c.req.query("hard") === "true";

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(familyId));
    const result = await stub.deleteTodo(todoId, {
      hard,
      actorName: auth.actor,
    });
    if (!result.deleted) {
      return c.json(
        { ok: false, deleted: false, hard: result.hard, error: `TODO "${todoId}" not found` },
        404
      );
    }
    return c.json({ ok: true, deleted: true, hard: result.hard });
  });

  app.post("/admin/api/telegram/sync-commands", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    try {
      const syncFn = tgAdapter.syncBotCommands
        ? (env: KinbrainEnv) => tgAdapter.syncBotCommands!(env)
        : (env: KinbrainEnv) => telegramAdapter.syncBotCommands(env);
      const res = await syncFn(c.env);
      if (!res.ok) {
        return c.json(
          {
            ok: false,
            count: 0,
            error: "TELEGRAM_BOT_TOKEN is not configured",
          },
          503
        );
      }
      return c.json({ ok: true, count: res.count });
    } catch (error) {
      return c.json(
        {
          ok: false,
          count: 0,
          error: error instanceof Error ? error.message : String(error),
        },
        502
      );
    }
  });

  // Authenticated debug endpoint to inspect a household's SQLite graph as JSON.
  // Supports Cloudflare Access JWT or ADMIN_API_TOKEN.
  app.get("/debug/graph", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) {
      return c.json({ error: auth.error }, auth.status);
    }

    const familyId = c.req.query("familyId")?.trim();
    if (!familyId) {
      return c.json({ error: "Missing required query parameter: familyId" }, 400);
    }

    const doId = c.env.KINBRAIN_DO.idFromName(familyId);
    const stub = c.env.KINBRAIN_DO.get(doId);
    const snapshot = await stub.getGraphSnapshot();

    return c.json({
      familyId,
      ...snapshot,
    });
  });

  // Authenticated graph-hygiene endpoint: merges a duplicate node into a canonical node.
  app.post("/debug/graph/merge", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) {
      return c.json({ error: auth.error }, auth.status);
    }

    const body = (await c.req.json().catch(() => ({}))) as {
      familyId?: string;
      duplicateId?: string;
      canonicalId?: string;
    };
    const familyId = body.familyId?.trim();
    const duplicateId = body.duplicateId?.trim();
    const canonicalId = body.canonicalId?.trim();
    if (!familyId || !duplicateId || !canonicalId) {
      return c.json(
        { error: "Missing required fields: familyId, duplicateId, canonicalId" },
        400
      );
    }

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(familyId));
    const result = await stub.mergeNodes(duplicateId, canonicalId);
    return c.json(result, result.merged ? 200 : 400);
  });

  // Authenticated graph-hygiene endpoint: deletes a stray node and its edges.
  app.delete("/debug/graph/node", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) {
      return c.json({ error: auth.error }, auth.status);
    }

    const familyId = c.req.query("familyId")?.trim();
    const nodeId = c.req.query("nodeId")?.trim();
    if (!familyId || !nodeId) {
      return c.json(
        { error: "Missing required query parameters: familyId, nodeId" },
        400
      );
    }

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(familyId));
    const result = await stub.deleteNode(nodeId);
    return c.json(result, result.deleted ? 200 : 404);
  });

  return app;
}

const app = createApp();

export default {
  fetch: app.fetch,
  queue: (batch, env) => {
    const kind = queueKind(batch.queue);
    if (kind === "jobs") return handleJobsBatch(batch as MessageBatch<JobMessage>, env);
    if (kind === "jobs-dlq") return handleJobsDeadLetter(batch as MessageBatch<JobMessage>, env);
    return handleIncomingQueueBatch(batch as MessageBatch<QueuedIncomingPayload>, env);
  },
  email: (message, env) => handleInboundEmail(message, env),
} satisfies ExportedHandler<KinbrainEnv, QueuedIncomingPayload | JobMessage>;
