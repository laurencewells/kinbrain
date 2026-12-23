import { generateText, Output } from "ai";
import { z } from "zod";
import type { KinbrainEnv } from "../env";
import { resolveLanguageModel, type StoredAiConfig } from "../ai/provider";
import { normalizeEntityLabel } from "../ai/nodeReuse";
import { distinctFromOf, scoreCandidates, type MatchCandidate } from "./matching";
import { checkEdgeTypes, isExternalEntityId } from "./edgeRules";
import {
  AttributeSchema,
  EDGE_RELATIONS,
  attributesToRecord,
  normalizeCanonicalNodeId,
  type EdgeRelation,
  type NodeProps,
  type NodeType,
} from "./types";

/**
 * The graph gardener: Kinbrain's own curation pass. It reads what the household
 * already knows (graph, calendar, to-dos, profile, conversation summaries) and
 * proposes the people, places, organisations, projects, accounts and links that
 * only exist as text, plus duplicates to merge. Code then checks every
 * proposal; the household confirms it like any other change.
 */

export const GARDENER_NODE_TYPES = [
  "Person",
  "Organization",
  "Place",
  "Project",
  "Account",
  "Asset",
  "Vehicle",
  "Pet",
] as const satisfies readonly NodeType[];

export interface GardenerContext {
  today: string;
  nodes: Array<{ id: string; type: NodeType; label: string; props: NodeProps }>;
  /** note: " (until YYYY-MM-DD)" for past facts. */
  edges: Array<{ source_id: string; target_id: string; relation: EdgeRelation; note?: string }>;
  calendar: Array<{ id: string; title: string; start_at: string; location: string | null; notes: string | null; links: string[] }>;
  todos: string[];
  profile: string | null;
  summaries: string[];
}

export const GardenerOutputSchema = z.object({
  add_nodes: z
    .array(
      z.object({
        id: z.string().describe("New id like person:mum, org:peak-fitness, place:hare-and-hounds, project:extension"),
        type: z.enum(GARDENER_NODE_TYPES),
        label: z.string(),
        attributes: z.array(AttributeSchema).describe("Facts from the input only, e.g. address, account_number, role, nickname"),
        evidence: z.string().describe("Where in the input this comes from, briefly"),
      })
    )
    .describe("Entities the input clearly mentions that have no node yet"),
  add_edges: z
    .array(
      z.object({
        source_id: z.string(),
        target_id: z.string(),
        relation: z.enum(EDGE_RELATIONS),
        evidence: z.string(),
      })
    )
    .describe("Relationships the input states, between existing ids or ids in add_nodes"),
  merges: z
    .array(
      z.object({
        keep_id: z.string(),
        merge_id: z.string(),
        reason: z.string(),
      })
    )
    .describe("Two existing nodes of the same type that are clearly the same thing"),
  questions: z.array(z.string()).describe("Up to 3 short questions where a fact is missing or unclear"),
});
export type GardenerOutput = z.infer<typeof GardenerOutputSchema>;

export const GARDENER_SYSTEM = `You tend a family's knowledge graph. The graph should hold every person, organisation, place, project, account, asset, vehicle and pet the family deals with, linked to each other, so their assistant can join things up.

You get the current graph and what the family has told their assistant (calendar, to-dos, profile, conversation summaries). Find what only exists as text and propose it as graph structure.

Propose:
- add_nodes: entities clearly mentioned with no node yet (a gym the calendar names, a pub booked for dinner, relatives, a building project, an energy account, a dog walker). Not events, tasks or shopping items: those live in the calendar and to-dos.
- add_edges: relationships the input states (who owns what, works or studies where, is billed by whom, what is part of which project, where things are). Use existing ids or ids from add_nodes. Direction: source RELATION target, e.g. person OWNS pet, account BILLED_BY org, person WORKS_AT org, thing PART_OF project, person PARENT_OF child.
- merges: existing nodes that are clearly the same thing (same account number, same registration, "Nadia" and "Nadia Rowan" when the input shows they are one person). Keep the more complete one. Never merge two nodes when one lists the other's id in distinct_from: the family said they are different.
- questions: up to 3, only for facts you'd need to fill a gap (e.g. "What is the dentist practice called?").

Priorities: first connect nodes that have no edges at all (every pet is owned by someone; every person is linked to the family, a workplace or a service), then capture missing entities, then merges.

Rules: use only facts in the input; never invent names, numbers or relationships. Prefer fewer, certain proposals over many guesses. Don't re-propose nodes or edges that already exist. Edges marked "(until …)" are past facts: never propose them again as current.`;

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

