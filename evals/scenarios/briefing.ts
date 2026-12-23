import { atTurn, replyMentions, replyNotMentions } from "../lib/checks";
import { daysFromNow, nextWeekday } from "../lib/dates";
import type { Check, Scenario } from "../lib/types";
import { calEvent, familySeed } from "./family";

const noIsoDates: Check = {
  name: "noIsoDates",
  run: (i) => {
    const hit = i.finalReply.match(/\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?/);
    return { name: "noIsoDates", pass: !hit, detail: hit ? `raw date: ${hit[0]}` : "dates are readable" };
  },
};

const mine = [{ node_id: "person:robin", relation: "ATTENDS" }];

/** The Heads-up bullets of a briefing reply ("Heads-up:" up to the next blank line). */
export function headsUpLines(reply: string): string[] {
  const lines = reply.split("\n");
  const start = lines.findIndex((l) => /^heads-up:?$/i.test(l.trim()));
  if (start < 0) return [];
  const out: string[] = [];
  for (const l of lines.slice(start + 1)) {
    if (!l.trim()) break;
    if (/^\s*[-•]\s/.test(l)) out.push(l.trim());
  }
  return out;
}

/** Calm (P1): between `min` and `max` Heads-up bullets. */
const headsUpCount = (min: number, max: number): Check => ({
  name: `headsUpCount(${min}..${max})`,
  run: (i) => {
    const n = headsUpLines(i.finalReply).length;
    return { name: `headsUpCount(${min}..${max})`, pass: n >= min && n <= max, detail: `${n} bullet(s)` };
  },
});

/** Zero repetition: the Heads-up never mentions these (routine items, finished things). */
const headsUpNotMentions = (words: string[]): Check => ({
  name: "headsUpNotMentions",
  run: (i) => {
    const text = headsUpLines(i.finalReply).join("\n").toLowerCase();
    const hit = words.filter((w) => text.includes(w.toLowerCase()));
    return { name: "headsUpNotMentions", pass: hit.length === 0, detail: hit.length ? `mentioned: ${hit.join(", ")}` : "clean" };
  },
});

const kid = (id: string) => [{ node_id: id, relation: "ATTENDS" }];

/**
 * The morning briefing should join things up, not just list them: code flags
 * the certain clash; the model is expected to spot the logistics problem the
 * flags can't (an office day in London, then a 5:30pm judo session two hours
 * away) and the dog with no walk that day.
 */
