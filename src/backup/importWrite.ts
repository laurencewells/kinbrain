// The import job's write half. Once the verify half has read back and checked the whole bundle, these
// phases write it into the (empty) household, in order (the cursor's `phase`):
//   prepare:   re-check the household is empty, snapshot it (what rollback restores), delete its rows.
//   rows:      stream each included table's JSONL (`entry` into the ordered table entries, `offset`
//              into its data; whole lines only) and insert one step's rows in one DO transaction.
//   documents: walk documents/index.jsonl (`offset`), re-encrypt each `ok` document under this
//              household's key at a deterministic key, and point its node at it; mark each
//              `shredded` one's node shredded.
//   settings:  write the allow-listed settings (the AI config only when the household has none), with
//              notification recipients cut down to app chats of people who sign in to this household.
//   members:   relink, create or skip each source member's sign-in, then unlink any sign-in here
//              whose Person the restore replaced.
//   finish:    recompute timers; the cursor becomes `done` and the runner marks the job ready.
//
// Every write is safe to redo: a step's rows carry a receipt, document keys are derived from the
// bundle, and every R2 object and sign-in change is recorded in backup_job_objects before it is
// made, which is also what the rollback reads.

import { normalizeCanonicalNodeId } from "../graph/types";
import {
  assertFamilyR2Key,
  deletePortalUser,
  getPortalUser,
  listPortalUsers,
  normalizePortalEmail,
  putPortalUser,
} from "../security/routing";
import { putEncryptedHouseholdObject } from "../security/r2Vault";
import { PermanentJobError } from "./errors";
import { INCLUDED_TABLES, isAllowedSetting, type JsonCell } from "./format";
import { oldPersonId, type BackupJob, type InsertRowsOutcome, type RowBatch, type ZipEntryRow } from "./jobStore";
import { damaged, LINE_MAX, streamStretch, type KbkReader, type StepRun } from "./kbkReader";
import type { StepContext, StepResult } from "./runner";
import { zipDataOffset } from "./zip";

export type WritePhase = "prepare" | "rows" | "documents" | "settings" | "members" | "finish";

/** What the household has to set up again after a restore: none of it is in a backup. */
export const NEXT_STEPS =
  "Re-enter the AI key; turn on notifications again on each device; make new calendar feed links and MCP tokens; pair Telegram again; check email forwarding.";

export interface WriteDeps {
  /** Stores a document encrypted under the household's key (tests swap it to inject failures). */
  putDocument: typeof putEncryptedHouseholdObject;
  /** Writes a sign-in record (tests swap it to fail the job between the record and the write). */
  putPortalUser: typeof putPortalUser;
}

export const DEFAULT_WRITE_DEPS: WriteDeps = { putDocument: putEncryptedHouseholdObject, putPortalUser };

export interface WriteCursor {
  phase: WritePhase;
  entry?: number;
  offset?: number;
}

const INDEX = "documents/index.jsonl";
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const tableOf = (name: string) => name.slice("tables/".length, -".jsonl".length);

/** A write the DO refused because the job has moved on: the step's result is then never saved. */
function unchanged(ctx: StepContext): StepResult {
  const { job } = ctx;
  return { cursor: job.cursor, writerState: job.writerState, counts: job.counts, done: false };
}

function parse(bytes: Uint8Array, name: string): unknown {
  try {
    return JSON.parse(utf8.decode(bytes));
  } catch {
    throw damaged(name);
  }
}

/** A whole JSON entry (settings, members); the verify half has already checked its size and header. */
async function readWhole(run: StepRun, e: ZipEntryRow): Promise<unknown> {
  const start = zipDataOffset(e);
  return parse(await run.reader.read(start, start + e.size, () => damaged(e.name)), e.name);
}

// ---- prepare ----

async function preparePhase(ctx: StepContext): Promise<StepResult> {
  const { job, stub } = ctx;
  const out = await stub.backupPrepareImport(job.id, job.step);
  if ("stale" in out) return unchanged(ctx);
  if (!out.ok) throw new PermanentJobError(out.reason);
  const tables = Object.keys((job.writerState.verify?.tables ?? {}) as Record<string, unknown>);
  const counts: Record<string, any> = {
    ...job.counts,
    // Tables this version doesn't know are left out, and named in the report.
    skipped_tables: tables.filter((t) => !INCLUDED_TABLES.includes(t)).sort(),
    documents_restored: 0,
  };
  return { cursor: { phase: "rows", entry: 0, offset: 0 }, writerState: job.writerState, counts, done: false };
}

