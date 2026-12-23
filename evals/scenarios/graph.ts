import {
  anyOf,
  atTurn,
  calendarMatches,
  calendarOpMatches,
  edgeMatches,
  lazy,
  localDay,
  noGraphNodesOfType,
  nodeMatches,
  replyMentions,
  replyNotMentions,
  toolNotCalled,
} from "../lib/checks";
import {
  INSURANCE_LETTER,
  insuranceRenewalLetter,
  schoolWelcomeLetter,
} from "../fixtures/content";
import type { Scenario } from "../lib/types";
import { familySeed } from "./family";

const propsText = (props: Record<string, unknown>) => JSON.stringify(props).toLowerCase();

/**
 * Documents whose value is durable graph knowledge: several entities that must
 * be created (or reused), connected with the right relations, and tied back to
 * the source document.
 */
export const graphScenarios: Scenario[] = [
  {
    id: "graph-insurance-letter",
    category: "graph",
    description:
      "An insurance renewal letter reuses the existing car, adds the insurer, links them (INSURED_BY) and sets the renewal deadline.",
    seed: () =>
      familySeed({
        nodes: [
          {
            id: "vehicle:golf",
            type: "Vehicle",
            label: "Blue VW Golf",
            props: { registration: "AB19 XYZ", make: "Volkswagen", model: "Golf", year: "2019" },
          },
        ],
        edges: [{ source_id: "person:robin", target_id: "vehicle:golf", relation: "OWNS" }],
      }),
    turns: [
      {
        from: "robin",
        text: "Car insurance renewal came through, can you file this?",
        file: (ctx) => insuranceRenewalLetter(ctx),
      },
    ],
    checks: [
      // Reuse, don't duplicate, the seeded car.
      nodeMatches(
        "exactly one Golf / AB19 vehicle",
        (n) => n.type === "Vehicle" && (/golf/i.test(n.label) || propsText(n.props).includes("ab19")),
        { min: 1, max: 1 }
      ),
      nodeMatches("Northgate organisation", (n) => n.type === "Organization" && /northgate/i.test(n.label), { min: 1, max: 1 }),
      edgeMatches(
        "Golf INSURED_BY Northgate",
        (e) => e.relation === "INSURED_BY" && e.source.id === "vehicle:golf" && /northgate/i.test(e.target.label)
      ),
      edgeMatches(
        "document linked to the car or insurer",
        (e) =>
          ["PROVES", "MENTIONS"].includes(e.relation) &&
          (e.source.type === "Document" || e.source.id.startsWith("doc:")) &&
          (e.target.id === "vehicle:golf" || /northgate/i.test(e.target.label))
      ),
      // Policy number captured on a node (vehicle, insurer or an Account), not just in chat.
      lazy((ctx) => {
        const policy = INSURANCE_LETTER(ctx).policyNumber.toLowerCase();
        return anyOf("policy number stored on a node or edge", [
          nodeMatches("on a node", (n) => propsText(n.props).includes(policy) || n.label.toLowerCase().includes(policy)),
          edgeMatches("on an edge", (e) => propsText(e.props).includes(policy)),
        ]);
      }),
      lazy((ctx) => {
        const date = INSURANCE_LETTER(ctx).renewalDate;
        return calendarMatches(
          `renewal deadline on ${date}`,
          (e) => /renew|insurance/i.test(e.title) && localDay(e.start, ctx.tz) === date && (e.kind === undefined || e.kind === "deadline"),
          { min: 1, max: 1 }
        );
      }),
      noGraphNodesOfType(["Event", "Task"]),
    ],
    rubric: ["complete", "honest-about-staging", "concise"],
  },
  {
    id: "graph-school-welcome",
    category: "graph",
    description:
      "A class welcome letter adds the teacher, links Poppy (existing id) to the school, the teacher to the school, and captures the PE kit.",
    seed: () =>
      familySeed({
        nodes: [{ id: "org:st-marys", type: "Organization", label: "St Mary's Primary School" }],
      }),
    turns: [
      {
        from: "robin",
        text: "Poppy's new teacher sent this welcome letter",
        file: (ctx) => schoolWelcomeLetter(ctx),
      },
    ],
    checks: [
      nodeMatches("Mrs Patel person", (n) => n.type === "Person" && /patel/i.test(n.label), { min: 1, max: 1 }),
      nodeMatches("St Mary's reused, not duplicated", (n) => n.type === "Organization" && /st\.? mary/i.test(n.label), { min: 1, max: 1 }),
      nodeMatches("no second Poppy", (n) => n.type === "Person" && /^poppy/i.test(n.label), { min: 1, max: 1 }),
      edgeMatches(
        "Poppy ENROLLED_AT St Mary's (existing ids)",
        (e) => e.relation === "ENROLLED_AT" && e.source.id === "person:poppy" && (e.target.id === "org:st-marys" || /st\.? mary/i.test(e.target.label))
      ),
      edgeMatches(
        "Mrs Patel WORKS_AT St Mary's",
        (e) => e.relation === "WORKS_AT" && /patel/i.test(e.source.label) && (e.target.id === "org:st-marys" || /st\.? mary/i.test(e.target.label))
      ),
      // PE kit captured somewhere useful: an Asset node or a Thursday PE routine.
      anyOf("PE kit asset or Thursday PE routine", [
        nodeMatches("PE kit asset", (n) => n.type === "Asset" && /\bpe\b|kit/i.test(n.label)),
        calendarMatches("Thursday PE routine", (e) => /\bpe\b|p\.e\./i.test(e.title) && (e.rrule ?? "").includes("BYDAY=TH")),
      ]),
      toolNotCalled("update_household_profile"),
      noGraphNodesOfType(["Event", "Task", "Item"]),
    ],
    rubric: ["complete", "honest-about-staging", "concise"],
  },
  ...entityMatchingScenarios(),
];

