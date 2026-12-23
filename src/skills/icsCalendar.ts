import {
  convertIcsCalendar,
  generateIcsRecurrenceRule,
  type IcsDateObject,
} from "ts-ics";
import {
  baseDocumentProps,
  buildDocumentLabel,
  buildDocumentNodeId,
  fileExtension,
  normalizeMimeType,
  type FileParserSkill,
  type FileSkillInput,
  type ParsedFileResult,
} from "./types";

export interface ParsedIcsEvent {
  uid?: string;
  summary?: string;
  dtStart?: string;
  dtEnd?: string;
  timezone?: string;
  location?: string;
  description?: string;
  organizer?: string;
  rrule?: string;
  exdates?: string[];
}

function normalizeMinimalIcs(raw: string): string {
  let text = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!/^VERSION:/im.test(text)) {
    text = text.replace(/BEGIN:VCALENDAR\n/i, "BEGIN:VCALENDAR\nVERSION:2.0\n");
  }
  if (!/^PRODID:/im.test(text)) {
    text = text.replace(
      /BEGIN:VCALENDAR\n/i,
      "BEGIN:VCALENDAR\nPRODID:-//Kinbrain//ICS Parser//EN\n"
    );
  }
  let idx = 0;
  text = text.replace(/BEGIN:VEVENT\n([\s\S]*?)END:VEVENT/gi, (_m, body: string) => {
    idx++;
    let nextBody = body;
    if (!/^UID:/im.test(nextBody)) {
      nextBody = `UID:kinbrain-parsed-${idx}\n${nextBody}`;
    }
    if (!/^DTSTAMP:/im.test(nextBody)) {
      nextBody = `DTSTAMP:20260101T000000Z\n${nextBody}`;
    }
    return `BEGIN:VEVENT\n${nextBody}END:VEVENT`;
  });
  return text.replace(/\n/g, "\r\n");
}

function formatIcsDateObj(obj?: IcsDateObject): string | undefined {
  if (!obj) return undefined;
  if (obj.type === "DATE") {
    const iso = obj.date.toISOString().slice(0, 10);
    return `${iso} (all-day)`;
  }
  if (obj.local?.timezone && obj.local.date) {
    const localIso = obj.local.date.toISOString().replace(/\.\d{3}Z$/, "");
    return `${localIso} (${obj.local.timezone})`;
  }
  return obj.date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/**
 * RFC 5545 VEVENT parser backed by `ts-ics` (MIT), preserving `VEVENT`,
 * `TZID`, `RRULE`, and `EXDATE`.
 */
export function parseIcsEvents(icsText: string): ParsedIcsEvent[] {
  try {
    const calendar = convertIcsCalendar(undefined, normalizeMinimalIcs(icsText));
    const events = calendar.events ?? [];
    return events.map((ev) => {
      const rruleRaw = ev.recurrenceRule
        ? generateIcsRecurrenceRule(ev.recurrenceRule)
            .replace(/^RRULE:/i, "")
            .trim()
        : undefined;
      const exdates = (ev.exceptionDates ?? [])
        .map((ex) => formatIcsDateObj(ex))
        .filter((v): v is string => Boolean(v));

      return {
        ...(ev.uid ? { uid: ev.uid } : {}),
        ...(ev.summary ? { summary: ev.summary } : {}),
        ...(ev.start ? { dtStart: formatIcsDateObj(ev.start) } : {}),
        ...(ev.end ? { dtEnd: formatIcsDateObj(ev.end) } : {}),
        ...(ev.start?.local?.timezone
          ? { timezone: ev.start.local.timezone }
          : {}),
        ...(ev.location ? { location: ev.location } : {}),
        ...(ev.description ? { description: ev.description.slice(0, 600) } : {}),
        ...(ev.organizer?.email
          ? {
              organizer: ev.organizer.name
                ? `${ev.organizer.name} <${ev.organizer.email}>`
                : ev.organizer.email,
            }
          : {}),
        ...(rruleRaw ? { rrule: rruleRaw } : {}),
        ...(exdates.length > 0 ? { exdates } : {}),
      };
    });
  } catch {
    return [];
  }
}

export class IcsCalendarSkill implements FileParserSkill {
  readonly name = "ics-calendar";
  readonly description = "Parses iCalendar (.ics) invites into structured events";

  canHandle(input: FileSkillInput): boolean {
    const mime = normalizeMimeType(input.mimeType);
    const ext = fileExtension(input.filename);
    return mime === "text/calendar" || ext === "ics" || ext === "ical";
  }

  async parse(input: FileSkillInput): Promise<ParsedFileResult> {
    const rawText = new TextDecoder("utf-8").decode(input.data);
    const events = parseIcsEvents(rawText);

    const formatted =
      events.length > 0
        ? events
            .slice(0, 25)
            .map((ev, idx) => {
              const parts = [`Event ${idx + 1}: ${ev.summary ?? "(untitled)"}`];
              if (ev.dtStart) parts.push(`  Start: ${ev.dtStart}`);
              if (ev.dtEnd) parts.push(`  End: ${ev.dtEnd}`);
              if (ev.location) parts.push(`  Location: ${ev.location}`);
              if (ev.organizer) parts.push(`  Organizer: ${ev.organizer}`);
              if (ev.rrule) parts.push(`  Recurrence: ${ev.rrule}`);
              if (ev.exdates && ev.exdates.length > 0) {
                parts.push(`  Exceptions: ${ev.exdates.join(", ")}`);
              }
              if (ev.description) parts.push(`  Notes: ${ev.description}`);
              return parts.join("\n");
            })
            .join("\n\n")
        : rawText.slice(0, 8000);

    const truncated = events.length > 25 || rawText.length > 24_000;

    return {
      skillName: this.name,
      documentNodeId: buildDocumentNodeId(input.filename, input.messageId),
      documentLabel: buildDocumentLabel(input),
      documentProps: baseDocumentProps(input, this.name, {
        parse_status: "parsed",
        event_count: String(events.length),
      }),
      extractedText: formatted,
      extractionHints:
        "This file is a calendar invite (.ics). Use propose_calendar_change to stage each entry (kind='routine' if recurring with rrule, otherwise 'event'), attach ATTENDS links if attendees are known, and attach a PROVES link from the archived Document node.",
      truncated,
    };
  }
}

export const icsCalendarSkill = new IcsCalendarSkill();
