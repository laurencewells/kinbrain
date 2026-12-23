import type { KinbrainEnv } from "../env";
import {
  CALENDAR_KINDS,
  type CalendarFeedTokenRecord,
  type CalendarKind,
} from "./types";

const CALFEED_KV_PREFIX = "calfeed:";
/** Stored ids are `h:<sha256 hex>` of the token; the token itself is never a key. */
const HASHED_ID_PREFIX = "h:";

/**
 * The stored id of a feed token: `h:<sha256 hex>`. KV keys and the household's
 * `calendar_feed_tokens.token` column hold this, never the token, so neither a
 * KV listing nor a database read gives out a working subscription link.
 */
export async function calendarFeedTokenId(token: string): Promise<string> {
  const clean = token.trim();
  if (clean.startsWith(HASHED_ID_PREFIX)) return clean;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(clean));
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  return `${HASHED_ID_PREFIX}${hex}`;
}

function kvRecord(record: CalendarFeedTokenRecord): string {
  const { token: _token, ...rest } = record;
  return JSON.stringify(rest);
}
const VALID_KINDS = new Set<string>(CALENDAR_KINDS);

function generateOpaqueToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const b of bytes) {
    binary += String.fromCharCode(b);
  }
  const b64 = btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
  return `cal_${b64}`;
}

export function parseKindsQueryParam(raw?: string | null): CalendarKind[] | undefined {
  if (!raw?.trim()) return undefined;
  const parsed = raw
    .split(",")
    .map((k) => k.trim().toLowerCase())
    .filter((k): k is CalendarKind => VALID_KINDS.has(k));
  return parsed.length > 0 ? Array.from(new Set(parsed)) : undefined;
}

/**
 * Security boundary for `.ics` feed query params:
 * Query parameters may ONLY narrow an unscoped token and can NEVER override a
 * token's baked-in `personId` or widen its `kinds` scope.
 */
export function narrowFeedFilter(
  tokenScope: CalendarFeedTokenRecord,
  query: { personId?: string; kinds?: CalendarKind[] }
): { personId?: string; kinds?: CalendarKind[] } {
  const personId = tokenScope.personId ?? (query.personId?.trim() || undefined);

  let kinds: CalendarKind[] | undefined;
  if (tokenScope.kinds && tokenScope.kinds.length > 0) {
    if (query.kinds && query.kinds.length > 0) {
      const allowed = new Set(tokenScope.kinds);
      const intersected = query.kinds.filter((k) => allowed.has(k));
      // Never widen; if query requested only disallowed kinds, stay strictly within tokenScope.kinds.
      kinds = intersected.length > 0 ? intersected : [...tokenScope.kinds];
    } else {
      kinds = [...tokenScope.kinds];
    }
  } else if (query.kinds && query.kinds.length > 0) {
    kinds = [...query.kinds];
  }

  return {
    ...(personId ? { personId } : {}),
    ...(kinds ? { kinds } : {}),
  };
}

export async function mintCalendarFeedToken(
  env: KinbrainEnv,
  input: {
    familyId: string;
    label: string;
    personId?: string;
    kinds?: CalendarKind[];
    createdBy: string;
  }
): Promise<CalendarFeedTokenRecord> {
  const token = generateOpaqueToken();
  const record: CalendarFeedTokenRecord = {
    token,
    familyId: input.familyId,
    label: input.label.trim() || "Family Calendar",
    ...(input.personId?.trim() ? { personId: input.personId.trim() } : {}),
    ...(input.kinds && input.kinds.length > 0
      ? { kinds: Array.from(new Set(input.kinds)) }
      : {}),
    createdBy: input.createdBy,
    createdAt: new Date().toISOString(),
    revoked: false,
  };

  await env.USER_ROUTING.put(
    `${CALFEED_KV_PREFIX}${await calendarFeedTokenId(token)}`,
    kvRecord(record)
  );

  const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName(input.familyId));
  await stub.saveCalendarFeedToken(record);

  return record;
}

export async function resolveCalendarFeedToken(
  env: KinbrainEnv,
  token: string
): Promise<CalendarFeedTokenRecord | null> {
  const clean = token.trim();
  if (!clean.startsWith("cal_") || clean.length < 16) return null;

  const raw = await env.USER_ROUTING.get(`${CALFEED_KV_PREFIX}${await calendarFeedTokenId(clean)}`);
  if (!raw) return null;

  try {
    const parsed = JSON.parse(raw) as Omit<CalendarFeedTokenRecord, "token">;
    if (!parsed || !parsed.familyId || parsed.revoked) return null;
    return { ...parsed, token: clean };
  } catch {
    return null;
  }
}

async function deleteFeedKvKeys(env: KinbrainEnv, token: string): Promise<void> {
  await env.USER_ROUTING.delete(`${CALFEED_KV_PREFIX}${await calendarFeedTokenId(token)}`);
}

export async function revokeCalendarFeedToken(
  env: KinbrainEnv,
  token: string,
  familyId: string,
  actor = "admin"
): Promise<boolean> {
  const clean = token.trim();
  if (!clean) return false;

  const existing = await resolveCalendarFeedToken(env, clean);
  if (existing && existing.familyId !== familyId) {
    return false;
  }

  const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName(familyId));
  const doRevoked = await stub.markCalendarFeedTokenRevoked(clean, actor);

  if (existing) {
    await deleteFeedKvKeys(env, clean);
    return true;
  }

  return doRevoked;
}

export async function revokeAllCalendarFeedTokens(
  env: KinbrainEnv,
  familyId: string,
  actor = "admin"
): Promise<number> {
  const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName(familyId));
  const active = await stub.listCalendarFeedTokens(false);
  let count = 0;
  for (const rec of active) {
    await deleteFeedKvKeys(env, rec.token);
    await stub.markCalendarFeedTokenRevoked(rec.token, actor);
    count++;
  }
  return count;
}
