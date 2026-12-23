import { describeIdentifier, identifierEvidence } from "./resolution";
import { PERSON_TITLES, foldAccents, givenNameRelation, middleNamesAgree } from "./names";
import type { CalendarEventWithLinks, CalendarKind } from "../calendar/types";
import type { TodoWithLinks } from "../todos/types";
import type { GraphEdge, GraphNode, NodeProps, NodeType } from "./types";

export interface MergeProposal {
  duplicateId: string;
  duplicateLabel: string;
  canonicalId: string;
  canonicalLabel: string;
  nodeType: NodeType;
  score: number;
  reason: string;
}

export interface CalendarMergeProposal {
  duplicateEventId: string;
  duplicateTitle: string;
  duplicateStartAt: string;
  canonicalEventId: string;
  canonicalTitle: string;
  canonicalStartAt: string;
  kind: CalendarKind;
  score: number;
  reason: string;
}

export interface CalendarDuplicateCandidate {
  id?: string;
  kind: CalendarKind;
  title: string;
  start_at: string;
  all_day?: boolean;
  rrule?: string | null;
}

export interface ExpiredEventCandidate {
  nodeId: string;
  label: string;
  eventDate: string;
  daysPast: number;
}

export interface OverdueTaskItem {
  nodeId: string;
  label: string;
  dueDate: string;
  daysOverdue: number;
  assignee?: string;
}

export interface ExpiringWarrantyItem {
  nodeId: string;
  nodeType: NodeType;
  label: string;
  propKey: string;
  expiresOn: string;
  daysUntil: number;
}

export interface TodoDuplicateItem {
  firstId: string;
  firstTitle: string;
  secondId: string;
  secondTitle: string;
  assigneeLabel: string | null;
  score: number;
  reason: string;
}

export interface GraphHygieneReport {
  scannedAt: string;
  duplicateMerges: MergeProposal[];
  duplicateCalendarEvents: CalendarMergeProposal[];
  duplicateTodos: TodoDuplicateItem[];
  expiredEvents: ExpiredEventCandidate[];
  overdueTasks: OverdueTaskItem[];
  expiringWarranties: ExpiringWarrantyItem[];
}

export interface GraphHygieneInput {
  nodes: GraphNode[];
  edges: GraphEdge[];
  calendarEvents?: CalendarEventWithLinks[];
  todos?: TodoWithLinks[];
  suppressedMergePairs?: ReadonlySet<string>;
}

export interface GraphHygieneOptions {
  nowIso?: string;
  expiredEventGraceDays?: number;
  warrantyWindowDays?: number;
  warrantyPastGraceDays?: number;
  maxMergeProposals?: number;
}

const MERGEABLE_TYPES = new Set<NodeType>([
  "Person",
  "Organization",
  "Place",
  "Asset",
  "Vehicle",
  "Pet",
  "Project",
  "Account",
  "Item",
]);

const WARRANTY_NODE_TYPES = new Set<NodeType>([
  "Asset",
  "Vehicle",
  "Account",
  "Pet",
  "Document",
]);

const STOPWORDS = new Set([
  "the",
  "a",
  "an",
  "of",
  "for",
  "to",
  "at",
  "in",
  "on",
  "and",
]);

const GENERIC_SINGLE_TOKENS = new Set([
  "car",
  "van",
  "bike",
  "house",
  "home",
  "school",
  "office",
  "bank",
  "doctor",
  "dentist",
  "plumber",
  "electrician",
  "builder",
  "vet",
  "shop",
  "store",
  "room",
  "club",
  "team",
  "park",
  "hotel",
  "flight",
  "policy",
  "account",
  "insurance",
  "warranty",
  "bill",
  "tax",
  "card",
  "phone",
  "dog",
  "cat",
  "family",
  "mum",
  "mom",
  "dad",
]);

export const DONE_TASK_STATUSES: ReadonlySet<string> = new Set([
  "done",
  "completed",
  "complete",
  "cancelled",
  "canceled",
  "archived",
]);

const WARRANTY_KEY_RE =
  /(warranty|expir|renewal|mot|insurance|service_due|tax_due|due_date)/i;

const ISO_DATE_RE = /^(\d{4}-\d{2}-\d{2})/;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Deterministic order-independent key for a pair of node IDs, used to suppress
 * re-proposing pending or previously ignored duplicate merges.
 */
export function mergePairKey(idA: string, idB: string): string {
  return idA < idB ? `${idA}::${idB}` : `${idB}::${idA}`;
}

export function isArchivedNode(node: GraphNode): boolean {
  if (node.props.archived === true) return true;
  if (typeof node.props.status === "string") {
    return node.props.status.trim().toLowerCase() === "archived";
  }
  return false;
}

/** A shopping Item still to buy: not ticked off as bought and not archived. */
export function isOnShoppingList(node: GraphNode): boolean {
  if (isArchivedNode(node)) return false;
  return !(typeof node.props.status === "string" && node.props.status.trim().toLowerCase() === "bought");
}