// ---- rows ----

/** The bundle's included tables in INCLUDED_TABLES order, so parents go in before the rows that refer to them. */
function tableEntries(entries: ZipEntryRow[]): ZipEntryRow[] {
  return entries
    .filter((e) => e.name.startsWith("tables/") && INCLUDED_TABLES.includes(tableOf(e.name)))
    .sort((a, b) => INCLUDED_TABLES.indexOf(tableOf(a.name)) - INCLUDED_TABLES.indexOf(tableOf(b.name)));
}

async function rowsPhase(ctx: StepContext, run: StepRun, cursor: WriteCursor): Promise<StepResult> {
  const { job, stub } = ctx;
  const entries = tableEntries((await stub.backupListEntries(job.id)) as ZipEntryRow[]);
  const batches: RowBatch[] = [];
  const addLine = (table: string, name: string, line: Uint8Array) => {
    const row = parse(line, name);
    if (!isObject(row)) throw damaged(name);
    const columns = Object.keys(row);
    const values = columns.map((c) => row[c] as JsonCell);
    const last = batches[batches.length - 1];
    if (last && last.table === table && last.columns.length === columns.length && last.columns.every((c, i) => c === columns[i])) {
      last.rows.push(values);
    } else {
      batches.push({ table, columns, rows: [values] });
    }
  };

  let index = cursor.entry ?? 0;
  let offset = cursor.offset ?? 0;
  while (index < entries.length) {
    const e = entries[index]!;
    const table = tableOf(e.name);
    let paused = false;
    while (offset < e.size) {
      const next = await streamStretch(run, e.name, zipDataOffset(e), e.size, offset, () => {}, (line) => addLine(table, e.name, line));
      if (next === null) {
        paused = true;
        break;
      }
      offset = next;
    }
    if (paused) break;
    index += 1;
    offset = 0;
  }
  const next: WriteCursor = index >= entries.length ? { phase: "documents", offset: 0 } : { phase: "rows", entry: index, offset };

  // Typed by hand: the RPC's inferred type for a cursor of `any` is too deep for the checker.
  const out = (await stub.backupInsertRows(job.id, job.step, batches, next as unknown as Record<string, any>)) as unknown as InsertRowsOutcome;
  if ("stale" in out) return unchanged(ctx);
  if (!out.ok) throw damaged(`tables/${out.damaged}.jsonl`);
  const counts: Record<string, any> = { ...job.counts };
  for (const [t, n] of Object.entries(out.receipt.rows)) counts[`rows:${t}`] = (counts[`rows:${t}`] ?? 0) + n;
  for (const [k, n] of Object.entries(out.receipt.dropped)) counts[k] = (counts[k] ?? 0) + n;
  return { cursor: out.receipt.cursor, writerState: job.writerState, counts, done: false };
}

// ---- documents ----

/** The next line of the index from `offset`, and where the line after it starts. */
async function readLine(reader: KbkReader, dataStart: number, size: number, offset: number): Promise<{ line: Uint8Array; next: number }> {
  for (const window of [64 * 1024, LINE_MAX + 1]) {
    const end = Math.min(size, offset + window);
    const bytes = await reader.read(dataStart + offset, dataStart + end, () => damaged(INDEX));
    const nl = bytes.indexOf(0x0a);
    if (nl >= 0) return { line: bytes.subarray(0, nl), next: offset + nl + 1 };
    if (end === size) return { line: bytes, next: size };
  }
  throw damaged(INDEX);
}

/**
 * The document's node id comes from its index line, but the line's pairing with a path is checked:
 * the path's folder must be the id itself, or (for an id with other characters) the exporter's
 * `<id with those made "_">-<row number>`.
 */
function pathFitsDocument(path: string, docId: string): boolean {
  const folder = path.split("/")[1] ?? "";
  if (/^[A-Za-z0-9_-]+$/.test(docId)) return folder === docId;
  const safe = docId.replace(/[^A-Za-z0-9_-]/g, "_");
  return folder.startsWith(`${safe}-`) && /^\d+$/.test(folder.slice(safe.length + 1));
}

