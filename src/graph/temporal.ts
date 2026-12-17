/**
 * Facts that change over time (after Graphiti's bi-temporal edges, Apache-2.0;
 * idea only, no code copied).
 *
 * Some relationships hold one value at a time: a person lives at one home, a
 * child is enrolled at one school, a car has one insurer, an account one
 * biller. When a new one arrives the old edge is not overwritten or deleted:
 * it gets `valid_until` (and `superseded_by`), and the new edge `valid_from`.
 * Kinbrain then knows both what is true now and what used to be.
 *
 * Only fresh information may change what is current ("supersede" mode: the
 * agent in chat, a conversation wrap-up, a confirmed card). Anything that
 * re-reads old text (the gardener) writes in "keep" mode: it never ends a
 * current fact, never revives an ended one and never adds a second current
 * value for a one-at-a-time relationship.
 */
import type { EdgeRelation, NodeProps } from "./types";

export const ONE_AT_A_TIME_RELATIONS: ReadonlySet<EdgeRelation> = new Set<EdgeRelation>([
  "LIVES_AT",
  "ENROLLED_AT",
  "INSURED_BY",
  "BILLED_BY",
]);

export type TemporalMode = "supersede" | "keep";

export function isCurrentEdge(props: NodeProps | null | undefined): boolean {
  return !props?.valid_until;
}

export interface EdgeWritePlan {
  /** Props to write for the edge, or null to leave it out. */
  write: NodeProps | null;
  /** Other edges (same source + relation) to end, with their new props. */
  end: Array<{ target_id: string; props: NodeProps }>;
}

/**
 * Decides how one edge write lands, given what is stored.
 * @param existing  props of the same source/relation/target edge, if stored
 * @param siblings  other stored edges with the same source and relation
 */
export function planEdgeWrite(
  edge: { source_id: string; target_id: string; relation: EdgeRelation; props?: NodeProps },
  existing: NodeProps | null,
  siblings: ReadonlyArray<{ target_id: string; props: NodeProps }>,
  mode: TemporalMode,
  today: string
): EdgeWritePlan {
  const incoming = { ...(edge.props ?? {}) };
  const exclusive = ONE_AT_A_TIME_RELATIONS.has(edge.relation);
  const currentOthers = exclusive ? siblings.filter((s) => s.target_id !== edge.target_id && isCurrentEdge(s.props)) : [];

  if (existing) {
    if (isCurrentEdge(existing)) {
      // Re-stated: keep what we knew (valid_from etc.), add what's new. Fresh
      // information may also end it outright ("we sold the Golf").
      if (mode === "supersede" && incoming.valid_until) return { write: { ...existing, ...incoming }, end: [] };
      const { valid_until: _drop, ...rest } = incoming;
      return { write: { ...existing, ...rest }, end: [] };
    }
    if (mode === "keep") return { write: null, end: [] };
    // Back to an earlier value (moved back home, returned to the old insurer).
    const { valid_until: _old, superseded_by: _by, ...kept } = existing;
    return {
      write: { ...kept, ...incoming, valid_from: String(incoming.valid_from ?? today) },
      end: endAll(currentOthers, edge.target_id, today),
    };
  }

  // A past fact ("Poppy used to go to Oakwood") is recorded without touching what is current.
  if (incoming.valid_until) return { write: incoming, end: [] };
  if (currentOthers.length > 0) {
    if (mode === "keep") return { write: null, end: [] };
    return {
      write: { ...incoming, valid_from: String(incoming.valid_from ?? today) },
      end: endAll(currentOthers, edge.target_id, today),
    };
  }
  // First value we've heard of: we don't know since when, so no valid_from.
  return { write: incoming, end: [] };
}

function endAll(
  current: ReadonlyArray<{ target_id: string; props: NodeProps }>,
  supersededBy: string,
  today: string
): Array<{ target_id: string; props: NodeProps }> {
  return current.map((c) => ({ target_id: c.target_id, props: { ...c.props, valid_until: today, superseded_by: supersededBy } }));
}

/** " (until 2026-12-05)" / " (since 2026-12-05)" for showing an edge to the model or a person. */
export function edgeTimeNote(props: NodeProps | null | undefined): string {
  if (props?.valid_until) return ` (until ${String(props.valid_until)})`;
  if (props?.valid_from) return ` (since ${String(props.valid_from)})`;
  return "";
}
