import { expandRecurrence, parseRRule } from "../calendar/recurrence";

const DEFAULT_HORIZON_DAYS = 1465; // ~4 years
const YEARLY_HORIZON_DAYS = 3660; // ~10 years

interface Ymd {
  year: number;
  month: number; // 1..12
  day: number; // 1..31
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function parseYmdStr(str: string): Ymd | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str.trim().slice(0, 10));
  if (!m) return null;
  return {
    year: Number(m[1]),
    month: Number(m[2]),
    day: Number(m[3]),
  };
}

function formatYmdStr(ymd: Ymd): string {
  return `${ymd.year}-${pad2(ymd.month)}-${pad2(ymd.day)}`;
}

function addDaysYmdStr(ymdStr: string, deltaDays: number): string {
  const parsed = parseYmdStr(ymdStr);
  if (!parsed) return ymdStr;
  const d = new Date(
    Date.UTC(parsed.year, parsed.month - 1, parsed.day + deltaDays)
  );
  return formatYmdStr({
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
  });
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function stripUntilFromRRule(rrule: string): string {
  return rrule
    .trim()
    .replace(/^RRULE:/i, "")
    .split(";")
    .filter((part) => part && !/^UNTIL=/i.test(part.trim()))
    .join(";");
}

function getHorizonDays(freq: string, interval: number): number {
  if (freq === "YEARLY") {
    return Math.max(YEARLY_HORIZON_DAYS, Math.min(YEARLY_HORIZON_DAYS * 2, interval * 366 + 31));
  }
  if (freq === "MONTHLY") {
    return Math.max(DEFAULT_HORIZON_DAYS, interval * 32 + 31);
  }
  return DEFAULT_HORIZON_DAYS;
}

/**
 * Computes the initial due_date (>= `todayLocal`) for a newly created recurring TODO.
 */
export function seedRecurringDueDate(
  rrule: string,
  todayLocal: string,
  timezone = "Europe/London"
): string | null {
  const rule = parseRRule(rrule);
  const todayYmd = parseYmdStr(todayLocal);
  if (!rule || !todayYmd) return null;

  const today = formatYmdStr(todayYmd);
  const horizonDays = getHorizonDays(rule.freq, rule.interval);
  const rangeEnd = addDaysYmdStr(today, horizonDays);

  const occurrences = expandRecurrence(
    {
      id: "todo:seed",
      start_at: today,
      end_at: null,
      all_day: true,
      timezone,
      rrule,
      exdates: [],
    },
    today,
    rangeEnd
  );

  const match = occurrences.find((o) => o.instanceDate >= today);
  return match ? match.instanceDate : null;
}

/**
 * Advances a recurring TODO cleanly past `max(currentDueDate ?? todayLocal, todayLocal)`,
 * preserving the fixed `recurrenceStartDate` anchor (including month-end dates like Jan 31)
 * and respecting RFC 5545 `INTERVAL`, `COUNT`, and `UNTIL`.
 */
export function computeNextTodoDueDate(input: {
  rrule: string;
  recurrenceStartDate: string;
  currentDueDate: string | null;
  todayLocal: string;
  timezone?: string;
}): { nextDueDate: string | null; seriesEnded: boolean } {
  const rule = parseRRule(input.rrule);
  const anchorYmd = parseYmdStr(input.recurrenceStartDate);
  const todayYmd = parseYmdStr(input.todayLocal);
  if (!rule || !anchorYmd || !todayYmd) {
    return { nextDueDate: null, seriesEnded: true };
  }

  const timezone = input.timezone || "Europe/London";
  const anchorStr = formatYmdStr(anchorYmd);
  const todayStr = formatYmdStr(todayYmd);
  const currentParsed = input.currentDueDate
    ? parseYmdStr(input.currentDueDate)
    : null;
  const currentStr = currentParsed ? formatYmdStr(currentParsed) : null;

  const cutoff = currentStr && currentStr > todayStr ? currentStr : todayStr;
  const cutoffYmd = parseYmdStr(cutoff)!;
  const horizonDays = getHorizonDays(rule.freq, rule.interval);
  const rangeEnd = addDaysYmdStr(cutoff, horizonDays);

  // `expandRecurrence` skips months/years whose day count is below `startYmd.day`
  // when no explicit BYMONTHDAY/BYDAY is given (e.g. Jan 31 -> skips Feb -> Mar 31).
  // For TODOs anchored on month-end dates (29/30/31) or Feb 29 yearly, expand from
  // day 01 to keep INTERVAL/COUNT/BYMONTH intact and clamp each month to its last day.
  const hasExplicitDayFilter =
    (rule.byMonthDay && rule.byMonthDay.length > 0) ||
    (rule.byDay && rule.byDay.length > 0);
  const needsMonthEndClamping =
    !hasExplicitDayFilter &&
    ((rule.freq === "MONTHLY" && anchorYmd.day > 28) ||
      (rule.freq === "YEARLY" && anchorYmd.month === 2 && anchorYmd.day === 29));

  if (needsMonthEndClamping) {
    const firstOfAnchorMonth = `${anchorYmd.year}-${pad2(anchorYmd.month)}-01`;
    const firstOfCutoffMonth = `${cutoffYmd.year}-${pad2(cutoffYmd.month)}-01`;
    const rangeStart =
      firstOfCutoffMonth > firstOfAnchorMonth
        ? firstOfCutoffMonth
        : firstOfAnchorMonth;
    const ruleWithoutUntil = stripUntilFromRRule(input.rrule);
    const untilYmd = rule.until ? rule.until.slice(0, 10) : null;

    const occurrences = expandRecurrence(
      {
        id: "todo:roll-clamped",
        start_at: firstOfAnchorMonth,
        end_at: null,
        all_day: true,
        timezone,
        rrule: ruleWithoutUntil,
        exdates: [],
      },
      rangeStart,
      rangeEnd
    );

    for (const occ of occurrences) {
      const occYmd = parseYmdStr(occ.instanceDate);
      if (!occYmd) continue;
      const clampedDay = Math.min(
        anchorYmd.day,
        daysInMonth(occYmd.year, occYmd.month)
      );
      const clampedDate = formatYmdStr({
        year: occYmd.year,
        month: occYmd.month,
        day: clampedDay,
      });
      if (untilYmd && clampedDate > untilYmd) {
        break;
      }
      if (clampedDate > cutoff) {
        return { nextDueDate: clampedDate, seriesEnded: false };
      }
    }
    return { nextDueDate: null, seriesEnded: true };
  }

  // Start the query window at cutoff + 1 day so long-running DAILY rules don't
  // fill MAX_OCCURRENCES_PER_QUERY before reaching `cutoff`.
  const rangeStart = addDaysYmdStr(cutoff, 1);
  const occurrences = expandRecurrence(
    {
      id: "todo:roll",
      start_at: anchorStr,
      end_at: null,
      all_day: true,
      timezone,
      rrule: input.rrule,
      exdates: [],
    },
    rangeStart,
    rangeEnd
  );

  const next = occurrences.find((o) => o.instanceDate > cutoff);
  if (!next) {
    return { nextDueDate: null, seriesEnded: true };
  }
  return { nextDueDate: next.instanceDate, seriesEnded: false };
}
