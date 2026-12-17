import type { HouseholdConfig } from "../graph/types";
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
 * Who gets the Confirm/Ignore cards for an inbound email. Only the household
 * member who sent it. When the sender isn't a member (e.g. a school address on
 * the allowlist), the member who allow-listed that sender gets them instead,
 * and failing that the household admins.
 */
export function emailDeliveryTargets(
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
