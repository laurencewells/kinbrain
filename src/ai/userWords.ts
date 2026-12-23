/**
 * The user's own words, for checking what the model made of them: how the
 * user named a person, and whether they gave a clock time.
 * See docs/superpowers/specs/2026-12-06-check-against-user-words-design.md.
 */
import { parseDates } from "./dateGuard";

const TITLE = String.raw`(?:dr|mr|mrs|ms|miss|prof)\.?`;
const SPACE = String.raw`\s+`;

function escape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The first whole-word, case-insensitive match of `phrase` (with optional 's), as written. */
function findWords(text: string, phrase: string): string | null {
  const m = new RegExp(String.raw`(?<![\w-])(${phrase})(?:['’]s)?(?![\w-])`, "i").exec(text);
  return m ? m[1]! : null;
}

/**
 * How the user named this person in `userText`: full name, alias, first name,
 * or (title +) surname, longest match first. Null when they didn't name them
 * ("my daughter", "her").
 */
export function findPersonPhrase(userText: string, person: { label: string; props?: Record<string, unknown> }): string | null {
  const words = person.label.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;
  const aliases: string[] = [];
  for (const key of ["aliases", "alias", "nickname", "nicknames", "also_known_as"]) {
    const v = person.props?.[key];
    if (typeof v === "string") aliases.push(...v.split(/[,;/]/).map((s) => s.trim()).filter(Boolean));
  }
  const surname = words.length > 1 ? escape(words[words.length - 1]!) : null;
  const patterns: string[] = [
    words.map(escape).join(SPACE),
    ...aliases.map((a) => a.split(/\s+/).map(escape).join(SPACE)),
    ...(surname ? [`${TITLE}${SPACE}${surname}`] : []),
    escape(words[0]!),
    ...(surname ? [surname] : []),
  ];
  for (const p of patterns) {
    const hit = findWords(userText, p);
    if (hit) return hit;
  }
  return null;
}

const HOUR_WORD = "(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)";
const HOUR = String.raw`(?:\d{1,2}|${HOUR_WORD})`;
/** Ways of saying a time that chrono misses. */
const SPOKEN_TIMES: RegExp[] = [
  /\b(?:noon|midday|midnight)\b/i,
  new RegExp(String.raw`\b(?:quarter|half)\s+(?:past|to)\s+${HOUR}\b`, "i"),
  /\bhalf\s+\d{1,2}\b/i,
  new RegExp(String.raw`\bat\s+${HOUR_WORD}\b`, "i"),
  new RegExp(String.raw`\b${HOUR_WORD}\s+(?:o'?clock|fifteen|thirty|forty[- ]?five)\b`, "i"),
  /\bat\s+(?:[01]\d|2[0-3])[0-5]\d\b/i,
  /\b(?:[01]\d|2[0-3])[0-5]\d\s*(?:hrs|h)\b/i,
  // "7.30" / "19:45", but not dates like "12.12.26" or "12/12".
  /(?<![\d.:/])(?:[01]?\d|2[0-3])[.:][0-5]\d(?![\d.:/])/,
];

/** "0900": no year starts with 0, so a leading-zero 24-hour time is never a year. */
const BARE_24H = /(?<![\d.:/£$€-])0\d[0-5]\d(?![\d.:/%])/;
const SHORT_REPLY_24H = /^(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day\s+|tomorrow\s+|today\s+)?(?:[01]\d|2[0-3])[0-5]\d\s*$/i;

const DAY_WORD = "(?:(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?|today|tonight|tomorrow)";
const TIME_24H = "(?:[01]\\d|2[0-3])[0-5]\\d";
/** "pottery Tuesday 1945", "the 1945 on Tuesday": next to a day it's a time, unless it counts something ("Friday 1200 calories"). */
const DAY_AND_24H = new RegExp(
  String.raw`\b${DAY_WORD}\s+${TIME_24H}(?=\s*(?:$|[.,;:!?)]|-\s)|\s+(?:and|with|at|for|in|to|till?|until|then|on|but|please)\b)|(?<![\d.:/£$€-])\b${TIME_24H}\s+(?:on\s+)?${DAY_WORD}\b`,
  "im"
);

const QUESTION_START =
  /^(?:(?:and|so|ok|okay|hey|hi|also|but)[\s,]+)*(?:are|is|am|was|were|do|does|did|have|has|had|can|could|will|would|should|what|what's|whats|when|where|who|who's|whos|which|how|why)\b/i;

/** Is the user asking something? People often leave out the question mark ("are we covered for skiing"). */
export function asksSomething(userText: string): boolean {
  const t = userText.trim();
  return /\?(?:\s|$)/.test(t) || QUESTION_START.test(t);
}

/** True when the user gave a clock time ("at 3", "10am", "15:30", "quarter past 3", "noon"). */
export function hasClockTime(userText: string, nowIso: string, tz: string): boolean {
  if (SPOKEN_TIMES.some((re) => re.test(userText))) return true;
  if (BARE_24H.test(userText) || DAY_AND_24H.test(userText)) return true;
  // "1800" / "Tuesday 1945": a short reply is a time, but "in 2038" and "1800 calories" are not.
  if (userText.trim().split(/\s+/).length <= 3 && SHORT_REPLY_24H.test(userText)) return true;
  return parseDates(userText, nowIso, tz).some((r) => r.start.isCertain("hour"));
}

/** True when `text` names `label` as a whole phrase ("St Mary's", "st marys"), apostrophes ignored. */
export function namesLabel(text: string, label: string): boolean {
  const plain = (s: string) => s.replace(/['’]/g, "").trim();
  const words = plain(label).split(/\s+/).filter(Boolean);
  if (words.length === 0 || (words.length === 1 && words[0]!.length < 3)) return false;
  return findWords(plain(text), words.map(escape).join(SPACE)) !== null;
}

const REPEAT_CUES = new RegExp(
  [
    String.raw`\b(?:every|each|weekly|fortnightly|bi-?weekly|daily|nightly|monthly|yearly|annually|termly|routine|recurring|regular(?:ly)?|repeats?|repeating|usually|always)\b`,
    String.raw`\b(?:mondays|tuesdays|wednesdays|thursdays|fridays|saturdays|sundays|mons|tues|weds|thurs|fris|sats|suns|weekdays|weekends|evenings|mornings)\b`,
    String.raw`\b(?:a|per|times a|once a|twice a)\s+(?:week|month|day|term)\b`,
    String.raw`\b(?:start(?:s|ing)?|begins?|beginning)\b`,
    String.raw`\b(?:on|after)\s+a\s+(?:mon|tues|wednes|thurs|fri|satur|sun)day\b`,
  ].join("|"),
  "i"
);

/** True when the user's words say something repeats ("every Weds", "Tuesdays", "weekly", "starting swimming"). */
export function saysItRepeats(userText: string): boolean {
  return REPEAT_CUES.test(userText);
}
