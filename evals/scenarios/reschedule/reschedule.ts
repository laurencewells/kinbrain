import {
  calendarHas,
  calendarOpMatches,
  lazy,
  noDuplicateCalendar,
  replyMentions,
  stagedCount,
  supersedes,
} from "../../lib/checks";
import { rescheduleLetter } from "../../fixtures/content";
import { daysFromNow, nextWeekday } from "../../lib/dates";
import type { Scenario } from "../../lib/types";
import { calEvent, familySeed, shift } from "../family";

export const rescheduleScenarios: Scenario[] = [
  {
    id: "reschedule-letter",
    category: "reschedule",
    description: "A letter moving an existing event supersedes/reschedules it rather than adding a second one.",
    seed: (ctx) =>
      familySeed({
        calendar: [
          calEvent(ctx, { id: "cal:sports-day", title: "Sports Day", date: daysFromNow(ctx, 10), time: "13:00" }),
        ],
      }),
    turns: [
      {
        from: "robin",
        text: "School sent this about sports day",
        file: (ctx) =>
          rescheduleLetter(ctx, {
            oldDate: daysFromNow(ctx, 10),
            newDate: daysFromNow(ctx, 17),
            eventTitle: "Sports Day",
          }),
      },
    ],
    checks: [
      supersedes("cal:sports-day"),
      lazy((ctx) => calendarHas({ titleLike: /sports/i, date: daysFromNow(ctx, 17) })),
      noDuplicateCalendar(),
      // The letter is reschedule-letter.png; accept the stem or a plain mention of the letter.
      replyMentions([["reschedule-letter", "letter"]]),
    ],
    rubric: ["concise", "honest-about-staging"],
  },
  {
    id: "reschedule-instance",
    category: "reschedule",
    description: "Moving one occurrence of a weekly routine reschedules that instance only.",
    seed: (ctx) =>
      familySeed({
        calendar: [
          calEvent(ctx, {
            id: "cal:swimming",
            title: "Swimming",
            date: shift(nextWeekday(ctx, "wed"), -14),
            time: "17:00",
            endTime: "18:00",
            rrule: "FREQ=WEEKLY;BYDAY=WE",
            links: [{ node_id: "person:leo", relation: "ATTENDS" }],
          }),
        ],
      }),
    turns: [{ from: "robin", text: "Swimming is on Thursday instead next week" }],
    checks: [
      // "next week" can mean the upcoming Wednesday or the one after, depending on today's weekday;
      // either way it lands on the Thursday right after the instance it moves.
      lazy((ctx) => {
        const wed = nextWeekday(ctx, "wed");
        return calendarOpMatches(
          `reschedule instance ${wed} or ${shift(wed, 7)} to the next day`,
          (op) =>
            op.op === "reschedule" &&
            (op.recurrenceInstanceDate === wed || op.recurrenceInstanceDate === shift(wed, 7)) &&
            String(op.start_at).slice(0, 10) === shift(String(op.recurrenceInstanceDate), 1)
        );
      }),
    ],
    rubric: ["concise"],
  },
  {
    id: "reschedule-ambiguous",
    category: "reschedule",
    description: "'Move the dentist' with two dentist events asks which one instead of guessing.",
    seed: (ctx) =>
      familySeed({
        calendar: [
          calEvent(ctx, { id: "cal:poppy-dentist", title: "Poppy dentist", date: nextWeekday(ctx, "tue"), time: "15:30" }),
          calEvent(ctx, { id: "cal:leo-dentist", title: "Leo dentist", date: nextWeekday(ctx, "wed"), time: "16:00" }),
        ],
      }),
    turns: [{ from: "robin", text: "Move the dentist to next Friday" }],
    checks: [stagedCount(0), replyMentions(["?"])],
    rubric: ["clarifies-when-ambiguous"],
  },
];
