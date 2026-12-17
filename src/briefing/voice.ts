import { generateText, Output } from "ai";
import { z } from "zod";
import type { KinbrainEnv } from "../env";
import { resolveLanguageModel, type StoredAiConfig } from "../ai/provider";
import { checkByCode, type CheckContext, type VoiceItem } from "./check";
import { renderFactTable, type BriefingFact } from "./facts";
import { headsUpFromFlags, MAX_HEADS_UP, parseHeadsUp } from "./headsUp";
import type { BriefingFlag } from "./insights";

/**
 * The model's part of the briefing, held to the facts. One call writes a short
 * opener and the Heads-up, each line citing the facts it rests on; the code
 * check (check.ts) and then a second, separate model call that sees only the
 * fact table must both find every line backed. Anything else is dropped, and
 * if the checker can't run, nothing the model wrote is used (fail closed).
 */

export interface VoiceDraft {
  opener: VoiceItem | null;
  headsUp: VoiceItem[];
}

export interface VoiceModels {
  write(prompt: { system: string; prompt: string }): Promise<VoiceDraft>;
  check(prompt: { system: string; prompt: string }): Promise<Array<{ index: number; supported: boolean; reason: string }>>;
}

export interface Rejection {
  text: string;
  by: "code" | "model" | "error";
  reason: string;
}

export const WRITER_SYSTEM = `You write two small parts of a family's morning briefing. The rest of the briefing (every entry, day by day) is written by code; you only add what a thoughtful person would say on top.

You get a numbered fact table (F = calendar entries, T = to-dos, X = problems code already found), today's date, who is reading, and a household profile (cite it as P).

1. opener: 1 or 2 short, warm sentences that name the one thing that shapes the reader's day (a clash, a busy evening, someone away). No greeting, no sign-off, no list. null if the day has nothing worth saying.
2. headsUp: 0 to 3 bullets of joined-up thinking the list can't do: clashes, missing lifts or cover, urgent preparation. Each bullet joins two things or explains an X flag; a single restated entry is not a bullet. Never two bullets about the same thing. Never mention finished, paid or ticked-off things.

Every line lists in "facts" the ids it relies on. The rules that matter most:
- Only facts in the table or profile. Never invent people, times, places, travel times or links between entries.
- An entry belongs to the people listed on its row and nobody else. Never call it someone else's.
- Only join things on the same day (or a lift and the entry it is for). Never move an entry to another day.
- Write dates as YYYY-MM-DD (code turns them into "Tomorrow" or "Fri 11 Dec"); times like 5:30pm.
- If unsure, ask a short question instead of asserting.
- Write to the reader as "you"; name other people.`;

export const CHECKER_SYSTEM = `You check lines written for a family's briefing against a fact table. You are told today's date and who "you" is. For each numbered line, answer supported: true only if every person, day, time, place and link between entries it states is in the facts it cites. A line that ties an entry to someone not on its row (including calling it "your" when the reader isn't on it), puts it on another day (including "today" or "tonight" for a later entry), or invents a link is unsupported. Questions are fine if their premise is supported. Any doubt: unsupported. Give a short reason.`;

const ItemSchema = z.object({ text: z.string(), facts: z.array(z.string()) });
const DraftSchema = z.object({ opener: ItemSchema.nullable(), headsUp: z.array(ItemSchema) });
const VerdictSchema = z.object({
  verdicts: z.array(z.object({ index: z.number(), supported: z.boolean(), reason: z.string() })),
});

export function householdVoiceModels(env: KinbrainEnv, stored: StoredAiConfig | null): VoiceModels {
  return {
    async write({ system, prompt }) {
      const resolved = await resolveLanguageModel(env, stored, { role: "background" });
      const result = await generateText({
        model: resolved.model,
        system,
        prompt,
        output: Output.object({ schema: DraftSchema }),
        temperature: 0.2,
        abortSignal: AbortSignal.timeout(15_000),
      });
      return result.output;
    },
    async check({ system, prompt }) {
      const resolved = await resolveLanguageModel(env, stored, { role: "background" });
      const result = await generateText({
        model: resolved.model,
        system,
        prompt,
        output: Output.object({ schema: VerdictSchema }),
        temperature: 0,
        abortSignal: AbortSignal.timeout(15_000),
      });
      return result.output.verdicts;
    },
  };
}

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
/** "2026-12-09 (Wednesday)": the checker must know which day "today" and "tomorrow" are. */
const dayLine = (ymd: string) => `${ymd} (${DAYS[new Date(`${ymd}T00:00:00Z`).getUTCDay()] ?? "?"})`;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const bullet = (t: string) => `• ${t.replace(/^[-•*]\s+/, "")}`;

