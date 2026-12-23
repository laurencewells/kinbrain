import {
  APP_HOURLY_LIMIT_ERROR,
  APP_TEXT_MAX_CHARS,
  DAILY_LIMIT_REPLY_APP,
  PAUSED_REPLY,
  parseAllowance,
  withAllowanceWarning,
} from "../guard/allowance";
import { resolveAppName } from "../brand";
import type { Hono } from "hono";
import { defaultKinbrainAgent, type KinbrainAgent, type KinbrainAgentResult } from "../ai/agent";
import type { MediaReference } from "../ai/extractor";
import type { KinbrainEnv } from "../env";
import { consolidateAndCloseEpisode, deliverTodoHeadsUps } from "../interceptor";
import { defaultConversationSummarizer } from "../ai/memory";
import { resolveFamilySession } from "../security/familySession";
import { putEncryptedHouseholdObject } from "../security/r2Vault";
import {
  DEFAULT_FILE_SKILLS,
  normalizeMimeType,
  parseFileWithSkills,
  type FileParserSkill,
  type ParsedFileResult,
} from "../skills";
import {
  maybeExtractPdfTextOnEdge,
  maybeTranscribeAudioOnEdge,
} from "../skills/multimodalMedia";

/** Agent budget for app chat; the mobile client waits 70s (api_client.dart chatTimeout). */
export const MOBILE_CHAT_AGENT_TIMEOUT_MS = 60_000;

const MAX_MOBILE_UPLOAD_BYTES = 8 * 1024 * 1024;

export interface FamilyChatOptions {
  agent?: KinbrainAgent;
  fileSkills?: readonly FileParserSkill[];
}

function sanitizeFilename(name: string): string {
  const cleaned = name
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 80);
  return cleaned || "attachment";
}