/** `<familyId>/` + the original key after its first `/`, refused if it could leave the household's prefix. */
function targetKey(familyId: string, original: unknown): string {
  if (typeof original !== "string") throw damaged(INDEX);
  const slash = original.indexOf("/");
  const rest = slash < 0 ? "" : original.slice(slash + 1);
  const key = `${familyId}/${rest}`;
  if (!rest || rest.length > 900 || /[\u0000-\u001f\u007f]/.test(rest) || !assertFamilyR2Key(key, familyId)) throw damaged(INDEX);
  return key;
}

async function documentsPhase(ctx: StepContext, run: StepRun, cursor: WriteCursor, deps: WriteDeps): Promise<StepResult> {
  const { job, stub, env } = ctx;
  const entries = (await stub.backupListEntries(job.id)) as ZipEntryRow[];
  const byName = new Map(entries.map((e) => [e.name, e]));
  const index = byName.get(INDEX);
  const counts: Record<string, any> = { ...job.counts };
  let restored = Number(counts.documents_restored ?? 0);
  let offset = cursor.offset ?? 0;

  if (index) {
    const dataStart = zipDataOffset(index);
    while (offset < index.size) {
      const { line, next } = await readLine(run.reader, dataStart, index.size, offset);
      const d = parse(line, INDEX);
      if (!isObject(d)) throw damaged(INDEX);
      if (d.status === "ok") {
        const docId = d.doc_id;
        const path = d.path;
        if (typeof docId !== "string" || typeof path !== "string" || !pathFitsDocument(path, docId)) throw damaged(INDEX);
        const e = byName.get(path);
        if (!e) throw damaged(INDEX);
        const start = zipDataOffset(e);
        // A document is written whole: one that doesn't fit what's left of this step waits for the next.
        if (run.progressed && run.reader.affordableEnd(start, start + e.size, run.budget) < start + e.size) break;
        const key = targetKey(job.familyId, d.original_r2_key);
        // Never overwrite an object this restore didn't write (only a redo finds its own there).
        if (await env.MEDIA_BUCKET.head(key)) {
          const ours = (await stub.backupListObjects(job.id)).some((o) => o.kind === "r2" && o.ref === key && o.detail === docId);
          if (!ours) throw damaged(INDEX);
        }
        const recorded = await stub.backupRecordImportWrite(job.id, job.step, "r2", key, docId);
        if ("stale" in recorded) return unchanged(ctx);
        if (!recorded.ok) throw damaged(INDEX);
        const bytes = await run.reader.read(start, start + e.size, () => damaged(path));
        const { dekVersion } = await deps.putDocument(env, { familyId: job.familyId, r2Key: key, data: bytes.slice() });
        const pointed = await stub.backupRepointDocument(job.id, job.step, docId, key, dekVersion);
        if (pointed === "stale") return unchanged(ctx);
        if (pointed === "missing") throw damaged(INDEX);
        restored += 1;
        run.progressed = true;
      } else if (d.status === "shredded") {
        // The source had lost this file: its node is marked shredded, not left pointing at nothing.
        if (typeof d.doc_id !== "string") throw damaged(INDEX);
        const marked = await stub.backupMarkDocumentShredded(job.id, job.step, d.doc_id, job.createdBy);
        if (marked === "stale") return unchanged(ctx);
      }
      offset = next;
    }
    if (offset < index.size) {
      counts.documents_restored = restored;
      return { cursor: { phase: "documents", offset }, writerState: job.writerState, counts, done: false };
    }
  }
  counts.documents_restored = restored;
  return { cursor: { phase: "settings" }, writerState: job.writerState, counts, done: false };
}

// ---- settings ----

const APP_PREFIX = "mobile:";

/**
 * The source household's notification recipients, cut down to what can reach this household: only
 * `app` recipients whose email signs in here (`emails`). Telegram chats, email and other channels
 * belong to the source and are dropped, as is each `primaryChannels` choice left pointing at nothing.
 */
