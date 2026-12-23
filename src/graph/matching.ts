/**
 * Scored entity matching: for a newly mentioned person/place/organisation,
 * rank the existing ones and decide merge / ask / create.
 *
 * Identifiers decide (a shared one merges, a conflicting one rules a
 * candidate out). Names score: exact name or alias is strong; a first name,
 * a surname with a title or a near-spelling is only partial, which leads to
 * a question unless context (links in the same write) or being the only such
 * candidate makes it clear. See docs/superpowers/specs/2026-12-06-entity-matching-design.md.
 */
import { diceSimilarity, labelsAreTypos } from "./hygiene";
import { PERSON_TITLES, foldAccents, givenNameRelation, middleNamesAgree } from "./names";
import { identifierEvidence } from "./resolution";

export type MatchCandidate = {
  id: string;
  type: string;
  label: string;
  props: Record<string, unknown>;
  updated_at?: string;
  neighborIds?: string[];
  /** A household member (a chat recipient, or their child or partner). */
  household?: boolean;
};
export type MatchMention = { type: string; label: string; props?: Record<string, unknown> };
export type MatchContext = { contextIds: string[]; nowIso: string };
export type Scored = { id: string; label: string; score: number; reasons: string[] };
export type MatchDecision = { decision: "merge" | "ask" | "create"; best?: Scored; ranked: Scored[] };

const MERGE_AT = 0.75;
const ASK_AT = 0.45;
const CLEAR_MARGIN = 0.25;
const STRONG = 0.9;
const TYPO = 0.8;
const PARTIAL = 0.5;
const ONLY_ONE = 0.25;
const PER_CONTEXT_LINK = 0.25;
const MAX_CONTEXT = 0.5;
const RECENT = 0.1;
const RECENT_DAYS = 30;
const TITLES = PERSON_TITLES;

export function normalizeEntityLabel(label: string): string {
  return foldAccents(label)
    .toLowerCase()
    .replace(/^the\s+/, "")
    .replace(/[^a-z0-9]/g, "");
}

