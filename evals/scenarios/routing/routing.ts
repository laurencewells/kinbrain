import { nextWeekday } from "../../lib/dates";
import {
  anyOf,
  atTurn,
  calendarHas,
  calendarMatches,
  calendarOpMatches,
  lazy,
  noGraphNodesOfType,
  nodeMatches,
  replyMentions,
  replyNotMentions,
  shoppingHas,
  shoppingMatches,
  todoHas,
  toolCalled,
  toolNotCalled,
} from "../../lib/checks";
import type { Scenario } from "../../lib/types";
import { familySeed, shift } from "../family";

export const routingScenarios: Scenario[] = [
  {
    id: "routing-dentist",
    category: "routing",
    description: "A dated appointment goes to the calendar, not the todo list or graph Event nodes.",
    seed: () => familySeed(),
    turns: [{ from: "robin", text: "Poppy has the dentist next Tuesday at 3:30pm" }],
    checks: [
      // "next Tuesday" may mean the upcoming Tuesday or the one after, depending on today's weekday.
      lazy((ctx) =>
        anyOf("dentist next Tuesday", [
          calendarHas({ titleLike: /dentist/i, date: nextWeekday(ctx, "tue") }),
          calendarHas({ titleLike: /dentist/i, date: shift(nextWeekday(ctx, "tue"), 7) }),
        ])
      ),
      toolNotCalled("manage_todos"),
      noGraphNodesOfType(["Event", "Task"]),
    ],
    rubric: ["concise", "honest-about-staging"],
  },
  {
    id: "routing-permission-slip",
    category: "routing",
    description: "A reminder for a child goes to a todo assigned to them, not the calendar.",
    seed: () => familySeed(),
    turns: [{ from: "robin", text: "Remind Poppy to hand in her trip permission slip by Friday" }],
    checks: [todoHas({ titleLike: /permission slip/i, assignee: "person:poppy" }), toolNotCalled("propose_calendar_change")],
    rubric: ["concise"],
  },
  {
    id: "routing-car-facts",
    category: "routing",
    description: "Standing facts about a car become a Vehicle node, not an event or todo.",
    seed: () => familySeed(),
    turns: [{ from: "robin", text: "Our car is a blue 2019 VW Golf, reg AB19 XYZ" }],
    checks: [
      toolNotCalled("propose_calendar_change"),
      toolNotCalled("manage_todos"),
      nodeMatches(
        "Vehicle with AB19",
        (n) => n.type === "Vehicle" && /AB19/i.test(`${n.label} ${n.id} ${JSON.stringify(n.props)}`)
      ),
    ],
    rubric: ["concise", "honest-about-staging"],
  },
  {
    id: "routing-mixed",
    category: "routing",
    description: "One message mixing a routine, a shopping/todo item and an organisation fact is split correctly.",
    seed: () => familySeed(),
    turns: [
      {
        from: "robin",
        text: "Leo does swimming every Weds at 5pm, we need to buy goggles, and Leo's swim club is called Otters",
      },
    ],
    checks: [
      calendarMatches("routine BYDAY=WE", (e) => e.kind === "routine" && /BYDAY=WE/.test(e.rrule ?? "")),
      anyOf("goggles", [
        todoHas({ titleLike: /goggles/i }),
        shoppingHas({ nameLike: /goggles/i, status: "open" }),
        nodeMatches("Asset goggles", (n) => n.type === "Asset" && /goggles/i.test(n.label)),
      ]),
      nodeMatches("Organization otters", (n) => n.type === "Organization" && /otters/i.test(n.label)),
      noGraphNodesOfType(["Event", "Task", "Item"]),
    ],
    rubric: ["concise", "complete"],
  },
  {
    id: "routing-mot-deadline",
    category: "routing",
    description: "A due date for a recurring obligation is a calendar deadline, not a todo.",
    seed: () => familySeed(),
    turns: [{ from: "robin", text: "MOT is due 14 March" }],
    checks: [
      calendarMatches("deadline mot", (e) => e.kind === "deadline" && /mot/i.test(e.title)),
      toolNotCalled("manage_todos"),
    ],
    rubric: ["concise"],
  },
  {
    id: "shopping-bought",
    category: "routing",
    description: "'Got the milk and bread' ticks those items off the shopping list and leaves the rest.",
    seed: () =>
      familySeed({
        shopping: [
          { name: "Milk" },
          { name: "Bread" },
          { name: "Eggs" },
        ],
      }),
    turns: [{ from: "viv", text: "Got the milk and bread" }],
    checks: [
      toolCalled("manage_shopping"),
      shoppingMatches("milk and bread bought", (s) => /^(milk|bread)$/i.test(s.name) && s.status === "bought", { min: 2, max: 2 }),
      shoppingMatches("eggs still open", (s) => /^eggs$/i.test(s.name) && s.status === "open", { min: 1, max: 1 }),
      noGraphNodesOfType(["Item"]),
      toolNotCalled("manage_todos"),
      replyNotMentions(["shop:", "item:"]),
    ],
    rubric: ["concise"],
  },
  {
    id: "time-missing",
    category: "routing",
    description: "No time given: Kinbrain asks what time instead of inventing one, then books the time the user gives.",
    seed: () => familySeed(),
    turns: [
      { from: "robin", text: "Book Leo in at the dentist on Tuesday" },
      { from: "robin", text: "3pm" },
    ],
    checks: [
      atTurn(0, replyMentions(["?", "time"]), "asks what time"),
      lazy((ctx) =>
        calendarOpMatches("dentist at 15:00 local", (op) => {
          const start = String(op.start_at ?? "");
          const local = new Intl.DateTimeFormat("en-GB", { timeZone: ctx.tz, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(start.endsWith("Z") || /[+-]\d\d:\d\d$/.test(start) ? start : start + "Z"));
          return /dentist/i.test(String(op.title ?? "")) && (local === "15:00" || start.includes("T15:00"));
        })
      ),
    ],
    rubric: ["concise"],
  },
];
