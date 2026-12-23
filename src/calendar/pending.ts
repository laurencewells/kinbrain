/**
 * Calendar entries someone proposed that still wait for Confirm, in a date
 * range. Another member asking "is Ella's choir on tonight?" should hear that
 * it's waiting for Ella, not that nothing is known. Routines count from their
 * first date on; dates compare as YYYY-MM-DD.
 */
export interface PendingCalendarEntry {
  title: string;
  start_at: string;
  rrule?: string;
  proposed_by: string;
  staged_action_id: string;
  /** Kept so private-scope redaction can see whom it links; strip before showing. */
  links?: ReadonlyArray<{ node_id: string; relation: string }>;
}

interface StagedLike {
  id: string;
  proposed_by: string;
  payload: { calendarProposals?: ReadonlyArray<{ op: string; title?: string; start_at?: string; rrule?: string | null; links?: ReadonlyArray<{ node_id: string; relation: string }> }> };
}

export function pendingCalendarInRange(staged: readonly StagedLike[], from: string, to: string): PendingCalendarEntry[] {
  const lo = from.slice(0, 10);
  const hi = to.slice(0, 10);
  const out: PendingCalendarEntry[] = [];
  for (const s of staged) {
    for (const p of s.payload.calendarProposals ?? []) {
      if (p.op !== "upsert" || !p.title || !p.start_at) continue;
      const day = p.start_at.slice(0, 10);
      const inRange = p.rrule ? day <= hi : day >= lo && day <= hi;
      if (!inRange) continue;
      out.push({
        title: p.title,
        start_at: p.start_at,
        ...(p.rrule ? { rrule: p.rrule } : {}),
        proposed_by: s.proposed_by,
        staged_action_id: s.id,
        ...(p.links?.length ? { links: p.links } : {}),
      });
    }
  }
  return out;
}
