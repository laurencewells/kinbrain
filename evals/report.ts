import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { diff, renderTable, summarise } from "./lib/report";
import type { Grades, RubricItem, ScenarioResult } from "./lib/types";

type Loaded = {
  results: ScenarioResult[];
  grades: Grades | null;
  rubrics?: Record<string, RubricItem[]>;
  repeats: number;
};

const RESULTS_DIR = join(dirname(fileURLToPath(import.meta.url)), "results");

function load(runId: string): Loaded {
  const dir = join(RESULTS_DIR, runId);
  const file = join(dir, "results.json");
  if (!existsSync(file)) throw new Error(`No results.json for run "${runId}" (looked in ${dir}).`);
  const parsed = JSON.parse(readFileSync(file, "utf8")) as {
    meta?: { repeats?: number; rubrics?: Record<string, RubricItem[]> };
    results: ScenarioResult[];
  };
  const gradesFile = join(dir, "grades.json");
  return {
    results: parsed.results,
    grades: existsSync(gradesFile) ? (JSON.parse(readFileSync(gradesFile, "utf8")) as Grades) : null,
    rubrics: parsed.meta?.rubrics,
    repeats: parsed.meta?.repeats ?? 1,
  };
}

export function main(argv = process.argv.slice(2)): number {
  let runId: string | undefined;
  let baselineId: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--baseline") baselineId = argv[++i];
    else if (!argv[i]!.startsWith("--")) runId = argv[i];
  }
  if (!runId) {
    console.error("Usage: npm run eval:report -- <runId> [--baseline <runId>]");
    return 1;
  }
  try {
    const cur = load(runId);
    const curSummary = summarise(cur.results, cur.grades, cur.rubrics);
    let diffs;
    if (baselineId) {
      const base = load(baselineId);
      diffs = diff(curSummary, summarise(base.results, base.grades, base.rubrics), cur.repeats);
    }
    console.log(`Run ${runId}${baselineId ? ` (baseline ${baselineId})` : ""}${cur.grades ? "" : " - no grades.json, rubric not folded in"}\n`);
    console.log(renderTable(curSummary, diffs));
    return 0;
  } catch (e) {
    console.error((e as Error).message);
    return 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exit(main());
}
