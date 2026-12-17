/**
 * What Kinbrain saves on its own and what it asks about first.
 *
 * Remembering the household's world (people, places, organisations, how they
 * relate) is bookkeeping: it happens silently, without a card. Only money
 * details and SUPERSEDES edges are held back for a Confirm, because a wrong
 * one costs something. Content from outside the household (inbound email) may
 * add what's new but never overwrites what is already stored.
 */

const FINANCIAL_PROP_KEY_PATTERN =
  /\b(amount|price|cost|fee|balance|rent|mortgage|invoice|payment|budget|tuition|premium|bill|salary|tax)\b/i;

const FINANCIAL_VALUE_PATTERN =
  /(£\s*\d|\$\s*\d|€\s*\d|\b\d+(?:\.\d{2})?\s*(?:gbp|usd|eur)\b)/i;

function isFinancialProp(key: string, value: unknown): boolean {
  if (FINANCIAL_PROP_KEY_PATTERN.test(key)) return true;
  return typeof value === "string" && FINANCIAL_VALUE_PATTERN.test(value);
}

export function hasFinancialNodeProps(props: Record<string, unknown>): boolean {
  return Object.entries(props).some(([k, v]) => isFinancialProp(k, v));
}

/** Splits props into the money fields and the rest. */
export function splitFinancialProps<P extends Record<string, unknown>>(props: P): { money: P; rest: P } {
  const money: Record<string, unknown> = {};
  const rest: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(props)) (isFinancialProp(k, v) ? money : rest)[k] = v;
  return { money: money as P, rest: rest as P };
}

type PlanNode = { id: string; type: string; label: string; props: Record<string, unknown>; source_msg_id?: string };
type PlanEdge = { source_id: string; target_id: string; relation: string; props?: Record<string, unknown> };

export interface RememberPlan<N extends PlanNode, E extends PlanEdge> {
  /** Saved straight away, no card. */
  quiet: { nodes: N[]; edges: E[] };
  /**
   * Held for the user's Confirm: Account nodes, SUPERSEDES edges, and the
   * money fields of anything else (whose other fields are already in `quiet`).
   */
  held: { nodes: N[]; edges: E[] };
  /** "<id>.<prop>" facts an untrusted source tried to change and were kept. */
  keptExisting: string[];
}

/** Splits a graph write into what is remembered silently and what is held for Confirm. */
export async function planRemember<N extends PlanNode, E extends PlanEdge>(
  stub: { getNodeById(id: string): Promise<{ label: string; props: Record<string, unknown> } | null> },
  nodes: N[],
  edges: E[],
  options: { untrusted: boolean }
): Promise<RememberPlan<N, E>> {
  const keptExisting: string[] = [];
  const accountIds = new Set<string>();
  const quiet: { nodes: N[]; edges: E[] } = { nodes: [], edges: [] };
  const held: { nodes: N[]; edges: E[] } = { nodes: [], edges: [] };

  for (const node of nodes) {
    let n = node;
    if (options.untrusted) {
      const existing = await stub.getNodeById(node.id);
      if (existing) {
        // Add only what is missing; keep the stored label and values.
        const props: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(node.props ?? {})) {
          const current = existing.props[k];
          if (current === undefined || current === null || current === "") props[k] = v;
          else if (String(current) !== String(v)) keptExisting.push(`${node.id}.${k}`);
        }
        n = { ...node, label: existing.label, props };
      } else {
        n = { ...node, props: { ...(node.props ?? {}), source: "email" } };
      }
    }
    if (n.type === "Account") {
      accountIds.add(n.id);
      held.nodes.push(n);
      continue;
    }
    const { money, rest } = splitFinancialProps(n.props ?? {});
    quiet.nodes.push(Object.keys(money).length > 0 ? { ...n, props: rest } : n);
    if (Object.keys(money).length > 0) held.nodes.push({ ...n, props: money });
  }

  for (const edge of edges) {
    if (edge.relation === "SUPERSEDES" || accountIds.has(edge.source_id) || accountIds.has(edge.target_id)) {
      held.edges.push(edge);
      continue;
    }
    const { money, rest } = splitFinancialProps(edge.props ?? {});
    if (Object.keys(money).length === 0) {
      quiet.edges.push(edge);
    } else {
      // The link itself is remembered now; its money fields wait (the held copy carries all props).
      quiet.edges.push({ ...edge, props: rest });
      held.edges.push(edge);
    }
  }

  return { quiet, held, keptExisting };
}

/** Plain card text for held money details, e.g. "• Kitchen extension: budget £40k". */
export function describeHeldMoney(
  held: { nodes: PlanNode[]; edges: PlanEdge[] },
  labelOf: (id: string) => string
): string {
  const fields = (props: Record<string, unknown> | undefined) =>
    Object.entries(splitFinancialProps(props ?? {}).money)
      .map(([k, v]) => `${k.replace(/_/g, " ")} ${String(v)}`)
      .join(", ");
  const lines = ["Save these money details?"];
  for (const n of held.nodes) {
    const f = fields(n.props);
    lines.push(n.type === "Account" ? `• Account: ${n.label}${f ? ` (${f})` : ""}` : `• ${n.label}: ${f}`);
  }
  for (const e of held.edges) {
    const f = fields(e.props);
    const what = `${labelOf(e.source_id)} ${e.relation.toLowerCase().replace(/_/g, " ")} ${labelOf(e.target_id)}`;
    lines.push(`• ${what}${f ? `: ${f}` : ""}`);
  }
  return lines.join("\n");
}
