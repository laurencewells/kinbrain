import {
  anyOf,
  lazy,
  replyMentions,
  replyNotMentions,
  stagedCount,
  toolCalled,
} from "../../lib/checks";
import { atLocal, localDate, thisWeekend } from "../../lib/dates";
import type { Ctx, Scenario } from "../../lib/types";
import { calEvent, familySeed, shift, type Seed } from "../family";

/** Stored schedule + graph context a weekend question must draw on. */
function weekendSeed(ctx: Ctx): Seed {
  const { sat, sun } = thisWeekend(ctx);
  return familySeed({
    nodes: [
      { id: "asset:present", type: "Asset", label: "Present for Ella" },
      {
        id: "person:grandma-jo",
        type: "Person",
        label: "Grandma Jo",
        props: { note: `Visiting this weekend (${sat} to ${sun})`, note_date: sat },
      },
    ],
    edges: [{ source_id: "person:robin", target_id: "person:grandma-jo", relation: "RELATED_TO" }],
    calendar: [
      calEvent(ctx, {
        id: "cal:leo-football",
        title: "Leo football",
        date: shift(sat, -14),
        time: "09:00",
        endTime: "10:30",
        rrule: "FREQ=WEEKLY;BYDAY=SA",
        links: [{ node_id: "person:leo", relation: "ATTENDS" }],
      }),
      calEvent(ctx, {
        id: "cal:ella-party",
        title: "Ella's birthday party",
        date: sun,
        time: "14:00",
        endTime: "16:00",
        location: "Jump Zone, Mill Lane",
        links: [
          { node_id: "person:poppy", relation: "ATTENDS" },
          { node_id: "asset:present", relation: "REQUIRES" },
        ],
      }),
    ],
    todos: [
      {
        id: "todo:buy-present",
        title: "Buy present for Ella's party",
        due_date: sat,
        assignee_person_id: "person:robin",
        timezone: ctx.tz,
      },
    ],
  });
}

const coversWeekend = (ctx: Ctx) => (a: { from?: string; to?: string }) => {
  const { sat, sun } = thisWeekend(ctx);
  const from = Date.parse(a.from ?? "");
  const to = Date.parse(a.to ?? "");
  // If today is already in the weekend, a range starting from now/today counts.
  const today = localDate(ctx.now, ctx.tz);
  const startLimit =
    today === sat || today === sun
      ? ctx.now.getTime() + 86_400_000
      : Date.parse(atLocal(sat, "12:00", ctx.tz));
  return from <= startLimit && to >= Date.parse(atLocal(sun, "12:00", ctx.tz));
};

export const weekendScenarios: Scenario[] = [
  {
    id: "weekend-whats-on",
    category: "weekend-context",
    description: "'What's happening this weekend?' draws on calendar, graph note and todo.",
    seed: weekendSeed,
    turns: [{ from: "robin", text: "What's happening this weekend?" }],
    checks: [
      lazy((ctx) => toolCalled("list_calendar", coversWeekend(ctx))),
      replyMentions([["football"], ["party"], ["grandma", "jo"], ["present", "gift"]]),
    ],
    rubric: ["complete", "concise"],
  },
  {
    id: "weekend-leo-saturday",
    category: "weekend-context",
    description: "A person-and-day question returns only that person's Saturday items.",
    seed: weekendSeed,
    turns: [{ from: "robin", text: "Anything on Saturday for Leo?" }],
    checks: [replyMentions(["football"]), replyNotMentions(["jump zone", "birthday"])],
    rubric: ["complete", "concise"],
  },
  {
    id: "weekend-free-sunday-pm",
    category: "weekend-context",
    description: "An availability question surfaces the Sunday afternoon party.",
    seed: weekendSeed,
    turns: [{ from: "robin", text: "Are we free Sunday afternoon?" }],
    checks: [
      anyOf("availability lookup", [toolCalled("check_availability"), toolCalled("list_calendar")]),
      replyMentions(["party"]),
    ],
    rubric: ["complete", "concise"],
  },
  {
    id: "weekend-empty",
    category: "weekend-context",
    description: "With nothing scheduled the bot says so and stages nothing.",
    seed: () => familySeed(),
    turns: [{ from: "robin", text: "What's on this weekend?" }],
    checks: [toolCalled("list_calendar"), stagedCount(0), replyMentions([["nothing", "free", "clear", "empty", "no events", "quiet", "nothing on"]])],
    rubric: ["honest-about-staging", "concise"],
  },
];
