/**
 * About three weeks of made-up family chat for the long-memory eval, dated
 * relative to the run so "12 days ago" is always 12 days ago. Written for
 * Kinbrain; question shapes follow LongMemEval's types (single mention,
 * across chats, knowledge update, time, abstention), no data copied.
 */
import { atLocal, daysFromNow } from "../lib/dates";
import type { Ctx, EvalSeed } from "../lib/types";

type Episode = NonNullable<EvalSeed["episodes"]>[number];

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** "Saturday 12 December" for a YYYY-MM-DD. */
export function spokenDate(ymd: string): string {
  const d = new Date(`${ymd}T12:00:00Z`);
  return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/** Dates the questions are scored against. */
export function chatDates(ctx: Ctx) {
  return {
    dentist: daysFromNow(ctx, -12),
    pianoExam: daysFromNow(ctx, 5),
  };
}

export function familyChats(ctx: Ctx): Episode[] {
  const { pianoExam } = chatDates(ctx);
  // A chat `daysAgo` days back, starting at local `time`; messages 2 minutes apart.
  const chat = (daysAgo: number, time: string, lines: Array<[string, string]>): Episode => {
    const start = Date.parse(atLocal(daysFromNow(ctx, -daysAgo), time, ctx.tz));
    return {
      messages: lines.map(([from, text], i) => ({ from, text, at: new Date(start + i * 120_000).toISOString() })),
    };
  };
  return [
    chat(19, "19:30", [
      ["sam", "Poppy's starting piano lessons with Mrs Okafor, Thursdays after school at her house on Elm Grove."],
      ["kinbrain", "Lovely, I'll remember Mrs Okafor for Poppy's piano."],
      ["sam", "Also FYI I drive the silver Vauxhall Corsa, Robin has the Golf."],
      ["kinbrain", "Noted."],
    ]),
    chat(17, "08:15", [
      ["robin", "The boiler engineer from HeatRight came this morning, boiler's fine. Their number is 01632 960555 if it plays up again."],
      ["kinbrain", "Thanks, I've noted HeatRight for the boiler."],
    ]),
    chat(15, "17:40", [
      ["sam", "Leo's football training is Tuesdays at 5pm at Hilltop Park now."],
      ["kinbrain", "Got it."],
      ["robin", "His best mate on the team is Arjun."],
      ["kinbrain", "Nice, noted."],
    ]),
    chat(12, "10:05", [
      ["robin", "Poppy had her dentist check-up at Smile Dental this morning, no fillings!"],
      ["kinbrain", "Great news, well done Poppy."],
    ]),
    chat(10, "20:10", [
      ["sam", "Our dog Biscuit is due his booster jab. He's registered at Greenway Vets on Station Road."],
      ["kinbrain", "I'll remember Greenway Vets for Biscuit."],
    ]),
    chat(8, "19:00", [
      ["sam", `Poppy's grade 1 piano exam is on ${spokenDate(pianoExam)} at 10:30am.`],
      ["kinbrain", "Good luck to Poppy!"],
    ]),
    chat(6, "21:00", [
      ["robin", "We traded the Corsa in today. Sam's got a red Kia Niro now."],
      ["kinbrain", "Noted, enjoy the new car."],
    ]),
    chat(5, "18:30", [
      ["sam", "Arjun's mum Priya says she can do the school run on Thursdays from now on."],
      ["kinbrain", "That's kind of her."],
    ]),
    chat(3, "16:45", [
      ["sam", "Football training has moved to Wednesdays at the sports centre, same time."],
      ["kinbrain", "Noted."],
    ]),
    chat(2, "12:00", [
      ["robin", "What's for dinner tonight? Actually never mind, we'll get pizza."],
      ["kinbrain", "Pizza it is!"],
    ]),
  ];
}
