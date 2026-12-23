import { securityHeaders } from "../security/headers";
import { Hono } from "hono";
import { telegramAdapter } from "../adapters/telegram";
import { emailRoutingKey, normalizeEmailAddress } from "../email/ingest";
import type { KinbrainEnv } from "../env";
import {
  isCloudflareAccessConfigured,
  verifyAdminRequest,
} from "../security/cfAccess";
import { parseAllowance } from "../guard/allowance";
import { deleteAllFamilyR2Objects } from "../security/r2Vault";
import {
  createInviteCode,
  deletePortalUser,
  getPortalUser,
  listPortalUsers,
  listRoutingDirectory,
  purgeFamilyKvEntries,
  putPortalUser,
  putRoutingMembership,
  type MemberRole,
  type MemberStatus,
  type PortalUserRecord,
} from "../security/routing";
import { resolveAppName } from "../brand";
import { renderOpsHtml } from "./ui";

const FAMILY_ID_RE = /^[a-z0-9][a-z0-9_-]{1,40}$/;
const EMAIL_SUFFIX_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

function generateShortSuffix(length = 4): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < length; i++) {
    out += EMAIL_SUFFIX_ALPHABET[bytes[i]! % EMAIL_SUFFIX_ALPHABET.length];
  }
  return out;
}

function resolveInboundEmailDomain(env: KinbrainEnv): string {
  const base = env.PUBLIC_BASE_URL?.trim();
  if (base) {
    try {
      const host = new URL(base).hostname.toLowerCase();
      if (host && !host.endsWith(".workers.dev") && host !== "localhost") {
        return host;
      }
    } catch {}
  }
  return "example.com";
}

export function generateUniqueHouseholdEmail(
  familyId: string,
  env: KinbrainEnv
): string {
  const slug = familyId
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24) || "family";
  return `${slug}-${generateShortSuffix(4)}@${resolveInboundEmailDomain(env)}`;
}

/**
 * Dedicated Tenant Operator Worker (`kinbrain-ops`, e.g. on `ops.<your-domain>`).
 * Strictly zero-knowledge with respect to private household brains: exposes
 * provisioning, routing metadata, Telegram command sync, and emergency offboarding wipe only.
 */
