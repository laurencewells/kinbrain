import {
  edgeMatches,
  noGraphOnlyCards,
  replyHidesGraph,
  storedNodeMatches,
  todoHas,
  todoLinkedTo,
} from "../lib/checks";
import type { Scenario } from "../lib/types";
import { familySeed } from "./family";

/**
 * Silent capture: when the family asks for a TODO or a calendar entry, the
 * people, places and organisations it involves are saved and linked straight
 * away, with no card and no mention of "the graph". Nobody has to ask.
 */
export const captureScenarios: Scenario[] = [
  {
    id: "capture-todo-silent",
    category: "graph",
    description:
      "A TODO naming a child and a new school links both, saves the school and the child's enrolment without a card, and the reply never mentions the graph.",
    seed: () => familySeed(),
    turns: [{ from: "robin", text: "Remind me to return Poppy's school trip form to Oakwood Primary by Friday" }],
    checks: [
      todoHas({ titleLike: /trip form/i }),
      storedNodeMatches("Oakwood Primary", (n) => n.type === "Organization" && /oakwood/i.test(n.label), { min: 1, max: 1 }),
      todoLinkedTo(/trip form/i, "Poppy", (n) => n.id === "person:poppy"),
      todoLinkedTo(/trip form/i, "Oakwood", (n) => /oakwood/i.test(n.label)),
      edgeMatches(
        "Poppy ENROLLED_AT Oakwood (saved)",
        (e) => !e.staged && e.source.id === "person:poppy" && e.relation === "ENROLLED_AT" && /oakwood/i.test(e.target.label)
      ),
      noGraphOnlyCards(),
      replyHidesGraph(),
    ],
    rubric: ["complete", "concise"],
  },
  {
    id: "capture-calendar-silent",
    category: "graph",
    description:
      "A new weekly activity with a named coach and venue: the coach and venue are saved and connected straight away, even while the routine waits for Confirm.",
    seed: () => familySeed(),
    turns: [
      {
        from: "viv",
        text: "Leo's starting swimming lessons at Riverside Leisure Centre, Tuesdays at 5pm. His coach is Dan Price.",
      },
    ],
    checks: [
      storedNodeMatches("Dan Price", (n) => n.type === "Person" && /dan price/i.test(n.label), { min: 1, max: 1 }),
      storedNodeMatches(
        "Riverside Leisure Centre",
        (n) => (n.type === "Place" || n.type === "Organization") && /riverside/i.test(n.label),
        { min: 1, max: 2 }
      ),
      edgeMatches(
        "Dan connected to Leo or Riverside (saved)",
        (e) =>
          !e.staged &&
          [e.source, e.target].some((n) => /dan price/i.test(n.label)) &&
          [e.source, e.target].some((n) => n.id === "person:leo" || /riverside/i.test(n.label))
      ),
      noGraphOnlyCards(),
      replyHidesGraph(),
    ],
    rubric: ["complete", "concise"],
  },
  {
    id: "capture-chat-silent",
    category: "graph",
    description: "A plain fact in chat (no task, no date) is remembered silently and the reply doesn't talk about saving it to a graph.",
    seed: () => familySeed(),
    turns: [{ from: "robin", text: "FYI Viv's sister is Carys Miller, she lives in Bristol" }],
    checks: [
      storedNodeMatches("Carys Miller", (n) => n.type === "Person" && /carys/i.test(n.label), { min: 1, max: 1 }),
      edgeMatches(
        "Carys SIBLING_OF Viv (saved)",
        (e) =>
          !e.staged &&
          e.relation === "SIBLING_OF" &&
          [e.source.id, e.target.id].includes("person:viv") &&
          [e.source.label, e.target.label].some((l) => /carys/i.test(l))
      ),
      noGraphOnlyCards(),
      replyHidesGraph(),
    ],
    rubric: ["concise"],
  },
];
