import type { CalendarOccurrence } from "../../src/calendar/types";

const LABELS: Record<string, string> = {
  "person:rebecca": "Rebecca Kendall",
  "person:tilly": "Tilly Kendall",
  "person:matthew": "Matthew Kendall",
  "person:alfie": "Alfie Kendall",
  "person:nadia": "Nadia Rowan",
};

/** A calendar occurrence for briefing tests; people as [personId, relation]. */
export const occ = (
  o: Partial<CalendarOccurrence> & { title: string; start_at: string; people?: Array<[string, string]> }
): CalendarOccurrence => ({
  event_id: `cal:${o.title.toLowerCase().replace(/\W+/g, "-")}`,
  uid: o.title,
  kind: "event",
  end_at: null,
  all_day: !o.start_at.includes("T"),
  timezone: "Europe/London",
  status: "confirmed" as CalendarOccurrence["status"],
  location: null,
  notes: null,
  rrule: null,
  isRecurringInstance: false,
  instanceDate: o.start_at.slice(0, 10),
  recurrence_parent_id: null,
  links: (o.people ?? []).map(([id, relation]) => ({
    node_id: id,
    relation: relation as "ATTENDS",
    props: {},
    node_type: "Person" as const,
    node_label: LABELS[id] ?? id,
  })),
  ...o,
});