function words(label: string): string[] {
  return foldAccents(label)
    .toLowerCase()
    .replace(/['’`]s\b/g, "")
    // Hyphens stay inside a name: "Mary" is not short for "Mary-Jane".
    .split(/[^a-z0-9-]+/)
    .map((w) => w.replace(/^-+|-+$/g, ""))
    .filter(Boolean);
}

export function registrationOf(props: Record<string, unknown> | undefined): string {
  const raw = props?.registration ?? props?.reg ?? props?.registration_number;
  return typeof raw === "string" ? raw.toUpperCase().replace(/[^A-Z0-9]/g, "") : "";
}

/** An account/policy/customer number (5+ digits) from props or the label. */
export function accountNumberOf(label: string, props: Record<string, unknown>): string {
  for (const key of ["account_number", "account_no", "account", "customer_number", "reference", "number", "policy_number"]) {
    const v = props[key];
    if (typeof v === "string" || typeof v === "number") {
      const digits = String(v).replace(/[^A-Za-z0-9]/g, "");
      if (/\d{5,}/.test(digits)) return digits.toUpperCase();
    }
  }
  return label.match(/\b[A-Z]{0,3}-?\d{5,}\b/i)?.[0].replace(/[^A-Za-z0-9]/g, "").toUpperCase() ?? "";
}

/** Other names a node answers to: props.aliases / nickname / also_known_as (string or comma list). */
export function aliasesOf(props: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const key of ["aliases", "alias", "nickname", "nicknames", "also_known_as"]) {
    const v = props[key];
    if (typeof v === "string") out.push(...v.split(/[,;/]/));
  }
  return out.map(normalizeEntityLabel).filter(Boolean);
}

function addressOf(props: Record<string, unknown>): string {
  const v = props.address ?? props.location;
  return typeof v === "string" ? normalizeEntityLabel(v) : "";
}

/** Ids the user said this mention is not (attribute distinct_from, comma list). */
export function distinctFromOf(props: Record<string, unknown> | undefined): Set<string> {
  const v = props?.distinct_from;
  const list = Array.isArray(v) ? v.map(String) : typeof v === "string" ? v.split(/[,;\s]+/) : [];
  return new Set(list.map((s) => s.trim()).filter(Boolean));
}

/** How strongly the names alone say "same" (0 when they don't). */
function nameScore(mention: MatchMention, candidate: MatchCandidate): { score: number; reason: string } {
  const props = mention.props ?? {};
  const wanted = normalizeEntityLabel(mention.label);
  const existing = normalizeEntityLabel(candidate.label);
  if (wanted && (existing === wanted || aliasesOf(candidate.props).includes(wanted))) return { score: STRONG, reason: "same name" };
  if (mention.type === "Vehicle") {
    const reg = registrationOf(props) || registrationOf({ registration: mention.label.match(/[A-Z]{2}\d{2}\s?[A-Z]{3}/i)?.[0] });
    if (reg && registrationOf(candidate.props) === reg) return { score: STRONG, reason: "same registration" };
  }
  if (mention.type === "Account") {
    const acc = accountNumberOf(mention.label, props);
    if (acc && accountNumberOf(candidate.label, candidate.props) === acc) return { score: STRONG, reason: "same account number" };
  }
  if (mention.type === "Place") {
    const existingAddress = addressOf(candidate.props);
    const wantedAddress = addressOf(props);
    if (existingAddress && (existingAddress === wanted || existingAddress === wantedAddress)) return { score: STRONG, reason: "same address" };
    if (wantedAddress && existing === wantedAddress) return { score: STRONG, reason: "same address" };
  }
  if (mention.type !== "Person") {
    return labelsAreTypos(mention.label, candidate.label) ? { score: TYPO, reason: "spelling slip" } : { score: 0, reason: "" };
  }

  const mAll = words(mention.label);
  const cAll = words(candidate.label);
  const mNames = mAll.filter((w) => !TITLES.has(w));
  const cNames = cAll.filter((w) => !TITLES.has(w));
  // A title before a full name ("Dr Raj Patel") is not part of the name; before
  // a lone surname ("Mrs Hartley") it is all we know, so it stays.
  const m = mNames.length > 1 ? mNames : mAll;
  const c = cNames.length > 1 ? cNames : cAll;
  const titled = m.length > mNames.length;
  if (m.length > 1 && m.join(" ") === c.join(" ")) return { score: STRONG, reason: "same name" };
  if (!titled && m.length === 1 && c.length > 1 && c[0] === m[0]) return { score: PARTIAL, reason: "first name" };
  if (!titled && m.length > 1 && c.length === 1 && m[0] === c[0]) return { score: PARTIAL, reason: "first name of a full name" };
  if (mNames.length === 1 && c.length > 1 && c[c.length - 1] === mNames[0]) return { score: PARTIAL, reason: "surname" };

  const given = !titled && m.length > 0 && c.length > 0 ? givenNameRelation(m[0]!, c[0]!) : null;
  if (given && m.length > 1 && c.length > 1) {
    // Both full names: the surname must agree, and any middle names too.
    // (Otherwise a near-spelt surname is still left to the spelling check below.)
    if (m[m.length - 1] === c[c.length - 1] && middleNamesAgree(m.slice(1, -1), c.slice(1, -1))) {
      // "Tessa Jane Hartley" for "Tessa Hartley".
      if (given === "same") return { score: PARTIAL, reason: "middle name" };
      // "Mike Thornton" for "Michael Thornton": a known nickname is near-certain.
      if (given === "nickname") return { score: TYPO, reason: "nickname, same surname" };
      const why = { short: "short name", spelling: "spelling slip", initial: "initial" }[given];
      return { score: PARTIAL, reason: `${why}, same surname` };
    }
  }
  // "Mike" for "Michael", "Beth" for "Elizabeth", "Jon" for "John": spelling similarity can't see these.
  if (m.length === 1) {
    if (given === "nickname") return { score: PARTIAL, reason: "nickname of first name" };
    if (given === "short") return { score: PARTIAL, reason: "short form of first name" };
    if (given === "spelling") return { score: PARTIAL, reason: "first name spelt differently" };
  } else if (c.length === 1 && given === "nickname") {
    return { score: PARTIAL, reason: "first name of a full name" };
  }
  if (wanted && existing && diceSimilarity(wanted, existing) >= 0.85) return { score: PARTIAL, reason: "similar spelling" };
  return { score: 0, reason: "" };
}

export function scoreCandidates(mention: MatchMention, candidates: MatchCandidate[], ctx: MatchContext): MatchDecision {
  const notThese = distinctFromOf(mention.props);
  const pool: MatchCandidate[] = [];
  const sameById: MatchCandidate[] = [];
  for (const cand of candidates) {
    if (cand.type !== mention.type || notThese.has(cand.id)) continue;
    const ev = identifierEvidence(mention, cand);
    if (ev?.verdict === "different") continue;
    if (ev?.verdict === "same") sameById.push(cand);
    pool.push(cand);
  }
  if (sameById.length === 1) {
    const best = { id: sameById[0]!.id, label: sameById[0]!.label, score: 1, reasons: ["shared identifier"] };
    return { decision: "merge", best, ranked: [best] };
  }

  const firstNameHits = new Set<string>();
  const middleNameHits = new Set<string>();
  const fullNameOfOne: MatchCandidate[] = [];
  const scored: Scored[] = [];
  for (const cand of pool) {
    const { score, reason } = sameById.includes(cand) ? { score: 1, reason: "shared identifier" } : nameScore(mention, cand);
    if (score < ASK_AT) continue;
    // A known nickname counts like the first name itself; a bare short form ("Dan"/"Danielle") doesn't.
    if (reason === "first name" || reason === "nickname of first name") firstNameHits.add(cand.id);
    if (reason === "middle name") middleNameHits.add(cand.id);
    if (reason === "first name of a full name") fullNameOfOne.push(cand);
    scored.push({ id: cand.id, label: cand.label, score, reasons: [reason] });
  }
  const now = Date.parse(ctx.nowIso);
  const context = new Set(ctx.contextIds);
  for (const s of scored) {
    const cand = pool.find((p) => p.id === s.id)!;
    if (firstNameHits.size === 1 && firstNameHits.has(s.id)) {
      s.score += ONLY_ONE;
      s.reasons.push("only one with that first name");
    }
    // "Tessa Jane Hartley" when there is one Tessa Hartley.
    if (middleNameHits.size === 1 && middleNameHits.has(s.id)) {
      s.score += ONLY_ONE;
      s.reasons.push("only one with that first name and surname");
    }
    // "Poppy Taylor" for the family's own "Poppy": the only one, and family.
    if (fullNameOfOne.length === 1 && fullNameOfOne[0]!.id === s.id && cand.household) {
      s.score += ONLY_ONE;
      s.reasons.push("the family's own, only one with that name");
    }
    const shared = (cand.neighborIds ?? []).filter((id) => context.has(id)).length;
    if (shared > 0) {
      s.score += Math.min(MAX_CONTEXT, shared * PER_CONTEXT_LINK);
      s.reasons.push(`linked to ${shared} thing(s) in this message`);
    }
    const updated = cand.updated_at ? Date.parse(cand.updated_at) : NaN;
    if (Number.isFinite(updated) && now - updated <= RECENT_DAYS * 86_400_000) {
      s.score += RECENT;
      s.reasons.push("mentioned recently");
    }
  }
  const ranked = scored.sort((a, b) => b.score - a.score || a.label.localeCompare(b.label));
  // An exact name or alias wins over partial and near-spelling matches, as before scoring.
  const exact = ranked.filter((r) => r.reasons[0] === "same name");
  if (exact.length === 1) return { decision: "merge", best: exact[0], ranked };
  const [top, second] = ranked;
  if (!top) return { decision: "create", ranked };
  if (top.score >= MERGE_AT && (!second || second.score < ASK_AT || top.score - second.score >= CLEAR_MARGIN - 1e-9)) {
    return { decision: "merge", best: top, ranked };
  }
  return { decision: "ask", ranked };
}
