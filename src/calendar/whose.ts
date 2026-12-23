/**
 * Whose is a new event? Decided from the user's own words, never the model's.
 * No Person link on an event means the whole family.
 */
export type WhoWords = "self" | "family" | "we" | "none";

const FAMILY = /\b(everyone|everybody|family|the kids and|household|all of us)\b/i;
// "I" is case-sensitive so names like "Imogen" or the word "in" never count.
const SELF_I = /\bI\b/;
const SELF_WORDS = /\b(me|my|myself)\b/i;
// "US" (the country) is not "us".
const WE = /\b(we|we're|we’re|we've|we’ve|our|ourselves)\b/i;
const US = /\bus\b/;

export function whoFromWords(text: string): WhoWords {
  const t = text ?? "";
  if (FAMILY.test(t)) return "family";
  if (SELF_I.test(t) || SELF_WORDS.test(t)) return "self";
  if (WE.test(t) || US.test(t)) return "we";
  return "none";
}

// Ways of asking for something that use "I"/"my" without the sender going.
const REQUEST_FRAMES = [
  /\b(?:[Cc]an|[Cc]ould|[Ww]ould|[Ss]hould|[Mm]ay|[Ss]hall) I\b/g,
  /\bI(?:'d|’d| would)? (?:need|want|like|have) to (?:add|put|book|schedule|note|log|remember|save)\b/g,
  /\b[Rr]emind me\b/g,
  /\b(?:for|to) me to\b/g,
  /\b[Mm]y (?:calendar|diary|son|daughter|kids?|child|children|boy|girl|wife|husband|partner|mum|mom|dad|mother|father)\b/g,
];
const SELF_SUBJECT =
  /\bI(?:'m|’m| am|'ve|’ve| have|'ll|’ll| will|'d|’d| was)\b|\bI (?:go|take|drive|attend|see|have)\b|\b(?:[Mm]e and|and me|with me|myself)\b/;

/**
 * When someone else is named, does the sender's "I/me" make them go too?
 * "I'm taking Poppy" yes; "Can I add Poppy's dentist" / "my son Leo" no.
 */
export function selfIsSubject(text: string): boolean {
  let t = text ?? "";
  for (const frame of REQUEST_FRAMES) t = t.replace(frame, " ");
  return SELF_SUBJECT.test(t);
}

// First names that are also everyday words ("I will", "in May"): only the full name counts.
const COMMON_WORD_NAMES = new Set([
  "will", "may", "june", "april", "august", "summer", "autumn", "rose", "grace", "hope", "faith", "joy",
  "mark", "bill", "pat", "sue", "frank", "jack", "ray", "rob", "art", "dawn", "eve", "sky", "river", "bob", "chase",
]);
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Where a full name is expected: "with Nadia Smith", "(Nadia Smith)", "see Nadia Smith".
const NAME_SLOT = /(?:\b(?:with|by|see|seeing|meet|meeting|from)\s+|\(\s*)$/i;
const NOT_A_SURNAME =
  /^(?:(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|today|tonight|tomorrow|at|and|on|in|for|to|from|after|before|then|or|i)$/i;

/**
 * Is the first name or nickname at [start, end) really someone else's, because
 * another surname follows ("Haircut with Nadia Smith" for Nadia Rowan)? Only
 * judged where a name is expected, so "Nadia Dentist" is still Nadia.
 */
export function isSomeoneElsesName(text: string, start: number, end: number, label: string): boolean {
  const own = label.trim().split(/\s+/).slice(1).map((w) => w.toLowerCase());
  if (own.length === 0 || !NAME_SLOT.test(text.slice(0, start))) return false;
  const next = /^\s+(\p{Lu}[\p{L}'’-]*)/u.exec(text.slice(end))?.[1]?.replace(/['’]s$/, "");
  return !!next && !NOT_A_SURNAME.test(next) && !own.includes(next.toLowerCase());
}

/**
 * Does the text name this person, as written with a capital: full name or
 * first name (not a surname alone, not a first name that is an everyday word)?
 */
export function namesPerson(text: string, label: string): boolean {
  const words = label.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0 || !text) return false;
  const full = new RegExp(`(^|[^\\p{L}])${words.map(escapeRe).join("\\s+")}(?![\\p{L}])`, "u");
  if (full.test(text)) return true;
  const first = words[0]!;
  if (COMMON_WORD_NAMES.has(first.toLowerCase())) return false;
  for (const m of text.matchAll(new RegExp(`(?<!\\p{L})${escapeRe(first)}(?!\\p{L})`, "gu"))) {
    if (!isSomeoneElsesName(text, m.index, m.index + first.length, label)) return true;
  }
  return false;
}

export function decideWhose(input: {
  words: WhoWords;
  hasPersonLink: boolean;
  senderKnown: boolean;
}): "link-sender" | "shared" | "ask" | "keep" {
  const { words, hasPersonLink, senderKnown } = input;
  if (words === "family") return "shared";
  if (words === "self") return senderKnown ? "link-sender" : "keep";
  if (words === "we") return hasPersonLink ? (senderKnown ? "link-sender" : "keep") : "ask";
  return hasPersonLink ? "keep" : "ask";
}
