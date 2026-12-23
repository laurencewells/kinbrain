import type { FixtureFile } from "../lib/types";

export type IcsEvent = {
  uid: string;
  summary: string;
  /** ISO instant (UTC) for timed events, YYYY-MM-DD for all-day. */
  start: string;
  end?: string;
  allDay?: boolean;
  location?: string;
};

const compact = (iso: string) => iso.replace(/[-:]/g, "").replace(/\.\d+/, "");
const dateOnly = (s: string) => s.slice(0, 10).replace(/-/g, "");
const escText = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\n/g, "\\n");

export function makeIcs(filename: string, events: IcsEvent[]): FixtureFile {
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Kinbrain Evals//EN", "CALSCALE:GREGORIAN"];
  for (const e of events) {
    lines.push("BEGIN:VEVENT", `UID:${e.uid}`, "DTSTAMP:20370101T000000Z");
    if (e.allDay) {
      lines.push(`DTSTART;VALUE=DATE:${dateOnly(e.start)}`);
      if (e.end) lines.push(`DTEND;VALUE=DATE:${dateOnly(e.end)}`);
    } else {
      lines.push(`DTSTART:${compact(e.start)}`);
      if (e.end) lines.push(`DTEND:${compact(e.end)}`);
    }
    lines.push(`SUMMARY:${escText(e.summary)}`);
    if (e.location) lines.push(`LOCATION:${escText(e.location)}`);
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return { filename, mimeType: "text/calendar", bytes: new TextEncoder().encode(lines.join("\r\n") + "\r\n") };
}
