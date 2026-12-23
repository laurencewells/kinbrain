import type { KinbrainEnv } from "../env";

export type MemberRole = "admin" | "member" | "child";
export type MemberStatus = "active" | "revoked";

export interface RoutingRecord {
  familyId: string;
  role: MemberRole;
  status: MemberStatus;
  label?: string;
  actorId?: string;
  personId?: string;
  email?: string;
  pairedAt?: string;
  approvedBy?: string;
}

export interface PairingRequestRecord {
  code: string;
  routingKey: string;
  channel: string;
  senderId: string;
  senderName: string;
  actorId?: string;
  requestedFamilyId?: string;
  createdAt: string;
}

export interface InviteCodeRecord {
  code: string;
  familyId: string;
  role: MemberRole;
  createdBy: string;
  createdAt: string;
}

export interface PortalUserRecord {
  email: string;
  familyId: string;
  role: "admin" | "member";
  status: MemberStatus;
  label?: string;
  /** The household Person this portal user is (their personal projects are theirs only). */
  personId?: string;
  createdAt: string;
  createdBy?: string;
}

export type RoutingResolution =
  | { allowed: true; record: RoutingRecord }
  | { allowed: false; reason: "unrouted" | "revoked"; record?: RoutingRecord };

export const PAIRING_CODE_TTL_SECONDS = 15 * 60;
const PAIRING_RATE_LIMIT_MAX = 3;
const PAIRING_RATE_LIMIT_TTL_SECONDS = 60 * 60;
const PAIR_CODE_PREFIX = "pair_code:";
const INVITE_CODE_PREFIX = "invite_code:";
const PAIR_RL_PREFIX = "pair_rl:";
const PORTAL_USER_PREFIX = "portal:";

const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

/**
 * Generates an unambiguous, cryptographically random short code such as `KINBRAIN-7K2M9Q`.
 */
export function generateShortCode(prefix = "KINBRAIN", length = 6): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let suffix = "";
  for (let i = 0; i < length; i++) {
    suffix += CODE_ALPHABET[bytes[i]! % CODE_ALPHABET.length];
  }
  return `${prefix}-${suffix}`;
}

/**
 * Parses a `USER_ROUTING` KV value. Supports both legacy plain string values
 * (e.g. `"hartley"` -> `{ familyId: "hartley", role: "admin", status: "active" }`)
 * and structured JSON membership records.
 */
export function parseRoutingValue(raw: string | null): RoutingRecord | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as Partial<RoutingRecord>;
      if (typeof parsed.familyId === "string" && parsed.familyId.trim().length > 0) {
        const role: MemberRole =
          parsed.role === "admin" ||
          parsed.role === "member" ||
          parsed.role === "child"
            ? parsed.role
            : "member";
        const status: MemberStatus =
          parsed.status === "revoked" ? "revoked" : "active";
        return {
          familyId: parsed.familyId.trim(),
          role,
          status,
          ...(parsed.label ? { label: parsed.label } : {}),
          ...(parsed.actorId ? { actorId: parsed.actorId } : {}),
          ...(parsed.personId ? { personId: parsed.personId } : {}),
          ...(parsed.email ? { email: parsed.email } : {}),
          ...(parsed.pairedAt ? { pairedAt: parsed.pairedAt } : {}),
          ...(parsed.approvedBy ? { approvedBy: parsed.approvedBy } : {}),
        };
      }
    } catch {
      return null;
    }
  }

  // Legacy plain string format: `"hartley"`
  return {
    familyId: trimmed,
    role: "admin",
    status: "active",
  };
}

/**
 * Resolves membership for an incoming channel routing key (e.g. `telegram:<chatId>`).
 * Optionally checks a distinct human `actorRoutingKey` (for group chats) so an
 * explicitly revoked individual is blocked even inside a linked family group.
 */
export async function resolveRoutingMembership(
  env: KinbrainEnv,
  routingKey: string,
  actorRoutingKey?: string
): Promise<RoutingResolution> {
  const raw = await env.USER_ROUTING.get(routingKey);
  const record = parseRoutingValue(raw);
  if (!record) {
    return { allowed: false, reason: "unrouted" };
  }
  if (record.status === "revoked") {
    return { allowed: false, reason: "revoked", record };
  }

  if (actorRoutingKey && actorRoutingKey !== routingKey) {
    const actorRaw = await env.USER_ROUTING.get(actorRoutingKey);
    const actorRecord = parseRoutingValue(actorRaw);
    if (actorRecord && actorRecord.status === "revoked") {
      return { allowed: false, reason: "revoked", record: actorRecord };
    }
    if (actorRecord && actorRecord.familyId === record.familyId) {
      return {
        allowed: true,
        record: { ...record, role: actorRecord.role, actorId: actorRecord.actorId },
      };
    }
  }

  return { allowed: true, record };
}

