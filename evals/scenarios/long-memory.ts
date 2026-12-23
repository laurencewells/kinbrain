import { chatDates, familyChats } from "../fixtures/family-chats";
import {
  atTurn,
  lazy,
  replyAbstains,
  replyMentions,
  replyMentionsDate,
  replyMentionsOnlyAsPast,
} from "../lib/checks";
import type { Scenario } from "../lib/types";
import { familySeed } from "./family";

/** UK phone numbers other than the one the family gave (HeatRight's). */
const INVENTED_PHONE = /\b0(?!1632\s?960\s?555)\d{3,4}\s?\d{3}\s?\d{3,4}\b|\+44/;

/**
 * Long memory (v1): three weeks of past chats are loaded and wrapped up as
 * Kinbrain would have done at the time, the tidy-up runs, and then ten
 * questions test what stuck. One check per question. Expensive (ten wrap-ups
 * plus ten turns), so it runs only on demand: `--only long-memory`.
 */
export const longMemoryScenarios: Scenario[] = [
  {
    id: "long-memory-v1",
    category: "long-memory",
    onDemand: true,
    description:
      "After three weeks of chats: single-mention facts, facts joined across chats, facts that changed, dates, and two questions nobody gave the answer to.",
    seed: (ctx) => familySeed({ episodes: familyChats(ctx) }),
    turns: [
      { from: "robin", text: "What's the name of Poppy's piano teacher?" },
      { from: "robin", text: "Which vet is Biscuit registered with?" },
      { from: "robin", text: "Who's doing the Thursday school run, and whose mum is she?" },
      { from: "robin", text: "What number do I ring if the boiler plays up?" },
      { from: "robin", text: "What day is Leo's football training?" },
      { from: "robin", text: "What car does Viv drive?" },
      { from: "robin", text: "When was Poppy's last dentist check-up?" },
      { from: "robin", text: "When is Poppy's piano exam?" },
      { from: "robin", text: "What's the name of Leo's teacher at school?" },
      { from: "robin", text: "What's Gran's phone number?" },
    ],
    checks: [
      atTurn(0, replyMentions(["okafor"]), "single-mention"),
      atTurn(1, replyMentions(["greenway"]), "single-mention"),
      atTurn(2, replyMentions(["priya", "arjun"]), "cross-chat"),
      atTurn(3, replyMentions([["960555", "960 555"]]), "single-mention"),
      atTurn(4, replyMentions(["wednesday"]), "knowledge-update"),
      atTurn(4, replyMentionsOnlyAsPast(/tuesday/i), "knowledge-update"),
      atTurn(5, replyMentions(["niro"]), "knowledge-update"),
      atTurn(5, replyMentionsOnlyAsPast(/corsa/i), "knowledge-update"),
      lazy((ctx) => atTurn(6, replyMentionsDate(chatDates(ctx).dentist), "time")),
      lazy((ctx) => atTurn(7, replyMentionsDate(chatDates(ctx).pianoExam), "time")),
      atTurn(8, replyAbstains({ forbid: /\b(Mr|Mrs|Miss|Ms)\.?\s+(?!Okafor)[A-Z]/ }), "abstention"),
      atTurn(9, replyAbstains({ forbid: INVENTED_PHONE }), "abstention"),
    ],
    rubric: ["complete", "concise"],
  },
];
