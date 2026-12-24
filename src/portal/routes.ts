import { MISTAKE_REASONS, type MistakeReason } from "../feedback/types";
import { Hono } from "hono";
import { z } from "zod";
import type { KinbrainAgent } from "../ai/agent";
import { validateAiHeaders, type AiProviderName } from "../ai/provider";
import type { EmailSender } from "../email/resend";
import type { FileParserSkill } from "../skills";
import { createMobileAuthRoutes } from "../security/mobileAuth";
import {
  mintCalendarFeedToken,
  parseKindsQueryParam,
  revokeCalendarFeedToken,
} from "../calendar/feeds";
import {
  CALENDAR_KINDS,
  CALENDAR_LINK_RELATIONS,
  CALENDAR_STATUSES,
  normalizeCanonicalCalendarId,
  type CalendarLinkRelation,
} from "../calendar/types";
import type { NodeProps } from "../graph/types";
import type { KinbrainEnv } from "../env";
import {
  THEME_PRESETS,
  normalizeCanonicalNodeId,
  type ApprovalMode,
  type PrimaryChannelChoice,
  type StoredCustomIcon,
  type ThemePreset,
} from "../graph/types";
import { GARDENER_NODE_TYPES } from "../graph/gardener";
import { syncPersonMergesToRouting } from "../security/personMerges";
import { slugify } from "../skills/types";
import { redactSnapshotFor } from "../graph/projects";
import { normalizeEmailAddress } from "../email/ingest";
import {
  mintMcpToken,
  revokeMcpTokenByHashOrPrefix,
  type McpTokenScope,
} from "../mcp/tokens";
import { resolveFamilySession } from "../security/familySession";
import {
  resolveVapidConfig,
  validatePushSubscriptionInput,
} from "../security/webPush";
import {
  deleteAllFamilyR2Objects,
  reencryptHouseholdR2Objects,
} from "../security/r2Vault";
import {
  assertFamilyR2Key,
  createInviteCode,
  deleteInviteCode,
  deletePortalUser,
  getPortalUser,
  listEmailRoutesForFamily,
  listFamilyDirectory,
  parseRoutingValue,
  purgeFamilyKvEntries,
  putPortalUser,
  putRoutingMembership,
  type MemberRole,
  type MemberStatus,
} from "../security/routing";
import {
  TODO_PRIORITIES,
  TODO_STATUSES,
  TodoLinkInputSchema,
  type TodoStatus,
} from "../todos/types";
import {
  normalizeShoppingName,
  SHOPPING_CATEGORIES,
  SHOPPING_STATUSES,
} from "../shopping/types";
import {
  renderPrivacyPolicyHtml,
  renderPublicLandingHtml,
  renderTermsHtml,
} from "./publicPages";
import { resolveAppName, resolveOperatorName } from "../brand";
import { registerBackupRoutes } from "../backup/routes";
import { registerFamilyChatRoutes } from "./chat";
import { LOCKED_FILE_PROPS, registerDocumentRoutes } from "./documents";
import { deliverTodoHeadsUps } from "../interceptor";

function detectAllowedIconMime(bytes: Uint8Array): StoredCustomIcon["mimeType"] | null {
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

const CalendarCreateSchema = z.object({
  id: z.string().optional(),
  kind: z.enum(CALENDAR_KINDS).default("event"),
  title: z.string().min(1),
  start_at: z.string().min(4),
  end_at: z.string().nullable().optional(),
  all_day: z.boolean().optional(),
  timezone: z.string().optional(),
  rrule: z.string().nullable().optional(),
  location: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
  reminder_minutes: z.number().int().nullable().optional(),
  links: z
    .array(
      z.object({
        node_id: z.string().min(1),
        relation: z.enum(CALENDAR_LINK_RELATIONS),
      })
    )
    .optional(),
});

const NodeCreateSchema = z.object({
  type: z.enum(GARDENER_NODE_TYPES),
  label: z.string().trim().min(1).max(120),
  notes: z.string().trim().max(1_000).optional(),
});

const CalendarPatchSchema = z.object({
  title: z.string().min(1).optional(),
  start_at: z.string().min(4).optional(),
  end_at: z.string().nullable().optional(),
  all_day: z.boolean().optional(),
  timezone: z.string().optional(),
  rrule: z.string().nullable().optional(),
  location: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
  status: z.enum(CALENDAR_STATUSES).optional(),
  recurrenceInstanceDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  /** Who's going: Person ids linked ATTENDS. Empty = everyone (no Person link). */
  attendees: z.array(z.string().min(1)).optional(),
  /** Linked records (people, pets, places, ...) the event is about but not
   * theirs: node ids linked ABOUT. Replaces every ABOUT link. */
  involves: z.array(z.string().min(1)).optional(),
  kind: z.enum(CALENDAR_KINDS).optional(),
});

const CalendarFeedMintSchema = z.object({
  label: z.string().min(1).max(80).optional(),
  personId: z.string().min(1).optional(),
  kinds: z.array(z.enum(CALENDAR_KINDS)).optional(),
});

const TodoCreateSchema = z.object({
  id: z.string().optional(),
  title: z.string().trim().min(1).max(160),
  notes: z.string().max(1_000).nullable().optional(),
  assignee_person_id: z.string().min(1).nullable().optional(),
  priority: z.enum(TODO_PRIORITIES).optional(),
  due_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
  rrule: z.string().min(1).nullable().optional(),
  timezone: z.string().min(1).optional(),
  calendar_event_id: z.string().min(1).nullable().optional(),
  links: z.array(TodoLinkInputSchema).optional(),
});

const TodoPatchSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  notes: z.string().max(1_000).nullable().optional(),
  assignee_person_id: z.string().min(1).nullable().optional(),
  priority: z.enum(TODO_PRIORITIES).optional(),
  due_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
  rrule: z.string().min(1).nullable().optional(),
  timezone: z.string().min(1).optional(),
  calendar_event_id: z.string().min(1).nullable().optional(),
  links: z.array(TodoLinkInputSchema).optional(),
});

const ShoppingNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .refine((val) => normalizeShoppingName(val).length > 0, {
    message: "Shopping item name must contain at least one letter or digit",
  });

const ShoppingCreateSchema = z.object({
  name: ShoppingNameSchema,
  quantity: z.string().max(120).nullable().optional(),
  category: z.enum(SHOPPING_CATEGORIES).optional(),
  notes: z.string().max(1_000).nullable().optional(),
});

const ShoppingPatchSchema = z.object({
  name: ShoppingNameSchema.optional(),
  quantity: z.string().max(120).nullable().optional(),
  category: z.enum(SHOPPING_CATEGORIES).optional(),
  notes: z.string().max(1_000).nullable().optional(),
  status: z.enum(SHOPPING_STATUSES).optional(),
});

const ReminderCreateSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    in_minutes: z.number().int().min(1).max(525_600).optional(),
    local_date: z.string().trim().min(1).max(20).optional(),
    local_time: z.string().trim().min(1).max(10).optional(),
    fire_at: z.string().trim().min(1).max(60).optional(),
    timezone: z.string().trim().min(1).max(80).optional(),
    rrule: z.string().trim().max(200).nullable().optional(),
    recipient_person_id: z.string().trim().max(120).nullable().optional(),
    notes: z.string().max(1_000).nullable().optional(),
  })
  .refine(
    (d) =>
      d.in_minutes !== undefined ||
      Boolean(d.local_time) ||
      Boolean(d.fire_at),
    {
      message: "Provide in_minutes, local_time (with optional local_date), or fire_at",
    }
  );

const ReminderPatchSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  in_minutes: z.number().int().min(1).max(525_600).optional(),
  local_date: z.string().trim().min(1).max(20).optional(),
  local_time: z.string().trim().min(1).max(10).optional(),
  fire_at: z.string().trim().min(1).max(60).optional(),
  timezone: z.string().trim().min(1).max(80).optional(),
  rrule: z.string().trim().max(200).nullable().optional(),
  recipient_person_id: z.string().trim().max(120).nullable().optional(),
  notes: z.string().max(1_000).nullable().optional(),
});

const ReminderSnoozeSchema = z.object({
  minutes: z.number().int().min(1).max(43_200).optional(),
  until_tomorrow: z.boolean().optional(),
});

const BriefingSettingsSchema = z.object({
  timezone: z.string().min(1).max(80).optional(),
  briefingHour: z.number().int().min(0).max(23).optional(),
  briefingMinute: z.number().int().min(0).max(59).optional(),
  briefingPrefs: z
    .object({
      enabled: z.boolean().optional(),
      includeCalendar: z.boolean().optional(),
      includeTodos: z.boolean().optional(),
      includeDeadlines: z.boolean().optional(),
      includeWarranties: z.boolean().optional(),
      includeOverdueTasks: z.boolean().optional(),
    })
    .optional(),
});

function decodeRouteIdParam(raw: string): string | null {
  try {
    const decoded = decodeURIComponent(raw).trim();
    return decoded.length > 0 ? decoded : null;
  } catch {
    return null;
  }
}

export interface FamilyPortalOptions {
  emailSender?: EmailSender;
  now?: () => number;
  agent?: KinbrainAgent;
  fileSkills?: readonly FileParserSkill[];
}

/** Household administration (members, keys, tokens, security) is for admins only. */
const ADMIN_ONLY = "Only a household admin can do that.";

/** The public hostname: PUBLIC_BASE_URL when set, otherwise this request's host. */
function siteHost(env: KinbrainEnv, requestUrl: string): string {
  for (const candidate of [env.PUBLIC_BASE_URL, requestUrl]) {
    try {
      if (candidate) return new URL(candidate).host;
    } catch {}
  }
  return "localhost";
}

/**
 * Registers the public pages (`/`, `/privacy`, `/terms`), the Flutter web app
 * (`/app/*`, public static files from the `ASSETS` binding), and the Bearer-session-protected family JSON API
 * (`/api/mobile/*` & `/api/mobile/auth/*`) that both the phone app and the web
 * build use. Every API route derives `familyId` exclusively from `resolveFamilySession()`.
 */
