import {
  normalizeCanonicalNodeId,
  type EdgeRelation,
  type GraphNode,
  type NodeProps,
} from "./types";
import { isArchivedNode } from "./hygiene";

/**
 * Member-scoped project visibility & seeding (Principle P5: Show Each Person
 * What Matters to Them).
 *
 * Personal inflight projects (e.g. side projects or work repos that consume
 * real weekly hours) live as normal `Project` nodes with `scope: "personal"`
 * and `owner_person_id`. They inform the owner's briefing and insights without
 * cluttering other household members.
 */

export type ProjectScope = "household" | "personal";
export type ProjectStatus = "active" | "paused" | "done";
export type ProjectTimeLoad = "low" | "medium" | "high";

export interface ActiveProjectSummary {
  id: string;
  label: string;
  scope: ProjectScope;
  ownerPersonId: string | null;
  status: ProjectStatus;
  targetDate: string | null;
  nextStep: string | null;
  timeLoad: ProjectTimeLoad | null;
  repo: string | null;
  updatedAt: string;
}

export interface SeedProjectInput {
  /** Optional explicit id like "project:garden"; otherwise derived from label. */
  id?: string;
  label: string;
  scope?: ProjectScope;
  ownerPersonId?: string | null;
  status?: ProjectStatus;
  targetDate?: string | null;
  nextStep?: string | null;
  timeLoad?: ProjectTimeLoad | null;
  repo?: string | null;
  notes?: string | null;
}