export function analyzeGraphHygiene(
  input: GraphHygieneInput,
  options: GraphHygieneOptions = {}
): GraphHygieneReport {
  const nowIso = options.nowIso ?? new Date().toISOString();
  const todayDate = nowIso.slice(0, 10);
  const expiredEventGraceDays = options.expiredEventGraceDays ?? 7;
  const warrantyWindowDays = options.warrantyWindowDays ?? 30;
  const warrantyPastGraceDays = options.warrantyPastGraceDays ?? 14;
  const maxMergeProposals = options.maxMergeProposals ?? 5;

  const duplicateMerges = findDuplicateCandidates(
    input.nodes,
    input.edges,
    input.calendarEvents ?? [],
    input.suppressedMergePairs,
    maxMergeProposals
  );

  const duplicateCalendarEvents = findDuplicateCalendarEvents(
    input.calendarEvents ?? [],
    input.suppressedMergePairs,
    maxMergeProposals
  );

  const duplicateTodos = findDuplicateTodos(
    input.todos ?? [],
    maxMergeProposals
  );

  const expiredEvents = findExpiredEventNodes(
    input.nodes,
    todayDate,
    expiredEventGraceDays
  );

  const overdueTasks = [
    ...findOverdueTasks(input.nodes, input.edges, todayDate),
    ...findOverdueTodos(input.todos ?? [], todayDate),
  ].sort(
    (a, b) =>
      b.daysOverdue - a.daysOverdue ||
      a.dueDate.localeCompare(b.dueDate) ||
      a.label.localeCompare(b.label)
  );

  const expiringWarranties = findExpiringWarranties(
    input.nodes,
    input.calendarEvents ?? [],
    todayDate,
    warrantyWindowDays,
    warrantyPastGraceDays
  );

  return {
    scannedAt: nowIso,
    duplicateMerges,
    duplicateCalendarEvents,
    duplicateTodos,
    expiredEvents,
    overdueTasks,
    expiringWarranties,
  };
}

function normalizeCompact(label: string): string {
  return foldAccents(label)
    .toLowerCase()
    .replace(/['’`]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenizeMeaningful(label: string): string[] {
  const normalized = normalizeCompact(label);
  if (!normalized) return [];
  return normalized
    .split(" ")
    .filter((token) => token.length > 0 && !STOPWORDS.has(token));
}

function extractNumbers(label: string): string[] {
  return label.match(/\d+/g) ?? [];
}

export function diceSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;

  const bigramsA = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i++) {
    const bg = a.slice(i, i + 2);
    bigramsA.set(bg, (bigramsA.get(bg) ?? 0) + 1);
  }

  let matches = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const bg = b.slice(i, i + 2);
    const count = bigramsA.get(bg) ?? 0;
    if (count > 0) {
      matches++;
      bigramsA.set(bg, count - 1);
    }
  }

  return (2 * matches) / (a.length - 1 + (b.length - 1));
}

function scoreLabelPair(
  labelA: string,
  labelB: string
): { score: number; reason: string } | null {
  const normA = normalizeCompact(labelA);
  const normB = normalizeCompact(labelB);
  if (!normA || !normB) return null;

  // Reject pairs with conflicting numbers (e.g., "Car 1" vs "Car 2").
  const numsA = extractNumbers(normA);
  const numsB = extractNumbers(normB);
  if (
    numsA.length > 0 &&
    numsB.length > 0 &&
    numsA.join(",") !== numsB.join(",")
  ) {
    return null;
  }

  // 1. Exact normalized match (e.g. "Sainsburys" vs "Sainsbury's").
  if (normA === normB) {
    return { score: 1.0, reason: "Identical normalized name" };
  }

  // 2. Meaningful token subset match (e.g. "Dave" vs "Dave the Plumber").
  const tokensA = tokenizeMeaningful(labelA);
  const tokensB = tokenizeMeaningful(labelB);
  if (tokensA.length > 0 && tokensB.length > 0) {
    const [shorter, longer] =
      tokensA.length <= tokensB.length
        ? [tokensA, tokensB]
        : [tokensB, tokensA];

    if (shorter.length < longer.length) {
      const longerSet = new Set(longer);
      const allContained = shorter.every((t) => longerSet.has(t));
      const singleTokenSafe =
        shorter.length > 1 ||
        (shorter[0]!.length >= 3 && !GENERIC_SINGLE_TOKENS.has(shorter[0]!));
      const anchorMatches = shorter.length > 1 || shorter[0] === longer[0];

      if (allContained && singleTokenSafe && anchorMatches) {
        return {
          score: 0.88,
          reason: "Name is a subset of a more specific entry",
        };
      }
    }
  }

  // 3. High Dice bigram similarity for longer labels (typos/minor spelling drift).
  const compactA = normA.replace(/\s+/g, "");
  const compactB = normB.replace(/\s+/g, "");
  if (compactA.length >= 5 && compactB.length >= 5) {
    const sim = diceSimilarity(compactA, compactB);
    if (sim >= 0.85) {
      return {
        score: Number(sim.toFixed(2)),
        reason: "Very similar names",
      };
    }
  }

  return null;
}