function isPublicLandingEnabled(env: KinbrainEnv): boolean {
  return env.PUBLIC_LANDING?.trim().toLowerCase() === "true";
}

export function registerFamilyPortalRoutes(
  app: Hono<{ Bindings: KinbrainEnv }>,
  options?: FamilyPortalOptions
): void {
  app.get("/robots.txt", (c) => {
    const body = isPublicLandingEnabled(c.env)
      ? "User-agent: *\nAllow: /\nDisallow: /app/\nDisallow: /api/\n"
      : "User-agent: *\nDisallow: /\n";
    return c.text(body, 200, { "Cache-Control": "public, max-age=3600" });
  });

  app.get("/", (c) => {
    if (!isPublicLandingEnabled(c.env)) {
      c.header("X-Robots-Tag", "noindex, nofollow");
      return c.redirect("/app/", 302);
    }
    return c.html(
      renderPublicLandingHtml(siteHost(c.env, c.req.url), {
        appName: resolveAppName(c.env),
        operatorName: resolveOperatorName(c.env),
      })
    );
  });
  app.get("/privacy", (c) => {
    if (!isPublicLandingEnabled(c.env)) {
      c.header("X-Robots-Tag", "noindex, nofollow");
      return c.text("Not found", 404);
    }
    return c.html(
      renderPrivacyPolicyHtml(siteHost(c.env, c.req.url), {
        appName: resolveAppName(c.env),
        operatorName: resolveOperatorName(c.env),
      })
    );
  });
  app.get("/terms", (c) => {
    if (!isPublicLandingEnabled(c.env)) {
      c.header("X-Robots-Tag", "noindex, nofollow");
      return c.text("Not found", 404);
    }
    return c.html(
      renderTermsHtml(siteHost(c.env, c.req.url), {
        appName: resolveAppName(c.env),
        operatorName: resolveOperatorName(c.env),
      })
    );
  });

  app.get("/app", (c) => c.redirect("/app/", 301));

  // The Flutter web build: public static files, like the phone app's download. The app
  // signs in with an emailed code against /api/mobile; Cloudflare Access is for ops only.
  app.get("/app/*", async (c) => {
    if (!c.env.ASSETS) {
      return c.text("The web app isn't built. Run npm run build:web.", 503);
    }
    // Asset responses have immutable headers; copy so the security-headers middleware
    // can add its headers. The app's index.html relies on `<base href="/app/">`, so
    // allow a same-origin base (the default policy says `base-uri 'none'`).
    const asset = await c.env.ASSETS.fetch(c.req.raw);
    const res = new Response(asset.body, asset);
    res.headers.set(
      "Content-Security-Policy",
      "frame-ancestors 'none'; base-uri 'self'; object-src 'none'"
    );
    res.headers.set("X-Robots-Tag", "noindex, nofollow");
    if (c.req.path === "/app/push/sw.js") {
      res.headers.set("Cache-Control", "no-cache, no-store, must-revalidate");
    }
    return res;
  });

  const api = new Hono<{ Bindings: KinbrainEnv }>();

  api.get("/me", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    await syncPersonMergesToRouting(c.env, session.familyId, stub);
    const normPersonId = session.personId
      ? normalizeCanonicalNodeId(session.personId, "Person")
      : null;
    const displayName =
      session.label?.trim() || session.email.split("@")[0] || "Member";
    const appRecipientId = `mobile:${session.email}`;
    const initialConfig = await stub.getHouseholdConfig();
    const hasAppRecipient = initialConfig.recipients.some(
      (r) =>
        r.channel === "app" &&
        r.recipientId === appRecipientId &&
        (!normPersonId || r.personId === normPersonId)
    );
    if (normPersonId) {
      const existingPerson = await stub.getNodeById(normPersonId);
      if (!existingPerson) {
        await stub.commitMutation({
          nodes: [
            {
              id: normPersonId,
              type: "Person",
              label: displayName,
              props: { role: session.role, email: session.email },
            },
          ],
          edges: [],
        });
      }
    }
    if (!hasAppRecipient) {
      await stub.registerRecipient({
        channel: "app",
        recipientId: appRecipientId,
        name: displayName,
        role: session.role,
        ...(normPersonId ? { personId: normPersonId } : {}),
      });
      if (session.role === "admin") {
        const allowlist = await stub.listEmailAllowlist();
        if (allowlist.length === 0) {
          await stub.addEmailAllowlistEntry(
            session.email,
            session.email,
            displayName
          );
        }
      }
    }
    const [config, aiConfig, iconMeta] = await Promise.all([
      hasAppRecipient ? Promise.resolve(initialConfig) : stub.getHouseholdConfig(),
      stub.getPublicAiConfig(),
      stub.getCustomIconMeta(),
    ]);
    const linkedChannels = normPersonId
      ? [
          ...new Set(
            config.recipients
              .filter(
                (r) =>
                  (r.channel === "app" ||
                    (r.channel === "telegram" && !r.recipientId.startsWith("-"))) &&
                  r.personId &&
                  normalizeCanonicalNodeId(r.personId, "Person") === normPersonId
              )
              .map((r) => r.channel as "app" | "telegram")
          ),
        ]
      : (["app"] as Array<"app" | "telegram">);
    // Keep "app" first so the UI defaults cleanly to in-app briefings.
    linkedChannels.sort((a, b) => (a === "app" ? -1 : b === "app" ? 1 : 0));
    const primaryChannel = normPersonId
      ? (config.primaryChannels?.[normPersonId] ?? null)
      : null;
    return c.json({
      email: session.email,
      familyId: session.familyId,
      role: session.role,
      authMethod: session.authMethod,
      timezone: config.timezone,
      briefingHour: config.briefingHour,
      briefingMinute: config.briefingMinute,
      briefingPrefs: config.briefingPrefs,
      approvalMode: config.approvalMode ?? "smart",
      theme: config.theme ?? "ice",
      customIconUpdatedAt: iconMeta?.updatedAt ?? null,
      linkedChannels,
      primaryChannel,
      aiConfig,
    });
  });

  // ---- 👎 Mistake reports (household-private; admins review in the app) ----

  api.post("/mistakes", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const source = body.source;
    if (source !== "app_chat" && source !== "app_event" && source !== "app_todo") {
      return c.json({ error: "Unknown source." }, 400);
    }
    const reason = body.reason ?? null;
    if (reason !== null && !(MISTAKE_REASONS as readonly unknown[]).includes(reason)) {
      return c.json({ error: "Unknown reason." }, 400);
    }
    const targetKind = body.targetKind ?? null;
    if (targetKind !== null && !["message", "event", "todo", "episode"].includes(String(targetKind))) {
      return c.json({ error: "Unknown target." }, 400);
    }
    const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 200) : null);
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const res = await stub.createMistakeReport({
      reporterId: session.personId ?? `portal:${session.email}`,
      reporterName: session.email.split("@")[0] ?? "member",
      source,
      reason: reason as MistakeReason | null,
      comment: typeof body.comment === "string" ? body.comment : null,
      targetKind: targetKind as "message" | "event" | "todo" | "episode" | null,
      targetId: str(body.targetId),
      // Only a chat report carries the reporter's app chat; reporting an
      // event or to-do must not hand their private chat to admins.
      ...(source === "app_chat" ? { channel: "app", senderId: `mobile:${session.email}` } : {}),
    });
    if (!res.ok) return c.json({ error: "Too many reports this hour — try again later." }, 429);
    return c.json({ id: res.report.id }, 201);
  });

  // ---- Tidy queue (quiet graph fixes, one card at a time; admins and members alike) ----

  api.get("/tidy/summary", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    return c.json(await stub.tidySummary());
  });

  api.get("/tidy/cards", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);
    const raw = Number.parseInt(c.req.query("limit") ?? "", 10);
    const limit = Number.isFinite(raw) ? Math.min(10, Math.max(1, raw)) : 10;
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    return c.json({ cards: await stub.listTidyCards({ limit }) });
  });

  api.post("/tidy/cards/:id/answer", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const answer = body.answer;
    if (answer !== "yes" && answer !== "no" && answer !== "later") {
      return c.json({ error: "Answer must be yes, no or later." }, 400);
    }
    if (body.value !== undefined && typeof body.value !== "string") {
      return c.json({ error: "Value must be text." }, 400);
    }
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const res = await stub.answerTidyCard(c.req.param("id"), {
      answer,
      ...(typeof body.value === "string" ? { value: body.value } : {}),
      personId: session.personId ?? `portal:${session.email}`,
    });
    if (res.ok) {
      if (answer === "yes") await syncPersonMergesToRouting(c.env, session.familyId, stub);
      return c.json({ ok: true, applied: res.applied });
    }
    switch (res.status) {
      case 404:
        return c.json({ error: "Not found." }, 404);
      case 409:
        return c.json(
          {
            ...(res.alreadyAnsweredBy !== undefined ? { alreadyAnsweredBy: res.alreadyAnsweredBy } : {}),
            ...(res.stale !== undefined ? { stale: res.stale } : {}),
          },
          409
        );
      case 400:
        return c.json({ error: res.error }, 400);
      default:
        return c.json({ error: res.error }, 502);
    }
  });

  api.get("/mistakes", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);
    if (session.role !== "admin") return c.json({ error: ADMIN_ONLY }, 403);
    const status = c.req.query("status");
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const reports = await stub.listMistakeReports({
      status: status === "open" || status === "reviewed" ? status : undefined,
      limit: 50,
    });
    return c.json({ reports });
  });

  api.post("/mistakes/:id/reviewed", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);
    if (session.role !== "admin") return c.json({ error: ADMIN_ONLY }, 403);
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const ok = await stub.setMistakeReportStatus(c.req.param("id"), "reviewed");
    return ok ? c.json({ ok: true }) : c.json({ error: "Not found." }, 404);
  });

  api.delete("/mistakes/:id", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);
    if (session.role !== "admin") return c.json({ error: ADMIN_ONLY }, 403);
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const ok = await stub.deleteMistakeReport(c.req.param("id"));
    return ok ? c.json({ ok: true }) : c.json({ error: "Not found." }, 404);
  });

  // ---- Family Brain (Graph, Profile, Playbooks, Hygiene) ----

  api.get("/graph", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const snapshot = await stub.getGraphSnapshot();
    const hidden = await stub.listHiddenNodes(session.personId);
    const visible = redactSnapshotFor(
      snapshot,
      { ids: new Set(hidden.ids), labels: new Set(hidden.labels) },
      session.personId
    );
    return c.json({ familyId: session.familyId, ...visible });
  });

  api.post("/profile", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const body = (await c.req.json().catch(() => ({}))) as {
      key?: string;
      content?: string;
    };
    const key = body.key?.trim() || "household";
    const content = body.content?.trim() ?? "";
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const res = await stub.upsertProfile(key, content, session.email);
    if (!res.ok) return c.json({ error: res.error }, 400);
    return c.json({ ok: true, profile: res.profile });
  });

  api.post("/merge", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const body = (await c.req.json().catch(() => ({}))) as {
      duplicateId?: string;
      canonicalId?: string;
    };
    if (!body.duplicateId || !body.canonicalId) {
      return c.json({ error: "Missing duplicateId or canonicalId" }, 400);
    }
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const result = await stub.mergeNodes(body.duplicateId, body.canonicalId);
    if (result.merged) {
      await syncPersonMergesToRouting(c.env, session.familyId, stub);
      await stub.recordAudit(
        session.email,
        "merge_nodes",
        body.canonicalId,
        `merged=${body.duplicateId} repointedEdges=${result.repointedEdges}`
      );
    }
    return c.json(result, result.merged ? 200 : 400);
  });

  api.post("/node", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);
    const parsed = NodeCreateSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "Give a type and a name.", details: parsed.error.flatten() }, 400);
    }
    const { type, label, notes } = parsed.data;
    const nodeId = normalizeCanonicalNodeId(slugify(label), type);
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const existing = await stub.getNodeById(nodeId);
    if (existing) {
      return c.json({ error: `${existing.label} is already saved.`, node: existing }, 409);
    }
    await stub.commitMutationWithUndo(
      {
        nodes: [{ id: nodeId, type, label, props: notes ? { notes } : {} }],
        edges: [],
      },
      `Added ${label}`,
      session.email
    );
    const node = await stub.getNodeById(nodeId);
    return c.json({ ok: true, node }, 201);
  });

  api.patch("/node/:nodeId", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const nodeId = decodeURIComponent(c.req.param("nodeId")).trim();
    const body = (await c.req.json().catch(() => ({}))) as {
      label?: string;
      notes?: string | null;
      props?: Record<string, unknown>;
    };
    if (body.props && typeof body.props === "object" && LOCKED_FILE_PROPS.some((k) => k in body.props!)) {
      return c.json({ error: "A document's file details can't be edited." }, 400);
    }
    // The app sends notes (and any other detail it lets you edit, like
    // "MOT due") inside props; the web portal sent notes top-level.
    const propsPatch: Record<string, string | number | boolean | null> = {};
    if (body.props && typeof body.props === "object") {
      for (const [k, v] of Object.entries(body.props).slice(0, 40)) {
        if (!/^[a-z][a-z0-9_]{0,39}$/i.test(k)) continue;
        if (v === null || typeof v === "number" || typeof v === "boolean") propsPatch[k] = v;
        else if (typeof v === "string") propsPatch[k] = v.slice(0, 1_000);
      }
    }
    if (body.notes !== undefined) propsPatch.notes = body.notes;
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const updated = await stub.updateNodeDetails(
      nodeId,
      {
        ...(body.label !== undefined ? { label: body.label } : {}),
        ...(Object.keys(propsPatch).length > 0 ? { propsPatch } : {}),
      },
      session.email
    );
    if (!updated) return c.json({ error: `Node "${nodeId}" not found` }, 404);
    return c.json({ ok: true, node: updated });
  });

  api.delete("/node/:nodeId", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const nodeId = decodeURIComponent(c.req.param("nodeId")).trim();
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const result = await stub.deleteNode(nodeId);
    let r2Deleted = false;
    if (result.deleted) {
      if (result.r2Key && assertFamilyR2Key(result.r2Key, session.familyId)) {
        await c.env.MEDIA_BUCKET.delete(result.r2Key).catch(() => undefined);
        r2Deleted = true;
      }
      await stub.recordAudit(
        session.email,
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

  api.get("/hygiene", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const report = await stub.previewGraphHygiene();
    const hidden = await stub.listHiddenNodes(session.personId);
    const visible = redactSnapshotFor(
      report as typeof report & { staged_actions?: unknown[] },
      { ids: new Set(hidden.ids), labels: new Set(hidden.labels) },
      session.personId
    );
    return c.json({ familyId: session.familyId, report: visible });
  });

  api.post("/hygiene/run", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const { report, stagedActions } = await stub.runGraphHygiene({
      proposedBy: session.email,
    });
    return c.json({
      ok: true,
      familyId: session.familyId,
      stagedCount: stagedActions.length,
      report,
    });
  });

  // ---- People & Access (Strictly Scoped to session.familyId) ----

  api.get("/people", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    await syncPersonMergesToRouting(c.env, session.familyId, stub);
    const [dir, peopleNodes, config] = await Promise.all([
      listFamilyDirectory(c.env, session.familyId),
      stub.listNodes("Person", 50),
      stub.getHouseholdConfig(),
    ]);
    // Hydrate personId from KinbrainDO recipients if not already on KV record
    const recipientPersonMap = new Map<string, string>();
    for (const r of config.recipients) {
      if (r.personId) {
        recipientPersonMap.set(`${r.channel}:${r.recipientId}`, r.personId);
      }
    }
    const members = dir.members.map((m) => ({
      key: m.key,
      record: {
        ...m.record,
        ...(m.record.personId
          ? {}
          : recipientPersonMap.get(m.key)
            ? { personId: recipientPersonMap.get(m.key) }
            : {}),
      },
    }));
    return c.json({
      familyId: session.familyId,
      members,
      invites: dir.invites,
      portalUsers: dir.portalUsers,
      peopleNodes,
    });
  });

  /**
   * Household members who can be given things to do: everyone with an active
   * Kinbrain account (a chat channel or a web/app sign-in) that is linked to a
   * Person. Readable by every member, unlike /people, and holds no contact
   * details. Other Person nodes can be linked to events but not assigned.
   */
  api.get("/members/assignable", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const [dir, peopleNodes, config] = await Promise.all([
      listFamilyDirectory(c.env, session.familyId),
      stub.listNodes("Person", 200),
      stub.getHouseholdConfig(),
    ]);
    const recipientPersonMap = new Map<string, string>();
    for (const r of config.recipients) {
      if (r.personId) recipientPersonMap.set(`${r.channel}:${r.recipientId}`, r.personId);
    }
    const labels = new Map(peopleNodes.map((n) => [n.id, n.label] as const));
    const ids = new Set<string>();
    for (const m of dir.members) {
      if (m.record.status !== "active") continue;
      const personId = m.record.personId ?? recipientPersonMap.get(m.key);
      if (personId) ids.add(personId);
    }
    for (const u of dir.portalUsers) {
      if (u.status === "active" && u.personId) ids.add(u.personId);
    }
    if (session.personId) ids.add(session.personId);
    const members = [...ids]
      .filter((id) => labels.has(id))
      .map((id) => ({ personId: id, label: labels.get(id)! }))
      .sort((a, b) => a.label.localeCompare(b.label));
    return c.json({ members, me: session.personId ?? null });
  });

  /**
   * Unified Add Family Member transaction:
   * - Creates or links a canonical Graph `Person` node
   * - If `email` is given, adds it to `email_allowlist` automatically
   * - If `generateTelegramInvite` is true, mints a single-use `/join <CODE>`
   */
  api.post("/members/add", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);
    if (session.role !== "admin") return c.json({ error: ADMIN_ONLY }, 403);

    const body = (await c.req.json().catch(() => ({}))) as {
      name?: string;
      role?: MemberRole;
      email?: string;
      personId?: string;
      grantAppSignIn?: boolean;
      generateTelegramInvite?: boolean;
    };
    const name = body.name?.trim() ?? "";
    if (!name) {
      return c.json({ error: "Name is required." }, 400);
    }
    const role: MemberRole =
      body.role === "admin" || body.role === "child" ? body.role : "member";

    const cleanEmail = body.email?.trim()
      ? normalizeEmailAddress(body.email)
      : null;
    if (body.email?.trim() && !cleanEmail) {
      return c.json({ error: "Invalid email address format." }, 400);
    }

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));

    // 1. Create or reuse canonical Person node in the Knowledge Graph.
    const slug = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "member";
    const personId = body.personId?.trim()
      ? normalizeCanonicalNodeId(body.personId.trim(), "Person")
      : normalizeCanonicalNodeId(slug, "Person");
    const existingPerson = await stub.getNodeById(personId);
    const personProps: Record<string, string | number | boolean> = {
      ...(existingPerson?.props ?? {}),
      role,
      ...(cleanEmail ? { email: cleanEmail } : {}),
    };
    await stub.commitMutation({
      nodes: [
        {
          id: personId,
          type: "Person",
          label: existingPerson?.label ?? name,
          props: personProps,
        },
      ],
      edges: [],
    });

    // 2. Auto-allow email sender & grant app sign-in if email is provided.
    let emailAllowlisted = false;
    let appSignInGranted = false;
    if (cleanEmail) {
      const existingPortal = await getPortalUser(c.env, cleanEmail);
      if (existingPortal && existingPortal.familyId !== session.familyId) {
        return c.json(
          { error: "That email already belongs to another household." },
          409
        );
      }
      const added = await stub.addEmailAllowlistEntry(
        cleanEmail,
        session.email,
        name
      );
      emailAllowlisted = added.ok;
      if (body.grantAppSignIn !== false) {
        await putPortalUser(c.env, {
          email: cleanEmail,
          familyId: session.familyId,
          role: role === "admin" ? "admin" : "member",
          status: "active",
          label: name,
          personId,
          createdBy: session.email,
        });
        appSignInGranted = true;
      }
    }

    // 3. Optional single-use Telegram `/join` invite code.
    let invite;
    if (body.generateTelegramInvite) {
      invite = await createInviteCode(c.env, {
        familyId: session.familyId,
        role,
        createdBy: session.email,
      });
    }

    await stub.recordAudit(
      session.email,
      "add_family_member",
      personId,
      `role=${role} email=${Boolean(cleanEmail)} appSignIn=${appSignInGranted} invite=${Boolean(invite)}`
    );

    return c.json({
      ok: true,
      personId,
      name,
      role,
      emailAllowlisted,
      appSignInGranted,
      ...(invite ? { invite } : {}),
    });
  });

  api.post("/portal-users", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);
    if (session.role !== "admin") return c.json({ error: ADMIN_ONLY }, 403);

    const body = (await c.req.json().catch(() => ({}))) as {
      email?: string;
      role?: "admin" | "member";
      status?: MemberStatus;
      label?: string;
      personId?: string | null;
    };
    const email = normalizeEmailAddress(body.email);
    if (!email) {
      return c.json({ error: "A valid email address is required." }, 400);
    }
    const existing = await getPortalUser(c.env, email);
    if (existing && existing.familyId !== session.familyId) {
      return c.json(
        { error: "That email already belongs to another household." },
        409
      );
    }
    const nextStatus: MemberStatus =
      body.status === "revoked" ? "revoked" : "active";
    if (email === session.email && nextStatus === "revoked") {
      return c.json({ error: "You cannot revoke your own sign-in." }, 400);
    }
    const nextPersonId =
      body.personId === null || body.personId === ""
        ? null
        : body.personId !== undefined
          ? normalizeCanonicalNodeId(body.personId.trim(), "Person")
          : undefined;

    const portalUser = await putPortalUser(c.env, {
      email,
      familyId: session.familyId,
      role: body.role === "admin" ? "admin" : "member",
      status: nextStatus,
      label: body.label?.trim() || undefined,
      personId: nextPersonId,
      createdBy: session.email,
    });
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    if (nextStatus === "revoked") {
      await stub.deletePushSubscriptionsForRecipient(`mobile:${email}`).catch(() => {});
    }
    await stub.recordAudit(
      session.email,
      "upsert_portal_user",
      email,
      `role=${portalUser.role} status=${portalUser.status}`
    );
    return c.json({ ok: true, portalUser });
  });

  api.delete("/portal-users/:email", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);
    if (session.role !== "admin") return c.json({ error: ADMIN_ONLY }, 403);

    let rawEmail: string;
    try {
      rawEmail = decodeURIComponent(c.req.param("email")).trim();
    } catch {
      return c.json({ error: "Invalid email parameter." }, 400);
    }
    const email = normalizeEmailAddress(rawEmail);
    if (!email) {
      return c.json({ error: "Invalid email parameter." }, 400);
    }
    if (email === session.email) {
      return c.json({ error: "You cannot remove your own sign-in." }, 400);
    }
    const existing = await getPortalUser(c.env, email);
    if (!existing) {
      return c.json({ error: "App sign-in not found." }, 404);
    }
    if (existing.familyId !== session.familyId) {
      return c.json(
        { error: "Forbidden: sign-in does not belong to your household." },
        403
      );
    }
    await deletePortalUser(c.env, email);
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    await stub.removeRecipient("app", `mobile:${email}`).catch(() => {});
    await stub.deletePushSubscriptionsForRecipient(`mobile:${email}`).catch(() => {});
    await stub.recordAudit(session.email, "delete_portal_user", email);
    return c.json({ ok: true, deleted: true });
  });

  api.delete("/invites/:code", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);
    if (session.role !== "admin") return c.json({ error: ADMIN_ONLY }, 403);

    const code = decodeURIComponent(c.req.param("code")).trim();
    const deleted = await deleteInviteCode(c.env, code, session.familyId);
    if (deleted) {
      const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
      await stub.recordAudit(session.email, "delete_invite", code);
    }
    return c.json({ ok: true, deleted }, deleted ? 200 : 404);
  });

  api.patch("/members/:routingKey", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);
    if (session.role !== "admin") return c.json({ error: ADMIN_ONLY }, 403);

    const routingKey = decodeURIComponent(c.req.param("routingKey")).trim();
    if (!routingKey || routingKey.startsWith("email:") || routingKey.startsWith("portal:")) {
      return c.json({ error: "Invalid member routingKey." }, 400);
    }
    const raw = await c.env.USER_ROUTING.get(routingKey);
    const existing = parseRoutingValue(raw);
    if (!existing) return c.json({ error: "Member not found." }, 404);
    if (existing.familyId !== session.familyId) {
      return c.json({ error: "Forbidden: member does not belong to your household." }, 403);
    }

    const body = (await c.req.json().catch(() => ({}))) as {
      label?: string;
      role?: MemberRole;
      status?: MemberStatus;
      personId?: string | null;
      email?: string | null;
    };
    const nextLabel = body.label !== undefined ? body.label.trim() : existing.label;
    const nextRole: MemberRole =
      body.role === "admin" || body.role === "child" || body.role === "member"
        ? body.role
        : existing.role;
    const nextStatus: MemberStatus =
      body.status === "revoked" || body.status === "active"
        ? body.status
        : existing.status;
    const nextPersonId =
      body.personId === null || body.personId === ""
        ? undefined
        : body.personId !== undefined
          ? normalizeCanonicalNodeId(body.personId.trim(), "Person")
          : existing.personId;

    let nextEmail = existing.email;
    if (body.email !== undefined) {
      if (body.email === null || body.email.trim() === "") {
        nextEmail = undefined;
      } else {
        const parsedEmail = normalizeEmailAddress(body.email);
        if (!parsedEmail) return c.json({ error: "Invalid email format." }, 400);
        nextEmail = parsedEmail;
      }
    }

    const updatedRecord = {
      ...existing,
      role: nextRole,
      status: nextStatus,
      ...(nextLabel ? { label: nextLabel } : {}),
      ...(nextPersonId ? { personId: nextPersonId } : {}),
      ...(nextEmail ? { email: nextEmail } : {}),
      approvedBy: session.email,
    };
    if (!nextPersonId) delete updatedRecord.personId;
    if (!nextEmail) delete updatedRecord.email;

    await putRoutingMembership(c.env, routingKey, updatedRecord);

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const colonIdx = routingKey.indexOf(":");
    if (colonIdx > 0) {
      const channel = routingKey.slice(0, colonIdx);
      const recipientId = routingKey.slice(colonIdx + 1);
      await stub.linkRecipientPerson({
        channel,
        recipientId,
        name: nextLabel,
        role: nextRole,
        personId: nextPersonId ?? null,
      });
    }
    if (nextEmail) {
      await stub.addEmailAllowlistEntry(nextEmail, session.email, nextLabel);
      // The portal user with this email is this person (whose personal projects they see).
      const portalUser = await getPortalUser(c.env, nextEmail);
      if (portalUser && portalUser.familyId === session.familyId && portalUser.personId !== nextPersonId) {
        await putPortalUser(c.env, { ...portalUser, personId: nextPersonId ?? null });
      }
    }
    await stub.recordAudit(
      session.email,
      "edit_member",
      routingKey,
      `label=${nextLabel ?? ""} role=${nextRole} personId=${nextPersonId ?? "none"}`
    );

    return c.json({ ok: true, routingKey, record: updatedRecord });
  });

  api.delete("/members/:routingKey", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);
    if (session.role !== "admin") return c.json({ error: ADMIN_ONLY }, 403);

    const routingKey = decodeURIComponent(c.req.param("routingKey")).trim();
    if (!routingKey || routingKey.startsWith("email:") || routingKey.startsWith("portal:")) {
      return c.json({ error: "Invalid member routingKey." }, 400);
    }
    const raw = await c.env.USER_ROUTING.get(routingKey);
    const existing = parseRoutingValue(raw);
    if (!existing) return c.json({ error: "Member not found." }, 404);
    if (existing.familyId !== session.familyId) {
      return c.json({ error: "Forbidden: member does not belong to your household." }, 403);
    }

    await c.env.USER_ROUTING.delete(routingKey);
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const colonIdx = routingKey.indexOf(":");
    if (colonIdx > 0) {
      const ch = routingKey.slice(0, colonIdx);
      const rid = routingKey.slice(colonIdx + 1);
      await stub.removeRecipient(ch, rid);
      if (ch === "app") {
        await stub.deletePushSubscriptionsForRecipient(rid);
      }
    }
    await stub.recordAudit(session.email, "delete_member", routingKey);
    return c.json({ ok: true, deleted: true, routingKey });
  });

  api.post("/invites", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);
    if (session.role !== "admin") return c.json({ error: ADMIN_ONLY }, 403);

    const body = (await c.req.json().catch(() => ({}))) as { role?: MemberRole };
    const role: MemberRole =
      body.role === "admin" || body.role === "child" ? body.role : "member";
    const invite = await createInviteCode(c.env, {
      familyId: session.familyId,
      role,
      createdBy: session.email,
    });
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    await stub.recordAudit(session.email, "create_invite", invite.code, `role=${role}`);
    return c.json({ ok: true, invite });
  });

  api.post("/members/status", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);
    if (session.role !== "admin") return c.json({ error: ADMIN_ONLY }, 403);

    const body = (await c.req.json().catch(() => ({}))) as {
      routingKey?: string;
      status?: MemberStatus;
    };
    const routingKey = body.routingKey?.trim() ?? "";
    if (!routingKey || routingKey.startsWith("email:") || routingKey.startsWith("portal:")) {
      return c.json({ error: "Invalid member routingKey." }, 400);
    }

    const raw = await c.env.USER_ROUTING.get(routingKey);
    const existing = parseRoutingValue(raw);
    if (!existing) {
      return c.json({ error: "Member not found." }, 404);
    }
    if (existing.familyId !== session.familyId) {
      return c.json({ error: "Forbidden: member does not belong to your household." }, 403);
    }

    const nextStatus: MemberStatus = body.status === "revoked" ? "revoked" : "active";
    await putRoutingMembership(c.env, routingKey, {
      ...existing,
      status: nextStatus,
      approvedBy: session.email,
    });
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    await stub.recordAudit(session.email, "update_member_status", routingKey, `status=${nextStatus}`);
    return c.json({ ok: true, routingKey, status: nextStatus });
  });

  // ---- Calendar & .ics Feeds ----

  api.get("/calendar", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const now = new Date();
    const from = c.req.query("from")?.trim() || now.toISOString().slice(0, 10);
    const to =
      c.req.query("to")?.trim() ||
      new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const kinds = parseKindsQueryParam(c.req.query("kind"));
    const personId = c.req.query("personId")?.trim() || undefined;
    const includeCancelled = c.req.query("includeCancelled") === "true";

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const [config, occurrences, items] = await Promise.all([
      stub.getHouseholdConfig(),
      stub.listCalendarOccurrences({ from, to, kinds, personId, includeCancelled }),
      stub.listCalendarEvents({ kinds, personId, includeCancelled }),
    ]);

    return c.json({
      familyId: session.familyId,
      timezone: config.timezone || c.env.DEFAULT_TIMEZONE || "Europe/London",
      from,
      to,
      occurrences,
      items,
    });
  });

  api.post("/calendar", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const rawBody = await c.req.json().catch(() => null);
    const parsed = CalendarCreateSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: "Invalid calendar event payload", details: parsed.error.flatten() }, 400);
    }

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const eventInput = parsed.data.id
      ? parsed.data
      : {
          ...parsed.data,
          id: `${normalizeCanonicalCalendarId(parsed.data.title)}-${parsed.data.start_at.slice(0, 10)}-${crypto.randomUUID().slice(0, 6)}`,
        };
    const saved = await stub.upsertCalendarEvent(eventInput, session.email);
    const hydrated = await stub.getCalendarEventById(saved.id);
    return c.json({ ok: true, event: hydrated ?? saved }, 201);
  });

  api.get("/calendar/feeds", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const origin = new URL(c.req.url).origin;
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const feeds = await stub.listCalendarFeedTokens(false);
    return c.json({
      familyId: session.familyId,
      feeds: feeds.map((f) => ({
        ...f,
        subscribeUrl: `${origin}/calendar/${f.token}.ics`,
      })),
    });
  });

  api.post("/calendar/feeds", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const rawBody = await c.req.json().catch(() => ({}));
    const parsed = CalendarFeedMintSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: "Invalid feed token payload", details: parsed.error.flatten() }, 400);
    }
    const feed = await mintCalendarFeedToken(c.env, {
      familyId: session.familyId,
      label: parsed.data.label ?? `${session.familyId} Family`,
      personId: parsed.data.personId,
      kinds: parsed.data.kinds,
      createdBy: session.email,
    });
    const origin = new URL(c.req.url).origin;
    return c.json({ ok: true, feed, subscribeUrl: `${origin}/calendar/${feed.token}.ics` }, 201);
  });

  api.delete("/calendar/feeds", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const body = (await c.req.json().catch(() => ({}))) as { token?: string };
    const token = body.token?.trim() || c.req.query("token")?.trim() || "";
    if (!token) return c.json({ error: "Missing required field: token" }, 400);

    const revoked = await revokeCalendarFeedToken(c.env, token, session.familyId, session.email);
    return c.json({ ok: true, revoked }, revoked ? 200 : 404);
  });

  api.patch("/calendar/:eventId", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const eventId = decodeURIComponent(c.req.param("eventId")).trim();
    const rawBody = await c.req.json().catch(() => null);
    const parsed = CalendarPatchSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: "Invalid calendar patch payload", details: parsed.error.flatten() }, 400);
    }
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const existing = await stub.getCalendarEventById(eventId);
    if (!existing) return c.json({ error: `Calendar event "${eventId}" not found` }, 404);

    const data = parsed.data;
    // Who's going: only existing people, checked before any link changes.
    let whoLinks: Array<{ node_id: string; relation: CalendarLinkRelation; props?: NodeProps }> | undefined;
    if (data.attendees || data.involves) {
      const attendeeIds = data.attendees ? [...new Set(data.attendees)] : null;
      const involvedIds = data.involves ? [...new Set(data.involves)] : null;
      for (const id of attendeeIds ?? []) {
        const node = id.startsWith("person:") ? await stub.getNodeById(id) : null;
        if (!node || node.type !== "Person") return c.json({ error: `"${id}" is not a person` }, 400);
      }
      for (const id of involvedIds ?? []) {
        if (!(await stub.getNodeById(id))) return c.json({ error: `"${id}" isn't saved` }, 400);
      }
      whoLinks = [
        ...existing.links
          .filter((l) => !(attendeeIds && l.relation === "ATTENDS" && l.node_id.startsWith("person:")))
          .filter((l) => !(involvedIds && l.relation === "ABOUT"))
          .map((l) => ({ node_id: l.node_id, relation: l.relation, props: l.props })),
        ...(attendeeIds ?? []).map((node_id) => ({ node_id, relation: "ATTENDS" as const })),
        ...(involvedIds ?? []).map((node_id) => ({ node_id, relation: "ABOUT" as const })),
      ];
    }
    if (data.recurrenceInstanceDate) {
      if (!data.start_at) {
        return c.json({ error: "start_at is required when rescheduling a recurrenceInstanceDate" }, 400);
      }
      const applied = await stub.applyCalendarProposalOps(
        [
          {
            op: "reschedule",
            id: existing.id,
            recurrenceInstanceDate: data.recurrenceInstanceDate,
            start_at: data.start_at,
            end_at: data.end_at,
            title: data.title,
            location: data.location,
            notes: data.notes,
            ...(whoLinks ? { links: whoLinks } : {}),
          },
        ],
        { actor: session.email }
      );
      const targetId = applied.createdOrUpdated[0]?.id ?? existing.id;
      const hydrated = await stub.getCalendarEventById(targetId);
      return c.json({ ok: true, event: hydrated });
    }

    const updated = await stub.upsertCalendarEvent(
      {
        id: existing.id,
        kind: data.kind ?? existing.kind,
        title: data.title ?? existing.title,
        start_at: data.start_at ?? existing.start_at,
        end_at: data.end_at !== undefined ? data.end_at : existing.end_at,
        all_day: data.all_day ?? existing.all_day,
        timezone: data.timezone ?? existing.timezone,
        rrule: data.rrule !== undefined ? data.rrule : existing.rrule,
        location: data.location !== undefined ? data.location : existing.location,
        notes: data.notes !== undefined ? data.notes : existing.notes,
        status: data.status ?? existing.status,
        ...(whoLinks ? { replaceLinks: true, links: whoLinks } : {}),
      },
      session.email
    );
    const hydrated = await stub.getCalendarEventById(updated.id);
    return c.json({ ok: true, event: hydrated ?? updated });
  });

  api.delete("/calendar/:eventId", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const eventId = decodeURIComponent(c.req.param("eventId")).trim();
    const instanceDate = c.req.query("instanceDate")?.trim();
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));

    if (instanceDate) {
      await stub.applyCalendarProposalOps(
        [{ op: "skip_instance", id: eventId, instanceDate }],
        { actor: session.email }
      );
      return c.json({ ok: true, skipped: true });
    }
    const deleted = await stub.deleteCalendarEvent(eventId, session.email);
    return c.json({ ok: true, deleted }, deleted ? 200 : 404);
  });

  // ---- Household TODOs ----

  api.get("/todos", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const statusParam = c.req.query("status")?.trim();
    let status: TodoStatus | "all" = "open";
    if (statusParam) {
      if (statusParam !== "all" && !(TODO_STATUSES as readonly string[]).includes(statusParam)) {
        return c.json({ error: `Invalid status "${statusParam}".` }, 400);
      }
      status = statusParam as TodoStatus | "all";
    }
    const assigneeParam = c.req.query("assignee")?.trim();
    const scope =
      assigneeParam === "shared"
        ? "shared"
        : assigneeParam && assigneeParam !== "all"
          ? "person"
          : "all";
    const assigneePersonId =
      scope === "person" ? assigneeParam : undefined;
    const dueBefore = c.req.query("dueBefore")?.trim() || undefined;
    const limitRaw = c.req.query("limit");
    const limit = limitRaw ? Number(limitRaw) : undefined;

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const todos = await stub.listTodos({
      scope,
      assigneePersonId,
      status,
      dueBefore,
      limit: limit !== undefined && Number.isFinite(limit) ? limit : undefined,
    });
    return c.json({ familyId: session.familyId, todos });
  });

  api.post("/todos", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const rawBody = await c.req.json().catch(() => null);
    const parsed = TodoCreateSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: "Invalid TODO payload", details: parsed.error.flatten() }, 400);
    }
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const res = await stub.applyTodoOps([{ op: "upsert", ...parsed.data }], {
      actorName: session.email,
      actorPersonId: session.personId ?? null,
      nowIso: new Date().toISOString(),
    });
    if (!res.ok) return c.json({ error: res.error ?? "Failed to create TODO" }, 400);
    // Tell the person it was given to (not you, if it's yours).
    await deliverTodoHeadsUps(stub, res.headsUps, undefined, c.env).catch(() => {});
    const created = res.todos[0] ?? null;
    return c.json({ ok: true, todo: created }, 201);
  });

  api.patch("/todos/:todoId", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const todoId = decodeRouteIdParam(c.req.param("todoId"));
    if (!todoId) return c.json({ error: "Invalid todoId encoding" }, 400);
    const rawBody = await c.req.json().catch(() => null);
    const parsed = TodoPatchSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: "Invalid TODO patch payload", details: parsed.error.flatten() }, 400);
    }
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const existing = await stub.getTodoById(todoId);
    if (!existing) return c.json({ error: `TODO "${todoId}" not found` }, 404);
    const res = await stub.applyTodoOps(
      [{ op: "upsert", id: existing.id, ...parsed.data, title: parsed.data.title ?? existing.title }],
      {
        actorName: session.email,
        actorPersonId: session.personId ?? null,
        nowIso: new Date().toISOString(),
      }
    );
    if (!res.ok) return c.json({ error: res.error ?? "Failed to update TODO" }, 400);
    await deliverTodoHeadsUps(stub, res.headsUps, undefined, c.env).catch(() => {});
    return c.json({ ok: true, todo: await stub.getTodoById(existing.id) });
  });

  api.post("/todos/:todoId/complete", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const todoId = decodeRouteIdParam(c.req.param("todoId"));
    if (!todoId) return c.json({ error: "Invalid todoId encoding" }, 400);
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const existing = await stub.getTodoById(todoId);
    if (!existing) return c.json({ error: `TODO "${todoId}" not found` }, 404);
    const res = await stub.applyTodoOps([{ op: "complete", id: existing.id }], {
      actorName: session.email,
      actorPersonId: null,
      nowIso: new Date().toISOString(),
    });
    if (!res.ok) return c.json({ error: res.error ?? "Failed to complete TODO" }, 400);
    return c.json({ ok: true, todo: await stub.getTodoById(existing.id) });
  });

  api.post("/todos/:todoId/reopen", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const todoId = decodeRouteIdParam(c.req.param("todoId"));
    if (!todoId) return c.json({ error: "Invalid todoId encoding" }, 400);
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const existing = await stub.getTodoById(todoId);
    if (!existing) return c.json({ error: `TODO "${todoId}" not found` }, 404);
    const res = await stub.applyTodoOps([{ op: "reopen", id: existing.id }], {
      actorName: session.email,
      actorPersonId: null,
      nowIso: new Date().toISOString(),
    });
    if (!res.ok) return c.json({ error: res.error ?? "Failed to reopen TODO" }, 400);
    return c.json({ ok: true, todo: await stub.getTodoById(existing.id) });
  });

  api.post("/todos/:todoId/skip", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const todoId = decodeRouteIdParam(c.req.param("todoId"));
    if (!todoId) return c.json({ error: "Invalid todoId encoding" }, 400);
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const existing = await stub.getTodoById(todoId);
    if (!existing) return c.json({ error: `TODO "${todoId}" not found` }, 404);
    const res = await stub.applyTodoOps([{ op: "skip", id: existing.id }], {
      actorName: session.email,
      actorPersonId: null,
      nowIso: new Date().toISOString(),
    });
    if (!res.ok) return c.json({ error: res.error ?? "Failed to skip TODO occurrence" }, 400);
    return c.json({ ok: true, todo: await stub.getTodoById(existing.id) });
  });

  api.delete("/todos/:todoId", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const todoId = decodeRouteIdParam(c.req.param("todoId"));
    if (!todoId) return c.json({ error: "Invalid todoId encoding" }, 400);
    const hard = c.req.query("hard") === "true";
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const result = await stub.deleteTodo(todoId, { hard, actorName: session.email });
    if (!result.deleted) return c.json({ error: `TODO "${todoId}" not found` }, 404);
    return c.json({ ok: true, deleted: true, hard });
  });

  // ---- Household Shopping List ----

  api.get("/shopping", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const list = await stub.listShopping({ historyLimit: 250 });
    return c.json(list);
  });

  api.post("/shopping", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const rawBody = await c.req.json().catch(() => null);
    const parsed = ShoppingCreateSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid shopping item payload", details: parsed.error.flatten() },
        400
      );
    }

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const res = await stub.upsertShoppingItem({
      ...parsed.data,
      actor: session.email,
      nowIso: new Date().toISOString(),
    });
    return c.json({ ok: true, item: res.item, action: res.action }, 201);
  });

  api.post("/shopping/clear-bought", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const res = await stub.clearBoughtShoppingItems();
    if (res.deletedCount > 0) {
      await stub.recordAudit(
        session.email,
        "shopping_cleared_bought",
        session.familyId,
        `deletedCount=${res.deletedCount}`
      );
    }
    return c.json({ deletedCount: res.deletedCount });
  });

  api.patch("/shopping/:id", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const itemId = decodeRouteIdParam(c.req.param("id"));
    if (!itemId) return c.json({ error: "Invalid shopping item id encoding" }, 400);

    const rawBody = await c.req.json().catch(() => null);
    const parsed = ShoppingPatchSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid shopping item patch payload", details: parsed.error.flatten() },
        400
      );
    }

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const res = await stub.updateShoppingItem(
      itemId,
      parsed.data,
      session.email,
      new Date().toISOString()
    );
    if (!res.ok) {
      return c.json({ error: res.error }, res.code === "not_found" ? 404 : 409);
    }
    return c.json({ ok: true, item: res.item });
  });

  api.delete("/shopping/:id", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const itemId = decodeRouteIdParam(c.req.param("id"));
    if (!itemId) return c.json({ error: "Invalid shopping item id encoding" }, 400);

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const res = await stub.deleteShoppingItem(itemId);
    if (!res.deleted) {
      return c.json({ error: `Shopping item "${itemId}" not found` }, 404);
    }
    await stub.recordAudit(session.email, "shopping_deleted", itemId);
    return c.json({ deleted: true });
  });

  // ---- Timed & Recurring Reminders ----

  api.get("/reminders", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const rawStatus = (c.req.query("status") ?? "upcoming").trim().toLowerCase();
    const status =
      rawStatus === "upcoming" ||
      rawStatus === "scheduled" ||
      rawStatus === "fired" ||
      rawStatus === "done" ||
      rawStatus === "cancelled" ||
      rawStatus === "all"
        ? rawStatus
        : "upcoming";

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const reminders = await stub.listReminders({ status });
    return c.json({ reminders });
  });

  api.post("/reminders", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const rawBody = await c.req.json().catch(() => null);
    const parsed = ReminderCreateSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid reminder payload", details: parsed.error.flatten() },
        400
      );
    }

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const res = await stub.createReminder({
      ...parsed.data,
      actorName: session.email,
      actorPersonId: session.personId ?? null,
      nowIso: new Date().toISOString(),
    });
    if (!res.ok) {
      return c.json({ error: res.error }, 400);
    }
    return c.json({ ok: true, reminder: res.reminder }, 201);
  });

  api.patch("/reminders/:id", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const remId = decodeRouteIdParam(c.req.param("id"));
    if (!remId) return c.json({ error: "Invalid reminder id encoding" }, 400);

    const rawBody = await c.req.json().catch(() => null);
    const parsed = ReminderPatchSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid reminder patch payload", details: parsed.error.flatten() },
        400
      );
    }

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const res = await stub.updateReminder(remId, {
      ...parsed.data,
      actorName: session.email,
      actorPersonId: session.personId ?? null,
      nowIso: new Date().toISOString(),
    });
    if (!res.ok) {
      return c.json({ error: res.error }, res.notFound ? 404 : 400);
    }
    return c.json({ ok: true, reminder: res.reminder });
  });

  api.post("/reminders/:id/done", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const remId = decodeRouteIdParam(c.req.param("id"));
    if (!remId) return c.json({ error: "Invalid reminder id encoding" }, 400);

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const res = await stub.completeReminder(remId, {
      actorName: session.email,
      actorPersonId: session.personId ?? null,
      nowIso: new Date().toISOString(),
    });
    if (!res.ok) {
      return c.json({ error: res.error }, res.notFound ? 404 : 400);
    }
    return c.json({ ok: true, reminder: res.reminder });
  });

  api.post("/reminders/:id/snooze", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const remId = decodeRouteIdParam(c.req.param("id"));
    if (!remId) return c.json({ error: "Invalid reminder id encoding" }, 400);

    const rawBody = await c.req.json().catch(() => ({}));
    const parsed = ReminderSnoozeSchema.safeParse(rawBody ?? {});
    if (!parsed.success) {
      return c.json(
        { error: "Invalid snooze payload", details: parsed.error.flatten() },
        400
      );
    }

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const res = await stub.snoozeReminder(remId, {
      minutes: parsed.data.minutes,
      untilTomorrow: parsed.data.until_tomorrow,
      actorName: session.email,
      actorPersonId: session.personId ?? null,
      nowIso: new Date().toISOString(),
    });
    if (!res.ok) {
      return c.json({ error: res.error }, res.notFound ? 404 : 400);
    }
    return c.json({ ok: true, reminder: res.reminder });
  });

  api.delete("/reminders/:id", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const remId = decodeRouteIdParam(c.req.param("id"));
    if (!remId) return c.json({ error: "Invalid reminder id encoding" }, 400);

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const res = await stub.deleteReminder(remId, {
      actorName: session.email,
      actorPersonId: session.personId ?? null,
      nowIso: new Date().toISOString(),
    });
    if (!res.deleted) {
      return c.json({ error: `Reminder "${remId}" not found` }, 404);
    }
    await stub.recordAudit(session.email, "reminder_deleted", remId);
    return c.json({ deleted: true });
  });

  // ---- Household Appearance (Theme Presets & Custom App Icon) ----

  api.patch("/settings/appearance", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);
    if (session.role !== "admin") return c.json({ error: ADMIN_ONLY }, 403);

    const body = (await c.req.json().catch(() => null)) as { theme?: string } | null;
    const rawTheme = typeof body?.theme === "string" ? body.theme.trim().toLowerCase() : "";
    if (!(THEME_PRESETS as readonly string[]).includes(rawTheme)) {
      return c.json(
        { error: `Invalid theme preset. Must be one of: ${THEME_PRESETS.join(", ")}.` },
        400
      );
    }

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const updated = await stub.setHouseholdTheme(rawTheme as ThemePreset, session.email);
    return c.json({ ok: true, theme: updated.theme ?? "ice" });
  });

  api.get("/brand/icon", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const icon = await stub.getCustomIcon();
    if (!icon) {
      return c.json({ error: "No custom icon set." }, 404);
    }
    const raw = atob(icon.dataBase64);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return new Response(bytes, {
      status: 200,
      headers: {
        "Content-Type": icon.mimeType,
        "Cache-Control": "private, max-age=3600",
        "X-Content-Type-Options": "nosniff",
        ETag: `"${icon.updatedAt}"`,
      },
    });
  });

  api.put("/settings/icon", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);
    if (session.role !== "admin") return c.json({ error: ADMIN_ONLY }, 403);

    const MAX_ICON_BYTES = 256 * 1024;
    let bytes: Uint8Array | null = null;
    const contentType = (c.req.header("content-type") ?? "").toLowerCase();

    if (contentType.includes("multipart/form-data")) {
      const form = await c.req.formData().catch(() => null);
      const file = form?.get("file");
      if (file && typeof file !== "string") {
        const ab = await file.arrayBuffer();
        bytes = new Uint8Array(ab);
      }
    } else {
      const body = (await c.req.json().catch(() => null)) as {
        dataBase64?: string;
      } | null;
      if (typeof body?.dataBase64 === "string" && body.dataBase64.trim()) {
        try {
          const bin = atob(body.dataBase64.trim());
          bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        } catch {
          return c.json({ error: "Invalid base64 image payload." }, 400);
        }
      }
    }

    if (!bytes || bytes.byteLength === 0) {
      return c.json({ error: "An icon image file (PNG, JPEG, or WebP) is required." }, 400);
    }
    if (bytes.byteLength > MAX_ICON_BYTES) {
      return c.json({ error: "Icon image must be 256 KB or smaller." }, 400);
    }

    const detectedMime = detectAllowedIconMime(bytes);
    if (!detectedMime) {
      return c.json(
        { error: "Unsupported image format. Please upload a PNG, JPEG, or WebP image." },
        400
      );
    }

    let bin = "";
    for (let i = 0; i < bytes.byteLength; i++) bin += String.fromCharCode(bytes[i]!);
    const dataBase64 = btoa(bin);

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const saved = await stub.setCustomIcon(
      { mimeType: detectedMime, dataBase64 },
      session.email
    );
    return c.json({ ok: true, updatedAt: saved.updatedAt, mimeType: saved.mimeType });
  });

  api.delete("/settings/icon", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);
    if (session.role !== "admin") return c.json({ error: ADMIN_ONLY }, 403);

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const deleted = await stub.deleteCustomIcon(session.email);
    return c.json({ ok: true, deleted });
  });

  // ---- Browser Web Push (VAPID) ----

  api.get("/push/config", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const vapid = await resolveVapidConfig(c.env);
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const subscribedCount = await stub.countPushSubscriptions(`mobile:${session.email}`);
    return c.json({
      enabled: vapid !== null,
      vapidPublicKey: vapid ? vapid.publicKey : null,
      subscribedCount,
    });
  });

  api.post("/push/subscribe", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const vapid = await resolveVapidConfig(c.env);
    if (!vapid) {
      return c.json({ error: "Web Push notifications are not configured on this server." }, 503);
    }

    const body = (await c.req.json().catch(() => null)) as {
      endpoint?: string;
      keys?: { p256dh?: string; auth?: string };
      p256dh?: string;
      auth?: string;
    } | null;

    const validated = validatePushSubscriptionInput({
      endpoint: body?.endpoint,
      p256dh: body?.keys?.p256dh ?? body?.p256dh,
      auth: body?.keys?.auth ?? body?.auth,
    });
    if (!validated.ok) {
      return c.json({ error: validated.error }, 400);
    }

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const saved = await stub.upsertPushSubscription({
      recipientId: `mobile:${session.email}`,
      endpoint: validated.subscription.endpoint,
      p256dh: validated.subscription.p256dh,
      auth: validated.subscription.auth,
      userAgent: c.req.header("user-agent") ?? null,
    });
    if (!saved.ok) {
      return c.json({ error: saved.error }, 400);
    }
    return c.json({ ok: true, subscribedCount: saved.subscribedCount });
  });

  api.post("/push/unsubscribe", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const body = (await c.req.json().catch(() => null)) as { endpoint?: string } | null;
    const endpoint = typeof body?.endpoint === "string" ? body.endpoint.trim() : "";
    if (!endpoint) {
      return c.json({ error: "Push endpoint is required." }, 400);
    }

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const removed = await stub.deletePushSubscription({
      recipientId: `mobile:${session.email}`,
      endpoint,
    });
    return c.json({ ok: true, deleted: removed.deleted, subscribedCount: removed.subscribedCount });
  });

  api.post("/push/test", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const vapid = await resolveVapidConfig(c.env);
    if (!vapid) {
      return c.json({ error: "Web Push notifications are not configured on this server." }, 503);
    }

    const recipientId = `mobile:${session.email}`;
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const subscribedCount = await stub.countPushSubscriptions(recipientId);
    if (subscribedCount === 0) {
      return c.json({ error: "No browser push subscriptions registered for your account." }, 400);
    }

    const cooldown = await stub.checkAndRecordPushTestCooldown(recipientId);
    if (!cooldown.allowed) {
      c.header("Retry-After", String(cooldown.retryAfterSec));
      return c.json(
        {
          error: `Please wait ${cooldown.retryAfterSec}s before sending another test notification.`,
        },
        429
      );
    }

    const result = await stub.sendPushToRecipient(recipientId, {
      title: resolveAppName(c.env),
      body: "Push notifications are working.",
      url: "/app/",
      tag: "push-test",
    });
    return c.json({ ok: true, ...result });
  });

  // ---- Settings (Briefing, Approval Mode, Email Allowlist, BYOK, MCP) ----

  api.get("/briefing/preview", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const preview = await stub.buildDailyBriefing(
      new Date().toISOString(),
      session.personId ? { personId: session.personId } : undefined
    );
    return c.json({ ok: true, preview });
  });

  api.post("/settings/briefing", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const rawBody = await c.req.json().catch(() => null);
    const parsed = BriefingSettingsSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: "Invalid briefing settings", details: parsed.error.flatten() }, 400);
    }
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const config = await stub.updateBriefingSettings(parsed.data, session.email);
    return c.json({ ok: true, config });
  });

  api.post("/settings/mode", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);
    if (session.role !== "admin") return c.json({ error: ADMIN_ONLY }, 403);

    const body = (await c.req.json().catch(() => ({}))) as { mode?: string };
    const mode = body.mode?.toLowerCase();
    if (mode !== "strict" && mode !== "smart" && mode !== "relaxed") {
      return c.json({ error: "Invalid mode. Use strict | smart | relaxed." }, 400);
    }
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const cfg = await stub.setApprovalMode(mode as ApprovalMode, session.email);
    return c.json({ ok: true, approval_mode: cfg.approvalMode });
  });

  api.post("/settings/primary-channel", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const body = (await c.req.json().catch(() => ({}))) as {
      channel?: string | null;
      personId?: string;
    };
    const rawChannel = body.channel === null || body.channel === "" ? null : body.channel?.toLowerCase();
    if (
      rawChannel !== null &&
      rawChannel !== "app" &&
      rawChannel !== "telegram" &&
      rawChannel !== "none"
    ) {
      return c.json(
        { error: "Invalid channel. Use app | telegram | none (or null for default)." },
        400
      );
    }

    const requestedPerson = body.personId?.trim();
    const selfPerson = session.personId?.trim();
    if (
      requestedPerson &&
      (!selfPerson ||
        normalizeCanonicalNodeId(requestedPerson, "Person") !==
          normalizeCanonicalNodeId(selfPerson, "Person")) &&
      session.role !== "admin"
    ) {
      return c.json({ error: ADMIN_ONLY }, 403);
    }

    const targetRaw = requestedPerson || selfPerson;
    if (!targetRaw) {
      return c.json(
        { error: "Your account is not linked to a household member yet." },
        400
      );
    }
    const targetPersonId = normalizeCanonicalNodeId(targetRaw, "Person");
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const current = await stub.getHouseholdConfig();
    const linkedChannels = [
      ...new Set(
        current.recipients
          .filter(
            (r) =>
              (r.channel === "app" ||
                (r.channel === "telegram" && !r.recipientId.startsWith("-"))) &&
              r.personId &&
              normalizeCanonicalNodeId(r.personId, "Person") === targetPersonId
          )
          .map((r) => r.channel as "app" | "telegram")
      ),
    ];

    if (
      (rawChannel === "app" || rawChannel === "telegram") &&
      !linkedChannels.includes(rawChannel)
    ) {
      return c.json(
        { error: `${rawChannel} is not linked for this household member.` },
        400
      );
    }

    const updated = await stub.setMemberPrimaryChannel(
      targetPersonId,
      rawChannel as PrimaryChannelChoice | null,
      session.email
    );
    return c.json({
      ok: true,
      primaryChannel: updated.primaryChannels?.[targetPersonId] ?? null,
      linkedChannels,
    });
  });

  api.get("/email", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const [routes, allowlist, recentEmails] = await Promise.all([
      listEmailRoutesForFamily(c.env, session.familyId),
      stub.listEmailAllowlist(),
      stub.listRecentIngestedEmails(20),
    ]);
    return c.json({ familyId: session.familyId, routes, allowlist, recentEmails });
  });

  api.post("/email/allowlist", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);
    if (session.role !== "admin") return c.json({ error: ADMIN_ONLY }, 403);

    const body = (await c.req.json().catch(() => ({}))) as { pattern?: string; label?: string };
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const added = await stub.addEmailAllowlistEntry(body.pattern ?? "", session.email, body.label);
    if (!added.ok) return c.json({ error: added.error }, 400);
    return c.json({ ok: true, entry: added.entry });
  });

  api.delete("/email/allowlist/:pattern", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);
    if (session.role !== "admin") return c.json({ error: ADMIN_ONLY }, 403);

    const pattern = decodeURIComponent(c.req.param("pattern"));
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const res = await stub.removeEmailAllowlistEntry(pattern, session.email);
    return c.json({ ok: true, removed: res.removed }, res.removed ? 200 : 404);
  });

  api.post("/ai-config", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);
    if (session.role !== "admin") return c.json({ error: ADMIN_ONLY }, 403);

    const body = (await c.req.json().catch(() => ({}))) as {
      provider?: string;
      model?: string;
      visionModel?: string | null;
      backgroundModel?: string | null;
      apiKey?: string;
      baseUrl?: string;
      headers?: unknown;
    };
    const provider = body.provider?.toLowerCase();
    if (
      provider !== "google" &&
      provider !== "anthropic" &&
      provider !== "openai" &&
      provider !== "openrouter" &&
      provider !== "ollama"
    ) {
      return c.json({ error: "Invalid provider." }, 400);
    }
    let headers: Record<string, string> | undefined;
    if (body.headers !== undefined && body.headers !== null) {
      const checked = validateAiHeaders(body.headers);
      if (!checked.ok) return c.json({ error: checked.error }, 400);
      headers = checked.headers;
    }
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const saved = await stub.setAiConfig({
      provider: provider as AiProviderName,
      model: body.model,
      ...(body.visionModel !== undefined ? { visionModel: body.visionModel } : {}),
      ...(body.backgroundModel !== undefined ? { backgroundModel: body.backgroundModel } : {}),
      apiKey: body.apiKey,
      baseUrl: body.baseUrl,
      headers,
      updatedBy: session.email,
    });
    if (!saved.ok) return c.json({ error: saved.error }, 400);
    return c.json({ ok: true, config: saved.config });
  });

  api.delete("/ai-config", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);
    if (session.role !== "admin") return c.json({ error: ADMIN_ONLY }, 403);

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const config = await stub.clearAiConfig(session.email);
    return c.json({ ok: true, config });
  });

  api.get("/mcp/tokens", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);
    if (session.role !== "admin") return c.json({ error: ADMIN_ONLY }, 403);

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const tokens = await stub.listMcpTokens(false);
    const origin = new URL(c.req.url).origin;
    return c.json({ familyId: session.familyId, endpointUrl: `${origin}/mcp`, tokens });
  });

  api.post("/mcp/tokens", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);
    if (session.role !== "admin") return c.json({ error: ADMIN_ONLY }, 403);

    const body = (await c.req.json().catch(() => ({}))) as { label?: string; scope?: string };
    const scope: McpTokenScope = body.scope === "read-write" ? "read-write" : "read";
    const minted = await mintMcpToken(c.env, {
      familyId: session.familyId,
      label: body.label?.trim() || "MCP Client",
      scope,
      createdBy: session.email,
      ...(session.personId ? { personId: session.personId } : {}),
    });
    const origin = new URL(c.req.url).origin;
    return c.json({
      ok: true,
      token: minted.token,
      record: minted.record,
      endpointUrl: `${origin}/mcp`,
    });
  });

  api.delete("/mcp/tokens", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);
    if (session.role !== "admin") return c.json({ error: ADMIN_ONLY }, 403);

    const body = (await c.req.json().catch(() => ({}))) as {
      tokenHash?: string;
      tokenPrefix?: string;
    };
    const target = body.tokenHash?.trim() || body.tokenPrefix?.trim() || "";
    if (!target) return c.json({ error: "Missing tokenHash or tokenPrefix" }, 400);
    const res = await revokeMcpTokenByHashOrPrefix(c.env, session.familyId, target, session.email);
    return c.json({ ok: true, revoked: res.revoked }, res.revoked ? 200 : 404);
  });

  // ---- Encryption Vault, Key Rotation, Crypto-Shredding & Self-Service Wipe ----

  // ---- Staff access transparency & consent-based support access ----

  api.get("/security/staff-access", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const [entries, supportGrant] = await Promise.all([
      stub.listStaffAccess(100),
      stub.getSupportGrant(),
    ]);
    return c.json({ entries, supportGrant, hosted: c.env.HOSTED_SERVICE?.trim() === "true" });
  });

  api.post("/security/support-access", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);
    if (session.role !== "admin") return c.json({ error: ADMIN_ONLY }, 403);

    const body = (await c.req.json().catch(() => ({}))) as { hours?: unknown };
    const hours = typeof body.hours === "number" && Number.isFinite(body.hours) ? body.hours : 24;
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const grant = await stub.grantSupportAccess({ grantedBy: session.email, hours });
    await stub.recordStaffAccess({
      actor: session.email,
      action: "Allowed support access",
      detail: `For ${Math.round((grant.expiresAtMs - grant.grantedAtMs) / 3_600_000)} hours`,
    });
    return c.json({ ok: true, supportGrant: grant });
  });

  api.delete("/security/support-access", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);
    if (session.role !== "admin") return c.json({ error: ADMIN_ONLY }, 403);

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const had = await stub.getSupportGrant();
    await stub.revokeSupportAccess();
    if (had) {
      await stub.recordStaffAccess({ actor: session.email, action: "Ended support access" });
    }
    return c.json({ ok: true, supportGrant: null });
  });

  api.get("/security/vault", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);
    if (session.role !== "admin") return c.json({ error: ADMIN_ONLY }, 403);

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const status = await stub.getPublicVaultStatus();
    return c.json({ familyId: session.familyId, ...status });
  });

  api.post("/security/rotate-key", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);
    if (session.role !== "admin") return c.json({ error: ADMIN_ONLY }, 403);

    const body = (await c.req.json().catch(() => ({}))) as {
      reencryptExisting?: boolean;
      pruneRetired?: boolean;
    };
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const rotated = await stub.rotateHouseholdDek(session.email);

    let reencryptedCount = 0;
    let migratedCount = 0;
    let prunedVersions: number[] = [];
    if (body.reencryptExisting) {
      const res = await reencryptHouseholdR2Objects(c.env, {
        familyId: session.familyId,
        actor: session.email,
        pruneRetired: Boolean(body.pruneRetired),
      });
      reencryptedCount = res.reencryptedCount;
      migratedCount = res.migratedCount;
      prunedVersions = res.prunedVersions;
    }

    const vault = await stub.getPublicVaultStatus();
    return c.json({
      ok: true,
      familyId: session.familyId,
      activeVersion: rotated.activeVersion,
      retiredVersions: rotated.retiredVersions,
      fingerprint: rotated.fingerprint,
      reencryptedCount,
      migratedCount,
      prunedVersions,
      vault,
    });
  });

  api.post("/security/migrate-r2", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);
    if (session.role !== "admin") return c.json({ error: ADMIN_ONLY }, 403);

    const body = (await c.req.json().catch(() => ({}))) as { pruneRetired?: boolean };
    const res = await reencryptHouseholdR2Objects(c.env, {
      familyId: session.familyId,
      actor: session.email,
      pruneRetired: Boolean(body.pruneRetired),
    });
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const vault = await stub.getPublicVaultStatus();
    return c.json({ ok: true, familyId: session.familyId, ...res, vault });
  });

  api.post("/security/shred-files", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);
    if (session.role !== "admin") return c.json({ error: ADMIN_ONLY }, 403);

    const body = (await c.req.json().catch(() => ({}))) as { confirm?: string };
    const expected = `SHRED ${session.familyId}`;
    if (body.confirm?.trim() !== expected) {
      return c.json({ error: `Confirmation mismatch. Pass { "confirm": "${expected}" }.` }, 400);
    }
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const { destroyedVersions, shreddedAt } = await stub.shredHouseholdKeyring(session.email);
    const deletedR2Objects = await deleteAllFamilyR2Objects(c.env, session.familyId);
    const affectedDocuments = await stub.markDocumentsShredded(session.email, shreddedAt);
    await stub.recordAudit(
      session.email,
      "shred_r2_vault",
      session.familyId,
      `keys=${destroyedVersions.join(",") || "none"} r2Deleted=${deletedR2Objects} docs=${affectedDocuments}`
    );
    const vault = await stub.getPublicVaultStatus();
    return c.json({
      ok: true,
      familyId: session.familyId,
      destroyedKeyVersions: destroyedVersions,
      deletedR2Objects,
      affectedDocuments,
      shreddedAt,
      vault,
    });
  });

  api.post("/security/wipe-household", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);
    if (session.role !== "admin") return c.json({ error: ADMIN_ONLY }, 403);

    const body = (await c.req.json().catch(() => ({}))) as { confirm?: string };
    const expected = `WIPE ${session.familyId}`;
    if (body.confirm?.trim() !== expected) {
      return c.json({ error: `Confirmation mismatch. Pass { "confirm": "${expected}" }.` }, 400);
    }
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const wiped = await stub.wipeHouseholdData();
    const deletedR2Objects = await deleteAllFamilyR2Objects(c.env, session.familyId);
    const deletedKvKeys = await purgeFamilyKvEntries(c.env, session.familyId, wiped.kvKeys);
    return c.json({
      ok: true,
      familyId: session.familyId,
      destroyedKeyVersions: wiped.destroyedVersions,
      tablesCleared: wiped.tablesCleared,
      deletedR2Objects,
      deletedKvKeys,
    });
  });

  // Register shared Chat endpoints (/chat/history, /chat/message, /chat/actions/*, /chat/undo/*)
  registerFamilyChatRoutes(api, {
    agent: options?.agent,
    fileSkills: options?.fileSkills,
  });
  registerBackupRoutes(api, options);
  registerDocumentRoutes(api);

  // Mount auth + the single-tenant family API on `/api/mobile/*` (web PWA and mobile app).
  const mobileRouter = new Hono<{ Bindings: KinbrainEnv }>();
  mobileRouter.route(
    "/auth",
    createMobileAuthRoutes({
      emailSender: options?.emailSender,
      now: options?.now,
    })
  );
  mobileRouter.route("/", api);
  app.route("/api/mobile", mobileRouter);
}
