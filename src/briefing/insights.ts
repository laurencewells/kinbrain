/**
 * Deterministic "joined-up" checks for the daily briefing: things a person
 * would want pointed out rather than just listed. Dates stay ISO here; the
 * outbound humaniser makes them readable.
 */

import { looksLikeSameAppointment } from "../calendar/sameAppointment";

export interface BriefingOccurrence {
  event_id: string;
  instanceDate: string;
  title: string;
  start_at: string;
  end_at: string | null;
  all_day: boolean;
  location: string | null;
  links?: Array<{ node_id: string; relation: string; node_label?: string | null }>;
}

export type BriefingFlagKind =
  | "clash"
  | "duplicate"
  | "overdue_still_open"
  | "project_pressure"
  | "missing_driver"
  | "renewal_without_todo"
  /** The same appointment under different people/days: who or when is wrong somewhere. */
  | "possible_mixup";

export interface BriefingFlag {
  kind: BriefingFlagKind;
  text: string;
}

export interface ProjectInsightInput {
  id: string;
  label: string;
  targetDate: string | null;
  nextStep: string | null;
  timeLoad: "low" | "medium" | "high" | null;
}

const DEFAULT_DURATION_MS = 60 * 60 * 1000;

function span(o: BriefingOccurrence): [number, number] | null {
  const start = Date.parse(o.start_at);
  if (!Number.isFinite(start)) return null;
  const end = o.end_at ? Date.parse(o.end_at) : NaN;
  return [start, Number.isFinite(end) && end > start ? end : start + DEFAULT_DURATION_MS];
}