/**
 * People whose first names are a nickname, short form, one-letter slip or
 * initial of each other ("Mike" / "Michael Thornton", "Jon Smith" / "John
 * Smith", "J Smith" / "John Smith"). Spelling similarity misses these.
 * Titles before a full name are dropped; surnames, when both have one, must
 * agree, and so must any middle names.
 */
function scorePersonNamePair(labelA: string, labelB: string): { score: number; reason: string } | null {
  const words = (l: string) => {
    const all = foldAccents(l).toLowerCase().replace(/['’`]s\b/g, "").split(/[^a-z-]+/).filter(Boolean);
    const named = all.filter((w) => !PERSON_TITLES.has(w));
    return named.length > 1 ? named : all;
  };
  const a = words(labelA);
  const b = words(labelB);
  if (a.length === 0 || b.length === 0 || PERSON_TITLES.has(a[0]!) || PERSON_TITLES.has(b[0]!)) return null;
  const relation = givenNameRelation(a[0]!, b[0]!);
  if (!relation) return null;
  if (a.length > 1 && b.length > 1) {
    if (a[a.length - 1] !== b[b.length - 1] || !middleNamesAgree(a.slice(1, -1), b.slice(1, -1))) return null;
    switch (relation) {
      case "same":
        return a.join(" ") === b.join(" ") ? { score: 0.95, reason: "Same name apart from a title" } : { score: 0.86, reason: "Same name with a middle name" };
      case "nickname":
        return { score: 0.86, reason: "Nickname of the same name" };
      case "short":
        return { score: 0.8, reason: "Short form of the same name" };
      case "spelling":
        return { score: 0.75, reason: "First name spelt differently, same surname" };
      case "initial":
        return { score: 0.7, reason: "Initial of the same name" };
    }
  }
  // A lone first name against a first name (with or without a surname).
  switch (relation) {
    case "nickname":
      return { score: 0.8, reason: "Nickname of a first name" };
    case "short":
      return { score: 0.7, reason: "Short form of a first name" };
    case "spelling":
      return { score: 0.65, reason: "First name spelt differently" };
    default:
      return null;
  }
}

/**
 * A clear spelling slip between two names (Dice ≥ 0.90 on 6+ letters, no
 * conflicting numbers): safe to treat as the same for businesses, places and
 * things, never on its own for people.
 */
export function labelsAreTypos(a: string, b: string): boolean {
  const ca = normalizeCompact(a).replace(/\s+/g, "");
  const cb = normalizeCompact(b).replace(/\s+/g, "");
  if (ca.length < 6 || cb.length < 6) return false;
  const na = extractNumbers(ca).join(",");
  const nb = extractNumbers(cb).join(",");
  if (na !== nb) return false;
  return diceSimilarity(ca, cb) >= 0.9;
}

/** True when `a` carries distinct_from (comma list) naming `b`. */
function saidDistinct(a: GraphNode, b: GraphNode): boolean {
  const v = a.props.distinct_from;
  return typeof v === "string" && v.split(/[,;\s]+/).includes(b.id);
}

function findDuplicateCandidates(
  nodes: GraphNode[],
  edges: GraphEdge[],
  calendarEvents: CalendarEventWithLinks[],
  suppressedMergePairs: ReadonlySet<string> | undefined,
  maxMergeProposals: number
): MergeProposal[] {
  const degree = new Map<string, number>();
  for (const edge of edges) {
    degree.set(edge.source_id, (degree.get(edge.source_id) ?? 0) + 1);
    degree.set(edge.target_id, (degree.get(edge.target_id) ?? 0) + 1);
  }
  for (const ev of calendarEvents) {
    for (const link of ev.links) {
      degree.set(link.node_id, (degree.get(link.node_id) ?? 0) + 1);
    }
  }

  // Group non-archived mergeable nodes by type.
  const byType = new Map<NodeType, GraphNode[]>();
  for (const node of nodes) {
    if (!MERGEABLE_TYPES.has(node.type) || isArchivedNode(node)) continue;
    const list = byType.get(node.type) ?? [];
    list.push(node);
    byType.set(node.type, list);
  }

  const rawCandidates: MergeProposal[] = [];

  for (const [nodeType, group] of byType.entries()) {
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        const a = group[i]!;
        const b = group[j]!;
        if (suppressedMergePairs?.has(mergePairKey(a.id, b.id))) {
          continue;
        }
        // The user said these are different people/things ("someone new").
        if (saidDistinct(a, b) || saidDistinct(b, a)) continue;

        // Identifiers outrank names: a shared phone/email/registration/account
        // is a near-certain duplicate even under different names; a conflicting
        // one means two different things, so never ask.
        const ev = identifierEvidence(a, b);
        if (ev?.verdict === "different") continue;
        const match =
          ev?.verdict === "same"
            ? { score: 1.0, reason: `Same ${describeIdentifier(ev.kind)}` }
            : scoreLabelPair(a.label, b.label) ??
              (nodeType === "Person" ? scorePersonNamePair(a.label, b.label) : null);
        if (!match) continue;

        const richnessA = computeNodeRichness(a, b, degree.get(a.id) ?? 0);
        const richnessB = computeNodeRichness(b, a, degree.get(b.id) ?? 0);

        const [canonical, duplicate] =
          richnessA > richnessB ||
          (richnessA === richnessB &&
            (a.label.length > b.label.length ||
              (a.label.length === b.label.length && a.id < b.id)))
            ? [a, b]
            : [b, a];

        rawCandidates.push({
          duplicateId: duplicate.id,
          duplicateLabel: duplicate.label,
          canonicalId: canonical.id,
          canonicalLabel: canonical.label,
          nodeType,
          score: match.score,
          reason: match.reason,
        });
      }
    }
  }

  rawCandidates.sort(
    (a, b) =>
      b.score - a.score || a.canonicalId.localeCompare(b.canonicalId)
  );

  // Greedy selection ensuring each node appears in at most one merge proposal.
  const used = new Set<string>();
  const selected: MergeProposal[] = [];
  for (const candidate of rawCandidates) {
    if (selected.length >= maxMergeProposals) break;
    if (used.has(candidate.duplicateId) || used.has(candidate.canonicalId)) {
      continue;
    }
    used.add(candidate.duplicateId);
    used.add(candidate.canonicalId);
    selected.push(candidate);
  }

  return selected;
}