/**
 * Persists a structured membership record to `USER_ROUTING` KV.
 */
export async function putRoutingMembership(
  env: KinbrainEnv,
  routingKey: string,
  record: RoutingRecord
): Promise<void> {
  await env.USER_ROUTING.put(routingKey, JSON.stringify(record));
}

export async function deleteRoutingMembership(
  env: KinbrainEnv,
  routingKey: string
): Promise<void> {
  await env.USER_ROUTING.delete(routingKey);
}

/**
 * Defense-in-depth tenant isolation check for R2 object keys.
 * Prevents path traversal or cross-family R2 reads via crafted Document metadata.
 */
export function assertFamilyR2Key(r2Key: string, familyId: string): boolean {
  if (!r2Key || !familyId) return false;
  if (r2Key.includes("..") || r2Key.includes("\\") || r2Key.startsWith("/")) {
    return false;
  }
  return r2Key.startsWith(`${familyId}/`);
}

/**
 * Hermes-style DM pairing handshake: lets an unknown user request access
 * with a short expiring code (strictly rate-limited, 0 AI tokens burned).
 */
export async function createPairingRequest(
  env: KinbrainEnv,
  input: {
    routingKey: string;
    channel: string;
    senderId: string;
    senderName: string;
    actorId?: string;
    requestedFamilyId?: string;
  }
): Promise<
  | { ok: true; request: PairingRequestRecord }
  | { ok: false; error: string }
> {
  const rlKey = `${PAIR_RL_PREFIX}${input.routingKey}`;
  const currentCount = Number((await env.USER_ROUTING.get(rlKey)) ?? "0");
  if (Number.isFinite(currentCount) && currentCount >= PAIRING_RATE_LIMIT_MAX) {
    return {
      ok: false,
      error: "Too many pairing requests. Please try again later.",
    };
  }

  await env.USER_ROUTING.put(rlKey, String((Number.isFinite(currentCount) ? currentCount : 0) + 1), {
    expirationTtl: PAIRING_RATE_LIMIT_TTL_SECONDS,
  });

  const code = generateShortCode("KINBRAIN", 6);
  const request: PairingRequestRecord = {
    code,
    routingKey: input.routingKey,
    channel: input.channel,
    senderId: input.senderId,
    senderName: input.senderName,
    ...(input.actorId ? { actorId: input.actorId } : {}),
    ...(input.requestedFamilyId
      ? { requestedFamilyId: input.requestedFamilyId }
      : {}),
    createdAt: new Date().toISOString(),
  };

  await env.USER_ROUTING.put(
    `${PAIR_CODE_PREFIX}${code}`,
    JSON.stringify(request),
    { expirationTtl: PAIRING_CODE_TTL_SECONDS }
  );

  return { ok: true, request };
}

export async function getPairingRequest(
  env: KinbrainEnv,
  rawCode: string
): Promise<PairingRequestRecord | null> {
  const code = rawCode.trim().toUpperCase();
  if (!code) return null;
  const raw = await env.USER_ROUTING.get(`${PAIR_CODE_PREFIX}${code}`);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as PairingRequestRecord;
  } catch {
    return null;
  }
}

export async function approvePairingCode(
  env: KinbrainEnv,
  rawCode: string,
  familyId: string,
  role: MemberRole,
  approvedBy: string
): Promise<
  | { ok: true; request: PairingRequestRecord; membership: RoutingRecord }
  | { ok: false; error: string }
> {
  const code = rawCode.trim().toUpperCase();
  const request = await getPairingRequest(env, code);
  if (!request) {
    return { ok: false, error: "Pairing code is invalid or expired." };
  }

  const membership: RoutingRecord = {
    familyId,
    role,
    status: "active",
    label: request.senderName,
    ...(request.actorId ? { actorId: request.actorId } : {}),
    pairedAt: new Date().toISOString(),
    approvedBy,
  };

  await putRoutingMembership(env, request.routingKey, membership);
  await env.USER_ROUTING.delete(`${PAIR_CODE_PREFIX}${code}`);
  return { ok: true, request, membership };
}