function getStr(props: NodeProps, key: string): string | null {
  const v = props[key];
  if (typeof v !== "string") return null;
  const trimmed = v.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Determines whether a graph node should be visible to a given household member.
 * Unscoped or `scope: "household"` nodes are visible to everyone; `scope: "personal"`
 * nodes are visible only to their `owner_person_id`.
 */
export function isNodeVisibleToPerson(
  node: Pick<GraphNode, "props">,
  viewerPersonId: string | null
): boolean {
  const scope = getStr(node.props, "scope")?.toLowerCase();
  if (scope !== "personal") return true;
  if (!viewerPersonId) return false;
  const owner = getStr(node.props, "owner_person_id");
  if (!owner) return false;
  return owner === viewerPersonId;
}

/** Extracts active (non-archived, non-done/paused) projects visible to `viewerPersonId`. */
export function extractActiveProjects(
  nodes: readonly GraphNode[],
  viewerPersonId: string | null
): ActiveProjectSummary[] {
  const results: ActiveProjectSummary[] = [];
  for (const node of nodes) {
    if (node.type !== "Project") continue;
    if (isArchivedNode(node)) continue;
    if (!isNodeVisibleToPerson(node, viewerPersonId)) continue;

    const rawStatus = (getStr(node.props, "status") ?? "active").toLowerCase();
    if (rawStatus === "done" || rawStatus === "completed" || rawStatus === "paused") {
      continue;
    }
    const scope: ProjectScope =
      getStr(node.props, "scope")?.toLowerCase() === "personal"
        ? "personal"
        : "household";
    const rawLoad = getStr(node.props, "time_load")?.toLowerCase();
    const timeLoad: ProjectTimeLoad | null =
      rawLoad === "low" || rawLoad === "medium" || rawLoad === "high"
        ? rawLoad
        : null;

    results.push({
      id: node.id,
      label: node.label,
      scope,
      ownerPersonId: getStr(node.props, "owner_person_id"),
      status: "active",
      targetDate: getStr(node.props, "target_date"),
      nextStep: getStr(node.props, "next_step"),
      timeLoad,
      repo: getStr(node.props, "repo"),
      updatedAt: node.updated_at,
    });
  }

  return results.sort((a, b) => {
    // Projects with an upcoming target date come first, then most recently updated.
    if (a.targetDate && b.targetDate) return a.targetDate.localeCompare(b.targetDate);
    if (a.targetDate) return -1;
    if (b.targetDate) return 1;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
}

/** Formats a single calm briefing bullet for an active project. */
export function formatProjectBriefingLine(project: ActiveProjectSummary): string {
  const extras: string[] = [];
  if (project.targetDate) extras.push(`target ${project.targetDate}`);
  if (project.timeLoad === "high") extras.push("heavy load");
  if (project.nextStep) extras.push(`next: ${project.nextStep}`);
  return `- ${project.label}${extras.length > 0 ? ` (${extras.join(" | ")})` : ""}`;
}

/** Builds an idempotent graph mutation for seeding a household or personal project. */
export function buildProjectSeedMutation(input: SeedProjectInput): {
  nodeId: string;
  nodes: Array<{ id: string; type: "Project"; label: string; props: NodeProps }>;
  edges: Array<{ source_id: string; target_id: string; relation: EdgeRelation }>;
} {
  const label = input.label.trim();
  const slug = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const nodeId = normalizeCanonicalNodeId(input.id ?? (slug || "untitled"), "Project");
  const scope: ProjectScope =
    input.scope === "personal" || (!input.scope && input.ownerPersonId)
      ? "personal"
      : "household";

  const props: NodeProps = {
    scope,
    status: input.status ?? "active",
  };
  if (input.ownerPersonId) props.owner_person_id = input.ownerPersonId;
  if (input.targetDate) props.target_date = input.targetDate;
  if (input.nextStep) props.next_step = input.nextStep;
  if (input.timeLoad) props.time_load = input.timeLoad;
  if (input.repo) props.repo = input.repo;
  if (input.notes) props.notes = input.notes;

  const edges: Array<{ source_id: string; target_id: string; relation: EdgeRelation }> = [];
  if (input.ownerPersonId) {
    edges.push({
      source_id: input.ownerPersonId,
      target_id: nodeId,
      relation: "OWNS",
    });
  }

  return {
    nodeId,
    nodes: [{ id: nodeId, type: "Project", label, props }],
    edges,
  };
}

/** Nodes one household member must not see (another member's personal projects). */
export interface HiddenNodes {
  ids: ReadonlySet<string>;
  /** Lower-cased labels, to catch query_sql rows that carry only a label. */
  labels: ReadonlySet<string>;
}

export const NO_HIDDEN_NODES: HiddenNodes = { ids: new Set(), labels: new Set() };

export function hiddenNodesFor(
  nodes: ReadonlyArray<Pick<GraphNode, "id" | "label" | "props">>,
  viewerPersonId: string | null
): HiddenNodes {
  const hidden = nodes.filter((n) => !isNodeVisibleToPerson(n, viewerPersonId));
  return {
    ids: new Set(hidden.map((n) => n.id)),
    labels: new Set(hidden.map((n) => n.label.trim().toLowerCase()).filter(Boolean)),
  };
}

function parsedProps(value: unknown): NodeProps | null {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as NodeProps;
  if (typeof value !== "string" || !value.trimStart().startsWith("{")) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as NodeProps) : null;
  } catch {
    return null;
  }
}

/**
 * True when an object's own fields point at a hidden node: an id or
 * reference field equal to a hidden id, or its own `props` marking it as
 * someone else's personal node. With `loose` (raw SQL rows), any string
 * that contains a hidden id or equals a hidden label also counts.
 */
function refersToHidden(
  obj: Record<string, unknown>,
  hidden: HiddenNodes,
  viewerPersonId: string | null,
  loose: boolean
): boolean {
  for (const [key, value] of Object.entries(obj)) {
    if (typeof value === "string") {
      if (hidden.ids.has(value)) return true;
      if (loose) {
        if (hidden.labels.has(value.trim().toLowerCase())) return true;
        for (const id of hidden.ids) if (value.includes(id)) return true;
      }
    }
    if (key === "props") {
      const props = parsedProps(value);
      if (props && !isNodeVisibleToPerson({ props }, viewerPersonId)) return true;
    }
  }
  return false;
}

/**
 * A whole-graph view (portal /graph, hygiene report) for one viewer: hidden
 * nodes, their edges and anything naming them go; staged actions whose
 * payload mentions a hidden node go whole (their summary would name it).
 */
export function redactSnapshotFor<T extends { staged_actions?: unknown[] }>(
  snapshot: T,
  hidden: HiddenNodes,
  viewerPersonId: string | null
): T {
  if (hidden.ids.size === 0) return snapshot;
  const mentions = (v: unknown) => {
    const json = JSON.stringify(v);
    for (const id of hidden.ids) if (json.includes(id)) return true;
    return false;
  };
  const labelRes = [...hidden.labels].map(
    (l) => new RegExp(String.raw`(?<!\w)${l.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?!\w)`, "i")
  );
  // Logs and conversation text name the project by its label ("Project: Garden shed").
  const namesHidden = (v: unknown) => {
    const json = JSON.stringify(v);
    return labelRes.some((re) => re.test(json));
  };
  const out = redactHiddenNodes(snapshot, hidden, viewerPersonId, { loose: true }) as T & Record<string, unknown>;
  const result: Record<string, unknown> = { ...out };
  if (Array.isArray(out.staged_actions)) result.staged_actions = out.staged_actions.filter((a) => !mentions(a) && !namesHidden(a));
  for (const key of ["audit_log", "recent_messages", "memory_summaries", "episodes"]) {
    const list = out[key];
    if (Array.isArray(list)) result[key] = list.filter((x) => !mentions(x) && !namesHidden(x));
  }
  return result as T;
}

/**
 * Removes every array element (node, edge, link, search hit, SQL row) that
 * refers to a hidden node, at any depth. Objects that only link to a hidden
 * node lose that link but stay. `loose` is for raw query_sql rows.
 */
export function redactHiddenNodes<T>(
  value: T,
  hidden: HiddenNodes,
  viewerPersonId: string | null,
  opts: { loose?: boolean } = {}
): T {
  if (hidden.ids.size === 0) return value;
  const loose = opts.loose ?? false;
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) {
      return v
        .filter(
          (el) =>
            !(el && typeof el === "object" && !Array.isArray(el)) ||
            !refersToHidden(el as Record<string, unknown>, hidden, viewerPersonId, loose)
        )
        .map(walk);
    }
    if (v && typeof v === "object") {
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    }
    return v;
  };
  return walk(value) as T;
}