export function keepHouseholdRecipients(
  config: Record<string, unknown>,
  emails: ReadonlySet<string>,
): { config: Record<string, unknown>; dropped: number } {
  const recipients = Array.isArray(config.recipients) ? (config.recipients as unknown[]) : [];
  const kept = recipients.filter((r): r is { channel: string; recipientId: string; personId?: unknown } => {
    if (!isObject(r) || r.channel !== "app" || typeof r.recipientId !== "string") return false;
    if (!r.recipientId.startsWith(APP_PREFIX)) return false;
    return emails.has(normalizePortalEmail(r.recipientId.slice(APP_PREFIX.length)));
  });
  const out: Record<string, unknown> = { ...config, recipients: kept };
  if (isObject(config.primaryChannels)) {
    const person = (id: unknown) => (typeof id === "string" && id.trim() ? normalizeCanonicalNodeId(id.trim(), "Person") : null);
    out.primaryChannels = Object.fromEntries(
      Object.entries(config.primaryChannels).filter(
        ([id, choice]) => choice === "none" || kept.some((r) => r.channel === choice && person(r.personId) === person(id)),
      ),
    );
  }
  return { config: out, dropped: recipients.length - kept.length };
}

/**
 * Emails that sign in to this household once the members step has run: those already here, and
 * the bundle's members that no other household has.
 */
async function householdEmails(ctx: StepContext, run: StepRun, entries: ZipEntryRow[]): Promise<Set<string>> {
  const { env, job } = ctx;
  const emails = new Set((await listPortalUsers(env, job.familyId)).map((u) => normalizePortalEmail(u.email)));
  const e = entries.find((x) => x.name === "members.json");
  const members = e ? await readWhole(run, e) : [];
  if (!Array.isArray(members)) throw damaged("members.json");
  for (const m of members as unknown[]) {
    if (!isObject(m) || typeof m.email !== "string") continue;
    const email = normalizePortalEmail(m.email);
    if (emails.has(email)) continue;
    const existing = await getPortalUser(env, email);
    if (!existing || existing.familyId === job.familyId) emails.add(email);
  }
  return emails;
}

async function settingsPhase(ctx: StepContext, run: StepRun): Promise<StepResult> {
  const { job, stub } = ctx;
  const entries = (await stub.backupListEntries(job.id)) as ZipEntryRow[];
  const e = entries.find((x) => x.name === "settings.json");
  const counts: Record<string, any> = { ...job.counts };
  if (e) {
    const value = await readWhole(run, e);
    if (!isObject(value)) throw damaged(e.name);
    const allowed = Object.fromEntries(Object.entries(value).filter(([k]) => isAllowedSetting(k)));
    if (isObject(allowed.household_config)) {
      const kept = keepHouseholdRecipients(allowed.household_config, await householdEmails(ctx, run, entries));
      allowed.household_config = kept.config;
      if (kept.dropped > 0) counts.dropped_recipients = kept.dropped;
    }
    const out = await stub.backupWriteSettings(job.id, job.step, allowed, job.createdBy);
    if ("stale" in out) return unchanged(ctx);
  }
  return { cursor: { phase: "members" }, writerState: job.writerState, counts, done: false };
}

// ---- members ----

/**
 * Checks, after a sign-in write, that the job is still running this step. A job that failed meanwhile
 * may already have been rolled back, which this write came too late for: the write is undone here
 * and the step stops. (A job that is still running but has moved on had this same step finished by
 * another delivery, which made this same write; that is kept.)
 */
async function afterSignInWrite(ctx: StepContext, undo: () => Promise<unknown>): Promise<"ok" | "moved"> {
  const { job, stub } = ctx;
  const now = (await stub.backupGetJob(job.id)) as unknown as BackupJob | null;
  if (now && now.status === "running") return now.step === job.step ? "ok" : "moved";
  await undo();
  throw new PermanentJobError("Restore was stopped");
}

