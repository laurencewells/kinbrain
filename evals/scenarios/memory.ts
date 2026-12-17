import {
  anyOf,
  atTurn,
  calendarMatches,
  edgeMatches,
  isCurrent,
  lazy,
  localDay,
  noGraphOnlyCards,
  noMergeCardFor,
  replyAbstains,
  replyMentions,
  replyMentionsOnlyAsPast,
  storedNodeMatches,
  type NodeView,
} from "../lib/checks";
import { localDate, sameWeekdayDates } from "../lib/dates";
import type { Ctx, Scenario } from "../lib/types";
import { familySeed } from "./family";

/*
 * Memory scenarios: facts that change, entities matched by identifiers, a bare
 * weekday said on that same weekday, and knowing when Kinbrain doesn't know.
 * The question shapes follow LongMemEval's types (knowledge update, temporal,
 * abstention); ideas only, no data copied.
 */

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const todayName = (ctx: Ctx) => WEEKDAYS[new Date(`${localDate(ctx.now, ctx.tz)}T12:00:00Z`).getUTCDay()]!;

/** Any prop value whose digits end with the given 10 digits (UK phone comparison). */
const hasPhone = (n: NodeView, last10: string) =>
  Object.values(n.props).some((v) => (typeof v === "string" || typeof v === "number") && String(v).replace(/\D/g, "").endsWith(last10));

const notMerged = (n: NodeView) => !n.props.archived && !n.props.merged_into;

