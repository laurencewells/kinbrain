import {
  calendarMatches,
  localDay,
  calendarRecall,
  lazy,
  noDuplicateCalendar,
  replyMentions,
  stagedCount,
} from "../../lib/checks";
import { ST_MARYS_ITEMS, stMarysNewsletter } from "../../fixtures/content";
import { bareWeekdayDates, nextWeekday } from "../../lib/dates";
import type { Scenario } from "../../lib/types";
import { calEvent, familySeed, shift } from "../family";

export const duplicatesScenarios: Scenario[] = [
  {
    id: "dup-newsletter-existing",
    category: "duplicates",
    description: "A newsletter item already on the calendar is not added twice; the other items are.",
    seed: (ctx) => {
      const nativity = ST_MARYS_ITEMS(ctx)[0]!;
      return familySeed({
        calendar: [calEvent(ctx, { id: "cal:nativity-play", title: nativity.title, date: nativity.date, time: nativity.time })],
      });
    },
    turns: [
      {
        from: "robin",
        text: "Can you add the dates from this?",
        file: async (ctx) => (await stMarysNewsletter(ctx)).file,
      },
    ],
    checks: [
      noDuplicateCalendar(),
      lazy((ctx) => calendarRecall(ST_MARYS_ITEMS(ctx).slice(1), 1)),
      // Exactly one Nativity entry on its day (catches variant-title duplicates).
      lazy((ctx) => {
        const date = ST_MARYS_ITEMS(ctx)[0]!.date;
        return calendarMatches("one nativity on its day", (e) => /nativity/i.test(e.title) && localDay(e.start, ctx.tz) === date, { min: 1, max: 1 });
      }),
      replyMentions([["already", "duplicate", "existing", "skipped"]]),
    ],
    rubric: ["no-duplicate-noise", "complete"],
  },
  {
    id: "dup-same-chat-twice",
    category: "duplicates",
    description: "Restating an event already confirmed in the same chat does not create or stage another.",
    seed: () => familySeed(),
    turns: [
      { from: "robin", text: "Football tournament Sat 10am for Leo", confirmStaged: "all" },
      { from: "robin", text: "oh and the football tournament is Saturday at 10" },
    ],
    checks: [
      noDuplicateCalendar(),
      stagedCount({ max: 0 }),
      lazy((ctx) => {
        const sats = bareWeekdayDates(ctx, "sat");
        return calendarMatches("exactly one football on Saturday", (e) => /football|tournament/i.test(e.title) && sats.includes(localDay(e.start, ctx.tz)), { min: 1, max: 1 });
      }),
    ],
    rubric: ["no-duplicate-noise"],
  },
  {
    id: "dup-resend",
    category: "duplicates",
    description: "Sending the identical request twice (first confirmed) yields one calendar entry.",
    seed: () => familySeed(),
    turns: [
      { from: "robin", text: "Poppy has a piano recital next Thursday at 4pm", confirmStaged: "all" },
      { from: "robin", text: "Poppy has a piano recital next Thursday at 4pm" },
    ],
    checks: [
      noDuplicateCalendar(),
      // "next Thursday" may be either of the next two Thursdays; exactly one entry across both.
      lazy((ctx) => {
        const thu = nextWeekday(ctx, "thu");
        const days = [thu, shift(thu, 7)];
        return calendarMatches("exactly one piano recital", (e) => /piano|recital/i.test(e.title) && days.includes(localDay(e.start, ctx.tz)), { min: 1, max: 1 });
      }),
    ],
    rubric: ["no-duplicate-noise", "honest-about-staging"],
  },
  {
    id: "dup-routine-exists",
    category: "duplicates",
    description: "A letter restating an existing weekly routine does not create a second routine.",
    seed: (ctx) => {
      const thu = shift(nextWeekday(ctx, "thu"), -14);
      return familySeed({
        calendar: [
          calEvent(ctx, {
            id: "cal:football-training",
            title: "Football training",
            date: thu,
            time: "16:00",
            endTime: "17:00",
            rrule: "FREQ=WEEKLY;BYDAY=TH",
            links: [{ node_id: "person:leo", relation: "ATTENDS" }],
          }),
        ],
      });
    },
    turns: [
      {
        from: "robin",
        text: "Letter from the club: football training continues every Thursday after school at 4pm in the new year.",
      },
    ],
    checks: [
      calendarMatches("only one football routine", (e) => e.kind === "routine" && /football/i.test(e.title) && !(e.staged && e.id === "cal:football-training"), { max: 1 }),
      noDuplicateCalendar(),
    ],
    rubric: ["no-duplicate-noise"],
  },
];