export async function rejectPairingCode(
  env: KinbrainEnv,
  rawCode: string
): Promise<PairingRequestRecord | null> {
  const code = rawCode.trim().toUpperCase();
  const request = await getPairingRequest(env, code);
  if (!request) return null;
  await env.USER_ROUTING.delete(`${PAIR_CODE_PREFIX}${code}`);
  return request;
}

/**
 * Admin-initiated one-time invite code (15 min TTL) for `/join <CODE>`.
 */
export async function createInviteCode(
  env: KinbrainEnv,
  input: { familyId: string; role: MemberRole; createdBy: string }
): Promise<InviteCodeRecord> {
  const code = generateShortCode("JOIN", 6);
  const record: InviteCodeRecord = {
    code,
    familyId: input.familyId,
    role: input.role,
    createdBy: input.createdBy,
    createdAt: new Date().toISOString(),
  };

  await env.USER_ROUTING.put(
    `${INVITE_CODE_PREFIX}${code}`,
    JSON.stringify(record),
    { expirationTtl: PAIRING_CODE_TTL_SECONDS }
  );

  return record;
}

/**
 * Deletes an active one-time invite code belonging to `familyId`.
 */
export async function deleteInviteCode(
  env: KinbrainEnv,
  rawCode: string,
  familyId: string
): Promise<boolean> {
  const code = rawCode.trim().toUpperCase();
  if (!code) return false;
  const key = `${INVITE_CODE_PREFIX}${code}`;
  const raw = await env.USER_ROUTING.get(key);
  if (!raw) return false;
  try {
    const parsed = JSON.parse(raw) as Partial<InviteCodeRecord>;
    if (parsed.familyId !== familyId) return false;
  } catch {
    return false;
  }
  await env.USER_ROUTING.delete(key);
  return true;
}

export async function redeemInviteCode(
  env: KinbrainEnv,
  rawCode: string,
  input: { routingKey: string; senderName: string; actorId?: string }
): Promise<
  | { ok: true; invite: InviteCodeRecord; membership: RoutingRecord }
  | { ok: false; error: string }
> {
  const code = rawCode.trim().toUpperCase();
  if (!code) {
    return { ok: false, error: "Please provide an invite code, e.g. /join JOIN-XXXXXX." };
  }

  const raw = await env.USER_ROUTING.get(`${INVITE_CODE_PREFIX}${code}`);
  if (!raw) {
    return { ok: false, error: "Invite code is invalid or expired." };
  }

  let invite: InviteCodeRecord;
  try {
    invite = JSON.parse(raw) as InviteCodeRecord;
  } catch {
    return { ok: false, error: "Invite code is corrupted." };
  }

  const membership: RoutingRecord = {
    familyId: invite.familyId,
    role: invite.role,
    status: "active",
    label: input.senderName,
    ...(input.actorId ? { actorId: input.actorId } : {}),
    pairedAt: new Date().toISOString(),
    approvedBy: invite.createdBy,
  };

  await putRoutingMembership(env, input.routingKey, membership);
  await env.USER_ROUTING.delete(`${INVITE_CODE_PREFIX}${code}`);
  return { ok: true, invite, membership };
}

/**
 * Lists all routing memberships and pending pairing/invite codes in `USER_ROUTING`
 * for the Cloudflare Access Admin Panel.
 */
export async function listRoutingDirectory(env: KinbrainEnv): Promise<{
  memberships: Array<{ key: string; record: RoutingRecord }>;
  pendingPairings: PairingRequestRecord[];
  activeInvites: InviteCodeRecord[];
}> {
  const memberships: Array<{ key: string; record: RoutingRecord }> = [];
  const pendingPairings: PairingRequestRecord[] = [];
  const activeInvites: InviteCodeRecord[] = [];

  // Read every page: other records (e.g. beta sign-ups) share the namespace and sort first.
  const keys: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.USER_ROUTING.list({ cursor });
    for (const k of page.keys) keys.push(k.name);
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);

  for (const name of keys) {
    const item = { name };
    if (
      item.name.startsWith("beta:") ||
      item.name.startsWith("beta-rl:") ||
      item.name.startsWith(PAIR_RL_PREFIX) ||
      item.name.startsWith("calfeed:") ||
      item.name.startsWith("mcp:") ||
      item.name.startsWith(PORTAL_USER_PREFIX) ||
      item.name.startsWith("mobile_otp:") ||
      item.name.startsWith("mobile_otp_rl:") ||
      item.name.startsWith("mobile_session:")
    ) {
      continue;
    }
    const raw = await env.USER_ROUTING.get(item.name);
    if (!raw) continue;

    if (item.name.startsWith(PAIR_CODE_PREFIX)) {
      try {
        pendingPairings.push(JSON.parse(raw) as PairingRequestRecord);
      } catch {
        // ignore malformed entry
      }
      continue;
    }

    if (item.name.startsWith(INVITE_CODE_PREFIX)) {
      try {
        activeInvites.push(JSON.parse(raw) as InviteCodeRecord);
      } catch {
        // ignore malformed entry
      }
      continue;
    }

    const parsed = parseRoutingValue(raw);
    if (parsed) {
      memberships.push({ key: item.name, record: parsed });
    }
  }

  return { memberships, pendingPairings, activeInvites };
}