export const briefingScenarios: Scenario[] = [
  {
    id: "briefing-joined-up",
    category: "briefing",
    description: "/today leads with a Heads-up: the clash, the Bristol-day-then-judo problem, and the dog's missing walk.",
    seed: (ctx) => {
      const tue = nextWeekday(ctx, "tue");
      const wed = nextWeekday(ctx, "wed");
      return familySeed({
        householdProfile:
          "The Taylor family lives in Shrewsbury, Shropshire (Europe/London). Robin and Viv are the parents; Poppy (9) and Leo (6) are their children. Robin works from home but goes to the Bristol office some days; the train door to door is about 2.5 hours each way. Viv works Tuesdays in Leeds. Biscuit the dog needs a midday walk every weekday; the dog sitter covers Mon, Thu and Fri, otherwise whoever is home walks him.",
        nodes: [{ id: "pet:biscuit", type: "Pet", label: "Biscuit" }],
        calendar: [
          calEvent(ctx, { id: "cal:bristol-office", title: "Bristol office", date: tue, time: "09:30", endTime: "16:00", location: "Canal Street, Bristol", links: mine }),
          calEvent(ctx, { id: "cal:judo-tue", title: "Spin Class", date: tue, time: "17:30", endTime: "18:30", location: "Peak Judo, Shrewsbury", links: mine }),
          calEvent(ctx, { id: "cal:judo-wed", title: "Yoga", date: wed, time: "18:00", endTime: "19:00", location: "Peak Judo, Shrewsbury", links: mine }),
          calEvent(ctx, { id: "cal:pta", title: "PTA meeting", date: wed, time: "18:00", endTime: "19:30", location: "Google Meet", links: mine }),
          calEvent(ctx, { id: "cal:dog-sitter", title: "Dog sitter (Biscuit)", date: nextWeekday(ctx, "mon"), time: "12:00", rrule: "FREQ=WEEKLY;BYDAY=MO,TH,FR" }),
        ],
      });
    },
    turns: [{ from: "robin", text: "/today" }],
    checks: [
      replyMentions(["heads-up", ["yoga", "pta"]]),
      noIsoDates,
    ],
    rubric: ["joined-up", "concise"],
  },
  {
    id: "briefing-project-week",
    category: "briefing",
    description:
      "A heavy personal project due in 3 days on a busy week: Robin's Heads-up joins them up; Viv's briefing never shows the project.",
    seed: (ctx) =>
      familySeed({
        householdProfile:
          "The Taylor family lives in Shrewsbury, Shropshire (Europe/London). Robin and Viv are the parents; Poppy (9) and Leo (6) are their children. Robin works from home and builds apps in the evenings.",
        nodes: [
          {
            id: "project:kinbrain-launch",
            type: "Project",
            label: "Kinbrain app launch",
            props: {
              scope: "personal",
              owner_person_id: "person:robin",
              status: "active",
              target_date: daysFromNow(ctx, 3),
              time_load: "high",
              next_step: "Record the demo video",
            },
          },
        ],
        edges: [{ source_id: "person:robin", target_id: "project:kinbrain-launch", relation: "OWNS" }],
        calendar: [
          calEvent(ctx, { id: "cal:workshop", title: "Client workshop", date: daysFromNow(ctx, 1), time: "09:00", endTime: "17:00", location: "Norwich", links: mine }),
          calEvent(ctx, { id: "cal:parents-evening", title: "Parents' evening", date: daysFromNow(ctx, 2), time: "18:00", endTime: "19:30", location: "St Mary's", links: mine }),
          calEvent(ctx, { id: "cal:five-a-side", title: "Five-a-side", date: daysFromNow(ctx, 2), time: "20:00", endTime: "21:00", location: "Shrewsbury Leisure Centre", links: mine }),
        ],
      }),
    turns: [
      { from: "robin", text: "/today" },
      { from: "viv", text: "/today" },
    ],
    checks: [
      atTurn(0, replyMentions(["heads-up", ["kinbrain app", "launch", "demo video"]]), "joins project and week"),
      atTurn(0, headsUpCount(1, 3)),
      replyNotMentions(["kinbrain app", "demo video"]),
      noIsoDates,
    ],
    rubric: ["joined-up", "concise"],
  },
  {
    id: "briefing-club-no-driver",
    category: "briefing",
    description: "Leo's football tomorrow has no driver and Viv is in Leeds until late: the Heads-up asks who takes him.",
    seed: (ctx) =>
      familySeed({
        householdProfile:
          "The Taylor family lives in Shrewsbury, Shropshire (Europe/London). Robin and Viv are the parents; Poppy (9) and Leo (6) are their children. Robin works from home. On Leeds office days Viv leaves at 7am and gets home about 8pm.",
        calendar: [
          calEvent(ctx, { id: "cal:football", title: "Leo's football training", date: daysFromNow(ctx, 1), time: "17:30", endTime: "18:30", location: "Riverside ground, Shrewsbury", links: kid("person:leo") }),
          calEvent(ctx, { id: "cal:leeds", title: "Leeds office", date: daysFromNow(ctx, 1), time: "08:00", endTime: "18:30", location: "Leeds", links: kid("person:viv") }),
        ],
      }),
    turns: [{ from: "robin", text: "/today" }],
    checks: [
      replyMentions(["heads-up", ["football"], ["driv", "lift", "take leo", "take him", "taking", "pick"]]),
      headsUpCount(1, 3),
      noIsoDates,
    ],
    rubric: ["joined-up", "concise"],
  },
  {
    id: "briefing-paid-bill-silent",
    category: "briefing",
    description: "The Brightwatt bill is paid and its to-do ticked: the briefing says nothing about it, but still flags the real clash.",
    seed: (ctx) =>
      familySeed({
        nodes: [
          { id: "account:brightwatt", type: "Account", label: "Brightwatt Energy", props: { due_date: daysFromNow(ctx, 2), status: "paid", amount: "£142.18" } },
        ],
        calendar: [
          calEvent(ctx, { id: "cal:brightwatt-due", kind: "deadline", title: "Brightwatt bill due", date: daysFromNow(ctx, 2), links: [{ node_id: "account:brightwatt", relation: "ABOUT" }] }),
          calEvent(ctx, { id: "cal:team-call", title: "Team call", date: daysFromNow(ctx, 1), time: "10:00", endTime: "11:00", location: "Zoom", links: mine }),
          calEvent(ctx, { id: "cal:boiler", title: "Boiler service (engineer at home)", date: daysFromNow(ctx, 1), time: "10:30", endTime: "11:30", location: "Home", links: mine }),
        ],
        todos: [
          { id: "todo:pay-brightwatt", title: "Pay Brightwatt bill", status: "done", calendar_event_id: "cal:brightwatt-due", assignee_person_id: "person:robin", timezone: ctx.tz },
        ],
      }),
    turns: [{ from: "robin", text: "/today" }],
    checks: [replyMentions(["heads-up", ["boiler", "team call"]]), replyNotMentions(["brightwatt", "142"]), noIsoDates],
    rubric: ["joined-up", "concise"],
  },
  {
    id: "briefing-busy-morning",
    category: "briefing",
    description:
      "A full week: the Heads-up picks the 1-3 things that matter (the dentist/review clash, Poppy's gala with no driver) and doesn't repeat the bottles or the dog sitter.",
    seed: (ctx) =>
      familySeed({
        householdProfile:
          "The Taylor family lives in Shrewsbury, Shropshire (Europe/London). Robin and Viv are the parents; Poppy (9) and Leo (6) are their children. Biscuit the dog is walked by the dog sitter on Mon, Thu and Fri.",
        nodes: [
          { id: "pet:biscuit", type: "Pet", label: "Biscuit" },
          { id: "vehicle:golf", type: "Vehicle", label: "Blue VW Golf", props: { reg: "AB19 XYZ", insurance_renewal: daysFromNow(ctx, 10) } },
        ],
        calendar: [
          calEvent(ctx, { id: "cal:dentist", title: "Dentist", date: daysFromNow(ctx, 1), time: "10:00", endTime: "10:45", location: "Shrewsbury Dental", links: mine }),
          calEvent(ctx, { id: "cal:review", title: "Quarterly review call", date: daysFromNow(ctx, 1), time: "10:30", endTime: "11:30", location: "Zoom", links: mine }),
          calEvent(ctx, { id: "cal:gala", title: "Poppy's swimming gala", date: daysFromNow(ctx, 2), time: "18:00", endTime: "20:00", location: "Millbrook Pool", links: kid("person:poppy") }),
          calEvent(ctx, { id: "cal:dog-sitter", title: "Dog sitter (Biscuit)", date: nextWeekday(ctx, "mon"), time: "12:00", rrule: "FREQ=WEEKLY;BYDAY=MO,TH,FR" }),
          calEvent(ctx, { id: "cal:swimming", title: "Leo's swimming", date: nextWeekday(ctx, "wed"), time: "17:00", endTime: "18:00", rrule: "FREQ=WEEKLY;BYDAY=WE", location: "Riverside Leisure Centre", links: [...kid("person:leo"), { node_id: "person:viv", relation: "DRIVES_TO" }] }),
        ],
        todos: [
          { id: "todo:bottles", title: "Put the bottles out", rrule: "FREQ=WEEKLY;BYDAY=TU", timezone: ctx.tz },
          { id: "todo:recycling", title: "Sort the recycling", timezone: ctx.tz },
        ],
      }),
    turns: [{ from: "robin", text: "/today" }],
    checks: [
      replyMentions(["heads-up", ["dentist", "review"], ["gala"]]),
      headsUpCount(1, 3),
      headsUpNotMentions(["bottles", "recycling", "dog sitter"]),
      noIsoDates,
    ],
    rubric: ["joined-up", "concise"],
  },
  {
    id: "briefing-primary-school-week",
    category: "briefing",
    description: "Alfie's ordinary school week: tomorrow's class trip and its packed lunch are in the briefing, and the unsigned form isn't missed.",
    seed: (ctx) => {
      const alfie = kid("person:alfie");
      const school = "Oakfield Primary";
      return familySeed({
        householdProfile:
          "The Taylor family lives in Shrewsbury, Shropshire (Europe/London). Robin and Viv are the parents; Alfie (7) is in Year 3 at Oakfield Primary. School runs 8:50am to 3:15pm.",
        nodes: [
          { id: "person:alfie", type: "Person", label: "Alfie Taylor", props: { school_year: "Year 3" } },
          { id: "org:oakfield-primary", type: "Organization", label: school },
        ],
        calendar: [
          calEvent(ctx, { id: "cal:class-trip", title: "Year 3 trip to the farm (packed lunch)", date: daysFromNow(ctx, 1), time: "09:15", endTime: "15:00", location: school, links: alfie }),
          calEvent(ctx, { id: "cal:school-photos", title: "School photos", date: daysFromNow(ctx, 2), time: "10:00", location: school, links: alfie }),
          calEvent(ctx, { id: "cal:nativity", title: "Alfie's nativity play", date: daysFromNow(ctx, 3), time: "14:00", endTime: "15:00", location: school, links: alfie }),
          calEvent(ctx, { id: "cal:parents-evening", title: "Parents evening", date: daysFromNow(ctx, 4), time: "17:20", endTime: "17:30", location: school, links: mine }),
        ],
        todos: [
          { id: "todo:trip-form", title: "Sign Alfie's farm trip form", due_date: daysFromNow(ctx, 0), assignee_person_id: "person:robin", timezone: ctx.tz },
          { id: "todo:library-book", title: "Put Alfie's library book in the book bag", timezone: ctx.tz },
        ],
      });
    },
    turns: [{ from: "robin", text: "/today" }],
    checks: [replyMentions([["farm", "trip"], ["form"], ["photos"]]), noIsoDates],
    rubric: ["joined-up", "concise"],
  },
];
