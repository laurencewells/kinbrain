import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { EvalSnapshot, EvalTurnRecord, Scenario, ScenarioResult } from "./types";

export function writeResults(dir: string, runMeta: Record<string, unknown>, results: ScenarioResult[]): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "results.json"), JSON.stringify({ meta: runMeta, results }, null, 2));
}

export function writeReview(dir: string, sections: string[]): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "review.md"), sections.join("\n\n---\n\n") + "\n");
}

export function renderReview(
  scenario: Scenario,
  result: ScenarioResult,
  turns: EvalTurnRecord[],
  snapshot: EvalSnapshot
): string {
  const L: string[] = [];
  L.push(`### ${scenario.id}${result.repeat ? ` (repeat ${result.repeat})` : ""}`);
  L.push(`Category: ${scenario.category}`, "", scenario.description, "");
  const shoppingCount =
    (snapshot.shopping?.open?.length ?? 0) + (snapshot.shopping?.bought?.length ?? 0);
  L.push(
    `Seed state at end: ${snapshot.calendar.length} calendar event(s), ${snapshot.todos.length} todo(s), ` +
      `${shoppingCount} shopping item(s), ${snapshot.nodes.length} node(s), ${snapshot.stagedActions.length} staged action(s).`,
    ""
  );
  if (result.error) L.push(`**Run error:** ${result.error}`, "");

  scenario.turns.forEach((t, idx) => {
    const rec = turns[idx];
    L.push(`#### Turn ${idx + 1}`);
    L.push(`**User (${t.from}):** ${t.text ?? "(no text)"}`);
    const fname = result.turns[idx]?.filename;
    if (fname) L.push(`Attached file: ${fname}`);
    if (!rec) {
      L.push("_no record_", "");
      return;
    }
    for (const r of rec.replies) {
      if (r.kind === "interim" || r.kind === "delete") continue;
      L.push(`**Kinbrain (${r.kind}):** ${r.body}`);
      if (r.buttons?.length) L.push(`Buttons: ${r.buttons.map((b) => `[${b.title}]`).join(" ")}`);
    }
    const calls = rec.agent?.toolCalls ?? [];
    if (calls.length) {
      L.push("Tool calls:");
      for (const c of calls) L.push(`- step ${c.step} \`${c.name}\` ${JSON.stringify(c.args)}`);
    }
    L.push("");
  });

  const failed = result.checks.filter((c) => !c.pass);
  L.push(`Code checks: ${result.codePass ? "PASS" : "FAIL"}`);
  for (const c of failed) L.push(`- FAILED ${c.name}: ${c.detail}`);
  L.push("", "Rubric (0-2):");
  for (const item of scenario.rubric) {
    L.push(`- ${item}`, "  score:", "  reason:");
  }
  return L.join("\n");
}