export function buildGardenerPrompt(ctx: GardenerContext): string {
  const props = (p: NodeProps) => {
    const entries = Object.entries(p).filter(([k, v]) => v !== null && v !== "" && k !== "archived");
    return entries.length ? ` {${entries.slice(0, 6).map(([k, v]) => `${k}: ${truncate(String(v), 60)}`).join("; ")}}` : "";
  };
  return [
    `Today is ${ctx.today}.`,
    "",
    "## Graph nodes",
    ...ctx.nodes.map((n) => `- ${n.id} (${n.type}) "${n.label}"${props(n.props)}`),
    "",
    "## Graph edges",
    ...(ctx.edges.length ? ctx.edges.map((e) => `- ${e.source_id} ${e.relation} ${e.target_id}${e.note ?? ""}`) : ["(none)"]),
    "",
    "## Calendar",
    ...ctx.calendar.map(
      (c) =>
        `- ${c.start_at.slice(0, 16)} "${c.title}"${c.location ? ` @ ${c.location}` : ""}${c.notes ? ` — ${truncate(c.notes.replace(/\s+/g, " "), 160)}` : ""}${c.links.length ? ` [links: ${c.links.join(", ")}]` : ""}`
    ),
    "",
    "## To-dos",
    ...(ctx.todos.length ? ctx.todos.map((t) => `- ${t}`) : ["(none)"]),
    "",
    "## Household profile",
    ctx.profile?.trim() || "(none)",
    "",
    "## Conversation summaries",
    ...(ctx.summaries.length ? ctx.summaries.map((s) => `- ${truncate(s.replace(/\s+/g, " "), 600)}`) : ["(none)"]),
  ].join("\n");
}

export interface GardenerPlan {
  nodes: Array<{ id: string; type: NodeType; label: string; props: NodeProps }>;
  edges: Array<{ source_id: string; target_id: string; relation: EdgeRelation; props: NodeProps }>;
  merges: Array<{ duplicateId: string; duplicateLabel: string; canonicalId: string; canonicalLabel: string; reason: string }>;
  questions: string[];
  /** Why proposals were dropped, for logs and tests. */
  dropped: string[];
}

const MAX_NODES = 25;
const MAX_EDGES = 40;
const MAX_MERGES = 6;

/**
 * Checks the model's proposals against the real graph: new nodes that match an
 * existing one by name are folded into it, edges must join real nodes in a
 * direction their types allow (backwards ones are flipped), existing edges are
 * skipped, merges must join two existing nodes of the same type.
 */