const CALENDAR_GENERIC_TOKENS = new Set([
  "event",
  "meeting",
  "appointment",
  "session",
  "class",
  "lesson",
  "practice",
  "reminder",
  "deadline",
  "due",
  "renewal",
  "trip",
  "call",
  "visit",
  "day",
  "time",
  "family",
]);

const CALENDAR_TIME_WINDOW_MS = 90 * 60 * 1000; // 90 minutes

/** A title's telling words with endings dropped, so "Cleaners", "Cleaning" and "Clean" agree. */
export function calendarTitleWords(title: string): Set<string> {
  return new Set(
    tokenizeMeaningful(title)
      .filter((t) => t !== "with" && !CALENDAR_GENERIC_TOKENS.has(t))
      .map((t) => t.replace(/^(.{4,}?)(?:ings?|ers?|ed|s)$/, "$1"))
  );
}

/** Whether two titles name the same thing; the caller checks the date and time. */
export function calendarTitlesMatch(a: string, b: string): boolean {
  return scoreCalendarTitles(a, b) !== null;
}

/**
 * Whether a to-do already stands for an event on its day. The to-do may say less
 * than the event but nothing more: "Boiler service" stands for "Boiler Service
 * (Northfield)", while "Pay for the party" and "Call the dentist" are jobs about
 * an event that still needs asking about.
 */
export function todoStandsForEvent(todoTitle: string, eventTitle: string): boolean {
  if (!calendarTitlesMatch(todoTitle, eventTitle)) return false;
  // "Call" says nothing about which event it is, but in a to-do it is the job.
  const isCall = (title: string) => tokenizeMeaningful(title).includes("call");
  if (isCall(todoTitle) && !isCall(eventTitle)) return false;
  const eventWords = calendarTitleWords(eventTitle);
  return [...calendarTitleWords(todoTitle)].every((w) => /^\d+$/.test(w) || eventWords.has(w));
}

function scoreCalendarTitles(
  titleA: string,
  titleB: string
): { score: number; reason: string } | null {
  const base = scoreLabelPair(titleA, titleB);
  if (base) return base;

  const normA = normalizeCompact(titleA);
  const normB = normalizeCompact(titleB);
  if (!normA || !normB) return null;

  const numsA = extractNumbers(normA);
  const numsB = extractNumbers(normB);
  if (
    numsA.length > 0 &&
    numsB.length > 0 &&
    numsA.join(",") !== numsB.join(",")
  ) {
    return null;
  }

  // Calendar-specific unanchored subset/overlap check:
  // e.g., "Swimming" vs "Leo Swimming", or "Swimming Lesson" vs "Leo Swimming".
  const tokensA = tokenizeMeaningful(titleA).filter(
    (t) => !CALENDAR_GENERIC_TOKENS.has(t)
  );
  const tokensB = tokenizeMeaningful(titleB).filter(
    (t) => !CALENDAR_GENERIC_TOKENS.has(t)
  );
  if (tokensA.length === 0 || tokensB.length === 0) return null;

  const [shorter, longer] =
    tokensA.length <= tokensB.length
      ? [tokensA, tokensB]
      : [tokensB, tokensA];
  const longerSet = new Set(longer);
  const allContained = shorter.every((t) => longerSet.has(t));
  if (
    allContained &&
    (shorter.length > 1 || shorter[0]!.length >= 4)
  ) {
    return {
      score: 0.87,
      reason: "Same date/time with matching event title",
    };
  }

  // The same words in another form or order: "Cleaners (Sparkle Maids)" vs
  // "Sparkle Maids Cleaning". Every word of the shorter title must be in the
  // longer one, so "Hair Salon: Priya" and "Hair Salon: Omar" differ.
  const wordsA = calendarTitleWords(titleA);
  const wordsB = calendarTitleWords(titleB);
  const [few, many] = wordsA.size <= wordsB.size ? [wordsA, wordsB] : [wordsB, wordsA];
  if (few.size >= 2 && [...few].every((w) => many.has(w))) {
    return { score: 0.86, reason: "Same date/time with matching event title" };
  }

  return null;
}