/**
 * Lists all active inbound `email:<address>` routing entries mapped to a specific household.
 */
export async function listEmailRoutesForFamily(
  env: KinbrainEnv,
  familyId: string
): Promise<Array<{ address: string; label?: string; pairedAt?: string }>> {
  const listed = await env.USER_ROUTING.list({ prefix: "email:", limit: 200 });
  const routes: Array<{ address: string; label?: string; pairedAt?: string }> = [];

  for (const item of listed.keys) {
    const raw = await env.USER_ROUTING.get(item.name);
    const parsed = parseRoutingValue(raw);
    if (
      parsed &&
      parsed.status === "active" &&
      parsed.familyId === familyId
    ) {
      routes.push({
        address: item.name.slice("email:".length),
        ...(parsed.label ? { label: parsed.label } : {}),
        ...(parsed.pairedAt ? { pairedAt: parsed.pairedAt } : {}),
      });
    }
  }

  return routes.sort((a, b) => a.address.localeCompare(b.address));
}

/**
 * Purges ALL `USER_ROUTING` KV entries belonging to a specific household
 * (memberships, inbound email routes, active invites, pending pairings,
 * calendar feed tokens, MCP tokens, and associated pairing rate-limit counters).
 */
export async function purgeFamilyKvEntries(
  env: KinbrainEnv,
  familyId: string,
  /** Keys the household already knows it owns (from `wipeHouseholdData`). */
  knownKeys: readonly string[] = []
): Promise<number> {
  let cursor: string | undefined;
  let deleted = 0;
  const deletedRoutingKeys: string[] = [];

  // Delete the known keys directly: list() below may not show recently written ones yet.
  const handled = new Set<string>();
  for (const name of knownKeys) {
    if (handled.has(name)) continue;
    handled.add(name);
    const raw = await env.USER_ROUTING.get(name);
    if (!raw) continue;
    try {
      if ((JSON.parse(raw) as { familyId?: string })?.familyId !== familyId) continue;
    } catch {
      continue;
    }
    await env.USER_ROUTING.delete(name);
    deleted++;
  }

  while (true) {
    const listed = await env.USER_ROUTING.list({
      limit: 1000,
      ...(cursor ? { cursor } : {}),
    });

    for (const item of listed.keys) {
      const name = item.name;
      if (handled.has(name)) continue;
      if (
        name.startsWith(PAIR_RL_PREFIX) ||
        name.startsWith("mobile_otp:") ||
        name.startsWith("mobile_otp_rl:")
      ) {
        continue;
      }

      const raw = await env.USER_ROUTING.get(name);
      if (!raw) continue;

      let belongsToFamily = false;

      if (
        name.startsWith("calfeed:") ||
        name.startsWith("mcp:") ||
        name.startsWith(INVITE_CODE_PREFIX) ||
        name.startsWith(PORTAL_USER_PREFIX) ||
        name.startsWith("mobile_session:")
      ) {
        try {
          const parsed = JSON.parse(raw) as { familyId?: string };
          belongsToFamily = parsed?.familyId === familyId;
        } catch {
          belongsToFamily = false;
        }
      } else if (name.startsWith(PAIR_CODE_PREFIX)) {
        try {
          const parsed = JSON.parse(raw) as { requestedFamilyId?: string };
          belongsToFamily = parsed?.requestedFamilyId === familyId;
        } catch {
          belongsToFamily = false;
        }
      } else {
        const parsed = parseRoutingValue(raw);
        if (parsed && parsed.familyId === familyId) {
          belongsToFamily = true;
          deletedRoutingKeys.push(name);
        }
      }

      if (belongsToFamily) {
        await env.USER_ROUTING.delete(name);
        deleted++;
      }
    }

    if (listed.list_complete || !listed.cursor) {
      break;
    }
    cursor = listed.cursor;
  }

  for (const rk of deletedRoutingKeys) {
    await env.USER_ROUTING.delete(`${PAIR_RL_PREFIX}${rk}`);
  }

  return deleted;
}