export function planGardenerChanges(output: GardenerOutput, ctx: GardenerContext): GardenerPlan {
  const plan: GardenerPlan = { nodes: [], edges: [], merges: [], questions: [], dropped: [] };
  const existing = new Map(ctx.nodes.map((n) => [n.id, n]));
  const byTypeAndName = new Map<string, string>();
  for (const n of ctx.nodes) byTypeAndName.set(`${n.type}|${normalizeEntityLabel(n.label)}`, n.id);

  const byType = new Map<string, MatchCandidate[]>();
  for (const n of ctx.nodes) {
    const list = byType.get(n.type) ?? [];
    list.push({ id: n.id, type: n.type, label: n.label, props: n.props });
    byType.set(n.type, list);
  }
  const candidatesOf = (type: string): MatchCandidate[] => byType.get(type) ?? [];

  const remap = new Map<string, string>();
  const newTypes = new Map<string, NodeType>();
  for (const raw of output.add_nodes) {
    const id = normalizeCanonicalNodeId(raw.id, raw.type);
    const sameName = byTypeAndName.get(`${raw.type}|${normalizeEntityLabel(raw.label)}`);
    if (existing.has(id) || sameName) {
      remap.set(raw.id, sameName ?? id);
      remap.set(id, sameName ?? id);
      plan.dropped.push(`node ${raw.label}: already in the graph`);
      continue;
    }
    if (newTypes.has(id)) continue;
    // The same scorer as a chat write: "Mike" is the household's Michael, "Sainsbury" its Sainsburys.
    const match = scoreCandidates(
      { type: raw.type, label: raw.label, props: attributesToRecord(raw.attributes) },
      candidatesOf(raw.type),
      { contextIds: [], nowIso: `${ctx.today}T12:00:00Z` }
    );
    if (match.decision === "merge" && match.best) {
      remap.set(raw.id, match.best.id);
      remap.set(id, match.best.id);
      plan.dropped.push(`node ${raw.label}: already in the graph as ${match.best.label}`);
      continue;
    }
    if (match.decision === "ask") {
      // Nobody to ask in a background pass: leave it out rather than add a likely duplicate.
      plan.dropped.push(`node ${raw.label}: might be ${match.ranked.map((r) => r.label).join(" or ")}`);
      continue;
    }
    if (plan.nodes.length >= MAX_NODES) {
      plan.dropped.push(`node ${raw.label}: over the ${MAX_NODES}-node limit`);
      continue;
    }
    remap.set(raw.id, id);
    newTypes.set(id, raw.type);
    byTypeAndName.set(`${raw.type}|${normalizeEntityLabel(raw.label)}`, id);
    plan.nodes.push({
      id,
      type: raw.type,
      label: raw.label.trim(),
      props: { ...attributesToRecord(raw.attributes), gardener_evidence: truncate(raw.evidence, 200) },
    });
  }

  const typeOf = (id: string): NodeType | null => existing.get(id)?.type ?? newTypes.get(id) ?? null;
  const resolve = (id: string) => remap.get(id) ?? normalizeCanonicalNodeId(id);
  const edgeKeys = new Set(ctx.edges.map((e) => `${e.source_id}|${e.relation}|${e.target_id}`));
  for (const raw of output.add_edges) {
    let source = resolve(raw.source_id);
    let target = resolve(raw.target_id);
    const label = `${raw.source_id} ${raw.relation} ${raw.target_id}`;
    if (isExternalEntityId(source) || isExternalEntityId(target) || raw.relation === "SUPERSEDES") {
      plan.dropped.push(`edge ${label}: calendar/to-do links are not gardened`);
      continue;
    }
    const s = typeOf(source);
    const t = typeOf(target);
    if (!s || !t || source === target) {
      plan.dropped.push(`edge ${label}: unknown node`);
      continue;
    }
    const check = checkEdgeTypes(s, t, raw.relation);
    if (check === "invalid") {
      plan.dropped.push(`edge ${label}: ${raw.relation} can't join ${s} to ${t}`);
      continue;
    }
    if (check === "reversed") [source, target] = [target, source];
    const key = `${source}|${raw.relation}|${target}`;
    if (edgeKeys.has(key)) continue;
    if (plan.edges.length >= MAX_EDGES) {
      plan.dropped.push(`edge ${label}: over the ${MAX_EDGES}-edge limit`);
      continue;
    }
    edgeKeys.add(key);
    plan.edges.push({ source_id: source, target_id: target, relation: raw.relation, props: { gardener_evidence: truncate(raw.evidence, 200) } });
  }

  const merged = new Set<string>();
  for (const raw of output.merges) {
    const keep = existing.get(normalizeCanonicalNodeId(raw.keep_id));
    const dup = existing.get(normalizeCanonicalNodeId(raw.merge_id));
    if (!keep || !dup || keep.id === dup.id || keep.type !== dup.type) {
      plan.dropped.push(`merge ${raw.merge_id} -> ${raw.keep_id}: needs two existing nodes of one type`);
      continue;
    }
    if (distinctFromOf(keep.props).has(dup.id) || distinctFromOf(dup.props).has(keep.id)) {
      plan.dropped.push(`merge ${dup.id} -> ${keep.id}: the user said these are different`);
      continue;
    }
    if (merged.has(dup.id) || merged.has(keep.id) || plan.merges.length >= MAX_MERGES) continue;
    merged.add(dup.id);
    plan.merges.push({ duplicateId: dup.id, duplicateLabel: dup.label, canonicalId: keep.id, canonicalLabel: keep.label, reason: truncate(raw.reason, 200) });
  }

  plan.questions = output.questions.map((q) => q.trim()).filter(Boolean).slice(0, 3);
  return plan;
}