function areCalendarTimingsCompatible(
  a: { kind: CalendarKind; start_at: string; all_day?: boolean; rrule?: string | null },
  b: { kind: CalendarKind; start_at: string; all_day?: boolean; rrule?: string | null }
): boolean {
  // Deadlines only match deadlines; events and routines can overlap if same date/time.
  if (a.kind === "deadline" || b.kind === "deadline") {
    if (a.kind !== b.kind) return false;
  }

  const dateA = extractIsoDate(a.start_at);
  const dateB = extractIsoDate(b.start_at);
  const allDayA = a.all_day ?? /^\d{4}-\d{2}-\d{2}$/.test(a.start_at.trim());
  const allDayB = b.all_day ?? /^\d{4}-\d{2}-\d{2}$/.test(b.start_at.trim());

  // Recurring routines with matching RRULE frequency/BYDAY match even if started on different weeks.
  if (a.rrule && b.rrule) {
    const normRruleA = a.rrule.trim().toUpperCase().replace(/^RRULE:/, "");
    const normRruleB = b.rrule.trim().toUpperCase().replace(/^RRULE:/, "");
    if (normRruleA === normRruleB) {
      if (allDayA || allDayB) return true;
      // Compare HH:MM wall time if both have times
      const timeA = a.start_at.slice(11, 16);
      const timeB = b.start_at.slice(11, 16);
      if (timeA === timeB) return true;
    }
  }

  if (!dateA || !dateB || dateA !== dateB) {
    return false;
  }

  // Same date: if either is all-day, treat as compatible on that date.
  if (allDayA || allDayB) {
    return true;
  }

  const msA = Date.parse(a.start_at);
  const msB = Date.parse(b.start_at);
  if (!Number.isFinite(msA) || !Number.isFinite(msB)) {
    return a.start_at.slice(0, 16) === b.start_at.slice(0, 16);
  }

  return Math.abs(msA - msB) <= CALENDAR_TIME_WINDOW_MS;
}

function computeCalendarEventRichness(ev: CalendarEventWithLinks): number {
  let score = ev.links.length * 2;
  if (!ev.all_day) score += 3;
  if (ev.rrule) score += 2;
  if (ev.location) score += 2;
  if (ev.end_at) score += 1;
  if (ev.notes) score += 1;
  return score;
}

/**
 * Preventive duplicate matcher: checks whether a proposed calendar entry
 * matches an existing active (non-cancelled) event on the same date/time
 * (or identical recurring rule) with a matching title.
 */
export function findMatchingCalendarEvent(
  candidate: CalendarDuplicateCandidate,
  existingEvents: readonly CalendarEventWithLinks[]
): CalendarEventWithLinks | null {
  let best: { event: CalendarEventWithLinks; score: number } | null = null;

  for (const existing of existingEvents) {
    if (existing.status === "cancelled") continue;
    if (candidate.id && existing.id === candidate.id) {
      return existing;
    }
    if (!areCalendarTimingsCompatible(candidate, existing)) continue;
    const titleMatch = scoreCalendarTitles(candidate.title, existing.title);
    if (!titleMatch) continue;

    // Slightly boost exact time matches and richer existing entries when breaking ties.
    const exactStartBonus = existing.start_at === candidate.start_at ? 0.05 : 0;
    const richnessBonus = Math.min(0.04, computeCalendarEventRichness(existing) * 0.005);
    const total = titleMatch.score + exactStartBonus + richnessBonus;

    if (!best || total > best.score) {
      best = { event: existing, score: total };
    }
  }

  return best?.event ?? null;
}