/** "Bristol Office (Canal Street)" -> "bristol office". */
export function coreTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function sameThing(a: string, b: string): boolean {
  const x = coreTitle(a);
  const y = coreTitle(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.length >= 5 && (long.startsWith(`${short} `) || long.endsWith(` ${short}`));
}

function localDay(o: BriefingOccurrence): string {
  return o.instanceDate || o.start_at.slice(0, 10);
}

/** Timed entries that overlap, among the given (usually the recipient's own) occurrences. */
export function findClashes(occurrences: BriefingOccurrence[]): BriefingFlag[] {
  const timed = occurrences
    .filter((o) => !o.all_day)
    .map((o) => ({ o, s: span(o) }))
    .filter((x): x is { o: BriefingOccurrence; s: [number, number] } => x.s !== null)
    .sort((a, b) => a.s[0] - b.s[0]);
  const flags: BriefingFlag[] = [];
  for (let i = 0; i < timed.length; i++) {
    for (let j = i + 1; j < timed.length; j++) {
      const a = timed[i]!;
      const b = timed[j]!;
      if (b.s[0] >= a.s[1]) break;
      if (a.o.event_id === b.o.event_id) continue;
      if (sameThing(a.o.title, b.o.title)) continue; // reported as a duplicate instead
      flags.push({
        kind: "clash",
        text: `Clash: "${a.o.title}" and "${b.o.title}" overlap at ${b.o.start_at}.`,
      });
    }
  }
  return flags;
}

/** The same thing entered twice on one day ("Bristol Office" + "Bristol Office (Canal Street)"). */
export function findDuplicates(occurrences: BriefingOccurrence[]): BriefingFlag[] {
  const flags: BriefingFlag[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < occurrences.length; i++) {
    for (let j = i + 1; j < occurrences.length; j++) {
      const a = occurrences[i]!;
      const b = occurrences[j]!;
      if (a.event_id === b.event_id || localDay(a) !== localDay(b)) continue;
      if (!sameThing(a.title, b.title)) continue;
      const key = `${localDay(a)}|${coreTitle(a.title)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      flags.push({
        kind: "duplicate",
        text: `Listed twice on ${localDay(a)}: "${a.title}" and "${b.title}" look like the same thing.`,
      });
    }
  }
  return flags;
}

/** First names of the people an entry is for (ATTENDS / ASSIGNED_TO / ABOUT), lower-case. */
function peopleOf(o: BriefingOccurrence): string[] {
  return [
    ...new Set(
      (o.links ?? [])
        .filter((l) => ["ATTENDS", "ASSIGNED_TO", "ABOUT"].includes(l.relation) && l.node_id.startsWith("person:"))
        .map((l) => (l.node_label ?? l.node_id.slice(7)).trim().split(/\s+/)[0]!.toLowerCase())
        .filter(Boolean)
    ),
  ];
}

/**
 * The same appointment saved twice on different days, usually under
 * different people (Tessa's hearing test on Thursday and "Ella's" on Monday,
 * same audiologist). A wrong who/when is the worst thing Kinbrain can say, so
 * this asks which is right rather than letting either stand unquestioned.
 */
export function findCrossDayDuplicates(
  occurrences: BriefingOccurrence[],
  withinDays = 7
): BriefingFlag[] {
  const flags: BriefingFlag[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < occurrences.length; i++) {
    for (let j = i + 1; j < occurrences.length; j++) {
      const [a, b] = [occurrences[i]!, occurrences[j]!].sort((x, y) => localDay(x).localeCompare(localDay(y)));
      if (a!.event_id === b!.event_id || a!.all_day || b!.all_day) continue;
      const gap = daysBetweenIsoDates(localDay(a!), localDay(b!));
      if (gap === null || gap === 0 || gap > withinDays) continue;
      const pa = peopleOf(a!);
      const pb = peopleOf(b!);
      // Same people on both: a real repeat (two physio sessions), not a mix-up.
      if (pa.length > 0 && pa.length === pb.length && pa.every((p) => pb.includes(p))) continue;
      // Needs a place on both: without one, a title match alone is too weak to raise.
      if (!a!.location || !b!.location) continue;
      if (
        !looksLikeSameAppointment(
          { title: a!.title, start_at: localDay(a!), location: a!.location, people: pa },
          { title: b!.title, start_at: localDay(b!), location: b!.location, people: pb },
          withinDays
        )
      )
        continue;
      const key = [a!.event_id, b!.event_id].sort().join("|");
      if (seen.has(key)) continue;
      seen.add(key);
      const who = (o: BriefingOccurrence) => {
        const w = whose((o.links ?? []).filter((l) => ["ATTENDS", "ASSIGNED_TO", "ABOUT"].includes(l.relation) && l.node_id.startsWith("person:")));
        return w ? ` for ${w.slice(0, -3)}` : "";
      };
      flags.push({
        kind: "possible_mixup",
        text: `Possibly saved twice: "${a!.title}" on ${localDay(a!)}${who(a!)} and "${b!.title}" on ${localDay(b!)}${who(b!)}, both at ${a!.location}. Two bookings, or is one wrong?`,
      });
    }
  }
  return flags;
}

const STOP_WORDS = new Set([
  "the", "and", "for", "bill", "due", "date", "pay", "renewal", "renew", "your", "with",
  "energy", "account", "payment", "book", "booking",
]);

function keywords(text: string): Set<string> {
  return new Set(
    coreTitle(text)
      .split(" ")
      .filter((w) => w.length >= 3 && !STOP_WORDS.has(w) && !/^\d+$/.test(w))
  );
}

/** An overdue deadline whose matching to-do is still open ("Brightwatt bill overdue; 'Pay Brightwatt bill' still open"). */
export function findOverdueStillOpen(
  overdue: Array<{ label: string; date: string }>,
  openTitles: string[]
): BriefingFlag[] {
  const flags: BriefingFlag[] = [];
  for (const item of overdue) {
    const words = keywords(item.label);
    if (words.size === 0) continue;
    const match = openTitles.find((t) => [...keywords(t)].some((w) => words.has(w)));
    if (match) {
      flags.push({
        kind: "overdue_still_open",
        text: `"${item.label}" was due ${item.date} and "${match}" is still open. If it's done, tick it off.`,
      });
    }
  }
  return flags;
}

