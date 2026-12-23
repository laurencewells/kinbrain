import type { EdgeRelation, NodeType } from "./types";

/**
 * Which node types each relation may join, read as `source RELATION target`.
 * Relations not listed here are free-form (RELATED_TO, MENTIONS, ...).
 */
const PEOPLE: NodeType[] = ["Person"];
const ORGS: NodeType[] = ["Organization"];
const THINGS: NodeType[] = ["Asset", "Vehicle", "Place", "Pet", "Account", "Document", "Item", "Project", "Organization"];

export const EDGE_RULES: Partial<Record<EdgeRelation, { from: NodeType[]; to: NodeType[] }>> = {
  PARENT_OF: { from: PEOPLE, to: PEOPLE },
  PARTNER_OF: { from: PEOPLE, to: PEOPLE },
  SIBLING_OF: { from: PEOPLE, to: PEOPLE },
  CARES_FOR: { from: ["Person", "Organization"], to: ["Person", "Pet"] },
  LIVES_AT: { from: ["Person", "Pet"], to: ["Place"] },
  WORKS_AT: { from: PEOPLE, to: ["Organization", "Place"] },
  ENROLLED_AT: { from: PEOPLE, to: ORGS },
  OWNS: { from: ["Person", "Organization"], to: THINGS },
  BILLED_BY: { from: ["Account", "Asset", "Vehicle", "Place", "Person", "Document", "Project"], to: ORGS },
  INSURED_BY: { from: ["Asset", "Vehicle", "Place", "Pet", "Person", "Project"], to: ORGS },
  SERVICED_BY: { from: ["Asset", "Vehicle", "Place", "Pet", "Person", "Account", "Project"], to: ["Organization", "Person"] },
  LOCATED_AT: { from: ["Organization", "Asset", "Vehicle", "Pet", "Item", "Project", "Document", "Account"], to: ["Place"] },
  PART_OF: {
    from: ["Asset", "Vehicle", "Place", "Account", "Document", "Item", "Project", "Organization", "Person", "Pet"],
    to: ["Project", "Organization", "Place"],
  },
};

/** Schedule and to-do ids live outside the nodes table (calendar_events, todos). */
export function isExternalEntityId(id: string): boolean {
  return /^(event|routine|cal|task|todo):/.test(id);
}

export type EdgeCheck = "ok" | "reversed" | "invalid";

/** "reversed" means the edge is valid with source and target swapped. */
export function checkEdgeTypes(sourceType: NodeType, targetType: NodeType, relation: EdgeRelation): EdgeCheck {
  const rule = EDGE_RULES[relation];
  if (!rule) return "ok";
  if (rule.from.includes(sourceType) && rule.to.includes(targetType)) return "ok";
  if (rule.from.includes(targetType) && rule.to.includes(sourceType)) return "reversed";
  return "invalid";
}

export interface EdgeFix<E> {
  edges: E[];
  dangling: E[];
  flipped: E[];
  invalid: E[];
}

/**
 * Last line of defence on every graph commit: drop edges whose endpoints don't
 * exist, flip edges written backwards, drop edges the types can't support.
 */
export function sanitizeEdges<E extends { source_id: string; target_id: string; relation: EdgeRelation }>(
  edges: E[],
  typeOf: (id: string) => NodeType | null
): EdgeFix<E> {
  const out: EdgeFix<E> = { edges: [], dangling: [], flipped: [], invalid: [] };
  for (const edge of edges) {
    if (isExternalEntityId(edge.source_id) || isExternalEntityId(edge.target_id)) {
      out.edges.push(edge);
      continue;
    }
    const s = typeOf(edge.source_id);
    const t = typeOf(edge.target_id);
    if (!s || !t) {
      out.dangling.push(edge);
      continue;
    }
    const check = checkEdgeTypes(s, t, edge.relation);
    if (check === "ok") out.edges.push(edge);
    else if (check === "reversed") {
      const flipped = { ...edge, source_id: edge.target_id, target_id: edge.source_id };
      out.flipped.push(flipped);
      out.edges.push(flipped);
    } else out.invalid.push(edge);
  }
  return out;
}

/** A near-miss id for a dangling endpoint: same slug under another prefix (asset:ab19xyz -> vehicle:ab19xyz). */
export function suggestNodeId(missingId: string, existingIds: string[]): string | null {
  const slug = missingId.includes(":") ? missingId.slice(missingId.indexOf(":") + 1) : missingId;
  if (!slug) return null;
  const hits = existingIds.filter((id) => id !== missingId && id.slice(id.indexOf(":") + 1) === slug);
  return hits.length === 1 ? hits[0]! : null;
}
