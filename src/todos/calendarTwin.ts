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
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/['’`]/g, "")
      .replace(/[^a-z0-9\s]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  const todo = norm(todoTitle);
  if (!todo) return undefined;
  return events.find((ev) => {
    if (ev.start_at.slice(0, 10) !== dueDate) return false;
    const cal = norm(ev.title);
    if (cal === todo) return true;
    const [short, long] = cal.length <= todo.length ? [cal, todo] : [todo, cal];
    return short.split(" ").length >= 3 && ` ${long} `.includes(` ${short} `);
  });
}