function daysBetweenIsoDates(fromYmd: string, toYmd: string): number | null {
  const a = Date.parse(`${fromYmd.slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${toYmd.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((b - a) / (24 * 60 * 60 * 1000));
}

/**
 * Connects active projects (already member-scoped) with upcoming calendar load
 * so you spot tight weeks before they ambush you.
 */
export function findProjectSchedulePressure(
  projects: readonly ProjectInsightInput[],
  personalOccurrences: readonly BriefingOccurrence[],
  todayYmd: string
): BriefingFlag[] {
  const flags: BriefingFlag[] = [];
  for (const project of projects) {
    if (!project.targetDate) continue;
    const daysUntil = daysBetweenIsoDates(todayYmd, project.targetDate);
    if (daysUntil === null || daysUntil < 0 || daysUntil > 7) continue;

    const commitmentsBefore = personalOccurrences.filter((o) => {
      const day = localDay(o);
      return day >= todayYmd && day <= project.targetDate!;
    }).length;

    const highLoadBusy = project.timeLoad === "high" && commitmentsBefore >= 2;
    const imminentWithNext = daysUntil <= 3 && Boolean(project.nextStep);
    if (!highLoadBusy && !imminentWithNext) continue;

    const loadPart =
      commitmentsBefore >= 2
        ? ` and you already have ${commitmentsBefore} scheduled commitments before then`
        : "";
    const nextPart = project.nextStep ? ` — next: ${project.nextStep}` : "";
    flags.push({
      kind: "project_pressure",
      text: `"${project.label}" targets ${project.targetDate}${loadPart}${nextPart}.`,
    });
  }
  return flags;
}

/**
 * Spots an upcoming off-site commitment within 48h involving another household
 * member (e.g. a child's club) that has no DRIVES_TO link assigned yet.
 */
/** "Tessa's " / "Leo and Ella's " from labelled links; "" when none is labelled. */
function whose(links: ReadonlyArray<{ node_label?: string | null }>): string {
  const names = [
    ...new Set(
      links
        .map((l) => l.node_label?.trim().split(/\s+/)[0])
        .filter((n): n is string => !!n)
    ),
  ];
  if (names.length === 0) return "";
  const joined =
    names.length === 1 ? names[0]! : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `${joined}'s `;
}

/** True when the title already says whose it is ("Ella's Swimming"). */
function titleNames(title: string, links: ReadonlyArray<{ node_label?: string | null }>): boolean {
  const t = title.toLowerCase();
  return links.some((l) => {
    const first = l.node_label?.trim().split(/\s+/)[0]?.toLowerCase();
    return !!first && new RegExp(`\\b${first.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(t);
  });
}

export function findUnassignedLogistics(
  occurrences: readonly BriefingOccurrence[],
  todayYmd: string,
  readerPersonId: string | null,
  /** The household's children: adults get themselves there. Empty = unknown, any other attendee counts. */
  childIds: ReadonlySet<string> = new Set(),
  /** Known grown-ups (adult members, partners, parents): never need a lift, even with children unknown. */
  adultIds: ReadonlySet<string> = new Set()
): BriefingFlag[] {
  const flags: BriefingFlag[] = [];
  const seen = new Set<string>();
  for (const occ of occurrences) {
    if (occ.all_day || !occ.location || !occ.links || occ.links.length === 0) continue;
    const day = localDay(occ);
    const daysUntil = daysBetweenIsoDates(todayYmd, day);
    if (daysUntil === null || daysUntil < 0 || daysUntil > 2) continue;

    const hasDriver = occ.links.some((l) => l.relation === "DRIVES_TO");
    if (hasDriver) continue;

    const riders = occ.links.filter(
      (l) =>
        l.relation === "ATTENDS" &&
        (!readerPersonId || l.node_id !== readerPersonId) &&
        !adultIds.has(l.node_id) &&
        (childIds.size === 0 || childIds.has(l.node_id))
    );
    if (riders.length === 0) continue;

    const key = `${occ.event_id}|${day}`;
    if (seen.has(key)) continue;
    seen.add(key);
    flags.push({
      kind: "missing_driver",
      // Name whose event it is, so the model can't pin it on someone else.
      text: `${titleNames(occ.title, riders) ? "" : whose(riders)}"${occ.title}" on ${day} (${occ.location}) has no driver assigned yet.`,
    });
  }
  return flags;
}

/**
 * Connects an upcoming renewal/warranty (0..14 days) with open to-dos, flagging
 * it if nobody has a matching to-do open yet.
 */
export function findRenewalWithoutTodo(
  upcomingRenewals: ReadonlyArray<{ label: string; date: string; daysUntil: number }>,
  openTitles: readonly string[]
): BriefingFlag[] {
  const flags: BriefingFlag[] = [];
  for (const item of upcomingRenewals) {
    if (item.daysUntil < 0 || item.daysUntil > 14) continue;
    const words = keywords(item.label);
    if (words.size === 0) continue;
    const hasTodo = openTitles.some((t) => [...keywords(t)].some((w) => words.has(w)));
    if (!hasTodo) {
      flags.push({
        kind: "renewal_without_todo",
        text: `"${item.label}" is due ${item.date} and there's no to-do for it yet.`,
      });
    }
  }
  return flags;
}

const FLAG_PRIORITY: Record<BriefingFlagKind, number> = {
  clash: 1,
  possible_mixup: 1,
  overdue_still_open: 2,
  missing_driver: 3,
  project_pressure: 4,
  renewal_without_todo: 5,
  duplicate: 6,
};

/** Keeps the Heads-up calm (Principle P1): ranked by urgency, capped at `max`. */
export function rankAndCapFlags(flags: readonly BriefingFlag[], max = 3): BriefingFlag[] {
  return [...flags]
    .sort((a, b) => FLAG_PRIORITY[a.kind] - FLAG_PRIORITY[b.kind])
    .slice(0, max);
}
