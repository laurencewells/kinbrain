import { normalizeCanonicalNodeId, type HouseholdConfig } from "../graph/types";
import { normalizeAllowlistPattern, normalizeEmailAddress, type EmailAllowlistEntry } from "./ingest";

type Recipient = HouseholdConfig["recipients"][number];
type PersonLike = { id: string; props?: Record<string, unknown> | null };

/** Telegram group/supergroup chat ids are negative: never deliver personal cards there. */
const isPersonalChat = (r: Recipient) => !r.recipientId.startsWith("-");

function recipientsForEmail(
  email: string | null,
  recipients: readonly Recipient[],
  people: readonly PersonLike[]
): Recipient[] {
  if (!email) return [];
  const personIds = new Set(
    people
      .filter((p) => typeof p.props?.email === "string" && normalizeEmailAddress(p.props.email as string) === email)
      .map((p) => p.id)
  );
  return recipients.filter((r) => isPersonalChat(r) && r.personId && personIds.has(r.personId));
}

/**
 * One recipient per person: their primary channel when set and registered,
 * else their in-app chat, else whatever they have. Unlike briefings, a "none"
 * preference is not a mute here: the email is theirs, so they still get the reply.
 */
function onePerPerson(
  candidates: Recipient[],
  primaryChannels: HouseholdConfig["primaryChannels"]
): Recipient[] {
  const out: Recipient[] = [];
  const byPerson = new Map<string, Recipient[]>();
  for (const r of candidates) {
    const raw = r.personId?.trim();
    if (!raw) {
      out.push(r);
      continue;
    }
    const key = normalizeCanonicalNodeId(raw, "Person");
    byPerson.set(key, [...(byPerson.get(key) ?? []), r]);
  }
  for (const [personId, recs] of byPerson) {
    const pref = primaryChannels?.[personId];
    const chosen =
      (pref && pref !== "none" ? recs.find((r) => r.channel === pref) : undefined) ??
      recs.find((r) => r.channel === "app") ??
      recs[0];
    if (chosen) out.push(chosen);
  }
  return out;
}

/**
 * Who gets the Confirm/Ignore cards for an inbound email. Only the household
 * member who sent it. When the sender isn't a member (e.g. a school address on
 * the allowlist), the member who allow-listed that sender gets them instead,
 * and failing that the household admins.
 */
export function emailDeliveryTargets(
  from: string,
  recipients: readonly Recipient[],
  people: readonly PersonLike[],
  allowlist: readonly EmailAllowlistEntry[],
  primaryChannels?: HouseholdConfig["primaryChannels"]
): Recipient[] {
  return onePerPerson(candidateTargets(from, recipients, people, allowlist), primaryChannels);
}

function candidateTargets(
  from: string,
  recipients: readonly Recipient[],
  people: readonly PersonLike[],
  allowlist: readonly EmailAllowlistEntry[]
): Recipient[] {
  const sender = normalizeEmailAddress(from);
  const direct = recipientsForEmail(sender, recipients, people);
  if (direct.length > 0) return direct;

  if (sender) {
    const domain = sender.slice(sender.lastIndexOf("@"));
    const entry =
      allowlist.find((e) => normalizeAllowlistPattern(e.pattern) === sender) ??
      allowlist.find((e) => normalizeAllowlistPattern(e.pattern) === domain);
    const owner = recipientsForEmail(normalizeEmailAddress(entry?.added_by), recipients, people);
    if (owner.length > 0) return owner;
  }

  return recipients.filter((r) => isPersonalChat(r) && r.role === "admin");
}
