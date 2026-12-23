/** The same thing in words: equal titles, or the shorter one (`minWords`+ words) inside the longer one. */
export function sameTitle(a: string, b: string, minWords = 3): boolean {
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/['’`]/g, "")
      .replace(/[^a-z0-9\s]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  const x = norm(a);
  const y = norm(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.split(" ").length >= minWords && ` ${long} `.includes(` ${short} `);
}

/**
 * A new dated TODO that is already a calendar entry on the same day ("Online
 * check-in opens for outbound flight" on 14 Jan) would list the same thing
 * twice. Titles match when equal, or when the shorter one (3+ words) sits
 * inside the longer one.
 */
export function calendarTwinOf<E extends { id: string; title: string; start_at: string }>(
  todoTitle: string,
  dueDate: string,
  events: readonly E[]
): E | undefined {
  return events.find((ev) => ev.start_at.slice(0, 10) === dueDate && sameTitle(ev.title, todoTitle));
}