function findDuplicateCalendarEvents(
  calendarEvents: CalendarEventWithLinks[],
  suppressedMergePairs: ReadonlySet<string> | undefined,
  maxMergeProposals: number
): CalendarMergeProposal[] {
  const active = calendarEvents.filter((e) => e.status !== "cancelled");
  const candidates: Array<{ proposal: CalendarMergeProposal; canonRichness: number }> = [];

  for (let i = 0; i < active.length; i++) {
    for (let j = i + 1; j < active.length; j++) {
      const a = active[i]!;
      const b = active[j]!;
      if (suppressedMergePairs?.has(mergePairKey(a.id, b.id))) continue;
      if (!areCalendarTimingsCompatible(a, b)) continue;

      const titleMatch = scoreCalendarTitles(a.title, b.title);
      if (!titleMatch) continue;

      const richA = computeCalendarEventRichness(a);
      const richB = computeCalendarEventRichness(b);

      const [canonical, duplicate, canonRichness] =
        richA > richB ||
        (richA === richB &&
          (a.title.length > b.title.length ||
            (a.title.length === b.title.length && a.id < b.id)))
          ? [a, b, richA]
          : [b, a, richB];

      candidates.push({
        canonRichness,
        proposal: {
          duplicateEventId: duplicate.id,
          duplicateTitle: duplicate.title,
          duplicateStartAt: duplicate.start_at,
          canonicalEventId: canonical.id,
          canonicalTitle: canonical.title,
          canonicalStartAt: canonical.start_at,
          kind: canonical.kind,
          score: titleMatch.score,
          reason: titleMatch.reason,
        },
      });
    }
  }

  candidates.sort(
    (a, b) =>
      b.proposal.score - a.proposal.score ||
      b.canonRichness - a.canonRichness ||
      a.proposal.canonicalEventId.localeCompare(b.proposal.canonicalEventId)
  );

  const used = new Set<string>();
  const selected: CalendarMergeProposal[] = [];
  for (const { proposal: c } of candidates) {
    if (selected.length >= maxMergeProposals) break;
    if (used.has(c.duplicateEventId) || used.has(c.canonicalEventId)) continue;
    used.add(c.duplicateEventId);
    used.add(c.canonicalEventId);
    selected.push(c);
  }
  return selected;
}

function computeNodeRichness(
  node: GraphNode,
  other: GraphNode,
  nodeDegree: number
): number {
  const propCount = Object.values(node.props).filter(
    (v) => v !== null && v !== undefined && v !== ""
  ).length;
  const specificityBonus = node.label.length > other.label.length ? 2 : 0;
  return nodeDegree * 2 + propCount + specificityBonus;
}

function extractIsoDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const match = value.trim().match(ISO_DATE_RE);
  if (!match) return null;
  const iso = match[1]!;
  const parsed = Date.parse(`${iso}T00:00:00.000Z`);
  return Number.isFinite(parsed) ? iso : null;
}

function diffDays(laterIsoDate: string, earlierIsoDate: string): number {
  const laterMs = Date.parse(`${laterIsoDate}T00:00:00.000Z`);
  const earlierMs = Date.parse(`${earlierIsoDate}T00:00:00.000Z`);
  return Math.round((laterMs - earlierMs) / MS_PER_DAY);
}

function extractFirstDateFromProps(
  props: NodeProps,
  keys: string[]
): string | null {
  for (const key of keys) {
    const found = extractIsoDate(props[key]);
    if (found) return found;
  }
  return null;
}

function findExpiredEventNodes(
  nodes: GraphNode[],
  todayDate: string,
  graceDays: number
): ExpiredEventCandidate[] {
  const expired: ExpiredEventCandidate[] = [];

  for (const node of nodes) {
    if (node.type !== "Event" || isArchivedNode(node)) continue;
    const eventDate = extractFirstDateFromProps(node.props, [
      "end_date",
      "end_at",
      "date",
      "start_date",
      "start_at",
    ]);
    if (!eventDate) continue;

    const daysPast = diffDays(todayDate, eventDate);
    if (daysPast >= graceDays) {
      expired.push({
        nodeId: node.id,
        label: node.label,
        eventDate,
        daysPast,
      });
    }
  }

  return expired.sort((a, b) => a.eventDate.localeCompare(b.eventDate));
}

function findOverdueTasks(
  nodes: GraphNode[],
  edges: GraphEdge[],
  todayDate: string
): OverdueTaskItem[] {
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const overdue: OverdueTaskItem[] = [];

  for (const node of nodes) {
    if (node.type !== "Task" || isArchivedNode(node)) continue;
    const status =
      typeof node.props.status === "string"
        ? node.props.status.trim().toLowerCase()
        : "";
    if (DONE_TASK_STATUSES.has(status)) continue;

    const dueDate = extractFirstDateFromProps(node.props, [
      "due_date",
      "due",
      "deadline",
      "date",
    ]);
    if (!dueDate) continue;

    const daysOverdue = diffDays(todayDate, dueDate);
    if (daysOverdue > 0) {
      const assignedEdge = edges.find(
        (e) =>
          e.relation === "ASSIGNED_TO" &&
          (e.source_id === node.id || e.target_id === node.id)
      );
      const assigneeId = assignedEdge
        ? assignedEdge.source_id === node.id
          ? assignedEdge.target_id
          : assignedEdge.source_id
        : undefined;
      const assignee = assigneeId
        ? nodeById.get(assigneeId)?.label ?? assigneeId
        : undefined;

      overdue.push({
        nodeId: node.id,
        label: node.label,
        dueDate,
        daysOverdue,
        ...(assignee ? { assignee } : {}),
      });
    }
  }

  return overdue.sort((a, b) => b.daysOverdue - a.daysOverdue);
}

