/**
 * Computes the next UTC epoch millisecond timestamp corresponding to `hour:minute`
 * in the given IANA `timeZone`, strictly after `nowMs`.
 */
export function computeNextLocalTimeMs(
  nowMs: number,
  hour: number,
  minute: number,
  timeZone: string
): number {
  const safeTz = validateTimeZone(timeZone);
  const localParts = getLocalParts(nowMs, safeTz);

  // Start by targeting today's local date at hour:minute.
  let candidateUtcMs = zonedWallTimeToUtcMs(
    localParts.year,
    localParts.month,
    localParts.day,
    hour,
    minute,
    safeTz
  );

  // If that instant has already passed (or is right now), advance by 1 calendar day.
  if (candidateUtcMs <= nowMs) {
    const nextDate = new Date(
      Date.UTC(localParts.year, localParts.month - 1, localParts.day + 1)
    );
    candidateUtcMs = zonedWallTimeToUtcMs(
      nextDate.getUTCFullYear(),
      nextDate.getUTCMonth() + 1,
      nextDate.getUTCDate(),
      hour,
      minute,
      safeTz
    );
  }

  return candidateUtcMs;
}

/**
 * Computes the next UTC epoch millisecond timestamp corresponding to a specific
 * local weekday (`dayOfWeek`: 0 = Sunday .. 6 = Saturday) and `hour:minute`
 * in the given IANA `timeZone`, strictly after `nowMs`.
 */
export function computeNextWeeklyLocalTimeMs(
  nowMs: number,
  dayOfWeek: number,
  hour: number,
  minute: number,
  timeZone: string
): number {
  const safeTz = validateTimeZone(timeZone);
  const safeDow = ((Math.trunc(dayOfWeek) % 7) + 7) % 7;
  const localParts = getLocalParts(nowMs, safeTz);
  const currentUtcDow = new Date(
    Date.UTC(localParts.year, localParts.month - 1, localParts.day)
  ).getUTCDay();

  let daysAhead = (safeDow - currentUtcDow + 7) % 7;
  let targetDate = new Date(
    Date.UTC(localParts.year, localParts.month - 1, localParts.day + daysAhead)
  );
  let candidateUtcMs = zonedWallTimeToUtcMs(
    targetDate.getUTCFullYear(),
    targetDate.getUTCMonth() + 1,
    targetDate.getUTCDate(),
    hour,
    minute,
    safeTz
  );

  if (candidateUtcMs <= nowMs) {
    daysAhead += 7;
    targetDate = new Date(
      Date.UTC(localParts.year, localParts.month - 1, localParts.day + daysAhead)
    );
    candidateUtcMs = zonedWallTimeToUtcMs(
      targetDate.getUTCFullYear(),
      targetDate.getUTCMonth() + 1,
      targetDate.getUTCDate(),
      hour,
      minute,
      safeTz
    );
  }

  return candidateUtcMs;
}

export function validateTimeZone(timeZone: string): string {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return timeZone;
  } catch {
    return "UTC";
  }
}

export interface LocalDateParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

export function getLocalParts(epochMs: number, timeZone: string): LocalDateParts {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const parts = formatter.formatToParts(new Date(epochMs));
  const map: Record<string, number> = {};
  for (const part of parts) {
    if (part.type !== "literal") {
      map[part.type] = Number(part.value);
    }
  }
  return {
    year: map.year ?? 1970,
    month: map.month ?? 1,
    day: map.day ?? 1,
    hour: map.hour ?? 0,
    minute: map.minute ?? 0,
    second: map.second ?? 0,
  };
}

/**
 * Converts a local wall-clock date/time in `timeZone` to UTC epoch ms
 * via two-pass offset convergence (handles DST transitions accurately).
 */
export function zonedWallTimeToUtcMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string
): number {
  const targetAsUtc = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let guess = targetAsUtc;

  for (let i = 0; i < 2; i++) {
    const actual = getLocalParts(guess, timeZone);
    const actualAsUtc = Date.UTC(
      actual.year,
      actual.month - 1,
      actual.day,
      actual.hour,
      actual.minute,
      actual.second,
      0
    );
    const diff = targetAsUtc - actualAsUtc;
    if (diff === 0) {
      break;
    }
    guess += diff;
  }

  return guess;
}
