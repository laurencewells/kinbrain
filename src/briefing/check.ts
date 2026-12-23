import type { BriefingFact } from "./facts";

/**
 * The code half of the briefing fact-check. A model-written line (opener or
 * Heads-up bullet) cites the facts it rests on; here every person, day and
 * time it mentions must be on those facts. Strict on purpose: a dropped line
 * costs a little warmth, a wrong one costs the household's trust.
 */

export interface VoiceItem {
  text: string;
  /** Fact ids ("F3", "T1", "X2"), or "P" for the household profile. */
  facts: string[];
}

export interface CheckContext {
  today: string;
  readerId: string | null;
  /** Household members; names are lower-case first names and nicknames. */
  members: Array<{ id: string; names: string[] }>;
}

export type CheckResult = { ok: true } | { ok: false; reason: string };

const MONTH = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*";
/** Dates the writer was told not to use: "Fri 11 Dec", "11 Dec", "Dec 11", "the 11th". */
const LOOSE_DATE = new RegExp(
  `\\b(?:(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\\s+)?\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH}\\b|\\b${MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?\\b|\\bthe\\s+\\d{1,2}(?:st|nd|rd|th)\\b`,
  "i"
);
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const STOP = new Set(["the", "and", "for", "with", "test", "appointment"]);

function addDays(ymd: string, n: number): string {
  return new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

function escape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Every day the text names: ISO dates, today/tonight/tomorrow, weekday names (the next one, today included). */
function daysIn(text: string, today: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/\b(\d{4}-\d{2}-\d{2})\b/g)) out.add(m[1]!);
  const lower = text.toLowerCase();
  if (/\b(today|tonight|this (morning|afternoon|evening))\b/.test(lower)) out.add(today);
  if (/\btomorrow\b/.test(lower)) out.add(addDays(today, 1));
  const todayDow = new Date(`${today}T00:00:00Z`).getUTCDay();
  for (const [i, day] of WEEKDAYS.entries()) {
    if (new RegExp(`\\b${day}\\b`).test(lower)) out.add(addDays(today, (i - todayDow + 7) % 7));
  }
  return [...out];
}

