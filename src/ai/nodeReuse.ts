import type { KinbrainDO } from "../KinbrainDO";
import type { EdgeRelation, GraphNode, NodeType } from "../graph/types";
import { checkEdgeTypes, isExternalEntityId } from "../graph/edgeRules";
import { normalizeEntityLabel, scoreCandidates, type MatchCandidate } from "../graph/matching";

/** Entity types that name a real-world thing the household already knows; safe to match by name. */
const REUSABLE_TYPES = new Set<string>(["Person", "Organization", "Vehicle", "Place", "Pet", "Asset", "Account"]);

export { normalizeEntityLabel };

/** Relations that best say who someone is, for the "which one?" hint. */
export const HINT_RELATIONS = ["ENROLLED_AT", "WORKS_AT", "LIVES_AT", "PARENT_OF", "SIBLING_OF"];

/** The neighbour that best says who or what something is: a HINT_RELATIONS one first, else any. */
export function neighbourHint(neighbors: Array<{ label: string; relation: string }>): string | undefined {
  return (neighbors.find((n) => HINT_RELATIONS.includes(n.relation)) ?? neighbors[0])?.label;
}

function propsOf(node: { props?: unknown }): Record<string, unknown> {
  if (typeof node.props === "string") {
    try {
      const parsed = JSON.parse(node.props);
      return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return node.props && typeof node.props === "object" ? (node.props as Record<string, unknown>) : {};
}

type NodeLike = { id: string; type: string; label: string; props?: Record<string, unknown> };
type EdgeLike = { source_id: string; target_id: string };

/** "Nadia" vs stored "Nadia Rowan": every word of the new label is in the stored, longer one. */
function isShortFormOf(label: string, storedLabel: string): boolean {
  const w = (l: string) => l.toLowerCase().split(/[^a-z0-9-]+/).filter(Boolean);
  const mine = w(label);
  const theirs = w(storedLabel);
  return mine.length > 0 && mine.length < theirs.length && mine.every((x) => theirs.includes(x));
}

/** A new mention Kinbrain can't place: which existing ones it might be. */
export type UnclearMention = {
  mentionId: string;
  label: string;
  type: string;
  candidates: Array<{ id: string; label: string; hint?: string }>;
};

/**
 * Scored entity reuse (src/graph/matching.ts): a proposed node whose id is
 * new is matched against existing nodes of its type. A clear match is mapped
 * onto the existing node (keeping its id and label, new props merged over
 * the old); an unclear one is left as is and reported in `unclear`, for the
 * caller to ask about or drop. Edges are re-pointed via the returned map.
 */
export async function reuseExistingNodes<N extends NodeLike, E extends EdgeLike>(
  stub: DurableObjectStub<KinbrainDO>,
  nodes: N[],
  edges: E[],
  opts: { contextIds?: string[]; nowIso?: string } = {}
): Promise<{ nodes: N[]; edges: E[]; remap: Map<string, string>; unclear: UnclearMention[] }> {
  const remap = new Map<string, string>();
  const unclear: UnclearMention[] = [];
  const byType = new Map<string, Array<MatchCandidate & { neighbors: Array<{ id: string; label: string; relation: string }> }>>();
  const candidatesOf = async (type: string) => {
    if (!byType.has(type)) {
      const rows = await stub.listMatchCandidates(type);
      byType.set(
        type,
        rows.map((r) => ({
          id: r.id,
          type: r.type,
          label: r.label,
          props: propsOf(r),
          updated_at: r.updated_at,
          neighborIds: r.neighbors.map((n) => n.id),
          household: r.household,
          neighbors: r.neighbors,
        }))
      );
    }
    return byType.get(type)!;
  };

  const stored = new Map<string, GraphNode>();
  for (const node of nodes) {
    const row = await stub.getNodeById(node.id);
    if (row) stored.set(node.id, row);
  }
  // Everything this write names (links, edge ends, existing nodes) is context;
  // a new id counts once it has been matched to an existing one.
  const mentioned = new Set(opts.contextIds ?? []);
  for (const e of edges) {
    mentioned.add(e.source_id);
    mentioned.add(e.target_id);
  }
  for (const id of stored.keys()) mentioned.add(id);
  const nowIso = opts.nowIso ?? new Date().toISOString();

  // Places, schools and other things first, so a matched one can tell which person is meant.
  const order = nodes.map((_, i) => i).sort((a, b) => Number(nodes[a]!.type === "Person") - Number(nodes[b]!.type === "Person"));
  const outByIndex = new Map<number, N>();
  for (const i of order) {
    const node = nodes[i]!;
    const existing = stored.get(node.id);
    if (!REUSABLE_TYPES.has(node.type) || existing) {
      // "Nadia" for the chosen person:nadia-rowan must not shorten the stored name.
      outByIndex.set(i, existing && isShortFormOf(node.label, existing.label) ? { ...node, label: existing.label } : node);
      continue;
    }
    const candidates = await candidatesOf(node.type);
    const contextIds = [...mentioned].filter((id) => id !== node.id).map((id) => remap.get(id) ?? id);
    const result = scoreCandidates(node, candidates, { contextIds, nowIso });
    if (result.decision === "merge" && result.best) {
      const match = candidates.find((c) => c.id === result.best!.id)!;
      remap.set(node.id, match.id);
      outByIndex.set(i, { ...node, id: match.id, label: match.label, props: { ...match.props, ...(node.props ?? {}) } });
      continue;
    }
    if (result.decision === "ask") {
      unclear.push({
        mentionId: node.id,
        label: node.label,
        type: node.type,
        candidates: result.ranked.map((r) => {
          const neighbors = candidates.find((c) => c.id === r.id)?.neighbors ?? [];
          const hint = neighbourHint(neighbors);
          return hint ? { id: r.id, label: r.label, hint } : { id: r.id, label: r.label };
        }),
      });
    }
    outByIndex.set(i, node);
  }
  const outNodes = nodes.map((_, i) => outByIndex.get(i)!);
  unclear.sort((a, b) => nodes.findIndex((n) => n.id === a.mentionId) - nodes.findIndex((n) => n.id === b.mentionId));

  const mapId = (id: string) => remap.get(id) ?? id;
  const seen = new Set<string>();
  const dedupedNodes = outNodes.filter((n) => (seen.has(n.id) ? false : (seen.add(n.id), true)));
  const outEdges = edges.map((e) => ({ ...e, source_id: mapId(e.source_id), target_id: mapId(e.target_id) }));
  return { nodes: dedupedNodes, edges: outEdges, remap, unclear };
}

const TITLED_NAME = /\b(Dr|Mr|Mrs|Ms|Miss|Prof)\.?\s+([A-Z][A-Za-z'’-]+)/g;

/**
 * "Dr Patel" in a calendar/TODO title when Kinbrain knows a Patel: the entry
 * names someone the model didn't link or add. Returns one "which one?" per
 * titled surname that matches known people, unless the write already links
 * one of them or adds a node with that name (which the scorer then handles).
 */
export async function titledNameMentions(
  stub: DurableObjectStub<KinbrainDO>,
  titles: string[],
  resolvedIds: Set<string>,
  proposedNodes: Array<{ type: string; label: string }>
): Promise<UnclearMention[]> {
  const out: UnclearMention[] = [];
  const seen = new Set<string>();
  let people: Awaited<ReturnType<KinbrainDO["listMatchCandidates"]>> | undefined;
  for (const title of titles) {
    for (const m of title.matchAll(TITLED_NAME)) {
      const mention = `${m[1]} ${m[2]}`;
      const surname = m[2]!.toLowerCase();
      if (seen.has(surname)) continue;
      seen.add(surname);
      if (proposedNodes.some((n) => n.type === "Person" && n.label.toLowerCase().includes(surname))) continue;
      people ??= await stub.listMatchCandidates("Person");
      const known = people.filter((p) => p.label.toLowerCase().split(/\s+/).pop() === surname);
      if (known.length === 0 || known.some((p) => resolvedIds.has(p.id))) continue;
      out.push({
        mentionId: `titled:${surname}`,
        label: mention,
        type: "Person",
        candidates: known.map((p) => {
          const hint = neighbourHint(p.neighbors);
          return hint ? { id: p.id, label: p.label, hint } : { id: p.id, label: p.label };
        }),
      });
    }
  }
  return out;
}

export function remapLinks<T extends { links?: Array<{ node_id: string }> }>(ops: T[], remap: Map<string, string>): T[] {
  if (remap.size === 0) return ops;
  return ops.map((op) =>
    op.links ? { ...op, links: op.links.map((l) => ({ ...l, node_id: remap.get(l.node_id) ?? l.node_id })) } : op
  );
}

const ID_PREFIXES = ["person", "org", "organization", "vehicle", "asset", "place", "pet", "project", "account", "doc", "document", "item"];

/**
 * Tool-side edge check so the model can correct itself: names edges whose
 * endpoint doesn't exist (with a near-miss suggestion) or whose node types
 * can't support the relation. Edges written backwards are fine here: the DO
 * flips them on commit.
 */
export async function edgeProblems(
  stub: DurableObjectStub<KinbrainDO>,
  nodes: Array<{ id: string; type: string }>,
  edges: Array<{ source_id: string; target_id: string; relation: string }>
): Promise<string | null> {
  if (edges.length === 0) return null;
  const types = new Map<string, string | null>(nodes.map((n) => [n.id, n.type]));
  const typeOf = async (id: string): Promise<string | null> => {
    if (!types.has(id)) types.set(id, (await stub.getNodeById(id))?.type ?? null);
    return types.get(id)!;
  };
  const problems: string[] = [];
  for (const e of edges) {
    // Schedule/to-do ids and SUPERSEDES are checked by their own guards; the
    // DO still drops anything dangling at commit.
    if (e.relation === "SUPERSEDES" || isExternalEntityId(e.source_id) || isExternalEntityId(e.target_id)) continue;
    for (const id of [e.source_id, e.target_id]) {
      if (await typeOf(id)) continue;
      const slug = id.slice(id.indexOf(":") + 1);
      let hint = "";
      for (const prefix of ID_PREFIXES) {
        const candidate = `${prefix}:${slug}`;
        if (candidate !== id && (await stub.getNodeById(candidate))) {
          hint = ` Did you mean "${candidate}"?`;
          break;
        }
      }
      problems.push(`Edge ${e.source_id} ${e.relation} ${e.target_id}: node "${id}" does not exist and is not created in this call.${hint}`);
    }
    const s = await typeOf(e.source_id);
    const t = await typeOf(e.target_id);
    if (s && t && checkEdgeTypes(s as NodeType, t as NodeType, e.relation as EdgeRelation) === "invalid") {
      problems.push(`Edge ${e.source_id} ${e.relation} ${e.target_id}: ${e.relation} cannot join a ${s} to a ${t}.`);
    }
  }
  return problems.length > 0 ? `${problems.join(" ")} Fix the edges (create the node, use the existing id, or pick another relation) and call again.` : null;
}