async function membersPhase(ctx: StepContext, run: StepRun, deps: WriteDeps): Promise<StepResult> {
  const { job, stub, env } = ctx;
  const entries = (await stub.backupListEntries(job.id)) as ZipEntryRow[];
  const e = entries.find((x) => x.name === "members.json");
  const skipped = new Set<string>();
  if (e) {
    const members = await readWhole(run, e);
    if (!Array.isArray(members)) throw damaged(e.name);
    const objects = await stub.backupListObjects(job.id);
    const created = new Set(objects.filter((o) => o.kind === "portal_created").map((o) => o.ref));
    const restorer = normalizePortalEmail(job.createdBy);
    // Only a sign-in still in this household is removed.
    const removeCreated = async (email: string) => {
      if ((await getPortalUser(env, email))?.familyId === job.familyId) await deletePortalUser(env, email);
    };
    for (const m of members as unknown[]) {
      if (!isObject(m) || typeof m.email !== "string") throw damaged(e.name);
      const email = normalizePortalEmail(m.email);
      if (!email || !email.includes("@")) throw damaged(e.name);
      const personId = typeof m.personId === "string" && m.personId ? m.personId : undefined;
      const existing = await getPortalUser(env, email);
      if (existing && existing.familyId !== job.familyId) {
        // A member of another household is never moved.
        skipped.add(email);
      } else if (!existing || created.has(email)) {
        // No sign-in anywhere (or one this restore created): create it in this household.
        if (email === restorer) continue;
        const rec = await stub.backupRecordImportWrite(job.id, job.step, "portal_created", email, null);
        if ("stale" in rec) return unchanged(ctx);
        // Checked again right before the write: the email may have joined another household since.
        const now = await getPortalUser(env, email);
        if (now && now.familyId !== job.familyId) {
          skipped.add(email);
          continue;
        }
        await deps.putPortalUser(env, {
          email,
          familyId: job.familyId,
          role: m.role === "admin" ? "admin" : "member",
          status: m.status === "revoked" ? "revoked" : "active",
          ...(typeof m.label === "string" && m.label.trim() ? { label: m.label } : {}),
          createdBy: job.createdBy,
          personId: personId ?? null,
        });
        created.add(email);
        if ((await afterSignInWrite(ctx, () => removeCreated(email))) === "moved") return unchanged(ctx);
      } else {
        // Already a member here (the restoring admin included): only the Person link changes, so
        // role and status (and the admin's sign-in) are kept.
        if (!personId || existing.personId === personId) continue;
        const rec = await stub.backupRecordImportWrite(
          job.id,
          job.step,
          "portal_relinked",
          email,
          JSON.stringify({ personId: existing.personId ?? null }),
        );
        if ("stale" in rec) return unchanged(ctx);
        if (!rec.ok) throw damaged(e.name);
        await deps.putPortalUser(env, { email, familyId: existing.familyId, role: existing.role, status: existing.status, personId });
        const undo = async () => {
          const current = await getPortalUser(env, email);
          if (!current || current.familyId !== job.familyId) return;
          await putPortalUser(env, {
            email,
            familyId: current.familyId,
            role: current.role,
            status: current.status,
            personId: oldPersonId(rec.detail),
          });
        };
        if ((await afterSignInWrite(ctx, undo)) === "moved") return unchanged(ctx);
      }
    }
  }
  const unlinked = await unlinkReplacedPeople(ctx, deps);
  if (unlinked === "moved") return unchanged(ctx);
  const counts: Record<string, any> = { ...job.counts, skipped_members: [...skipped].sort(), unlinked_members: unlinked };
  return { cursor: { phase: "finish" }, writerState: job.writerState, counts, done: false };
}

/**
 * A sign-in here that the bundle's members didn't relink may still point at a Person the restore
 * deleted (a setup Person). It is unlinked (recorded first, so rollback puts the link back), keeps
 * its role and status, and is listed in the report. Returns the emails, or `moved` when the job
 * moved on meanwhile.
 */
