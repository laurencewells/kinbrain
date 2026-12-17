import { resolveAppName } from "../brand";
import type { Context, Hono } from "hono";
import type { KinbrainEnv } from "../env";
import type { GraphMutationInput } from "../KinbrainDO";
import type { UpsertCalendarEventInput } from "../calendar/types";
import type { TodoProposalOp } from "../todos/types";
import { SHOPPING_CATEGORIES, type ShoppingCategory } from "../shopping/types";
import type { IncomingMessage } from "../adapters/types";
import { CONFIRM_PREFIX, IGNORE_PREFIX } from "../interceptor";
import { putRoutingMembership } from "../security/routing";
import { verifyAdminRequest } from "../security/cfAccess";
import {
  EVAL_UPLOAD_PREFIX,
  encodeEvalRecipient,
  isEvalEnabled,
  isEvalFamilyId,
  parseEvalRecipient,
} from "./guard";
import type { EvalEpisodeMessage, EvalSeed } from "./types";

type App = Hono<{ Bindings: KinbrainEnv }>;
type Ctx = Context<{ Bindings: KinbrainEnv }>;

const FILENAME_UNSAFE = /[^A-Za-z0-9._-]/g;

function mediaKind(mime: string): "image" | "audio" | "video" | "document" {
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("audio/")) return "audio";
  if (mime.startsWith("video/")) return "video";
  return "document";
}

function stubFor(env: KinbrainEnv, familyId: string) {
  return env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName(familyId));
}

/** Common gate: EVAL_MODE -> admin auth -> family id format. Returns a Response on failure. */
async function gate(c: Ctx, familyId?: string): Promise<Response | null> {
  if (!isEvalEnabled(c.env)) return c.json({ error: "Not found" }, 404);
  const auth = await verifyAdminRequest(c.req.raw, c.env);
  if (!auth.ok) return c.json({ error: auth.error }, auth.status);
  if (familyId !== undefined && !isEvalFamilyId(familyId)) {
    return c.json({ error: "Invalid eval family id" }, 400);
  }
  return null;
}

async function listAllKvKeys(env: KinbrainEnv, prefix: string): Promise<string[]> {
  const names: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.USER_ROUTING.list({ prefix, cursor });
    for (const k of page.keys) names.push(k.name);
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return names;
}