function displayNameFromEmail(email: string): string {
  const local = email.split("@")[0] ?? "Family";
  const cleaned = local.replace(/[._-]+/g, " ").trim();
  if (!cleaned) return "Family";
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

/**
 * Registers single-tenant Family Chat routes on the shared family API sub-router
 * (accessible at `/api/mobile/chat/*`).
 */
export function registerFamilyChatRoutes(
  api: Hono<{ Bindings: KinbrainEnv }>,
  options?: FamilyChatOptions
): void {
  const agent = options?.agent ?? defaultKinbrainAgent;
  const fileSkills = options?.fileSkills ?? DEFAULT_FILE_SKILLS;

  api.get("/chat/history", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const limitParam = Number(c.req.query("limit") ?? "50");
    const limit = Number.isFinite(limitParam)
      ? Math.max(1, Math.min(200, Math.floor(limitParam)))
      : 50;

    const before = c.req.query("before")?.trim() || undefined;

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const [page, stagedActions] = await Promise.all([
      stub.listThreadMessages("app", `mobile:${session.email}`, limit, before),
      before ? Promise.resolve([]) : stub.listPendingStagedActions(20),
    ]);

    return c.json({
      familyId: session.familyId,
      messages: page.messages,
      hasMore: page.hasMore,
      stagedActions,
    });
  });

  // Clear chat: start a fresh conversation and hide earlier messages from this
  // person's chat view. Nothing is deleted; what Kinbrain saved stays saved.
  api.post("/chat/clear", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const senderId = `mobile:${session.email}`;
    const nowIso = new Date().toISOString();
    const resolved = await stub.resolveEpisode({
      channel: "app",
      senderId,
      timestampIso: nowIso,
      forceNew: true,
    });
    await stub.clearChatView("app", senderId, nowIso);
    if (resolved.staleEpisodeId) {
      const wrapUp = consolidateAndCloseEpisode(
        stub,
        resolved.staleEpisodeId,
        defaultConversationSummarizer,
        c.env,
        nowIso,
        displayNameFromEmail(session.email),
        senderId
      ).catch(() => undefined);
      try {
        c.executionCtx.waitUntil(wrapUp);
      } catch {
        await wrapUp;
      }
    }
    return c.json({ ok: true, clearedAt: nowIso });
  });

  api.post("/chat/message", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const contentType = c.req.header("content-type") ?? "";
    let text = "";
    let uploadedFile: {
      bytes: ArrayBuffer;
      filename: string;
      mimeType: string;
    } | null = null;

    if (contentType.includes("multipart/form-data")) {
      const form = await c.req.formData().catch(() => null);
      if (!form) {
        return c.json({ error: "Invalid multipart form data." }, 400);
      }
      const rawText = form.get("text");
      text = typeof rawText === "string" ? rawText.trim() : "";
      const filePart = form.get("file");
      if (filePart && typeof filePart !== "string") {
        if (filePart.size > MAX_MOBILE_UPLOAD_BYTES) {
          return c.json({ error: "Attachment exceeds 8 MB limit." }, 413);
        }
        if (filePart.size > 0) {
          uploadedFile = {
            bytes: await filePart.arrayBuffer(),
            filename: sanitizeFilename(filePart.name || "attachment"),
            mimeType: normalizeMimeType(filePart.type || "application/octet-stream"),
          };
        }
      }
    } else {
      const body = (await c.req.json().catch(() => ({}))) as { text?: unknown };
      text = typeof body.text === "string" ? body.text.trim() : "";
    }

    if (!text && !uploadedFile) {
      return c.json({ error: "Message text or file attachment is required." }, 400);
    }
    if (text.length > APP_TEXT_MAX_CHARS) {
      return c.json(
        { error: `Messages can be up to ${APP_TEXT_MAX_CHARS.toLocaleString("en-GB")} characters.` },
        400
      );
    }

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));

    // Guardrails: hourly cap, then daily AI allowance / ops pause. A blocked message is still
    // recorded (and any attachment archived) but never reaches the AI.
    const rl = await stub.checkRateLimit(Date.now());
    if (!rl.allowed) {
      return c.json({ error: APP_HOURLY_LIMIT_ERROR }, 429);
    }
    const guard = await stub.guardCheck({
      nowMs: Date.now(),
      defaultDailyAllowance: parseAllowance(c.env.AI_DAILY_TOKEN_ALLOWANCE),
    });
    const blockedReply =
      guard.decision === "paused"
        ? PAUSED_REPLY
        : guard.decision === "daily_limit"
          ? DAILY_LIMIT_REPLY_APP
          : null;
    const nowIso = new Date().toISOString();
    const messageId = `mob:${crypto.randomUUID()}`;
    const senderId = `mobile:${session.email}`;
    const senderName = displayNameFromEmail(session.email);

    const episodeRes = await stub.resolveEpisode({
      channel: "app",
      senderId,
      timestampIso: nowIso,
    });
    const episodeId = episodeRes.episode.id;

    let mediaRef: MediaReference | undefined;
    let parsedFile: ParsedFileResult | undefined;

    if (uploadedFile) {
      const r2Key = `${session.familyId}/mobile/${messageId}/${uploadedFile.filename}`;
      await putEncryptedHouseholdObject(c.env, {
        familyId: session.familyId,
        r2Key,
        data: uploadedFile.bytes,
      });
      const fileKind = uploadedFile.mimeType.startsWith("image/")
        ? "image"
        : uploadedFile.mimeType.startsWith("audio/")
          ? "audio"
          : uploadedFile.mimeType.startsWith("video/")
            ? "video"
            : "document";

      mediaRef = {
        r2Key,
        mimeType: uploadedFile.mimeType,
        filename: uploadedFile.filename,
        kind: fileKind,
      };

      parsedFile = await parseFileWithSkills(
        {
          r2Key,
          data: uploadedFile.bytes,
          mimeType: uploadedFile.mimeType,
          filename: uploadedFile.filename,
          kind: fileKind,
          messageId,
          caption: text || undefined,
          senderName,
          timestamp: nowIso,
        },
        fileSkills
      );

      // On-edge Whisper transcription for audio & unpdf text extraction for PDFs on custom BYOK
      // providers. Skipped when the guard has blocked the message: the file is still archived.
      if (!blockedReply) {
        const aiConfig = await stub.getPublicAiConfig();
        const provider = aiConfig?.provider ?? "google";
        parsedFile = await maybeTranscribeAudioOnEdge(
          parsedFile,
          uploadedFile.bytes,
          provider,
          c.env
        );
        parsedFile = await maybeExtractPdfTextOnEdge(
          parsedFile,
          uploadedFile.bytes,
          provider,
          aiConfig?.baseUrl
        );
      }

      await stub.commitMutation({
        nodes: [
          {
            id: parsedFile.documentNodeId,
            type: "Document",
            label: parsedFile.documentLabel,
            props: {
              ...parsedFile.documentProps,
              source: "mobile_app",
              uploadedBy: session.email,
            },
          },
        ],
        edges: [],
        sourceMsgId: messageId,
      });
    }

    const userDisplayText = uploadedFile
      ? text
        ? `${text} [Attached: ${uploadedFile.filename}]`
        : `[Attached: ${uploadedFile.filename}]`
      : text;

    await stub.recordMessage({
      id: messageId,
      channel: "app",
      senderId,
      senderName,
      role: "user",
      text: userDisplayText,
      createdAt: nowIso,
      episodeId,
    });

    const workingMemory = await stub.getWorkingMemoryContext(
      episodeId,
      undefined,
      senderId
    );

    const agentResult: KinbrainAgentResult = blockedReply
      ? { replyText: blockedReply, stagedProposals: [], committedLowStakes: [], toolCallsUsed: [] }
      : await agent.run(
      {
        familyId: session.familyId,
        stub,
        messageId,
        senderId,
        actorId: senderId,
        viewerPersonId: session.personId,
        senderName,
        timestamp: nowIso,
        text: text || undefined,
        mediaRef,
        parsedFile,
        workingMemory,
        fileSkills,
        // A synchronous request (no waitUntil cap). The app waits 70s, which
        // covers this budget plus the agent's short summing-up pass.
        agentTimeoutMs: MOBILE_CHAT_AGENT_TIMEOUT_MS,
      },
      c.env
    );

    if (agentResult.trace?.usage) {
      await stub
        .recordAiUsage({ source: "app", usage: agentResult.trace.usage, nowMs: Date.now() })
        .catch(() => undefined);
    }

    const assistantMsgId = `mob_reply:${crypto.randomUUID()}`;
    const replyTimestamp = new Date().toISOString();
    const replyText = withAllowanceWarning(
      agentResult.replyText.trim() || "Got it, that's updated.",
      guard
    );

    await stub.recordMessage({
      id: assistantMsgId,
      channel: "app",
      senderId: "kinbrain",
      senderName: resolveAppName(c.env),
      role: "assistant",
      text: replyText,
      createdAt: replyTimestamp,
      episodeId,
    });
    if (guard.warn) {
      await stub.markAllowanceWarned(guard.day).catch(() => undefined);
    }

    if (agentResult.todoHeadsUps?.length) {
      await deliverTodoHeadsUps(
        stub,
        agentResult.todoHeadsUps,
        undefined,
        c.env
      ).catch(() => {});
    }

    const undoable = [...agentResult.committedLowStakes]
      .reverse()
      .find((entry) => Boolean(entry.mutationId));

    return c.json({
      reply: replyText,
      userMessage: {
        id: messageId,
        channel: "app",
        sender_id: senderId,
        sender_name: senderName,
        role: "user",
        text: userDisplayText,
        created_at: nowIso,
        episode_id: episodeId,
      },
      assistantMessage: {
        id: assistantMsgId,
        channel: "app",
        sender_id: "kinbrain",
        sender_name: resolveAppName(c.env),
        role: "assistant",
        text: replyText,
        created_at: replyTimestamp,
        episode_id: episodeId,
      },
      stagedActions: agentResult.stagedProposals.map((p) => p.staged),
      undoMutationId: undoable?.mutationId ?? null,
      committedSummary: undoable?.summary ?? null,
    });
  });

  api.post("/chat/actions/:actionId/confirm", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const actionId = c.req.param("actionId")?.trim();
    if (!actionId) return c.json({ error: "Missing actionId" }, 400);

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const res = await stub.confirmStagedAction(actionId);
    if (res.status === "not_found") {
      return c.json({ error: "Pending action not found." }, 404);
    }
    if (res.status === "already_resolved") {
      return c.json({
        ok: true,
        status: res.action?.status ?? "already_resolved",
        summary: res.action?.payload.summary ?? "",
      });
    }
    if (res.todoHeadsUps?.length) {
      await deliverTodoHeadsUps(stub, res.todoHeadsUps, undefined, c.env).catch(
        () => {}
      );
    }
    return c.json({
      ok: true,
      status: res.status,
      summary: res.action?.payload.summary ?? "",
    });
  });

  api.post("/chat/actions/:actionId/ignore", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const actionId = c.req.param("actionId")?.trim();
    if (!actionId) return c.json({ error: "Missing actionId" }, 400);

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const res = await stub.ignoreStagedAction(actionId);
    if (res.status === "not_found") {
      return c.json({ error: "Pending action not found." }, 404);
    }
    return c.json({
      ok: true,
      status:
        res.status === "already_resolved"
          ? (res.action?.status ?? "already_resolved")
          : res.status,
    });
  });

  api.post("/chat/undo/:mutationId", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const mutationId = c.req.param("mutationId")?.trim();
    if (!mutationId) return c.json({ error: "Missing mutationId" }, 400);

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const res = await stub.undoMutation(mutationId);
    if (res.status === "not_found") {
      return c.json({ error: "Mutation not found." }, 404);
    }
    return c.json({
      ok: true,
      undone: res.status === "undone",
      status: res.status,
      summary: res.summary ?? "Undone.",
    });
  });
}