export function createOpsApp() {
  const app = new Hono<{ Bindings: KinbrainEnv }>();
  app.use("*", securityHeaders);

  app.get("/", async (c) => {
    if (await isCloudflareAccessConfigured(c.env)) {
      const auth = await verifyAdminRequest(c.req.raw, c.env);
      if (!auth.ok) return c.text(auth.error, auth.status);
    }
    return c.html(renderOpsHtml(resolveAppName(c.env)));
  });

  app.get("/ops/api/overview", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const [dir, portalUsers] = await Promise.all([
      listRoutingDirectory(c.env),
      listPortalUsers(c.env),
    ]);

    const familyMap = new Map<
      string,
      {
        familyId: string;
        portalUsers: PortalUserRecord[];
        emailRoutes: string[];
        activeMembers: number;
        revokedMembers: number;
      }
    >();

    const ensure = (fid: string) => {
      let entry = familyMap.get(fid);
      if (!entry) {
        entry = {
          familyId: fid,
          portalUsers: [],
          emailRoutes: [],
          activeMembers: 0,
          revokedMembers: 0,
        };
        familyMap.set(fid, entry);
      }
      return entry;
    };

    for (const pu of portalUsers) {
      ensure(pu.familyId).portalUsers.push(pu);
    }

    const chatMemberships = [];
    for (const m of dir.memberships) {
      const entry = ensure(m.record.familyId);
      if (m.key.startsWith("email:")) {
        if (m.record.status === "active") {
          entry.emailRoutes.push(m.key.slice("email:".length));
        }
      } else {
        chatMemberships.push(m);
        if (m.record.status === "active") entry.activeMembers++;
        else entry.revokedMembers++;
      }
    }

    return c.json({
      actor: auth.actor,
      authMethod: auth.authMethod,
      households: Array.from(familyMap.values()).sort((a, b) =>
        a.familyId.localeCompare(b.familyId)
      ),
      memberships: chatMemberships,
      activeInvites: dir.activeInvites,
    });
  });

  app.post("/ops/api/households", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const body = (await c.req.json().catch(() => ({}))) as {
      familyId?: string;
      adminEmail?: string;
      adminLabel?: string;
      inboundEmail?: string;
    };
    const familyId = body.familyId?.trim().toLowerCase() ?? "";
    if (!FAMILY_ID_RE.test(familyId)) {
      return c.json(
        { error: "Invalid familyId. Use 2-41 lowercase letters, digits, '-' or '_'." },
        400
      );
    }
    const adminEmail = normalizeEmailAddress(body.adminEmail);
    if (!adminEmail) {
      return c.json({ error: "Valid adminEmail is required." }, 400);
    }

    // Check everything before writing anything, so a refused request leaves nothing behind.
    const existingAdmin = await getPortalUser(c.env, adminEmail);
    if (existingAdmin && existingAdmin.familyId !== familyId) {
      return c.json(
        {
          error: `${adminEmail} already signs in to household "${existingAdmin.familyId}". Remove that login first to move them.`,
        },
        409
      );
    }

    let boundInboundEmail: string | undefined;
    const requestedInbound = body.inboundEmail?.trim();
    const candidateInbound = requestedInbound
      ? normalizeEmailAddress(requestedInbound)
      : generateUniqueHouseholdEmail(familyId, c.env);
    if (!candidateInbound) {
      return c.json({ error: "Invalid inboundEmail format." }, 400);
    }

    const existingRoute = await c.env.USER_ROUTING.get(
      emailRoutingKey(candidateInbound)
    );
    if (existingRoute) {
      try {
        const parsed = JSON.parse(existingRoute) as { familyId?: string };
        if (parsed.familyId && parsed.familyId !== familyId) {
          return c.json(
            {
              error: `Inbound email "${candidateInbound}" is already assigned to another household.`,
            },
            409
          );
        }
      } catch {}
    }

    const portalUser = await putPortalUser(c.env, {
      email: adminEmail,
      familyId,
      role: "admin",
      status: "active",
      label: body.adminLabel?.trim() || undefined,
      createdBy: auth.actor,
    });

    await putRoutingMembership(c.env, emailRoutingKey(candidateInbound), {
      familyId,
      role: "member",
      status: "active",
      label: `${familyId} inbox`,
      pairedAt: new Date().toISOString(),
      approvedBy: auth.actor,
    });
    boundInboundEmail = candidateInbound;

    const invite = await createInviteCode(c.env, {
      familyId,
      role: "admin",
      createdBy: auth.actor,
    });
    await logStaffAccess(c.env, familyId, auth.actor, "Set up the household", `Admin: ${adminEmail}`);

    return c.json({
      ok: true,
      familyId,
      portalUser,
      ...(boundInboundEmail ? { inboundEmail: boundInboundEmail } : {}),
      invite,
    });
  });

  app.post("/ops/api/portal-users", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const body = (await c.req.json().catch(() => ({}))) as {
      email?: string;
      familyId?: string;
      role?: "admin" | "member";
      status?: MemberStatus;
      label?: string;
    };
    const email = normalizeEmailAddress(body.email);
    const familyId = body.familyId?.trim().toLowerCase() ?? "";
    if (!email || !familyId) {
      return c.json({ error: "Valid email and familyId are required." }, 400);
    }
    // Moving someone between households is a remove, then a grant: never a silent move.
    const existing = await getPortalUser(c.env, email);
    if (existing && existing.familyId !== familyId) {
      return c.json(
        {
          error: `${email} already signs in to household "${existing.familyId}". Remove that login first to move them.`,
        },
        409
      );
    }

    const portalUser = await putPortalUser(c.env, {
      email,
      familyId,
      role: body.role === "member" ? "member" : "admin",
      status: body.status === "revoked" ? "revoked" : "active",
      label: body.label?.trim() || undefined,
      createdBy: auth.actor,
    });
    if (portalUser.status === "revoked" && c.env.KINBRAIN_DO) {
      const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(familyId));
      await stub.deletePushSubscriptionsForRecipient(`mobile:${email}`).catch(() => {});
    }
    await logStaffAccess(
      c.env,
      familyId,
      auth.actor,
      portalUser.status === "active" ? "Gave app access" : "Turned off app access",
      `${email} (${portalUser.role})`
    );
    return c.json({ ok: true, portalUser });
  });

  app.delete("/ops/api/portal-users/:email", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    let email: string;
    try {
      email = decodeURIComponent(c.req.param("email")).trim();
    } catch {
      return c.json({ error: "Invalid email parameter." }, 400);
    }
    const existing = await getPortalUser(c.env, email);
    const deleted = await deletePortalUser(c.env, email);
    if (deleted && existing) {
      if (c.env.KINBRAIN_DO) {
        const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(existing.familyId));
        await stub
          .deletePushSubscriptionsForRecipient(`mobile:${existing.email}`)
          .catch(() => {});
      }
      await logStaffAccess(c.env, existing.familyId, auth.actor, "Removed app access", existing.email);
    }
    return c.json({ ok: true, deleted }, deleted ? 200 : 404);
  });

  app.post("/ops/api/members", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const body = (await c.req.json().catch(() => ({}))) as {
      routingKey?: string;
      familyId?: string;
      role?: MemberRole;
      status?: MemberStatus;
      label?: string;
    };
    const routingKey = body.routingKey?.trim();
    const familyId = body.familyId?.trim();
    if (!routingKey || !familyId) {
      return c.json({ error: "Missing routingKey or familyId." }, 400);
    }
    const role: MemberRole =
      body.role === "admin" || body.role === "child" ? body.role : "member";
    const status: MemberStatus =
      body.status === "revoked" ? "revoked" : "active";

    await putRoutingMembership(c.env, routingKey, {
      familyId,
      role,
      status,
      ...(body.label?.trim() ? { label: body.label.trim() } : {}),
      pairedAt: new Date().toISOString(),
      approvedBy: auth.actor,
    });
    await logStaffAccess(c.env, familyId, auth.actor, status === "active" ? "Gave chat access" : "Turned off chat access", `${routingKey} (${role})`);
    return c.json({ ok: true, routingKey, familyId, role, status });
  });

  app.post("/ops/api/email-routes", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const body = (await c.req.json().catch(() => ({}))) as {
      address?: string;
      familyId?: string;
      label?: string;
    };
    const address = normalizeEmailAddress(body.address);
    const familyId = body.familyId?.trim();
    if (!address || !familyId) {
      return c.json({ error: "Valid email address and familyId are required." }, 400);
    }

    const existingRoute = await c.env.USER_ROUTING.get(emailRoutingKey(address));
    if (existingRoute) {
      try {
        const parsed = JSON.parse(existingRoute) as { familyId?: string };
        if (parsed.familyId && parsed.familyId !== familyId) {
          return c.json(
            {
              error: `Inbound email "${address}" is already assigned to another household.`,
            },
            409
          );
        }
      } catch {}
    }
    await putRoutingMembership(c.env, emailRoutingKey(address), {
      familyId,
      role: "member",
      status: "active",
      ...(body.label?.trim() ? { label: body.label.trim() } : {}),
      pairedAt: new Date().toISOString(),
      approvedBy: auth.actor,
    });
    await logStaffAccess(c.env, familyId, auth.actor, "Added an inbound email address", address);
    return c.json({ ok: true, address, familyId });
  });

  app.delete("/ops/api/email-routes/:address", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    let rawAddress: string;
    try {
      rawAddress = decodeURIComponent(c.req.param("address"));
    } catch {
      return c.json({ error: "Invalid email address." }, 400);
    }
    const address = normalizeEmailAddress(rawAddress);
    if (!address) return c.json({ error: "Invalid email address." }, 400);
    const existingRoute = await c.env.USER_ROUTING.get(emailRoutingKey(address));
    await c.env.USER_ROUTING.delete(emailRoutingKey(address));
    let routeFamilyId: string | undefined;
    try {
      routeFamilyId = existingRoute ? (JSON.parse(existingRoute) as { familyId?: string }).familyId : undefined;
    } catch {
      routeFamilyId = undefined;
    }
    if (routeFamilyId) {
      await logStaffAccess(c.env, routeFamilyId, auth.actor, "Removed an inbound email address", address);
    }
    return c.json({ ok: true, address });
  });

  app.post("/ops/api/telegram/sync-commands", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const result = await telegramAdapter.syncBotCommands(c.env);
    if (!result.ok) {
      return c.json(
        { error: "TELEGRAM_BOT_TOKEN is not configured on kinbrain-ops." },
        503
      );
    }
    return c.json(result);
  });

  // AI usage and guardrails. Counts only (tokens and calls per day and channel), never content.
  app.get("/ops/api/households/:familyId/usage", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const familyId = c.req.param("familyId").trim();
    if (!familyId) return c.json({ error: "familyId is required." }, 400);
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(familyId));
    const report = await stub.getAiUsageReport({
      nowMs: Date.now(),
      defaultDailyAllowance: parseAllowance(c.env.AI_DAILY_TOKEN_ALLOWANCE),
    });
    return c.json({ familyId, ...report });
  });

  app.post("/ops/api/households/:familyId/guard", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const familyId = c.req.param("familyId").trim();
    if (!familyId) return c.json({ error: "familyId is required." }, 400);
    const body = (await c.req.json().catch(() => ({}))) as {
      dailyTokenAllowance?: unknown;
      paused?: unknown;
    };
    const update: { dailyTokenAllowance?: number | null; paused?: boolean } = {};
    if (body.dailyTokenAllowance !== undefined) {
      if (body.dailyTokenAllowance === null) {
        update.dailyTokenAllowance = null;
      } else if (typeof body.dailyTokenAllowance === "number" && Number.isFinite(body.dailyTokenAllowance) && body.dailyTokenAllowance >= 0) {
        update.dailyTokenAllowance = body.dailyTokenAllowance;
      } else {
        return c.json({ error: "dailyTokenAllowance must be a number of tokens, or null for the default." }, 400);
      }
    }
    if (body.paused !== undefined) {
      if (typeof body.paused !== "boolean") {
        return c.json({ error: "paused must be true or false." }, 400);
      }
      update.paused = body.paused;
    }
    if (Object.keys(update).length === 0) {
      return c.json({ error: "Pass dailyTokenAllowance and/or paused." }, 400);
    }

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(familyId));
    const before = await stub.getGuardSettings();
    const settings = await stub.setGuardSettings(update);
    const changes: string[] = [];
    if (settings.paused !== before.paused) {
      changes.push(settings.paused ? "Paused the household" : "Unpaused the household");
    }
    if (settings.dailyTokenAllowance !== before.dailyTokenAllowance) {
      changes.push(
        settings.dailyTokenAllowance === null
          ? "Daily AI allowance back to the standard amount"
          : settings.dailyTokenAllowance === 0
            ? "Daily AI allowance: no limit"
            : `Daily AI allowance: ${settings.dailyTokenAllowance.toLocaleString("en-GB")} tokens`
      );
    }
    if (changes.length > 0) {
      await stub.recordStaffAccess({ actor: staffActorLabel(auth.actor), action: "Changed AI limits", detail: changes.join("; ") });
    }
    return c.json({ ok: true, familyId, settings });
  });

  // Support view: recent messages, only while a household admin has granted support access in
  // the app. Every view is written to the household's staff-access log.
  app.get("/ops/api/households/:familyId/support", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const familyId = c.req.param("familyId").trim();
    if (!familyId) return c.json({ error: "familyId is required." }, 400);
    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(familyId));
    const grant = await stub.getSupportGrant();
    if (!grant) {
      return c.json(
        { error: "This household hasn't granted support access. A household admin can turn it on in the app under Security." },
        403
      );
    }
    const messages = await stub.listRecentConversationMessages(50);
    await stub.recordStaffAccess({
      actor: staffActorLabel(auth.actor),
      action: "Viewed recent messages (support access)",
      detail: `${messages.length} messages`,
    });
    return c.json({
      familyId,
      grant,
      messages: messages.map((m) => ({
        createdAt: m.created_at,
        channel: m.channel,
        role: m.role,
        senderName: m.sender_name,
        text: m.text,
      })),
    });
  });

  app.post("/ops/api/households/:familyId/wipe", async (c) => {
    const auth = await verifyAdminRequest(c.req.raw, c.env);
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const familyId = c.req.param("familyId").trim();
    const body = (await c.req.json().catch(() => ({}))) as { confirm?: string };
    const expected = `WIPE ${familyId}`;
    if (body.confirm?.trim() !== expected) {
      return c.json(
        { error: `Confirmation mismatch. Pass { "confirm": "${expected}" }.` },
        400
      );
    }

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(familyId));
    const wiped = await stub.wipeHouseholdData();
    const deletedR2Objects = await deleteAllFamilyR2Objects(c.env, familyId);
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

  return app;
}

/** How a staff member is named in a household's log: their Access email, else "Support staff". */
function staffActorLabel(actor: string): string {
  return actor.includes("@") ? actor : "Support staff";
}

/**
 * Writes an entry to the household's own staff-access log, which the household sees in the app.
 * Never fails the ops request it belongs to.
 */
async function logStaffAccess(
  env: KinbrainEnv,
  familyId: string,
  actor: string,
  action: string,
  detail = ""
): Promise<void> {
  try {
    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName(familyId));
    await stub.recordStaffAccess({ actor: staffActorLabel(actor), action, detail });
  } catch (err) {
    console.error("staff access log write failed", familyId, err);
  }
}

const defaultOpsApp = createOpsApp();

export default {
  fetch(request: Request, env: KinbrainEnv, ctx: ExecutionContext) {
    return defaultOpsApp.fetch(request, env, ctx);
  },
};