async function unlinkReplacedPeople(ctx: StepContext, deps: WriteDeps): Promise<string[] | "moved"> {
  const { job, stub, env } = ctx;
  const users = await listPortalUsers(env, job.familyId);
  const relinked = new Map(
    (await stub.backupListObjects(job.id)).filter((o) => o.kind === "portal_relinked").map((o) => [o.ref, oldPersonId(o.detail)]),
  );
  const asked = new Set<string>();
  for (const u of users) {
    if (u.personId) asked.add(u.personId);
    const old = relinked.get(u.email);
    if (old) asked.add(old);
  }
  const people = new Set(await stub.backupExistingPersonIds([...asked]));
  const unlinked: string[] = [];
  for (const u of users) {
    if (!u.personId) {
      // A redone step: unlinked by the first run, whose record holds the Person it pointed at.
      const old = relinked.get(u.email);
      if (old && !people.has(old)) unlinked.push(u.email);
      continue;
    }
    if (people.has(u.personId)) continue;
    const rec = await stub.backupRecordImportWrite(job.id, job.step, "portal_relinked", u.email, JSON.stringify({ personId: u.personId }));
    if ("stale" in rec) return "moved";
    if (!rec.ok) throw new PermanentJobError("Restore could not update a sign-in");
    await deps.putPortalUser(env, { email: u.email, familyId: u.familyId, role: u.role, status: u.status, personId: null });
    const undo = async () => {
      const current = await getPortalUser(env, u.email);
      if (!current || current.familyId !== job.familyId) return;
      await putPortalUser(env, { email: u.email, familyId: current.familyId, role: current.role, status: current.status, personId: oldPersonId(rec.detail) });
    };
    if ((await afterSignInWrite(ctx, undo)) === "moved") return "moved";
    unlinked.push(u.email);
  }
  return unlinked.sort();
}

// ---- finish ----

async function finishPhase(ctx: StepContext): Promise<StepResult> {
  const { job, stub } = ctx;
  await stub.backupFinishImport();
  const counts: Record<string, any> = { ...job.counts, next_steps: NEXT_STEPS };
  return { cursor: { phase: "done" }, writerState: job.writerState, counts, done: true };
}

export async function writeStep(ctx: StepContext, run: StepRun, cursor: WriteCursor, deps: WriteDeps): Promise<StepResult> {
  switch (cursor.phase) {
    case "prepare":
      return preparePhase(ctx);
    case "rows":
      return rowsPhase(ctx, run, cursor);
    case "documents":
      return documentsPhase(ctx, run, cursor, deps);
    case "settings":
      return settingsPhase(ctx, run);
    case "members":
      return membersPhase(ctx, run, deps);
    case "finish":
      return finishPhase(ctx);
  }
}

/** Names from the bundle as a short line: at most five, each at most 64 characters. */
function shortList(names: string[]): string {
  const shown = names.slice(0, 5).map((n) => (n.length > 64 ? `${n.slice(0, 63)}…` : n));
  return names.length > 5 ? `${shown.join(", ")} and ${names.length - 5} more` : shown.join(", ");
}

/** The restore's report as one chat line. */
export function restoreSummary(counts: Record<string, any>): string {
  const rows = Object.entries(counts)
    .filter(([k]) => k.startsWith("rows:"))
    .reduce((n, [, v]) => n + Number(v), 0);
  const docs = Number(counts.documents_restored ?? 0);
  const parts = [`Your restore is finished: ${rows} ${rows === 1 ? "row" : "rows"} and ${docs} ${docs === 1 ? "document" : "documents"} restored.`];
  const skipped = Array.isArray(counts.skipped_members) ? (counts.skipped_members as string[]) : [];
  if (skipped.length > 0) parts.push(`Not moved, as they belong to another household: ${shortList(skipped)}.`);
  const unlinked = Array.isArray(counts.unlinked_members) ? (counts.unlinked_members as string[]) : [];
  if (unlinked.length > 0) parts.push(`Not linked to anyone in the restored household, so link them again: ${shortList(unlinked)}.`);
  const recipients = Number(counts.dropped_recipients ?? 0);
  if (recipients > 0) {
    parts.push(`Dropped ${recipients} notification ${recipients === 1 ? "recipient" : "recipients"} — pair Telegram again.`);
  }
  const tables = Array.isArray(counts.skipped_tables) ? (counts.skipped_tables as string[]) : [];
  if (tables.length > 0) parts.push(`Left out, as this version doesn't know them: ${shortList(tables)}.`);
  const dropped = Object.keys(counts).filter((k) => k.startsWith("dropped:")).map((k) => k.slice("dropped:".length));
  if (dropped.length > 0) parts.push(`Left out, as this version doesn't have them: ${shortList(dropped)}.`);
  parts.push(`Still to do: ${NEXT_STEPS}`);
  return parts.join(" ");
}
