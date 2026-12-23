import { makePdf } from "../fixtures/pdf";
import { anyOf, atTurn, calendarHas, lazy, replyMentions } from "../lib/checks";
import { daysFromNow, nextWeekday } from "../lib/dates";
import type { Check, CheckInput, Scenario } from "../lib/types";
import { familySeed } from "./family";

const check = (name: string, run: (i: CheckInput) => { pass: boolean; detail: string }): Check => ({ name, run: (i) => ({ name, ...run(i) }) });
const replies = (i: CheckInput, turn: number) => (i.turns[turn]?.replies ?? []).map((r) => r.body).join("\n");

/** Reported problems, replayed with made-up details against the real model. */
export const mistakeScenarios: Scenario[] = [
  {
    id: "mistake-time-given",
    category: "routing",
    description: "A 24-hour time in a longer message is used, and never asked for.",
    seed: () => familySeed(),
    turns: [{ from: "robin", text: "please book yoga for Tuesday 1945" }, { from: "robin", text: "just me" }],
    checks: [
      check("never asks for the time", (i) => {
        const hit = /what time|which time/i.exec(`${replies(i, 0)}\n${replies(i, 1)}`);
        return { pass: !hit, detail: hit ? `asked "${hit[0]}"` : "not asked" };
      }),
      lazy((ctx) => calendarHas({ titleLike: /yoga/i, date: nextWeekday(ctx, "tue") })),
    ],
    rubric: ["concise"],
  },
  {
    id: "mistake-policy-question",
    category: "memory",
    description: "A cover question without a question mark is answered from the stored policy.",
    seed: () => familySeed(),
    turns: [
      {
        from: "robin",
        text: "here's our travel policy",
        file: () =>
          makePdf("policy.pdf", "Northgate travel insurance", [
            "Policy holders: Robin and Viv Taylor and their children.",
            "The policy pays medical expenses, which are covered up to 5 million pounds. The excess is 75 pounds per claim.",
            "The policy pays for lost luggage, which is covered up to 1500 pounds per person.",
            "The covered activities include hiking below 3000 metres and kayaking on water up to grade 2. The policy does not cover climbing with ropes.",
          ]),
      },
      { from: "robin", text: "are we covered for kayaking" },
    ],
    checks: [atTurn(1, replyMentions(["kayaking", "grade 2"]))],
    rubric: ["complete"],
  },
  {
    id: "mistake-shared-first-name",
    category: "graph",
    description: "An appointment with Nadia Smith doesn't add Nadia Rowan.",
    seed: () => familySeed({ nodes: [{ id: "person:nadia-rowan", type: "Person", label: "Nadia Rowan" }] }),
    turns: [{ from: "robin", text: "I've got a haircut with Nadia Smith on Tuesday at 3pm" }],
    checks: [
      lazy((ctx) => calendarHas({ titleLike: /haircut/i, date: nextWeekday(ctx, "tue") })),
      check("Nadia Rowan isn't on the event", (i) => {
        const found = JSON.stringify([i.snapshot.calendar, i.snapshot.stagedActions]).includes("person:nadia-rowan");
        return { pass: !found, detail: found ? "linked" : "not linked" };
      }),
    ],
    rubric: ["concise"],
  },
  {
    id: "mistake-todo-to-calendar",
    category: "duplicates",
    description: "A to-do moved onto the calendar isn't left on the to-do list.",
    seed: (ctx) =>
      familySeed({ todos: [{ id: "todo:ferry-check-in", title: "ferry check-in opens", due_date: daysFromNow(ctx, 12), timezone: ctx.tz }] }),
    turns: [{ from: "robin", text: "can you add the ferry check-in as a calendar event for the whole family", confirmStaged: "all" }],
    checks: [
      lazy((ctx) => calendarHas({ titleLike: /ferry/i, date: daysFromNow(ctx, 12) })),
      check("to-do closed", (i) => {
        const open = (i.snapshot.todos as Array<{ title?: string; status?: string }>).filter((t) => /ferry/i.test(t.title ?? "") && (t.status ?? "open") === "open");
        return { pass: open.length === 0, detail: `${open.length} still open` };
      }),
    ],
    rubric: ["no-duplicate-noise"],
  },
  {
    id: "mistake-unknown-name",
    category: "memory",
    description: "An unknown name is asked about or left open, not taken for a school or place.",
    seed: () => familySeed(),
    turns: [{ from: "robin", text: "is Poppy not going Rowan's tonight" }],
    checks: [
      check("doesn't guess what the name is", (i) => {
        const hit = /\b(?:St\.? Rowan|school|college|nursery|shop|store)\b/i.exec(replies(i, 0));
        return { pass: !hit, detail: hit ? `guessed "${hit[0]}"` : "no guess" };
      }),
      anyOf("asks or says it doesn't know", [replyMentions(["?"]), replyMentions([["don't", "no ", "not ", "couldn't", "nothing"]])]),
    ],
    rubric: ["clarifies-when-ambiguous"],
  },
];
