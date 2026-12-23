/**
 * Entity resolution evidence beyond the name (after the merge / ask /
 * create-new thresholds of Neo4j's agent-memory; idea only, no code copied).
 *
 * Names are weak evidence: two "Dave"s can be different plumbers, and "Mum"
 * and "Tessa Hartley" can be the same person. Identifiers are strong evidence:
 * a shared email, phone, registration, account number or website means the
 * same thing; two different values of one means different things.
 */

type Props = Record<string, unknown> | undefined;
type EntityLike = { type: string; label: string; props?: Props };

export type IdentifierKind = "email" | "phone" | "registration" | "account" | "website";

const KEYS: Record<IdentifierKind, string[]> = {
  email: ["email", "email_address"],
  phone: ["phone", "phone_number", "mobile", "tel", "telephone"],
  registration: ["registration", "reg", "registration_number", "number_plate"],
  account: ["account_number", "account_no", "customer_number", "policy_number", "membership_number"],
  website: ["website", "url", "web"],
};

function normalise(kind: IdentifierKind, raw: string): string {
  const v = raw.trim().toLowerCase();
  switch (kind) {
    case "email":
      return v;
    case "phone": {
      // UK-friendly: compare the last 10 digits so "+44 7700 900123" == "07700900123".
      const digits = v.replace(/\D/g, "");
      return digits.length >= 7 ? digits.slice(-10) : "";
    }
    case "registration":
    case "account":
      return v.replace(/[^a-z0-9]/g, "");
    case "website":
      return v.replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
  }
}

/** The identifiers an entity carries, by kind. */
export function identifiersOf(entity: EntityLike): Map<IdentifierKind, string> {
  const out = new Map<IdentifierKind, string>();
  const props = entity.props ?? {};
  for (const kind of Object.keys(KEYS) as IdentifierKind[]) {
    for (const key of KEYS[kind]) {
      const raw = props[key];
      if (typeof raw !== "string" && typeof raw !== "number") continue;
      const v = normalise(kind, String(raw));
      if (v.length >= 4) {
        out.set(kind, v);
        break;
      }
    }
  }
  if (entity.type === "Vehicle" && !out.has("registration")) {
    const reg = entity.label.match(/\b[A-Z]{2}\d{2}\s?[A-Z]{3}\b/i)?.[0];
    if (reg) out.set("registration", normalise("registration", reg));
  }
  return out;
}

/**
 * What identifiers say about two entities of the same type: `same` if any
 * identifier matches (a person can change phone but keep their email), else
 * `different` if any identifier both have disagrees, else null (no evidence).
 */
export function identifierEvidence(a: EntityLike, b: EntityLike): { verdict: "same" | "different"; kind: IdentifierKind } | null {
  if (a.type !== b.type) return null;
  const ia = identifiersOf(a);
  const ib = identifiersOf(b);
  let conflict: IdentifierKind | null = null;
  for (const [kind, va] of ia) {
    const vb = ib.get(kind);
    if (!vb) continue;
    if (va === vb) return { verdict: "same", kind };
    conflict ??= kind;
  }
  return conflict ? { verdict: "different", kind: conflict } : null;
}

const KIND_WORDS: Record<IdentifierKind, string> = {
  email: "email address",
  phone: "phone number",
  registration: "registration",
  account: "account number",
  website: "website",
};

export function describeIdentifier(kind: IdentifierKind): string {
  return KIND_WORDS[kind];
}
