import type { InteractiveButton } from "../adapters/types";
import { describeRecurrence } from "../calendar/recurrence";
import type {
  TodoCompletion,
  TodoHeadsUpEvent,
  TodoWithLinks,
} from "./types";

export const TODO_DONE_PREFIX = "td_done:";
export const TODO_DEL_PREFIX = "td_del:";
export const TODO_LIST_PREFIX = "td_l:";

export type TodoListViewCode = "m" | "s" | "a";

const MAX_LIST_BUTTONS = 6;
const MAX_BUTTON_TITLE_LEN = 26;

function daysBetweenYmd(a: string, b: string): number {
  const msA = Date.parse(`${a.slice(0, 10)}T00:00:00Z`);
  const msB = Date.parse(`${b.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(msA) || Number.isNaN(msB)) return 0;
  return Math.round((msB - msA) / 86_400_000);
}

function sortTodosForDisplay(
  items: TodoWithLinks[],
  todayLocal: string
): TodoWithLinks[] {
  return [...items].sort((a, b) => {
    const aDue = a.due_date;
    const bDue = b.due_date;
    const aCat = !aDue ? 2 : aDue < todayLocal ? 0 : 1;
    const bCat = !bDue ? 2 : bDue < todayLocal ? 0 : 1;
    if (aCat !== bCat) return aCat - bCat;

    if (aDue && bDue && aDue !== bDue) {
      return aDue < bDue ? -1 : 1;
    }

    if (a.priority !== b.priority) {
      return a.priority === "high" ? -1 : 1;
    }
    return a.title.localeCompare(b.title);
  });
}

function truncateButtonLabel(title: string, maxLen = MAX_BUTTON_TITLE_LEN): string {
  const clean = title.trim().replace(/\s+/g, " ");
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

function formatTodoLine(item: TodoWithLinks, todayLocal: string): string {
  const priorityBadge = item.priority === "high" ? "! " : "";
  const metaParts: string[] = [];

  if (item.due_date) {
    if (item.due_date < todayLocal) {
      const daysOverdue = Math.max(1, daysBetweenYmd(item.due_date, todayLocal));
      metaParts.push(`due ${item.due_date} (${daysOverdue}d overdue)`);
    } else if (item.due_date === todayLocal) {
      metaParts.push("due today");
    } else {
      metaParts.push(`due ${item.due_date}`);
    }
  }

  if (item.rrule) {
    metaParts.push(`🔁 ${describeRecurrence(item.rrule)}`);
  }

  const suffix = metaParts.length > 0 ? ` — ${metaParts.join(" · ")}` : "";
  return `• ${priorityBadge}${item.title}${suffix}`;
}

export interface TodoListSectionInput {
  title: string;
  items: TodoWithLinks[];
}

export function formatTodoListMessage(input: {
  viewCode?: TodoListViewCode;
  heading: string;
  todayLocal: string;
  sections: TodoListSectionInput[];
  emptyText?: string;
}): { body: string; buttons: InteractiveButton[] } {
  const lines: string[] = [`📋 **${input.heading}**`];
  const orderedForButtons: TodoWithLinks[] = [];
  let totalItems = 0;

  for (const section of input.sections) {
    if (section.items.length === 0) continue;
    const sorted = sortTodosForDisplay(section.items, input.todayLocal);
    totalItems += sorted.length;
    lines.push("");
    lines.push(`**${section.title}** (${sorted.length})`);
    for (const item of sorted) {
      lines.push(formatTodoLine(item, input.todayLocal));
      orderedForButtons.push(item);
    }
  }

  if (totalItems === 0) {
    lines.push("");
    lines.push(input.emptyText ?? "No open TODOs.");
  }

  const buttons: InteractiveButton[] = input.viewCode
    ? orderedForButtons.slice(0, MAX_LIST_BUTTONS).map((item) => ({
        id: `${TODO_LIST_PREFIX}${input.viewCode}:${item.id}`,
        title: `✓ ${truncateButtonLabel(item.title)}`,
      }))
    : [];

  return {
    body: lines.join("\n"),
    buttons,
  };
}

export function formatTodoDoneMessage(
  completions: Array<
    TodoCompletion & { todo_title: string; assignee_label?: string | null }
  >,
  _nowIso: string
): string {
  const lines: string[] = ["✅ **Completed TODOs (last 14 days)**"];
  if (completions.length === 0) {
    lines.push("");
    lines.push("No completed TODOs in the last 14 days.");
    return lines.join("\n");
  }

  lines.push("");
  for (const c of completions) {
    const doneDate = c.completed_at.slice(0, 10);
    const meta: string[] = [doneDate];
    if (c.completed_by) meta.push(`by ${c.completed_by}`);
    else if (c.assignee_label) meta.push(c.assignee_label);
    lines.push(`• ${c.todo_title} (${meta.join(", ")})`);
  }
  return lines.join("\n");
}

export function formatTodoHeadsUpMessage(event: TodoHeadsUpEvent): {
  body: string;
  buttons: InteractiveButton[];
} {
  const verb =
    event.action === "reassigned"
      ? `${event.actorName} assigned to your TODO:`
      : `${event.actorName} added to your TODO:`;

  const metaParts: string[] = [];
  if (event.dueDate) metaParts.push(`due ${event.dueDate}`);
  if (event.rrule) metaParts.push(`🔁 ${describeRecurrence(event.rrule)}`);
  const metaSuffix = metaParts.length > 0 ? ` (${metaParts.join(" · ")})` : "";

  const lines: string[] = [`📋 **${verb}**`, `• ${event.title}${metaSuffix}`];
  if (event.notes?.trim()) {
    lines.push(`  *${event.notes.trim()}*`);
  }

  return {
    body: lines.join("\n"),
    buttons: [
      { id: `${TODO_DONE_PREFIX}${event.todoId}`, title: "✓ Done" },
      { id: `${TODO_DEL_PREFIX}${event.todoId}`, title: "✕ Remove" },
    ],
  };
}