async function wipeFamily(
  env: KinbrainEnv,
  familyId: string
): Promise<{ deletedKeys: number; deletedObjects: number }> {
  const keys = await listAllKvKeys(env, `telegram:${familyId}~`);
  for (const key of keys) await env.USER_ROUTING.delete(key);

  let deletedObjects = 0;
  let cursor: string | undefined;
  do {
    const page = await env.MEDIA_BUCKET.list({ prefix: `${familyId}/`, cursor });
    const objKeys = page.objects.map((o) => o.key);
    if (objKeys.length > 0) {
      await env.MEDIA_BUCKET.delete(objKeys);
      deletedObjects += objKeys.length;
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);

  try {
    await stubFor(env, familyId).evalWipe();
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (!msg.includes("not enabled")) throw error;
  }
  return { deletedKeys: keys.length, deletedObjects };
}

function buildMessage(
  familyId: string,
  from: string,
  extra: Partial<IncomingMessage>
): IncomingMessage | null {
  const senderId = encodeEvalRecipient(familyId, from);
  if (!parseEvalRecipient(senderId)) return null;
  return {
    channel: "telegram",
    messageId: crypto.randomUUID(),
    senderId,
    routingKey: `telegram:${senderId}`,
    senderName: from,
    timestamp: new Date().toISOString(),
    ...extra,
  };
}

export function registerEvalRoutes(app: App): void {
  app.post("/admin/api/eval/families", async (c) => {
    const body = (await c.req.json().catch(() => null)) as EvalSeed | null;
    const denied = await gate(c, typeof body?.familyId === "string" ? body.familyId : "");
    if (denied) return denied;
    const seed = body as EvalSeed;
    if (!Array.isArray(seed.members)) {
      return c.json({ error: "members required" }, 400);
    }
    for (const m of seed.members) {
      if (!parseEvalRecipient(encodeEvalRecipient(seed.familyId, m.key))) {
        return c.json({ error: `Invalid member key "${m.key}"` }, 400);
      }
    }

    // Past chats: resolve senders up front so a bad seed is rejected before anything is written.
    const keys = new Map(seed.members.map((m) => [m.key, m.name]));
    const episodes: EvalEpisodeMessage[][] = [];
    for (const ep of seed.episodes ?? []) {
      const msgs: EvalEpisodeMessage[] = [];
      for (const m of ep.messages ?? []) {
        const kinbrain = m.from === "kinbrain";
        const name = kinbrain ? resolveAppName(c.env) : keys.get(m.from);
        if (!name || typeof m.text !== "string" || !Number.isFinite(Date.parse(m.at))) {
          return c.json({ error: `Invalid episode message from "${m.from}"` }, 400);
        }
        msgs.push({
          senderId: kinbrain ? "kinbrain" : encodeEvalRecipient(seed.familyId, m.from),
          senderName: name,
          role: kinbrain ? "assistant" : "user",
          text: m.text,
          at: new Date(Date.parse(m.at)).toISOString(),
        });
      }
      episodes.push(msgs);
    }

    let aiKey: string | undefined;
    let aiBaseUrl: string | undefined;
    let aiHeaders: Record<string, string> | undefined;
    if (seed.ai) {
      if (seed.ai.provider !== "google" && seed.ai.provider !== "anthropic" && seed.ai.provider !== "openai") {
        return c.json({ error: "ai.provider must be google, anthropic or openai" }, 400);
      }
      if (seed.ai.provider === "openai") {
        aiKey = c.env.EVAL_OPENAI_API_KEY?.trim();
        aiBaseUrl = c.env.EVAL_OPENAI_BASE_URL?.trim();
        if (!aiKey || !aiBaseUrl) {
          return c.json({ error: "EVAL_OPENAI_API_KEY and EVAL_OPENAI_BASE_URL secrets must both be set on this Worker" }, 400);
        }
        const rawHeaders = c.env.EVAL_OPENAI_HEADERS?.trim();
        if (rawHeaders) {
          let parsed: unknown;
          try {
            parsed = JSON.parse(rawHeaders);
          } catch {
            return c.json({ error: "EVAL_OPENAI_HEADERS must be a valid JSON object of string header values" }, 400);
          }
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            return c.json({ error: "EVAL_OPENAI_HEADERS must be a valid JSON object of string header values" }, 400);
          }
          const headersObj: Record<string, string> = {};
          for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
            if (typeof v !== "string") {
              return c.json({ error: "EVAL_OPENAI_HEADERS values must all be strings" }, 400);
            }
            headersObj[k] = v;
          }
          aiHeaders = headersObj;
        }
      }
      if (seed.ai.provider === "anthropic") {
        aiKey = c.env.EVAL_ANTHROPIC_API_KEY?.trim();
        if (!aiKey) {
          return c.json({ error: "EVAL_ANTHROPIC_API_KEY secret is not set on this Worker" }, 400);
        }
      }
    }

    const stub = stubFor(c.env, seed.familyId);
    await stub.evalInit(seed.familyId);

    if (seed.ai) {
      const set = await stub.setAiConfig({
        provider: seed.ai.provider,
        model: seed.ai.model,
        ...(seed.ai.visionModel ? { visionModel: seed.ai.visionModel } : {}),
        ...(seed.ai.backgroundModel ? { backgroundModel: seed.ai.backgroundModel } : {}),
        ...(aiKey ? { apiKey: aiKey } : {}),
        ...(aiBaseUrl ? { baseUrl: aiBaseUrl } : {}),
        ...(aiHeaders ? { headers: aiHeaders } : {}),
        updatedBy: "eval-seed",
      });
      if (!set.ok) return c.json({ error: set.error }, 500);
    }

    for (const m of seed.members.filter((x) => x.routable !== false)) {
      await putRoutingMembership(
        c.env,
        `telegram:${encodeEvalRecipient(seed.familyId, m.key)}`,
        {
          familyId: seed.familyId,
          role: m.role ?? "member",
          status: "active",
          label: m.name,
          actorId: m.key,
          pairedAt: new Date().toISOString(),
        }
      );
    }

    const personNodes = seed.members.map((m) => ({
      id: m.personId,
      type: "Person" as const,
      label: m.name,
    }));
    await stub.commitMutation({
      nodes: [...personNodes, ...((seed.nodes ?? []) as GraphMutationInput["nodes"])],
      edges: (seed.edges ?? []) as GraphMutationInput["edges"],
    });

    for (const ev of seed.calendar ?? []) {
      await stub.upsertCalendarEvent(ev as UpsertCalendarEventInput, "eval-seed");
    }
    if ((seed.todos ?? []).length > 0) {
      const ops = (seed.todos as Array<Record<string, unknown>>).map(
        (t) => ({ ...t, op: "upsert" }) as unknown as TodoProposalOp
      );
      await stub.applyTodoOps(ops, { actorName: "eval-seed" });
    }
    for (const item of seed.shopping ?? []) {
      const category =
        typeof item.category === "string" &&
        (SHOPPING_CATEGORIES as readonly string[]).includes(item.category)
          ? (item.category as ShoppingCategory)
          : undefined;
      const res = await stub.upsertShoppingItem({
        name: item.name,
        ...(item.quantity !== undefined ? { quantity: item.quantity } : {}),
        ...(category !== undefined ? { category } : {}),
        ...(item.notes !== undefined ? { notes: item.notes } : {}),
        actor: "eval-seed",
      });
      if (item.status === "bought") {
        await stub.updateShoppingItem(res.item.id, { status: "bought" }, "eval-seed");
      }
    }
    if (seed.approvalMode) await stub.setApprovalMode(seed.approvalMode, "eval-seed");
    if (seed.householdProfile) {
      await stub.upsertProfile("household", seed.householdProfile, "eval-seed");
    }
    if (episodes.length > 0) await stub.evalLoadEpisodes(episodes, { tidy: true });
    return c.json({ ok: true, familyId: seed.familyId });
  });

  app.post("/admin/api/eval/families/:familyId/messages", async (c) => {
    const familyId = c.req.param("familyId");
    const denied = await gate(c, familyId);
    if (denied) return denied;
    const body = (await c.req.json().catch(() => null)) as {
      from?: string;
      text?: string;
      file?: { filename: string; mimeType: string; base64: string };
      replyToMessageId?: string;
    } | null;
    if (!body || typeof body.from !== "string") {
      return c.json({ error: "from required" }, 400);
    }
    const extra: Partial<IncomingMessage> = {};
    if (body.text !== undefined) extra.text = body.text;
    if (body.replyToMessageId) extra.replyToMessageId = body.replyToMessageId;
    if (body.file) {
      const safeName = body.file.filename.replace(FILENAME_UNSAFE, "_") || "file";
      const key = `${familyId}/${EVAL_UPLOAD_PREFIX}/${crypto.randomUUID()}-${safeName}`;
      let bytes: Uint8Array;
      try {
        bytes = Uint8Array.from(atob(body.file.base64), (ch) => ch.charCodeAt(0));
      } catch {
        return c.json({ error: "invalid base64" }, 400);
      }
      await c.env.MEDIA_BUCKET.put(key, bytes, {
        httpMetadata: { contentType: body.file.mimeType },
      });
      extra.media = {
        mediaId: key,
        mimeType: body.file.mimeType,
        filename: safeName,
        kind: mediaKind(body.file.mimeType),
      };
    }
    const message = buildMessage(familyId, body.from, extra);
    if (!message) return c.json({ error: "Invalid from" }, 400);
    await c.env.INCOMING_QUEUE.send({
      channel: "telegram",
      messages: [message],
      publicBaseUrl: new URL(c.req.url).origin,
      eval: { familyId },
    });
    return c.json({ messageId: message.messageId });
  });

  app.post("/admin/api/eval/families/:familyId/actions", async (c) => {
    const familyId = c.req.param("familyId");
    const denied = await gate(c, familyId);
    if (denied) return denied;
    const body = (await c.req.json().catch(() => null)) as {
      from?: string;
      stagedActionId?: string;
      decision?: string;
    } | null;
    if (
      !body ||
      typeof body.from !== "string" ||
      typeof body.stagedActionId !== "string" ||
      (body.decision !== "confirm" && body.decision !== "ignore")
    ) {
      return c.json({ error: "from, stagedActionId, decision required" }, 400);
    }
    const confirm = body.decision === "confirm";
    const message = buildMessage(familyId, body.from, {
      buttonReply: {
        id: `${confirm ? CONFIRM_PREFIX : IGNORE_PREFIX}${body.stagedActionId}`,
        title: confirm ? "Confirm" : "Ignore",
      },
    });
    if (!message) return c.json({ error: "Invalid from" }, 400);
    await c.env.INCOMING_QUEUE.send({
      channel: "telegram",
      messages: [message],
      publicBaseUrl: new URL(c.req.url).origin,
      eval: { familyId },
    });
    return c.json({ messageId: message.messageId });
  });

  // Tidy queue: what the app's Tidy up screen does, answered as "eval".
  app.get("/admin/api/eval/families/:familyId/tidy/cards", async (c) => {
    const familyId = c.req.param("familyId");
    const denied = await gate(c, familyId);
    if (denied) return denied;
    return c.json({ cards: await stubFor(c.env, familyId).listTidyCards({ limit: 10 }) });
  });

  app.post("/admin/api/eval/families/:familyId/tidy/cards/:cardId/answer", async (c) => {
    const familyId = c.req.param("familyId");
    const denied = await gate(c, familyId);
    if (denied) return denied;
    const body = (await c.req.json().catch(() => ({}))) as { answer?: unknown; value?: unknown };
    if (body.answer !== "yes" && body.answer !== "no" && body.answer !== "later") {
      return c.json({ error: "answer must be yes, no or later" }, 400);
    }
    if (body.value !== undefined && typeof body.value !== "string") {
      return c.json({ error: "value must be text" }, 400);
    }
    const res = await stubFor(c.env, familyId).answerTidyCard(c.req.param("cardId"), {
      answer: body.answer,
      ...(typeof body.value === "string" ? { value: body.value } : {}),
      personId: "eval",
    });
    return c.json(res, res.ok ? 200 : res.status);
  });

  app.get("/admin/api/eval/families/:familyId/turn/:messageId", async (c) => {
    const familyId = c.req.param("familyId");
    const denied = await gate(c, familyId);
    if (denied) return denied;
    const turn = await stubFor(c.env, familyId).evalGetTurn(c.req.param("messageId"));
    if (!turn) return c.json({ error: "Turn not found" }, 404);
    return c.json(turn);
  });

  app.get("/admin/api/eval/families/:familyId/snapshot", async (c) => {
    const familyId = c.req.param("familyId");
    const denied = await gate(c, familyId);
    if (denied) return denied;
    return c.json(await stubFor(c.env, familyId).evalSnapshot());
  });

  app.delete("/admin/api/eval/families/:familyId", async (c) => {
    const familyId = c.req.param("familyId");
    const denied = await gate(c, familyId);
    if (denied) return denied;
    const result = await wipeFamily(c.env, familyId);
    return c.json({ ok: true, ...result });
  });

  app.delete("/admin/api/eval/families", async (c) => {
    const denied = await gate(c);
    if (denied) return denied;
    const prefix = c.req.query("prefix") ?? "eval-";
    if (!prefix.startsWith("eval-")) {
      return c.json({ error: 'prefix must start with "eval-"' }, 400);
    }
    const found = new Set<string>();
    for (const key of await listAllKvKeys(c.env, `telegram:${prefix}`)) {
      const familyId = key.slice("telegram:".length).split("~")[0]!;
      if (isEvalFamilyId(familyId)) found.add(familyId);
    }
    let cursor: string | undefined;
    do {
      const page = await c.env.MEDIA_BUCKET.list({
        prefix,
        delimiter: "/",
        cursor,
      });
      for (const p of page.delimitedPrefixes) {
        const familyId = p.replace(/\/$/, "");
        if (isEvalFamilyId(familyId)) found.add(familyId);
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);

    const families = [...found].sort();
    for (const familyId of families) await wipeFamily(c.env, familyId);
    return c.json({ ok: true, families });
  });
}
