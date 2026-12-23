import { MISTAKE_SNAPSHOT_MAX_BYTES, type MistakeSnapshot } from "./types";

interface Dated {
  id: string;
  title: string;
  start_at: string;
}

const STOP = new Set(["the", "a", "an", "for", "and", "of", "to", "at", "with", "on", "in"]);

function tokens(title: string): Set<string> {
  return new Set(
    title
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, " ")
      .split(/\s+/)
      .filter((t) => t && !STOP.has(t))
  );
}

function similar(a: string, b: string): boolean {
  const na = a.trim().toLowerCase();
  const nb = b.trim().toLowerCase();
  if (!na || !nb) return false;
  if (na.includes(nb) || nb.includes(na)) return true;
  const ta = tokens(a);
  const tb = tokens(b);
  if (ta.size === 0 || tb.size === 0) return false;
  let shared = 0;
  for (const t of ta) if (tb.has(t)) shared++;
  return shared / (ta.size + tb.size - shared) >= 0.5;
}

function dayMs(iso: string): number {
  return Date.parse(`${iso.slice(0, 10)}T00:00:00Z`);
}

/**
 * Ids of `candidates` (not themselves in `base`) that look like the same
 * thing as some base entry: a similar title within ±`windowDays` days.
 */
export function findNearDuplicates(base: Dated[], candidates: Dated[], windowDays = 3): string[] {
  const baseIds = new Set(base.map((b) => b.id));
  const windowMs = windowDays * 86_400_000;
  const out: string[] = [];
  for (const c of candidates) {
    if (baseIds.has(c.id) || out.includes(c.id)) continue;
    const cDay = dayMs(c.start_at);
    if (!Number.isFinite(cDay)) continue;
    const hit = base.some((b) => {
      const bDay = dayMs(b.start_at);
      return Number.isFinite(bDay) && Math.abs(bDay - cDay) <= windowMs && similar(b.title, c.title);
    });
    if (hit) out.push(c.id);
  }
  return out;
}

function size(s: MistakeSnapshot): number {
  return new TextEncoder().encode(JSON.stringify(s)).length;
}

/** Keeps the snapshot under `maxBytes`: drops oldest messages, then trims the rest. */
export function capSnapshot(s: MistakeSnapshot, maxBytes = MISTAKE_SNAPSHOT_MAX_BYTES): MistakeSnapshot {
  let out: MistakeSnapshot = { ...s, messages: [...s.messages] };
  while (out.messages.length > 1 && size(out) > maxBytes) out.messages.shift();
  if (size(out) > maxBytes && out.briefing) {
    out = { ...out, briefing: { ...out.briefing, text: out.briefing.text.slice(0, 8000) } };
  }
  if (size(out) > maxBytes) out = { ...out, events: out.events.slice(0, 40), todos: out.todos.slice(0, 20) };
  if (size(out) > maxBytes) out = { ...out, messages: out.messages.map((m) => ({ ...m, text: m.text.slice(0, 1000) })) };
  return out;
}
