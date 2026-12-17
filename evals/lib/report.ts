import { costUsd } from "./pricing";
import type { Grades, RubricItem, ScenarioResult } from "./types";

export type CategorySummary = {
  passRate: number;
  meanRubric: number | null;
  p50Ms: number;
  p95Ms: number;
  n: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
};
export type ScenarioSummary = {
  category: string;
  passRate: number;
  graded: boolean;
  pass: boolean | null;
};
export type Totals = {
  runs: number;
  calls: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  /** null when any run used a model without a price entry. */
  costUsd: number | null;
  costPerRunUsd: number | null;
};
export type Summary = {
  byCategory: Record<string, CategorySummary>;
  byScenario: Record<string, ScenarioSummary>;
  totals: Totals;
};
export type DiffRow = { scenarioId: string; delta: number; flag: "▲" | "▼" | "="; noisy: boolean };

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = p * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return Math.round((sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (idx - lo)) * 1e6) / 1e6;
}

const latency = (r: ScenarioResult) => r.turns.reduce((a, t) => a + t.latencyMs, 0);

/**
 * `rubrics` (scenario id -> listed items) is optional: when given, a scenario only counts as graded
 * once every listed item has a grade; otherwise any grade entry for the scenario counts.
 */
export function summarise(
  results: ScenarioResult[],
  grades: Grades | null,
  rubrics?: Record<string, RubricItem[]>
): Summary {
  const gradeInfo = (id: string): { graded: boolean; scores: number[] } => {
    const g = grades?.[id];
    const scores = g ? Object.values(g).map((x) => x!.score) : [];
    const listed = rubrics?.[id];
    const complete = listed ? listed.every((item) => g?.[item] !== undefined) : scores.length > 0;
    return { graded: complete && scores.length > 0, scores };
  };
  const resultPass = (r: ScenarioResult) => {
    const { graded, scores } = gradeInfo(r.scenarioId);
    return r.codePass && (!graded || scores.every((s) => s >= 1));
  };

  const byScenario: Record<string, ScenarioSummary> = {};
  const scenGroups = new Map<string, ScenarioResult[]>();
  for (const r of results) scenGroups.set(r.scenarioId, [...(scenGroups.get(r.scenarioId) ?? []), r]);
  for (const [id, rs] of scenGroups) {
    const { graded, scores } = gradeInfo(id);
    const passes = rs.filter(resultPass).length;
    byScenario[id] = {
      category: rs[0]!.category,
      passRate: passes / rs.length,
      graded,
      pass: graded ? passes === rs.length && scores.every((s) => s >= 1) : null,
    };
  }

  const byCategory: Record<string, CategorySummary> = {};
  const catGroups = new Map<string, ScenarioResult[]>();
  for (const r of results) catGroups.set(r.category, [...(catGroups.get(r.category) ?? []), r]);
  for (const [cat, rs] of catGroups) {
    const lat = rs.map(latency).sort((a, b) => a - b);
    const ids = [...new Set(rs.map((r) => r.scenarioId))];
    const scores = ids.flatMap((id) => (gradeInfo(id).graded ? gradeInfo(id).scores : []));
    byCategory[cat] = {
      passRate: rs.filter(resultPass).length / rs.length,
      meanRubric: scores.length ? mean(scores) : null,
      p50Ms: percentile(lat, 0.5),
      p95Ms: percentile(lat, 0.95),
      n: rs.length,
      ...tokenCost(rs),
    };
  }
  const t = tokenCost(results);
  const calls = results.reduce((a, r) => a + (r.usage?.calls ?? 0), 0);
  const cached = results.reduce((a, r) => a + (r.usage?.cachedInputTokens ?? 0), 0);
  return {
    byCategory,
    byScenario,
    totals: {
      runs: results.length,
      calls,
      inputTokens: t.inputTokens,
      cachedInputTokens: cached,
      outputTokens: t.outputTokens,
      costUsd: t.costUsd,
      costPerRunUsd: t.costUsd === null || results.length === 0 ? null : t.costUsd / results.length,
    },
  };
}

function tokenCost(rs: ScenarioResult[]): { inputTokens: number; outputTokens: number; costUsd: number | null } {
  let inputTokens = 0;
  let outputTokens = 0;
  let cost: number | null = 0;
  for (const r of rs) {
    if (!r.usage) continue;
    inputTokens += r.usage.inputTokens;
    outputTokens += r.usage.outputTokens;
    const c = costUsd(r.usage, r.modelId);
    cost = c === null || cost === null ? null : cost + c;
  }
  return { inputTokens, outputTokens, costUsd: cost };
}

export function diff(current: Summary, baseline: Summary, repeats: number): DiffRow[] {
  const rows: DiffRow[] = [];
  for (const [id, cur] of Object.entries(current.byScenario)) {
    const base = baseline.byScenario[id];
    if (!base) continue;
    const delta = cur.passRate - base.passRate;
    const catDelta =
      (current.byCategory[cur.category]?.passRate ?? 0) - (baseline.byCategory[base.category]?.passRate ?? 0);
    const sameDirection = Math.sign(catDelta) === Math.sign(delta);
    rows.push({
      scenarioId: id,
      delta,
      flag: delta > 0 ? "▲" : delta < 0 ? "▼" : "=",
      noisy: Math.abs(delta) < 1 / Math.max(1, repeats) || !sameDirection,
    });
  }
  return rows;
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
const kTok = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
const usd = (x: number | null) => (x === null ? "n/a" : `$${x < 0.01 ? x.toFixed(4) : x.toFixed(2)}`);

export function renderTable(summary: Summary, diffs?: DiffRow[]): string {
  const L: string[] = [];
  L.push("| category | n | pass rate | rubric mean | p50 | p95 | tokens in/out | cost |", "|---|---|---|---|---|---|---|---|");
  for (const [cat, c] of Object.entries(summary.byCategory).sort(([a], [b]) => a.localeCompare(b))) {
    L.push(
      `| ${cat} | ${c.n} | ${pct(c.passRate)} | ${c.meanRubric === null ? "-" : c.meanRubric.toFixed(2)} | ${secs(c.p50Ms)} | ${secs(c.p95Ms)} | ${kTok(c.inputTokens)}/${kTok(c.outputTokens)} | ${usd(c.costUsd)} |`
    );
  }
  const t = summary.totals;
  L.push(
    "",
    `Total: ${t.runs} runs, ${t.calls} LLM calls, ${kTok(t.inputTokens)} input (${kTok(t.cachedInputTokens)} cached) / ${kTok(t.outputTokens)} output tokens, cost ${usd(t.costUsd)} (${usd(t.costPerRunUsd)} per scenario run)`
  );
  L.push("", "| scenario | pass rate | graded | pass |" + (diffs ? " vs baseline |" : ""));
  L.push("|---|---|---|---|" + (diffs ? "---|" : ""));
  for (const [id, s] of Object.entries(summary.byScenario).sort(([a], [b]) => a.localeCompare(b))) {
    const d = diffs?.find((x) => x.scenarioId === id);
    const dcell = diffs
      ? ` ${d ? `${d.flag} ${d.delta >= 0 ? "+" : ""}${Math.round(d.delta * 100)}%${d.noisy ? " (noisy)" : ""}` : "new"} |`
      : "";
    const pass = s.pass === null ? "-" : s.pass ? "yes" : "no";
    L.push(`| ${id} | ${pct(s.passRate)} | ${s.graded ? "yes" : "no"} | ${pass} |${dcell}`);
  }
  return L.join("\n");
}