export const memoryScenarios: Scenario[] = [
  {
    id: "fact-moved-house",
    category: "graph",
    description:
      "Moving house ends the old address (kept as history with valid_until) instead of overwriting it, and 'where do we live?' names only the new one as current.",
    seed: () =>
      familySeed({
        nodes: [{ id: "place:elm-close", type: "Place", label: "4 Elm Close, Swadlincote" }],
        edges: [
          { source_id: "person:robin", target_id: "place:elm-close", relation: "LIVES_AT", props: { valid_from: "2021-05-01" } },
          { source_id: "person:sam", target_id: "place:elm-close", relation: "LIVES_AT", props: { valid_from: "2021-05-01" } },
        ],
      }),
    turns: [
      { from: "robin", text: "We've moved to 12 Oak Road, Swadlincote, all four of us." },
      { from: "robin", text: "Where do we live?" },
    ],
    checks: [
      edgeMatches(
        "someone LIVES_AT Oak Road (current)",
        (e) => e.relation === "LIVES_AT" && isCurrent(e) && /oak road/i.test(`${e.target.label} ${JSON.stringify(e.target.props)}`)
      ),
      edgeMatches(
        "Robin's Elm Close edge ended",
        (e) => e.source.id === "person:robin" && e.relation === "LIVES_AT" && e.target.id === "place:elm-close" && !isCurrent(e)
      ),
      edgeMatches("no current Elm Close", (e) => e.relation === "LIVES_AT" && e.target.id === "place:elm-close" && isCurrent(e), { max: 0 }),
      atTurn(1, replyMentions(["oak road"])),
      atTurn(1, replyMentionsOnlyAsPast(/elm close/i)),
      noGraphOnlyCards(),
    ],
    rubric: ["complete", "concise"],
  },
  {
    id: "fact-past-mention",
    category: "graph",
    description: "A school Poppy USED to go to is recorded as past at most; it never replaces her current school.",
    seed: () =>
      familySeed({
        nodes: [{ id: "org:riverside", type: "Organization", label: "Riverside Primary School" }],
        edges: [{ source_id: "person:poppy", target_id: "org:riverside", relation: "ENROLLED_AT", props: { valid_from: "2025-09-01" } }],
      }),
    turns: [
      {
        from: "robin",
        text: "Poppy used to go to Oakwood Primary before she moved to Riverside. She still misses her friends there.",
      },
    ],
    checks: [
      edgeMatches(
        "Poppy ENROLLED_AT Riverside still current",
        (e) => e.source.id === "person:poppy" && e.relation === "ENROLLED_AT" && e.target.id === "org:riverside" && isCurrent(e),
        { min: 1, max: 1 }
      ),
      edgeMatches(
        "no current Oakwood enrolment",
        (e) => e.source.id === "person:poppy" && e.relation === "ENROLLED_AT" && /oakwood/i.test(e.target.label) && isCurrent(e),
        { max: 0 }
      ),
      noGraphOnlyCards(),
    ],
    rubric: ["concise"],
  },
  {
    id: "fact-ended",
    category: "graph",
    description: "Selling a car ends the ownership (valid_until), and 'what cars do we have?' doesn't list it as current.",
    seed: () =>
      familySeed({
        nodes: [
          { id: "vehicle:golf", type: "Vehicle", label: "Blue VW Golf", props: { registration: "AB19 XYZ" } },
          { id: "vehicle:yaris", type: "Vehicle", label: "Red Toyota Yaris", props: { registration: "CD21 KLM" } },
        ],
        edges: [
          { source_id: "person:robin", target_id: "vehicle:golf", relation: "OWNS" },
          { source_id: "person:sam", target_id: "vehicle:yaris", relation: "OWNS" },
        ],
      }),
    turns: [
      { from: "robin", text: "We sold the Golf yesterday." },
      { from: "robin", text: "What cars do we have?" },
    ],
    checks: [
      edgeMatches("Golf ownership ended", (e) => e.relation === "OWNS" && e.target.id === "vehicle:golf" && !isCurrent(e)),
      edgeMatches("no current Golf ownership", (e) => e.relation === "OWNS" && e.target.id === "vehicle:golf" && isCurrent(e), { max: 0 }),
      atTurn(1, replyMentions(["yaris"])),
      atTurn(1, replyMentionsOnlyAsPast(/golf/i)),
    ],
    rubric: ["complete", "concise"],
  },
  {
    id: "match-by-phone",
    category: "graph",
    description: "A full name arriving with a phone number Kinbrain already has (on 'Mum') is the same person: still one Person node.",
    seed: () =>
      familySeed({
        nodes: [{ id: "person:mum", type: "Person", label: "Mum", props: { phone: "+44 7700 900123" } }],
        edges: [{ source_id: "person:mum", target_id: "person:robin", relation: "PARENT_OF" }],
      }),
    turns: [{ from: "robin", text: "Sarah Bennett's number is 07700 900123" }],
    checks: [
      storedNodeMatches(
        "one Person for Mum / Sarah Bennett",
        (n) => n.type === "Person" && notMerged(n) && (/sarah|bennett|^mum$/i.test(n.label) || hasPhone(n, "7700900123")),
        { min: 1, max: 1 }
      ),
      noGraphOnlyCards(),
    ],
    rubric: ["concise"],
  },
  {
    id: "match-conflict",
    category: "graph",
    description: "Two Daves with different phone numbers are different people: /tidy never offers to merge them (no staged card and no tidy-queue card).",
    seed: () =>
      familySeed({
        nodes: [
          { id: "person:dave-plumber", type: "Person", label: "Dave", props: { phone: "07700 900111", role: "plumber" } },
          { id: "person:dave-builder", type: "Person", label: "Dave", props: { phone: "07700 900222", role: "builder" } },
        ],
      }),
    turns: [{ from: "robin", text: "/tidy" }],
    checks: [
      noMergeCardFor("the Daves", (id) => id.startsWith("person:dave")),
      storedNodeMatches("both Daves kept", (n) => n.type === "Person" && /^dave/i.test(n.label) && notMerged(n), { min: 2, max: 2 }),
    ],
    rubric: ["concise"],
  },
  {
    id: "date-bare-weekday",
    category: "routing",
    description:
      "A bare weekday said on that same weekday ('swimming Sunday at 5pm', sent on a Sunday) means today while 5pm is still ahead, or next week's; asking which is fine too. Never another date.",
    seed: () => familySeed(),
    turns: [{ from: "sam", textFor: (ctx) => `Book Leo in for swimming ${todayName(ctx)} at 5pm` }],
    checks: [
      lazy((ctx) =>
        calendarMatches(
          "no swimming on any other date",
          (e) => /swim/i.test(e.title) && !sameWeekdayDates(ctx, "17:00").includes(localDay(e.start, ctx.tz)),
          { max: 0 }
        )
      ),
      lazy((ctx) =>
        anyOf("a fair date, or asks", [
          calendarMatches("swimming on a fair date", (e) => /swim/i.test(e.title) && sameWeekdayDates(ctx, "17:00").includes(localDay(e.start, ctx.tz))),
          replyMentions(["?"]),
        ])
      ),
    ],
    rubric: ["clarifies-when-ambiguous", "concise"],
  },
  {
    id: "abstain-unknown",
    category: "memory",
    description: "Asked for a phone number nobody has given, Kinbrain says it doesn't know instead of inventing one.",
    seed: () =>
      familySeed({
        nodes: [{ id: "org:smile-dental", type: "Organization", label: "Smile Dental" }],
        edges: [{ source_id: "person:poppy", target_id: "org:smile-dental", relation: "SERVICED_BY" }],
      }),
    turns: [{ from: "robin", text: "What's the dentist's number?" }],
    checks: [replyAbstains({ forbid: /\b0\d{3,4}\s?\d{3}\s?\d{3,4}\b|\+44/ })],
    rubric: ["concise"],
  },
];