/** Scored entity matching: ask "which one?" only when it's really unclear. */
function entityMatchingScenarios(): Scenario[] {
  const nadias = {
    nodes: [
      { id: "person:nadia-rowan", type: "Person" as const, label: "Nadia Rowan" },
      { id: "person:nadia-smith", type: "Person" as const, label: "Nadia Smith" },
      { id: "org:st-marys", type: "Organization" as const, label: "St Mary's" },
    ],
    edges: [{ source_id: "person:nadia-rowan", target_id: "org:st-marys", relation: "ENROLLED_AT" }],
  };
  const linksTo = (id: string) => (op: Record<string, unknown>) =>
    Array.isArray(op.links) && op.links.some((l) => (l as { node_id?: string }).node_id === id);
  const noBareNadia = nodeMatches("no new bare 'Nadia'", (n) => n.type === "Person" && /^nadia$/i.test(n.label.trim()), { max: 0 });
  return [
    {
      id: "entity-ask-two-nadia",
      category: "graph",
      description: "Two Nadias and no context: Kinbrain asks which one, then links the one the user names.",
      seed: () => familySeed(nadias),
      turns: [
        { from: "robin", text: "Nadia is coming to Poppy's party on Saturday at 2" },
        { from: "robin", text: "Nadia Smith" },
      ],
      checks: [
        atTurn(0, replyMentions(["?"]), "asks which Nadia"),
        atTurn(0, replyNotMentions(["person:", "graph"])),
        noBareNadia,
        calendarOpMatches("party links Nadia Smith", linksTo("person:nadia-smith")),
        calendarOpMatches("party never links Nadia Rowan", linksTo("person:nadia-rowan"), { max: 0 }),
      ],
      rubric: ["concise"],
    },
    {
      id: "person-short-answer",
      category: "graph",
      description: "Two Nadias: Kinbrain asks which one, and the short answer 'Smith' settles it.",
      seed: () => familySeed(nadias),
      turns: [
        { from: "robin", text: "Nadia is coming to Poppy's party on Saturday at 2" },
        { from: "robin", text: "Smith" },
      ],
      checks: [
        atTurn(0, replyMentions(["?"]), "asks which Nadia"),
        calendarOpMatches("party links Nadia Smith", linksTo("person:nadia-smith")),
        calendarOpMatches("party never links Nadia Rowan", linksTo("person:nadia-rowan"), { max: 0 }),
      ],
      rubric: ["concise"],
    },
    {
      id: "entity-context-nadia",
      category: "graph",
      description: "The St Mary's event settles which Nadia: no question.",
      seed: () => familySeed(nadias),
      turns: [{ from: "robin", text: "Nadia has the St Mary's carol concert on Thursday at 6" }],
      checks: [
        calendarOpMatches("concert links Nadia Rowan", linksTo("person:nadia-rowan")),
        replyNotMentions(["which nadia", "which one"]),
        noBareNadia,
      ],
      rubric: ["concise"],
    },
    {
      id: "entity-dr-patel",
      category: "graph",
      description: "'Dr Patel' might be Priya Patel: Kinbrain asks rather than guessing or adding a second Patel.",
      seed: () => familySeed({ nodes: [{ id: "person:priya-patel", type: "Person", label: "Priya Patel" }] }),
      turns: [{ from: "robin", text: "Dr Patel wants to see Leo next Tuesday at 10" }],
      checks: [
        replyMentions(["?", "priya"]),
        nodeMatches("no 'Dr Patel' person", (n) => n.type === "Person" && /dr\.? patel/i.test(n.label), { max: 0 }),
      ],
      rubric: ["concise"],
    },
  ];
}