function findOverdueTodos(
  todos: TodoWithLinks[],
  todayDate: string
): OverdueTaskItem[] {
  const overdue: OverdueTaskItem[] = [];

  for (const todo of todos) {
    if (todo.status !== "open") continue;
    const dueDate = extractIsoDate(todo.due_date);
    if (!dueDate) continue;

    const daysOverdue = diffDays(todayDate, dueDate);
    if (daysOverdue > 0) {
      overdue.push({
        nodeId: todo.id,
        label: todo.title,
        dueDate,
        daysOverdue,
        assignee: todo.assignee_label ?? "Shared",
      });
    }
  }

  return overdue.sort((a, b) => b.daysOverdue - a.daysOverdue);
}

function scoreTodoTitles(
  titleA: string,
  titleB: string
): { score: number; reason: string } | null {
  const base = scoreLabelPair(titleA, titleB);
  if (base) return base;

  const normA = normalizeCompact(titleA);
  const normB = normalizeCompact(titleB);
  if (!normA || !normB) return null;

  const numsA = extractNumbers(normA);
  const numsB = extractNumbers(normB);
  if (
    numsA.length > 0 &&
    numsB.length > 0 &&
    numsA.join(",") !== numsB.join(",")
  ) {
    return null;
  }

  const tokensA = tokenizeMeaningful(titleA);
  const tokensB = tokenizeMeaningful(titleB);
  if (tokensA.length > 0 && tokensA.join(" ") === tokensB.join(" ")) {
    return {
      score: 0.92,
      reason: "Identical keywords after stopword normalization",
    };
  }

  return null;
}

function findDuplicateTodos(
  todos: TodoWithLinks[],
  maxProposals: number
): TodoDuplicateItem[] {
  // Group open TODOs by exact assignee scope (null for shared, person:* for personal)
  // so identical titles on different people are never flagged as duplicates.
  const byScope = new Map<string | null, TodoWithLinks[]>();
  for (const todo of todos) {
    if (todo.status !== "open") continue;
    const scopeKey = todo.assignee_person_id ?? null;
    const list = byScope.get(scopeKey) ?? [];
    list.push(todo);
    byScope.set(scopeKey, list);
  }

  const rawCandidates: TodoDuplicateItem[] = [];
  for (const group of byScope.values()) {
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        const a = group[i]!;
        const b = group[j]!;
        if ((a.assignee_person_id ?? null) !== (b.assignee_person_id ?? null)) {
          continue;
        }
        const match = scoreTodoTitles(a.title, b.title);
        if (!match) continue;

        const [first, second] =
          a.id.localeCompare(b.id) <= 0 ? [a, b] : [b, a];
        rawCandidates.push({
          firstId: first.id,
          firstTitle: first.title,
          secondId: second.id,
          secondTitle: second.title,
          assigneeLabel: first.assignee_label ?? second.assignee_label ?? null,
          score: match.score,
          reason: match.reason,
        });
      }
    }
  }

  rawCandidates.sort(
    (a, b) => b.score - a.score || a.firstId.localeCompare(b.firstId)
  );

  const used = new Set<string>();
  const selected: TodoDuplicateItem[] = [];
  for (const candidate of rawCandidates) {
    if (selected.length >= maxProposals) break;
    if (used.has(candidate.firstId) || used.has(candidate.secondId)) continue;
    used.add(candidate.firstId);
    used.add(candidate.secondId);
    selected.push(candidate);
  }
  return selected;
}

const SETTLED_BILL_STATUSES = new Set([
  "paid",
  "settled",
  "done",
  "completed",
  "closed",
  "cancelled",
  "canceled",
  "resolved",
]);

/** A bill/renewal node marked paid or settled ("status: paid", paid: true). */
export function isSettledWarrantyNode(node: Pick<GraphNode, "props">): boolean {
  if (node.props.paid === true || node.props.settled === true) return true;
  for (const key of ["status", "payment_status", "bill_status"]) {
    const raw = node.props[key];
    if (typeof raw === "string" && SETTLED_BILL_STATUSES.has(raw.trim().toLowerCase())) {
      return true;
    }
  }
  return false;
}

