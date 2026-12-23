import type { KinbrainEnv } from "../env";
import type { KinbrainDO } from "../KinbrainDO";
import {
  listFamilyDirectory,
  putPortalUser,
  putRoutingMembership,
} from "./routing";

/**
 * Carries person merges the household's Durable Object has recorded into the
 * KV records it cannot reach itself: chat memberships and app sign-ins. Cheap
 * when there is nothing new (one DO call); returns how many records changed.
 */
export async function syncPersonMergesToRouting(
  env: KinbrainEnv,
  familyId: string,
  stub: DurableObjectStub<KinbrainDO>
): Promise<number> {
  try {
    return await syncOnce(env, familyId, stub);
  } catch (err) {
    // Never fail the request it rides on; the merge stays pending and retries later.
    console.warn("person merge catch-up failed", familyId, err);
    return 0;
  }
}

async function syncOnce(
  env: KinbrainEnv,
  familyId: string,
  stub: DurableObjectStub<KinbrainDO>
): Promise<number> {
  const pending = await stub.listPersonMerges({ pendingRoutingOnly: true });
  if (pending.length === 0) return 0;
  const all = await stub.listPersonMerges();
  const canonical = new Map(all.map((m) => [m.duplicateId, m.canonicalId] as const));

  const dir = await listFamilyDirectory(env, familyId);
  let changed = 0;
  for (const m of dir.members) {
    const next = m.record.personId ? canonical.get(m.record.personId) : undefined;
    if (!next) continue;
    await putRoutingMembership(env, m.key, { ...m.record, personId: next });
    changed++;
  }
  for (const u of dir.portalUsers) {
    const next = u.personId ? canonical.get(u.personId) : undefined;
    if (!next) continue;
    await putPortalUser(env, {
      email: u.email,
      familyId: u.familyId,
      role: u.role,
      status: u.status,
      personId: next,
    });
    changed++;
  }
  await stub.markPersonMergesRoutingSynced(pending);
  return changed;
}
