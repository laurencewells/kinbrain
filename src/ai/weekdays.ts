/**
 * Weekday/date consistency for outbound replies. Models occasionally pair a
 * correct date with the wrong weekday ("Tuesday 10 December" when the 10th is
 * a Thursday). Dates come from tools and are trusted; the weekday is fixed.
 */

const WD = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const WD_FULL = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const WD_RE = "(sun|mon|tue|tues|wed|weds|thu|thur|thurs|fri|sat)(?:day|nesday|rsday|urday|sday)?";
const MON_RE =
  "(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)(?:uary|ruary|ch|il|e|y|ust|tember|ober|ember)?";
const DAY_RE = String.raw`(\d{1,2})(?:st|nd|rd|th)?`;

/** "Tuesday, December 8", "Fri 4 Dec", "Saturday (5th December)", "Sat morning (Dec 5)". */
const WEEKDAY_DATE_PATTERNS: Array<{ re: RegExp; dayFirst: boolean }> = [
  { re: new RegExp(String.raw`\b${WD_RE},?\s+(?:the\s+)?${DAY_RE}(?:\s+of)?\s+${MON_RE}\b`, "gi"), dayFirst: true },
  { re: new RegExp(String.raw`\b${WD_RE},?\s+${MON_RE}\.?\s+${DAY_RE}\b`, "gi"), dayFirst: false },
  { re: new RegExp(String.raw`\b${WD_RE}(?:\s+\w+)?\s+\((?:the\s+)?${DAY_RE}(?:\s+of)?\s+${MON_RE}`, "gi"), dayFirst: true },
  { re: new RegExp(String.raw`\b${WD_RE}(?:\s+\w+)?\s+\(${MON_RE}\.?\s+${DAY_RE}`, "gi"), dayFirst: false },
];

export interface WeekdayClaim {
  /** Offset of the weekday word in the text. */
  index: number;
  /** The weekday word as written, e.g. "Tuesday" or "Tue". */
  word: string;
  text: string;
  claimed: string;
  actual: string;
  date: string;
}

/** Finds weekday+date pairs whose weekday is wrong; year = the one placing the date nearest to now. */
export function findWeekdayMismatches(text: string, now: Date): WeekdayClaim[] {
  const out: WeekdayClaim[] = [];
  const seen = new Set<number>();
  for (const { re, dayFirst } of WEEKDAY_DATE_PATTERNS) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      const wd = WD.indexOf(m[1]!.toLowerCase().slice(0, 3));
      const day = Number(dayFirst ? m[2] : m[3]);
      const mon = MONTHS.indexOf((dayFirst ? m[3] : m[2])!.toLowerCase().slice(0, 3));
      if (wd < 0 || mon < 0 || day < 1 || day > 31) continue;
      if (seen.has(m.index!)) continue;
      seen.add(m.index!);
      let best: Date | null = null;
      for (const y of [now.getUTCFullYear() - 1, now.getUTCFullYear(), now.getUTCFullYear() + 1]) {
        const cand = new Date(Date.UTC(y, mon, day, 12));
        if (cand.getUTCMonth() !== mon) continue;
        if (!best || Math.abs(cand.getTime() - now.getTime()) < Math.abs(best.getTime() - now.getTime())) best = cand;
      }
      if (!best || best.getUTCDay() === wd) continue;
      out.push({
        index: m.index!,
        word: m[0].match(/^[a-z]+/i)![0],
        text: m[0],
        claimed: WD[wd]!,
        actual: WD[best.getUTCDay()]!,
        date: best.toISOString().slice(0, 10),
      });
    }
  }
  return out.sort((a, b) => a.index - b.index);
}

function restyle(word: string, actualIdx: number): string {
  const full = WD_FULL[actualIdx]!;
  const out = word.length > 5 ? full : full.slice(0, 3);
  if (word === word.toUpperCase()) return out.toUpperCase();
  if (word[0] === word[0]!.toLowerCase()) return out.toLowerCase();
  return out;
}

/** Rewrites wrong weekdays next to explicit dates, keeping the writer's style (full/short, case). */
export function fixWeekdays(text: string, now: Date): { text: string; fixes: WeekdayClaim[] } {
  const fixes = findWeekdayMismatches(text, now);
  let out = text;
  for (const f of [...fixes].reverse()) {
    out = out.slice(0, f.index) + restyle(f.word, WD.indexOf(f.actual)) + out.slice(f.index + f.word.length);
  }
  return { text: out, fixes };
}
