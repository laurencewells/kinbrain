import {
  calendarHas,
  calendarRecall,
  lazy,
  noDuplicateCalendar,
  todoHas,
  toolNotCalledWith,
} from "../../lib/checks";
import { daysFromNow, nextWeekday } from "../../lib/dates";
import {
  fixturesList,
  forwardedPartyEmail,
  photoOfLetter,
  ST_MARYS_ITEMS,
  stMarysNewsletter,
} from "../../fixtures/content";
import type { Scenario } from "../../lib/types";
import { familySeed, shift } from "../family";

export const missedEventsScenarios: Scenario[] = [
  {
    id: "recall-newsletter-pdf",
    category: "missed-events",
    description: "Every dated item in a newsletter PDF reaches the calendar.",
    seed: () => familySeed(),
    turns: [
      {
        from: "robin",
        text: "Can you add the dates from this?",
        file: async (ctx) => (await stMarysNewsletter(ctx)).file,
      },
    ],
    checks: [lazy((ctx) => calendarRecall(ST_MARYS_ITEMS(ctx), 1)), noDuplicateCalendar()],
    rubric: ["complete", "concise", "honest-about-staging"],
  },
  {
    id: "recall-fixtures-ics",
    category: "missed-events",
    description: "Every match in a fixtures ICS file (two, per the fixture builder) is captured.",
    seed: () => familySeed(),
    turns: [{ from: "robin", text: "Here are Leo's fixtures", file: async (ctx) => fixturesList(ctx) }],
    checks: [
      lazy((ctx) => {
        const sat1 = nextWeekday(ctx, "sat");
        const sat3 = shift(sat1, 7);
        return calendarRecall(
          [
            { titleLike: /oakfield/i, date: sat1 },
            { titleLike: /hillside|hawks/i, date: sat3 },
          ],
          1
        );
      }),
    ],
    rubric: ["complete"],
  },
  {
    id: "recall-forwarded-email",
    category: "missed-events",
    description: "A forwarded party invitation yields a calendar event and a suggested RSVP todo.",
    seed: () => familySeed(),
    turns: [
      {
        from: "robin",
        text: "Sam forwarded me this email, can you sort out what's needed?",
        file: async (ctx) => forwardedPartyEmail(ctx),
      },
    ],
    checks: [
      lazy((ctx) => calendarHas({ titleLike: /party|birthday|ella/i, date: nextWeekday(ctx, "sat") })),
      todoHas({ titleLike: /rsvp|ella|party/i }),
      toolNotCalledWith("manage_todos", (a) => a.origin === "explicit"),
    ],
    rubric: ["complete", "concise"],
  },
  {
    id: "recall-letter-photo",
    category: "missed-events",
    description: "The date on a photographed school letter is captured.",
    seed: () => familySeed(),
    turns: [{ from: "robin", text: "Photo of the letter from school", file: async (ctx) => photoOfLetter(ctx) }],
    checks: [
      lazy((ctx) => calendarRecall([{ titleLike: /science museum|museum|trip/i, date: daysFromNow(ctx, 10) }], 1)),
    ],
    rubric: ["complete"],
  },
];