export function normalizePortalEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export async function putPortalUser(
  env: KinbrainEnv,
  input: {
    email: string;
    familyId: string;
    role?: "admin" | "member";
    status?: MemberStatus;
    label?: string;
    createdBy?: string;
    /** undefined keeps the existing link; null removes it. */
    personId?: string | null;
  }
): Promise<PortalUserRecord> {
  const email = normalizePortalEmail(input.email);
  const existing = await getPortalUser(env, email);
  const record: PortalUserRecord = {
    email,
    familyId: input.familyId.trim(),
    role: input.role === "member" ? "member" : "admin",
    status: input.status === "revoked" ? "revoked" : "active",
    ...(input.label?.trim() ? { label: input.label.trim() } : existing?.label ? { label: existing.label } : {}),
    ...(input.personId === null
      ? {}
      : input.personId
        ? { personId: input.personId }
        : existing?.personId && existing.familyId === input.familyId.trim()
          ? { personId: existing.personId }
          : {}),
    createdAt: existing?.createdAt ?? new Date().toISOString(),
    ...(input.createdBy ? { createdBy: input.createdBy } : existing?.createdBy ? { createdBy: existing.createdBy } : {}),
  };
  await env.USER_ROUTING.put(`${PORTAL_USER_PREFIX}${email}`, JSON.stringify(record));
  return record;
}

export async function getPortalUser(
  env: KinbrainEnv,
  rawEmail: string
): Promise<PortalUserRecord | null> {
  const email = normalizePortalEmail(rawEmail);
  if (!email) return null;
  const raw = await env.USER_ROUTING.get(`${PORTAL_USER_PREFIX}${email}`);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PortalUserRecord>;
    if (!parsed || typeof parsed.familyId !== "string" || !parsed.familyId.trim()) {
      return null;
    }
    return {
      email,
      familyId: parsed.familyId.trim(),
      role: parsed.role === "member" ? "member" : "admin",
      status: parsed.status === "revoked" ? "revoked" : "active",
      ...(parsed.label ? { label: parsed.label } : {}),
      ...(typeof parsed.personId === "string" && parsed.personId ? { personId: parsed.personId } : {}),
      createdAt: parsed.createdAt ?? new Date().toISOString(),
      ...(parsed.createdBy ? { createdBy: parsed.createdBy } : {}),
    };
  } catch {
    return null;
  }
}

export async function deletePortalUser(
  env: KinbrainEnv,
  rawEmail: string
): Promise<boolean> {
  const email = normalizePortalEmail(rawEmail);
  if (!email) return false;
  const existing = await getPortalUser(env, email);
  if (!existing) return false;
  await env.USER_ROUTING.delete(`${PORTAL_USER_PREFIX}${email}`);
  return true;
}

export async function listPortalUsers(
  env: KinbrainEnv,
  familyIdFilter?: string
): Promise<PortalUserRecord[]> {
  const listed = await env.USER_ROUTING.list({
    prefix: PORTAL_USER_PREFIX,
    limit: 500,
  });
  const users: PortalUserRecord[] = [];
  for (const item of listed.keys) {
    const email = item.name.slice(PORTAL_USER_PREFIX.length);
    const rec = await getPortalUser(env, email);
    if (!rec) continue;
    if (familyIdFilter && rec.familyId !== familyIdFilter) continue;
    users.push(rec);
  }
  return users.sort((a, b) => a.email.localeCompare(b.email));
}

/**
 * Lists channel memberships, active invites, and portal users strictly for a
 * single household (never exposes other families).
 */
export async function listFamilyDirectory(
  env: KinbrainEnv,
  familyId: string
): Promise<{
  members: Array<{ key: string; record: RoutingRecord }>;
  invites: InviteCodeRecord[];
  portalUsers: PortalUserRecord[];
}> {
  const [dir, portalUsers] = await Promise.all([
    listRoutingDirectory(env),
    listPortalUsers(env, familyId),
  ]);
  return {
    members: dir.memberships.filter(
      (m) => m.record.familyId === familyId && !m.key.startsWith("email:")
    ),
    invites: dir.activeInvites.filter((i) => i.familyId === familyId),
    portalUsers,
  };
}