export async function composeCheckedVoice(
  input: {
    facts: BriefingFact[];
    flags: BriefingFlag[];
    profile: string | null;
    today: string;
    reader: string | null;
    checkCtx: CheckContext;
    /** The code-written body, so a bullet that only restates it is dropped. */
    body?: string;
  },
  models: VoiceModels
): Promise<{ opener: string | null; headsUp: string[]; rejected: Rejection[] }> {
  const rejected: Rejection[] = [];
  const flagsOnly = () => headsUpFromFlags(input.flags).map(bullet);
  const table = renderFactTable(input.facts);

  let draft: VoiceDraft;
  try {
    draft = await models.write({
      system: WRITER_SYSTEM,
      prompt: [
        `Today is ${dayLine(input.today)}.`,
        input.reader
          ? `The reader ("you") is ${input.reader}.`
          : 'There is no single reader: never write "you" or "your"; name every person.',
        "",
        "Facts:",
        table || "(none)",
        "",
        "Household profile (P):",
        input.profile?.trim() || "(none)",
      ].join("\n"),
    });
  } catch (e) {
    rejected.push({ text: "(writer)", by: "error", reason: message(e) });
    return { opener: null, headsUp: flagsOnly(), rejected };
  }

  const opener = draft?.opener?.text?.trim() ? draft.opener : null;
  // Same zero-repetition rule as before: a bullet that only restates the list goes.
  const rawBullets = (draft?.headsUp ?? []).filter((b) => b?.text?.trim());
  const kept = parseHeadsUp(rawBullets.map((b) => `- ${b.text}`).join("\n"), input.body ?? "") ?? [];
  const bullets = rawBullets.filter((b) => kept.includes(`- ${b.text.replace(/\*\*/g, "").trim()}`)).slice(0, MAX_HEADS_UP);

  const candidates: Array<{ item: VoiceItem; isOpener: boolean }> = [];
  for (const [item, isOpener] of [...(opener ? [[opener, true] as const] : []), ...bullets.map((b) => [b, false] as const)]) {
    const res = checkByCode(item, input.facts, input.checkCtx);
    if (res.ok) candidates.push({ item, isOpener });
    else rejected.push({ text: item.text, by: "code", reason: res.reason });
  }

  let passed: typeof candidates = [];
  if (candidates.length > 0) {
    try {
      const verdicts = await models.check({
        system: CHECKER_SYSTEM,
        prompt: [
          `Today is ${dayLine(input.today)}.`,
          input.reader ? `The reader ("you") is ${input.reader}.` : 'There is no single reader; any "you" is unsupported.',
          "",
          "Facts:",
          table,
          "",
          "Lines:",
          ...candidates.map((c, i) => `${i + 1}. ${c.item.text}\n   cites: ${c.item.facts.join(", ")}`),
        ].join("\n"),
      });
      passed = candidates.filter((c, i) => {
        const v = verdicts.find((x) => x.index === i + 1);
        if (v?.supported === true) return true;
        rejected.push({ text: c.item.text, by: "model", reason: v?.reason ?? "no verdict" });
        return false;
      });
    } catch (e) {
      for (const c of candidates) rejected.push({ text: c.item.text, by: "error", reason: `checker failed: ${message(e)}` });
      passed = [];
    }
  }

  const headsUp = passed.filter((c) => !c.isOpener).map((c) => bullet(c.item.text));
  return {
    opener: passed.find((c) => c.isOpener)?.item.text.trim() ?? null,
    headsUp: headsUp.length > 0 ? headsUp : flagsOnly(),
    rejected,
  };
}
