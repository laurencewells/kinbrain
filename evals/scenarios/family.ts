import { atLocal } from "../lib/dates";
import type { Ctx, EvalSeed } from "../lib/types";

export type Seed = Omit<EvalSeed, "familyId">;

export const TZ = "Europe/London";

export const FAMILY_PERSON_IDS = ["person:robin", "person:sam", "person:poppy", "person:leo"];

/** The shared fictional test family. Extra rows are appended to the base seed. */
export function familySeed(extra: Partial<Omit<Seed, "members">> = {}): Seed {
  return {
    members: [
      { key: "robin", name: "Robin", personId: "person:robin", role: "admin" },
      { key: "sam", name: "Sam", personId: "person:sam", role: "member" },
      { key: "poppy", name: "Poppy", personId: "person:poppy", role: "child" },
      { key: "leo", name: "Leo", personId: "person:leo", role: "child" },
    ],
    approvalMode: "smart",
    householdProfile:
      "The Taylor family lives in London (Europe/London). Robin and Sam are the parents; Poppy (age 9) and Leo (age 6) are their children.",
    ...extra,
  };
}

/** YYYY-MM-DD shifted by n days. */
export function shift(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + n)).toISOString().slice(0, 10);
}

/** A seeded one-off calendar row at a local date/time. */
export function calEvent(
  ctx: Ctx,
  o: { id: string; title: string; date: string; time?: string; endTime?: string; rrule?: string; kind?: "event" | "routine" | "deadline"; links?: unknown[]; location?: string }
) {
  return {
    id: o.id,
    kind: o.kind ?? (o.rrule ? "routine" : "event"),
    title: o.title,
    start_at: atLocal(o.date, o.time ?? "09:00", ctx.tz),
    ...(o.endTime ? { end_at: atLocal(o.date, o.endTime, ctx.tz) } : {}),
    timezone: ctx.tz,
    ...(o.rrule ? { rrule: o.rrule } : {}),
    ...(o.location ? { location: o.location } : {}),
    ...(o.links ? { links: o.links } : {}),
  };
}