function toHHMM(h: number, m: number, suffix: string): string {
  let hour = h % 12;
  if (suffix === "pm") hour += 12;
  return `${String(hour).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** Clock times in the text, as [as written, "HH:MM"]. Ranges ("6–8pm", "11am–12:30pm") give both ends. */
function timesIn(text: string): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const range = /\b(\d{1,2})(?::(\d{2}))?\s?(am|pm)?\s?[–-]\s?(\d{1,2})(?::(\d{2}))?\s?(am|pm)\b/gi;
  let rest = text;
  for (const m of text.matchAll(range)) {
    const endSuffix = m[6]!.toLowerCase();
    const end = toHHMM(Number(m[4]), Number(m[5] ?? 0), endSuffix);
    let start = toHHMM(Number(m[1]), Number(m[2] ?? 0), (m[3] ?? endSuffix).toLowerCase());
    if (!m[3] && start > end) start = toHHMM(Number(m[1]), Number(m[2] ?? 0), "am");
    out.push([m[0], start], [m[0], end]);
    rest = rest.replace(m[0], " ");
  }
  for (const m of rest.matchAll(/\b(\d{1,2})(?::(\d{2}))?\s?(am|pm)\b/gi)) {
    out.push([m[0].replace(/\s/g, ""), toHHMM(Number(m[1]), Number(m[2] ?? 0), m[3]!.toLowerCase())]);
  }
  // 24-hour clock ("14:20") and words, held to the facts like any other time.
  for (const m of rest.matchAll(/\b([01]?\d|2[0-3]):([0-5]\d)\b(?!\s?(?:am|pm))/gi)) {
    out.push([m[0], `${m[1]!.padStart(2, "0")}:${m[2]}`]);
  }
  for (const m of rest.matchAll(/\b(noon|midday|midnight)\b/gi)) {
    out.push([m[0], m[1]!.toLowerCase() === "midnight" ? "00:00" : "12:00"]);
  }
  return out;
}

function titleWords(title: string): string[] {
  return title.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !STOP.has(w));
}

function onFactDay(day: string, f: BriefingFact): boolean {
  if (!f.date) return false;
  return f.endDate ? day >= f.date && day <= f.endDate : day === f.date;
}

export function checkByCode(item: VoiceItem, facts: BriefingFact[], ctx: CheckContext): CheckResult {
  const byId = new Map(facts.map((f) => [f.id, f] as const));
  if (item.facts.length === 0) return { ok: false, reason: "cites nothing" };
  for (const id of item.facts) {
    if (id !== "P" && !byId.has(id)) return { ok: false, reason: `unknown fact ${id}` };
  }
  const cited = item.facts.filter((id) => id !== "P").map((id) => byId.get(id)!);
  const profileCited = item.facts.includes("P");
  const text = item.text;
  const lower = text.toLowerCase();

  // People: everyone named must be on a cited fact (or a cited flag, or the profile).
  const named = ctx.members.filter((m) => m.names.some((n) => new RegExp(`\\b${escape(n)}('s)?\\b`).test(lower)));
  for (const m of named) {
    const onFact = cited.some((f) => f.people.some((p) => p.id === m.id));
    const inFlag = cited.some((f) => f.kind === "flag" && m.names.some((n) => (f.text ?? "").toLowerCase().includes(n)));
    if (onFact || inFlag || profileCited) continue;
    const where = cited.filter((f) => f.kind !== "flag").map((f) => f.id).join(", ") || "a cited fact";
    return { ok: false, reason: `${cap(m.names[0]!)} is not on ${where}` };
  }

  // A person tied to someone else's entry: "Ella's hearing test", "Ella ... her hearing test".
  for (const sentence of text.split(/(?<=[.!?;])\s+/)) {
    const s = sentence.toLowerCase();
    for (const f of cited) {
      if (f.kind !== "entry") continue;
      const words = titleWords(f.title);
      if (words.length === 0) continue;
      const titleWord = `(?:${words.map(escape).join("|")})`;
      for (const m of named) {
        if (f.people.some((p) => p.id === m.id)) continue;
        const name = `(?:${m.names.map(escape).join("|")})`;
        const tied =
          new RegExp(`\\b${name}'s\\s+(?:\\w+\\s+){0,2}${titleWord}`).test(s) ||
          (new RegExp(`\\b${name}\\b`).test(s) && new RegExp(`\\b(?:her|his|their)\\s+(?:\\w+\\s+){0,2}${titleWord}`).test(s) && !f.people.some((p) => s.includes(p.name.toLowerCase())));
        if (tied) return { ok: false, reason: `${f.title} is ${f.people.map((p) => p.name).join(" & ") || "the household"}'s, not ${cap(m.names[0]!)}'s` };
      }
    }
  }

  // One member and someone else's entry in a sentence: "Ella has a hearing test tomorrow."
  for (const sentence of text.split(/(?<=[.!?;])\s+/)) {
    const s = sentence.toLowerCase();
    const inSentence = named.filter((m) => m.names.some((n) => new RegExp(`\\b${escape(n)}('s)?\\b`).test(s)));
    if (inSentence.length !== 1) continue;
    const m = inSentence[0]!;
    for (const f of cited) {
      if (f.kind !== "entry" || f.people.length === 0 || f.people.some((p) => p.id === m.id)) continue;
      if (f.people.some((p) => s.includes(p.name.toLowerCase()))) continue;
      if (titleWords(f.title).some((w) => new RegExp(`\\b${escape(w)}\\b`).test(s))) {
        return { ok: false, reason: `${f.title} is ${f.people.map((p) => p.name).join(" & ")}'s, not ${cap(m.names[0]!)}'s` };
      }
    }
  }

  // "You" is the reader: they must be on what the line is about.
  if (/\b(you|your|yours|you're|you'll|you've|you'd)\b/i.test(text)) {
    if (!ctx.readerId) return { ok: false, reason: "says 'you' but there is no single reader" };
    for (const f of cited) {
      if (f.kind !== "entry" || f.people.some((p) => p.id === ctx.readerId)) continue;
      const words = titleWords(f.title);
      if (words.length > 0 && new RegExp(`\\byour\\s+(?:\\w+\\s+){0,2}(?:${words.map(escape).join("|")})`, "i").test(text)) {
        return { ok: false, reason: `${f.title} is ${f.people.map((p) => p.name).join(" & ") || "the household"}'s, not yours` };
      }
    }
    const readerOn = cited.some((f) => f.kind === "flag" || f.people.some((p) => p.id === ctx.readerId));
    if (!readerOn) return { ok: false, reason: `you are not on ${cited.map((f) => f.id).join(", ")}` };
  }

  // Days: each must be a cited fact's day.
  const loose = LOOSE_DATE.exec(text);
  if (loose) return { ok: false, reason: `date not written as YYYY-MM-DD: ${loose[0].trim()}` };
  const entries = cited.filter((f) => f.kind === "entry");
  for (const day of daysIn(text, ctx.today)) {
    // "Today" is fine for to-dos and flags; about an entry, the entry must be today.
    if (day === ctx.today && entries.length === 0) continue;
    if (!cited.some((f) => onFactDay(day, f))) return { ok: false, reason: `date ${day} not on a cited fact` };
  }

  // Times: each must be a cited fact's start or end.
  for (const [written, hhmm] of timesIn(text)) {
    if (!cited.some((f) => f.start === hhmm || f.end === hhmm)) return { ok: false, reason: `time ${written} not on a cited fact` };
  }
  return { ok: true };
}
