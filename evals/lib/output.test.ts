import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { EvalSnapshot, EvalTurnRecord } from "../../src/eval/types";
import { renderReview, writeResults, writeReview } from "./output";
import type { Scenario, ScenarioResult } from "./types";

const scenario: Scenario = {
  id: "missed-letter",
  category: "missed-events",
  description: "School letter PDF",
  seed: () => ({ members: [{ key: "mum", name: "Mum", personId: "person:mum" }] }),
  turns: [{ from: "mum", text: "see attached", file: async () => ({ filename: "letter.pdf", mimeType: "application/pdf", bytes: new Uint8Array() }) }],
  checks: [],
  rubric: ["concise", "complete"],
};
const result: ScenarioResult = {
  scenarioId: "missed-letter",
  category: "missed-events",
  repeat: 0,
  checks: [{ name: "calendarHas", pass: false, detail: "nothing found" }],
  codePass: false,
  turns: [{ messageId: "m1", latencyMs: 10, filename: "letter.pdf" }],
};
const turns = [
  {
    turnId: "m1",
    status: "done",
    startedAt: "",
    replies: [
      { seq: 1, turnId: "m1", kind: "buttons", recipientId: "r", body: "Add the play?", buttons: [{ id: "c", title: "Confirm" }], createdAt: "" },
    ],
    agent: {
      toolCalls: [{ step: 1, name: "list_calendar", args: { from: "2037-12-04" } }],
      stagedSummaries: [],
      committedSummaries: [],
    },
  },
] as unknown as EvalTurnRecord[];
const snapshot = { calendar: [], todos: [], shopping: { open: [], bought: [] }, nodes: [], edges: [], stagedActions: [], turns } as EvalSnapshot;

describe("output", () => {
  it("renderReview includes key parts", () => {
    const md = renderReview(scenario, result, turns, snapshot);
    expect(md).toContain("### missed-letter");
    expect(md).toContain("letter.pdf");
    expect(md).toContain("concise");
    expect(md).toContain("complete");
    expect(md).toContain(JSON.stringify({ from: "2037-12-04" }));
    expect(md).toContain("Confirm");
    expect(md).toContain("nothing found");
  });
  it("writes files", () => {
    const dir = mkdtempSync(join(tmpdir(), "eval-"));
    writeResults(dir, { runId: "r" }, [result]);
    writeReview(dir, ["### a", "### b"]);
    expect(JSON.parse(readFileSync(join(dir, "results.json"), "utf8")).results).toHaveLength(1);
    expect(readFileSync(join(dir, "review.md"), "utf8")).toContain("### b");
  });
});