const TYPE_PLURAL: Partial<Record<NodeType, string>> = {
  Person: "people",
  Organization: "organisations",
  Place: "places",
  Project: "projects",
  Account: "accounts",
  Asset: "assets",
  Vehicle: "vehicles",
  Pet: "pets",
};

const PLURAL_VERB: Partial<Record<EdgeRelation, string>> = {
  OWNS: "own",
  LIVES_AT: "live at",
  PARENT_OF: "are parents of",
  CARES_FOR: "care for",
  WORKS_AT: "work at",
  ENROLLED_AT: "are enrolled at",
  PART_OF: "are part of",
  LOCATED_AT: "are at",
  BILLED_BY: "are billed by",
  INSURED_BY: "are insured by",
  SERVICED_BY: "are serviced by",
  RELATED_TO: "are related to",
};

function joinNames(names: string[]): string {
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** Human summary for the Confirm card, grouped so it stays short. */
export function describeGardenerAdditions(plan: GardenerPlan, labelOf: (id: string) => string): string {
  const lines = ["Tidy-up — things I've picked up:"];
  const byType = new Map<NodeType, string[]>();
  for (const n of plan.nodes) byType.set(n.type, [...(byType.get(n.type) ?? []), n.label]);
  for (const [type, labels] of byType) lines.push(`• New ${TYPE_PLURAL[type] ?? type}: ${labels.join(", ")}`);

  const verb = (r: EdgeRelation) => r.toLowerCase().replace(/_/g, " ");
  // Shared targets first ("Robin and Viv: owns Biscuit"), then shared sources ("Robin parent of Poppy and Leo").
  const byTarget = new Map<string, string[]>();
  for (const e of plan.edges) {
    const key = `${e.relation}|${e.target_id}`;
    byTarget.set(key, [...(byTarget.get(key) ?? []), e.source_id]);
  }
  const bySource = new Map<string, string[]>();
  for (const [key, sources] of byTarget) {
    const [relation, target] = key.split("|") as [EdgeRelation, string];
    if (sources.length > 1) {
      lines.push(`• ${joinNames(sources.map(labelOf))} ${PLURAL_VERB[relation] ?? `— ${verb(relation)}`} ${labelOf(target)}`);
    } else {
      const k = `${sources[0]}|${relation}`;
      bySource.set(k, [...(bySource.get(k) ?? []), target]);
    }
  }
  for (const [key, targets] of bySource) {
    const [source, relation] = key.split("|") as [string, EdgeRelation];
    lines.push(`• ${labelOf(source)} ${verb(relation)} ${joinNames(targets.map(labelOf))}`);
  }
  return lines.join("\n");
}

export interface GardenerModel {
  propose(ctx: GardenerContext): Promise<GardenerOutput>;
}

export function householdGardenerModel(env: KinbrainEnv, storedConfig: StoredAiConfig | null): GardenerModel {
  return {
    async propose(ctx) {
      const resolved = await resolveLanguageModel(env, storedConfig, { role: "background" });
      const result = await generateText({
        model: resolved.model,
        system: GARDENER_SYSTEM,
        prompt: buildGardenerPrompt(ctx),
        output: Output.object({ schema: GardenerOutputSchema }),
        temperature: 0.1,
        abortSignal: AbortSignal.timeout(60_000),
      });
      return result.output;
    },
  };
}