function findExpiringWarranties(
  nodes: GraphNode[],
  calendarEvents: CalendarEventWithLinks[],
  todayDate: string,
  windowDays: number,
  pastGraceDays: number
): ExpiringWarrantyItem[] {
  // Build set of (nodeId|YYYY-MM-DD) already tracked as active calendar deadlines.
  const trackedDeadlines = new Set<string>();
  for (const ev of calendarEvents) {
    if (ev.status === "cancelled" || ev.kind !== "deadline") continue;
    const datePrefix = extractIsoDate(ev.start_at);
    if (!datePrefix) continue;
    for (const link of ev.links) {
      if (link.relation === "ABOUT") {
        trackedDeadlines.add(`${link.node_id}|${datePrefix}`);
      }
    }
  }

  const results: ExpiringWarrantyItem[] = [];

  for (const node of nodes) {
    if (!WARRANTY_NODE_TYPES.has(node.type) || isArchivedNode(node) || isSettledWarrantyNode(node)) continue;

    for (const [propKey, value] of Object.entries(node.props)) {
      if (!WARRANTY_KEY_RE.test(propKey)) continue;
      const expiresOn = extractIsoDate(value);
      if (!expiresOn) continue;

      if (trackedDeadlines.has(`${node.id}|${expiresOn}`)) continue;

      const daysUntil = diffDays(expiresOn, todayDate);
      if (daysUntil >= -pastGraceDays && daysUntil <= windowDays) {
        results.push({
          nodeId: node.id,
          nodeType: node.type,
          label: node.label,
          propKey,
          expiresOn,
          daysUntil,
        });
      }
    }
  }

  return results.sort((a, b) => a.daysUntil - b.daysUntil);
}

/**
 * Renders a concise, zero-AI-token digest of a GraphHygieneReport for chat
 * (`/hygiene`) or admin notifications.
 */
export function formatHygieneDigest(report: GraphHygieneReport): string {
  const sections: string[] = [];

  if (report.duplicateMerges.length > 0) {
    const lines = report.duplicateMerges.map(
      (m) =>
        `- Merge "${m.duplicateLabel}" (${m.duplicateId}) → "${m.canonicalLabel}" (${m.canonicalId}) [${m.reason}]`
    );
    sections.push(`Possible Duplicate Nodes (${lines.length}):\n${lines.join("\n")}`);
  }

  if (report.duplicateCalendarEvents.length > 0) {
    const lines = report.duplicateCalendarEvents.map(
      (c) =>
        `- Merge "${c.duplicateTitle}" (${c.duplicateStartAt}) → "${c.canonicalTitle}" (${c.canonicalStartAt}) [${c.reason}]`
    );
    sections.push(
      `Possible Duplicate Calendar Events (${lines.length}):\n${lines.join("\n")}`
    );
  }

  if (report.duplicateTodos.length > 0) {
    const lines = report.duplicateTodos.map((d) => {
      const scope = d.assigneeLabel ? ` (${d.assigneeLabel})` : " (Shared)";
      return `- "${d.firstTitle}" (${d.firstId}) ↔ "${d.secondTitle}" (${d.secondId})${scope} [${d.reason}]`;
    });
    sections.push(
      `Possible Duplicate TODOs (${lines.length}):\n${lines.join("\n")}`
    );
  }

  if (report.expiredEvents.length > 0) {
    const lines = report.expiredEvents
      .slice(0, 8)
      .map((e) => `- ${e.label} (${e.eventDate}, ${e.daysPast}d ago)`);
    sections.push(
      `Expired Legacy Event Nodes (${report.expiredEvents.length}):\n${lines.join("\n")}`
    );
  }

  if (report.overdueTasks.length > 0) {
    const lines = report.overdueTasks
      .slice(0, 8)
      .map(
        (t) =>
          `- ${t.label} (due ${t.dueDate}, ${t.daysOverdue}d overdue${t.assignee ? ` — ${t.assignee}` : ""})`
      );
    sections.push(`Overdue Tasks (${report.overdueTasks.length}):\n${lines.join("\n")}`);
  }

  if (report.expiringWarranties.length > 0) {
    const lines = report.expiringWarranties.slice(0, 8).map((w) => {
      const timing =
        w.daysUntil < 0
          ? `expired ${Math.abs(w.daysUntil)}d ago`
          : w.daysUntil === 0
            ? "today"
            : `in ${w.daysUntil}d`;
      return `- ${w.label} — ${w.propKey.replace(/_/g, " ")} (${w.expiresOn}, ${timing})`;
    });
    sections.push(
      `Expiring Warranties & Renewals (${report.expiringWarranties.length}):\n${lines.join("\n")}`
    );
  }

  if (sections.length === 0) {
    return "Graph Hygiene Check: everything looks tidy — no duplicates, expired legacy events, overdue tasks, or expiring warranties found.";
  }

  return `Graph Hygiene Check (${report.scannedAt.slice(0, 10)}):\n\n${sections.join("\n\n")}`;
}
