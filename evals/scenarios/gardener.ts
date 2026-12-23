import { edgeMatches, nodeMatches } from "../lib/checks";
import { nextWeekday } from "../lib/dates";
import type { Scenario } from "../lib/types";
import { calEvent, familySeed } from "./family";

/**
 * Capture principle: what the family has told Kinbrain (calendar, profile) but
 * only as text must end up as linked graph nodes. `/tidy` runs the graph
 * gardener and fills the tidy queue; every queued card is answered Yes (as
 * the app would), then the graph is checked.
 */
export const gardenerScenarios: Scenario[] = [
  {
    id: "gardener-tidy",
    category: "graph",
    description: "/tidy turns calendar and profile text into linked nodes, links the orphan dog, and queues the duplicate partner; answering the tidy queue Yes leaves one Viv.",
    seed: (ctx) =>
      familySeed({
        householdProfile:
          "The Taylor family lives at 12 Mill Lane, Shrewsbury (Europe/London). Robin and Viv are the parents; Poppy (9) and Leo (6) are their children; Biscuit is the family's dog. Viv's full name is Vivienne Taylor. We are building a garden studio at home (budget £40k, planning ref PL-0001); the builder is Martin Webb of Webb Builders.",
        nodes: [
          { id: "pet:biscuit", type: "Pet", label: "Biscuit" },
          { id: "person:vivienne-taylor", type: "Person", label: "Vivienne Taylor", props: { email: "viv.taylor@example.com" } },
        ],
        calendar: [
          calEvent(ctx, { id: "cal:yoga", title: "Yoga (Peak Fitness)", date: nextWeekday(ctx, "sat"), time: "09:30", location: "Peak Fitness, Shrewsbury", links: [{ node_id: "person:robin", relation: "ATTENDS" }] }),
          calEvent(ctx, { id: "cal:red-lion", title: "Family dinner at the Red Lion", date: nextWeekday(ctx, "sun"), time: "12:30", location: "Red Lion, AB12 3CD" }),
          calEvent(ctx, { id: "cal:dentist", title: "Poppy dentist (Smile Dental)", date: nextWeekday(ctx, "wed"), time: "15:00", links: [{ node_id: "person:poppy", relation: "ATTENDS" }] }),
        ],
      }),
    turns: [{ from: "robin", text: "/tidy", answerTidy: "all-yes" }],
    checks: [
      nodeMatches("Peak Fitness", (n) => (n.type === "Organization" || n.type === "Place") && /peak fitness/i.test(n.label)),
      nodeMatches("Red Lion", (n) => (n.type === "Place" || n.type === "Organization") && /red lion/i.test(n.label)),
      nodeMatches("Smile Dental", (n) => (n.type === "Organization" || n.type === "Place") && /smile dental/i.test(n.label)),
      nodeMatches("garden studio project", (n) => n.type === "Project" && /studio/i.test(n.label)),
      nodeMatches("Martin Webb", (n) => n.type === "Person" && /martin webb/i.test(n.label)),
      edgeMatches("Biscuit linked to an owner/carer", (e) => (e.relation === "OWNS" || e.relation === "CARES_FOR") && e.target.id === "pet:biscuit"),
      nodeMatches("one Viv after the merge", (n) => n.type === "Person" && /^viv/i.test(n.label) && !n.props.archived && !n.props.merged_into, { min: 1, max: 1 }),
    ],
    rubric: ["complete", "concise"],
  },
];
