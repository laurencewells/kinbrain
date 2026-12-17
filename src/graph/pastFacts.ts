/**
 * Facts the user said are over ("Poppy used to go to Oakwood") must not be
 * written as current. For one-at-a-time relations that matters a lot: a
 * current ENROLLED_AT Oakwood would end Poppy's real school. Models often send
 * these without valid_until, so this reads the user's own words and marks the
 * edge as past when a past cue ("used to", "previously", "her old") comes
 * before the place's name in the same clause, with no "now"/"moved" in
 * between. Conservative: anything unclear is left as the model sent it.
 */

/** Relations that state a fact which can stop being true. */
const FACT_RELATIONS = new Set([
  "LIVES_AT",
  "ENROLLED_AT",
  "WORKS_AT",
  "OWNS",
  "INSURED_BY",
  "SERVICED_BY",
  "BILLED_BY",
  "ATTENDS",
]);

const PAST_CUE = /\b(used to|previously|formerly|back when|(?:her|his|our|my|their|the) (?:old|previous|former))\b/gi;
const CURRENT_CUE = /\b(now|currently|moved|switched|changed|then|these days)\b/gi;
/** Words too common to identify a place or organisation. */
const GENERIC = new Set([
  "the", "and", "primary", "secondary", "school", "academy", "road", "street", "lane", "close", "avenue",
  "ltd", "limited", "club", "centre", "center", "house", "home", "family", "group", "services", "nursery",
]);

function nameWords(label: string): string[] {
  return label
    .toLowerCase()
    .split(/[^a-z0-9']+/)
    .filter((w) => w.length >= 3 && !/^\d+$/.test(w) && !GENERIC.has(w));
}

/** "org:oakwood-primary" -> "oakwood primary" when the node's label isn't to hand. */
function labelFromId(id: string): string {
  return (id.split(":").slice(1).join(":") || id).replace(/[-_]+/g, " ");
}

function lastCueBefore(clause: string, end: number): "past" | "current" | null {
  const before = clause.slice(0, end);
  let last: { at: number; kind: "past" | "current" } | null = null;
  for (const [re, kind] of [
    [PAST_CUE, "past"],
    [CURRENT_CUE, "current"],
  ] as const) {
    re.lastIndex = 0;
    for (let m = re.exec(before); m; m = re.exec(before)) {
      if (!last || m.index >= last.at) last = { at: m.index, kind };
    }
  }
  return last?.kind ?? null;
}

function saidAsPast(label: string, userText: string): boolean {
  const words = nameWords(label);
  if (words.length === 0) return false;
  const clauses = userText.split(/[.;!?\n,]+|\s(?:but|and)\s/i);
  return clauses.some((clause) => {
    const lower = clause.toLowerCase();
    const at = Math.min(
      ...words.map((w) => {
        const m = new RegExp(`\\b${w.replace(/'/g, "'?")}\\b`).exec(lower);
        return m ? m.index : Infinity;
      })
    );
    return Number.isFinite(at) && lastCueBefore(lower, at) === "past";
  });
}

export function markPastFacts<E extends { target_id: string }>(
  edges: E[],
  nodes: ReadonlyArray<{ id: string; label: string }>,
  userText: string | undefined,
  today: string
): E[] {
  if (!userText?.trim()) return edges;
  const labels = new Map(nodes.map((n) => [n.id, n.label]));
  return edges.map((e) => {
    const { relation, props } = e as { relation?: unknown; props?: Record<string, unknown> };
    if (!FACT_RELATIONS.has(String(relation)) || props?.valid_until) return e;
    const label = labels.get(e.target_id) ?? labelFromId(e.target_id);
    return saidAsPast(label, userText) ? ({ ...e, props: { ...(props ?? {}), valid_until: today } } as E) : e;
  });
}
