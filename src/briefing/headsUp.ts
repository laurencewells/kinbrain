import type { BriefingFlag } from "./insights";

/**
 * Heads-up helpers: the zero-repetition parser and the code-flag fallback.
 * The model-written Heads-up now comes from voice.ts, fact-checked.
 */

export const HEADS_UP_SYSTEM = `You write the "Heads-up" at the top of a family's morning briefing.

You get the briefing (a plain list of the next week), flags that code already found, and a short household profile. Your job is ONLY the joined-up thinking the list below can't do: point out clashes, missing logistics, or urgent decisions.

Each bullet must JOIN UP at least two things the list shows separately (two entries on one day, an entry and who is free, a project and the week's load, a club and who drives) or explain a flag. A single item restated ("Bins go out Tuesday", "MOT due Friday") is not an insight: leave it out.

Look for:
- clashes and double bookings (the flags list the certain ones)
- logistics: someone is away or busy (e.g. an office day in another city) when they have a later commitment, a pickup, or pets/children who need care that day
- urgent preparation: kit, documents or bookings needed in the next 48 hours that aren't obviously covered

Rules:
- NEVER repeat a routine TODO, upcoming payment, or deadline that is already listed cleanly in the briefing below unless there is a clash, a missing arrangement, or it is overdue.
- Use only facts in the input. Never invent people, times, places or travel times. If unsure, ask a short question instead of asserting.
- Check who is actually free each day (calendar + profile) before deciding a care need is covered: "whoever is home" only covers a day when someone is home.
- Use durations the profile gives (travel times etc.) to work out whether timings work, and say plainly when they don't.
- Only join things up that happen on the same day (or a lift and the event it is for). Never move an entry to another day, and never pin an entry on a different person than the one the list or flag names: "Sarah's hearing test" stays Sarah's.
- Write to the reader as "you"; name other people.
- 1 or 2 bullets, most important first (a third only for a certain clash), each starting with "- ": one or two short sentences that say the problem and what to decide or do. Never two bullets about the same thing.
- Paid, done or ticked-off things are finished: never mention them.
- Name the day by writing its date as YYYY-MM-DD (it is turned into "Tomorrow" or "Wed 9 Dec" later); don't add a weekday name and don't put "On" before a date that might be today or tomorrow. Write times like 5:30pm.
- No greeting, no sign-off, no repeating the list. If nothing is worth saying, reply exactly NONE.`;

export function buildHeadsUpPrompt(input: {
  briefing: string;
  flags: BriefingFlag[];
  profile?: string | null;
  today: string;
  reader?: string | null;
}): string {
  return [
    `Today is ${input.today}.`,
    input.reader ? `The reader is ${input.reader}.` : "The reader is the household.",
    "",
    "Flags found by code:",
    input.flags.length > 0 ? input.flags.map((f) => `- ${f.text}`).join("\n") : "(none)",
    "",
    "Household profile:",
    input.profile?.trim() || "(none)",
    "",
    "Briefing:",
    input.briefing,
  ].join("\n");
}

export const MAX_HEADS_UP = 3;

const STOP = new Set([
  "the", "and", "for", "you", "your", "with", "that", "this", "are", "but", "has", "have", "from", "not",
  "will", "its", "it's", "at", "on", "in", "to", "of", "a", "an", "is", "be", "or", "so", "tomorrow", "today",
]);

function words(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/\d{4}-\d{2}-\d{2}(t[\d:.]+z?)?/g, " ")
      .replace(/[^a-z0-9' ]+/g, " ")
      .split(/\s+/)
      .map((w) => w.replace(/'s$/, "").replace(/'/g, ""))
      .filter((w) => w.length >= 3 && !STOP.has(w) && !/^\d+$/.test(w))
      // Crude stem, so "driver"/"driving" and "walks"/"walk" match.
      .map((w) => (w.length > 5 ? w.replace(/(?:ing|ers|er|es|s)$/, "") : w))
  );
}

function overlap(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let n = 0;
  for (const w of a) if (b.has(w)) n++;
  return n / Math.min(a.size, b.size);
}

/** Words that mark a real problem or decision rather than a restated item. */
const PROBLEM_CUE =
  /\?|\b(clash|overlap|double|both|no one|nobody|who(?:'s| is| will)?|driv|lift|pick ?up|drop ?off|cover|walk|missing|without|before|after|until|can't|cannot|won't|tight|late|overdue|still open|decide|instead|away|busy|back by|need|needs)\b/i;

/**
 * Keeps at most three "- " bullets of sane length; null if nothing is usable.
 * Zero repetition: a bullet that only restates one line of the briefing (no
 * problem in it) is dropped, and so is one that repeats an earlier bullet.
 */
export function parseHeadsUp(text: string, briefing = ""): string[] | null {
  const trimmed = text.trim();
  if (!trimmed || /^none\.?$/i.test(trimmed)) return null;
  const listed = briefing
    .split("\n")
    .filter((l) => /^\s*[-•]\s/.test(l))
    .map(words);
  const kept: Array<{ line: string; words: Set<string> }> = [];
  for (const raw of trimmed.split("\n")) {
    const l = raw.trim();
    if (!/^[-•*]\s+/.test(l)) continue;
    const line = `- ${l.replace(/^[-•*]\s+/, "").replace(/\*\*/g, "").trim()}`;
    if (line.length <= 3 || line.length > 280) continue;
    const w = words(line);
    if (kept.some((k) => overlap(k.words, w) >= 0.7)) continue;
    if (!PROBLEM_CUE.test(line) && listed.some((lw) => overlap(w, lw) >= 0.8)) continue;
    kept.push({ line, words: w });
  }
  return kept.length > 0 ? kept.slice(0, MAX_HEADS_UP).map((k) => k.line) : null;
}

/** Deterministic fallback when the model is unavailable: the flags themselves. */
export function headsUpFromFlags(flags: BriefingFlag[]): string[] {
  return flags.slice(0, MAX_HEADS_UP).map((f) => `- ${f.text}`);
}
