// The import job's step function. This file holds the verify half: before anything is written to
// the household, the whole uploaded bundle is read back and checked (every chunk opens, every
// name is safe, every CRC and hash matches, every row decodes). Verification writes only job
// bookkeeping (the zip entries, the cursor and the writer state), never household tables; the
// write half (importWrite.ts) runs only once all of it has passed.
//
// Phases, in order (the cursor's `phase`):
//   directory: open the final chunk(s), read the zip directory, check every name, read and check
//              the manifest, store the entries.
//   verify:    stream every entry in turn (`entry` index, `offset` into its data), checking the
//              local header, the CRC, and per kind: table lines (hash, line count, every cell),
//              whole JSON files, the document index's lines, and document hashes.
//   index:     re-read documents/index.jsonl and match each listed document to its entry's hash.
//   prepare, rows, documents, settings, members, finish: the write half (importWrite.ts), which
//              writes the verified bundle into the household.
//   done:      nothing left; a step called here changes nothing.
//
// Reads are R2 range reads of whole sealed chunks, at most IMPORT_READ_BYTES of ciphertext per step.

import { base64ToBytes, bytesToBase64 } from "./base64";
import { PermanentJobError } from "./errors";
import { BACKUP_FORMAT, BACKUP_FORMAT_VERSION, decodeCell, ZIP_NAME_PATTERN } from "./format";
import type { ZipEntryRow } from "./jobStore";
import type { StepContext, StepResult, StepWork } from "./runner";
import { sha256Hex, sha256Init, sha256Update, type Sha256State } from "./sha256";
import {
  checkLocalHeader,
  damaged,
  INCOMPLETE,
  KbkReader,
  SEALED_CHUNK,
  streamStretch,
  type StepRun,
} from "./kbkReader";
import { DEFAULT_WRITE_DEPS, writeStep, type WriteDeps, type WritePhase } from "./importWrite";
import { crc32Update, zipDataOffset, zipReadDirectory, ZipFormatError, type ZipEntry } from "./zip";

/** Ciphertext read per step, at most. */
export const IMPORT_READ_BYTES = 8 * 1024 * 1024;
/** A manifest, settings or members file bigger than this is refused (it is read in one piece). */
const WHOLE_FILE_MAX = 4 * 1024 * 1024;
const EOCD_BYTES = 22;
/** Our zip writer follows every entry's data with a 16-byte data descriptor. */
const DATA_DESCRIPTOR_BYTES = 16;

export { damaged, INCOMPLETE };
export const NEWER_FORMAT = "Backup was made by a newer version of Kinbrain";

type ImportPhase = "directory" | "verify" | "index" | "done" | WritePhase;

export interface ImportCursor {
  phase?: ImportPhase;
  /** Index into the job's entries (verify phase), or into the bundle's table entries (rows phase). */
  entry?: number;
  /** Bytes of the current entry's data already handled (verify, index, rows and documents phases). */
  offset?: number;
}

/** Progress on the entry being streamed. */
interface OpenEntry {
  crc: number;
  sha: Sha256State;
  lines: number;
}

/** What verification keeps between steps, under `writerState.verify`. */
export interface VerifyState {
  zipSize: number;
  /** Table name → what the manifest says about it. */
  tables: Record<string, { rows: number; sha256: string }>;
  documents: { count: number; totalBytes: number };
  /** How many `documents/<id>/<file>` entries the zip holds. */
  docEntries: number;
  open: OpenEntry | null;
  /** Index phase: listed `ok` documents so far, their bytes, and a bitmap (by entry seq) of those seen. */
  listed?: { count: number; bytes: number; seen: string };
}

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

const isDocumentFile = (name: string) => name.startsWith("documents/") && name !== "documents/index.jsonl";
const isTable = (name: string) => name.startsWith("tables/");
const tableOf = (name: string) => name.slice("tables/".length, -".jsonl".length);
const isWholeJson = (name: string) => name === "manifest.json" || name === "settings.json" || name === "members.json";
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isCount = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;

function parseJson(bytes: Uint8Array, name: string): unknown {
  try {
    return JSON.parse(utf8.decode(bytes));
  } catch {
    throw damaged(name);
  }
}

function checkName(name: string): void {
  if (!ZIP_NAME_PATTERN.test(name)) throw damaged(name);
  const leaf = name.slice(name.lastIndexOf("/") + 1);
  if (leaf === "." || leaf === "..") throw damaged(name);
}

// ---- directory phase ----

async function directoryPhase(ctx: StepContext, reader: KbkReader): Promise<StepResult> {
  const { zipSize } = reader;
  // The final chunk is sealed with the last flag: if it doesn't open as the last chunk, the file
  // was cut short (or damaged where it ends).
  const incomplete = () => new PermanentJobError(INCOMPLETE);
  const tailStart = Math.max(0, zipSize - EOCD_BYTES - 0xffff);
  const tail = await reader.read(tailStart, zipSize, incomplete);
  const v = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  let eocd = -1;
  for (let i = tail.length - EOCD_BYTES; i >= 0; i--) {
    if (v.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw incomplete();
  const dirSize = v.getUint32(eocd + 12, true);
  const dirOffset = v.getUint32(eocd + 16, true);
  if (dirSize > IMPORT_READ_BYTES) throw new PermanentJobError("Backup has too many files");
  if (dirOffset + dirSize > zipSize) throw new PermanentJobError("Backup file is damaged");

  let entries: ZipEntry[];
  try {
    // From the directory (or the EOCD search window, if that starts earlier) to the end.
    const dir = await reader.read(Math.min(dirOffset, tailStart), zipSize, () => new PermanentJobError("Backup file is damaged"));
    entries = zipReadDirectory(dir, zipSize);
  } catch (err) {
    if (err instanceof ZipFormatError) throw new PermanentJobError("Backup file is damaged");
    throw err;
  }

  const names = new Set<string>();
  for (const e of entries) {
    checkName(e.name);
    if (names.has(e.name)) throw damaged(e.name);
    names.add(e.name);
  }
  // Entries must lie one after another, each with its data descriptor, all before the directory:
  // overlapping entries would make the same bytes be checked (and later written) many times.
  const byOffset = [...entries].sort((a, b) => a.headerOffset - b.headerOffset);
  for (let i = 0; i < byOffset.length; i++) {
    const e = byOffset[i]!;
    const end = zipDataOffset(e) + e.size + DATA_DESCRIPTOR_BYTES;
    const limit = i + 1 < byOffset.length ? byOffset[i + 1]!.headerOffset : dirOffset;
    if (end > limit) throw new PermanentJobError("Backup file is damaged");
  }

  const manifestEntry = entries.find((e) => e.name === "manifest.json");
  if (!manifestEntry) throw incomplete();
  if (manifestEntry.size > WHOLE_FILE_MAX) throw damaged("manifest.json");

  const start = await checkLocalHeader(reader, manifestEntry);
  const bytes = await reader.read(start, start + manifestEntry.size, () => damaged("manifest.json"));
  if (crc32Update(0, bytes) !== manifestEntry.crc) throw damaged("manifest.json");
  const m = parseJson(bytes, "manifest.json");
  if (!isObject(m) || m.format !== BACKUP_FORMAT) throw new PermanentJobError("This isn't a Kinbrain backup");
  if (!isCount(m.format_version) || m.format_version < 1) throw damaged("manifest.json");
  if (m.format_version > BACKUP_FORMAT_VERSION) throw new PermanentJobError(NEWER_FORMAT);
  if (m.complete !== true) throw incomplete();

  const tables: VerifyState["tables"] = {};
  if (!Array.isArray(m.tables)) throw damaged("manifest.json");
  for (const t of m.tables as unknown[]) {
    if (
      !isObject(t) ||
      typeof t.name !== "string" ||
      !/^[a-z_]+$/.test(t.name) ||
      Object.hasOwn(tables, t.name) ||
      !isCount(t.row_count) ||
      typeof t.sha256 !== "string" ||
      !/^[0-9a-f]{64}$/.test(t.sha256)
    ) {
      throw damaged("manifest.json");
    }
    tables[t.name] = { rows: t.row_count, sha256: t.sha256 };
    if (!names.has(`tables/${t.name}.jsonl`)) throw incomplete();
  }
  const docs = m.documents;
  if (!isObject(docs) || !isCount(docs.count) || !isCount(docs.total_bytes)) throw damaged("manifest.json");
  if (docs.count > 0 && !names.has("documents/index.jsonl")) throw incomplete();

  const verify: VerifyState = {
    zipSize,
    tables,
    documents: { count: docs.count, totalBytes: docs.total_bytes },
    docEntries: entries.filter((e) => isDocumentFile(e.name)).length,
    open: null,
  };
  return {
    cursor: { phase: "verify", entry: 0, offset: 0 },
    writerState: { ...ctx.job.writerState, verify },
    counts: { entries: entries.length, rows: 0, documents: 0 },
    entries: entries.map((e, seq) => ({ ...e, seq, sha256: null })),
    done: false,
  };
}

// ---- verify phase ----

/** Checks one JSONL line of a table: a JSON object whose every value is a backup cell. */
function checkTableLine(line: Uint8Array, name: string): void {
  const row = parseJson(line, name);
  if (!isObject(row)) throw damaged(name);
  for (const cell of Object.values(row)) {
    try {
      decodeCell(cell);
    } catch {
      throw damaged(name);
    }
  }
}

function checkIndexLine(line: Uint8Array, name: string): Record<string, unknown> {
  const d = parseJson(line, name);
  if (
    !isObject(d) ||
    typeof d.doc_id !== "string" ||
    !isCount(d.size_bytes) ||
    !(
      (d.status === "ok" && typeof d.path === "string" && typeof d.sha256 === "string") ||
      (d.status === "shredded" && d.path === null)
    )
  ) {
    throw damaged(name);
  }
  return d;
}

async function verifyPhase(ctx: StepContext, run: StepRun, cursor: ImportCursor): Promise<StepResult> {
  const { job, stub } = ctx;
  const writerState = structuredClone(job.writerState) as Record<string, any>;
  const state = writerState.verify as VerifyState;
  const counts = { ...job.counts };
  const entries = (await stub.backupListEntries(job.id)) as ZipEntryRow[];
  const updated: ZipEntryRow[] = [];
  let index = cursor.entry ?? 0;
  let offset = cursor.offset ?? 0;

  while (index < entries.length) {
    const e = entries[index]!;
    const name = e.name;
    if (!state.open) {
      // Every entry's local header is read before its data offset is trusted.
      const headerEnd = e.headerOffset + 30 + new TextEncoder().encode(name).length;
      if (run.progressed && run.reader.affordableEnd(e.headerOffset, headerEnd, run.budget) < headerEnd) break;
      await checkLocalHeader(run.reader, e);
      state.open = { crc: 0, sha: sha256Init(), lines: 0 };
    }
    const dataStart = zipDataOffset(e);
    const open = state.open;

    if (isWholeJson(name)) {
      if (e.size > WHOLE_FILE_MAX) throw damaged(name);
      if (run.progressed && run.reader.affordableEnd(dataStart, dataStart + e.size, run.budget) < dataStart + e.size) break;
      const bytes = await run.reader.read(dataStart, dataStart + e.size, () => damaged(name));
      const value = parseJson(bytes, name);
      if ((name === "settings.json" && !isObject(value)) || (name === "members.json" && !Array.isArray(value))) {
        throw damaged(name);
      }
      open.crc = crc32Update(0, bytes);
      open.sha = sha256Update(open.sha, bytes);
      offset = e.size;
      run.progressed = true;
    } else {
      const table = isTable(name) ? tableOf(name) : null;
      if (table !== null && !Object.hasOwn(state.tables, table)) throw damaged(name);
      const onLine = table !== null
        ? (line: Uint8Array) => {
            checkTableLine(line, name);
            open.lines += 1;
          }
        : name === "documents/index.jsonl"
          ? (line: Uint8Array) => void checkIndexLine(line, name)
          : null;
      let paused = false;
      while (offset < e.size) {
        const next = await streamStretch(
          run,
          name,
          dataStart,
          e.size,
          offset,
          (bytes) => {
            open.crc = crc32Update(open.crc, bytes);
            open.sha = sha256Update(open.sha, bytes);
          },
          onLine,
        );
        if (next === null) {
          paused = true;
          break;
        }
        offset = next;
      }
      if (paused) break;
    }

    // The whole entry is checked: compare what was read with what the bundle claims.
    if (open.crc !== e.crc) throw damaged(name);
    const sha = sha256Hex(open.sha);
    if (isTable(name)) {
      const expected = state.tables[tableOf(name)]!;
      if (expected.sha256 !== sha || expected.rows !== open.lines) throw damaged(name);
      counts.rows = (counts.rows ?? 0) + open.lines;
    }
    if (isDocumentFile(name)) counts.documents = (counts.documents ?? 0) + 1;
    updated.push({ ...e, sha256: sha });
    state.open = null;
    index += 1;
    offset = 0;
  }

  const finished = index >= entries.length;
  const hasIndex = entries.some((e) => e.name === "documents/index.jsonl");
  if (finished && !hasIndex && (state.docEntries > 0 || state.documents.count > 0)) throw new PermanentJobError(INCOMPLETE);
  const cursorOut: ImportCursor = !finished
    ? { phase: "verify", entry: index, offset }
    : hasIndex
      ? { phase: "index", offset: 0 }
      : { phase: "prepare" };
  return { cursor: cursorOut, writerState, counts, entries: updated, done: false };
}

// ---- index phase ----

function bitmapGet(bits: Uint8Array, i: number): boolean {
  return (bits[i >> 3]! & (1 << (i & 7))) !== 0;
}

async function indexPhase(ctx: StepContext, run: StepRun, cursor: ImportCursor): Promise<StepResult> {
  const { job, stub } = ctx;
  const INDEX = "documents/index.jsonl";
  const writerState = structuredClone(job.writerState) as Record<string, any>;
  const state = writerState.verify as VerifyState;
  const entries = (await stub.backupListEntries(job.id)) as ZipEntryRow[];
  const byName = new Map(entries.map((e) => [e.name, e]));
  const indexEntry = byName.get(INDEX)!;
  const listed = state.listed ?? { count: 0, bytes: 0, seen: "" };
  const seen = listed.seen ? base64ToBytes(listed.seen) : new Uint8Array(Math.ceil(entries.length / 8));

  // The verify phase has already checked this entry's local header.
  const dataStart = zipDataOffset(indexEntry);
  let offset = cursor.offset ?? 0;
  const onLine = (line: Uint8Array) => {
    const d = checkIndexLine(line, INDEX);
    if (d.status !== "ok") return;
    const path = d.path as string;
    const e = isDocumentFile(path) ? byName.get(path) : undefined;
    if (!e || bitmapGet(seen, e.seq)) throw damaged(INDEX);
    if (e.sha256 !== d.sha256 || e.size !== d.size_bytes) throw damaged(path);
    seen[e.seq >> 3] = seen[e.seq >> 3]! | (1 << (e.seq & 7));
    listed.count += 1;
    listed.bytes += e.size;
  };
  while (offset < indexEntry.size) {
    const next = await streamStretch(run, INDEX, dataStart, indexEntry.size, offset, () => {}, onLine);
    if (next === null) break;
    offset = next;
  }
  state.listed = { ...listed, seen: bytesToBase64(seen) };
  if (offset < indexEntry.size) {
    return { cursor: { phase: "index", offset }, writerState, counts: job.counts, done: false };
  }
  // Every document in the zip is listed, and the manifest agrees with the listing.
  if (listed.count !== state.docEntries) throw damaged(INDEX);
  if (listed.count !== state.documents.count || listed.bytes !== state.documents.totalBytes) throw damaged("manifest.json");
  delete state.listed;
  return { cursor: { phase: "prepare" }, writerState, counts: job.counts, done: false };
}

// ---- the step ----

/**
 * The import step with a given per-step read cap (tests use a small one to force many steps), and
 * the write half's dependencies (tests swap the document writer to inject failures).
 */
export function makeImportStep(readBytes: number = IMPORT_READ_BYTES, deps: WriteDeps = DEFAULT_WRITE_DEPS): StepWork {
  // At least two sealed chunks, so every step can make progress.
  const budget = Math.max(readBytes, 2 * SEALED_CHUNK);
  return async (ctx: StepContext): Promise<StepResult> => {
    const { job, env } = ctx;
    const cursor = job.cursor as ImportCursor;
    if (cursor.phase === "done") {
      return { cursor: job.cursor, writerState: job.writerState, counts: job.counts, done: true };
    }
    const head = await env.MEDIA_BUCKET.head(job.r2Key);
    if (!head) throw new PermanentJobError("The uploaded backup is no longer available");
    const reader = new KbkReader(env.MEDIA_BUCKET, job.r2Key, ctx.kbk, head.size);
    const run: StepRun = { reader, budget, progressed: false };
    switch (cursor.phase) {
      case undefined:
      case "directory":
        return directoryPhase(ctx, reader);
      case "verify":
        return verifyPhase(ctx, run, cursor);
      case "index":
        return indexPhase(ctx, run, cursor);
      case "prepare":
      case "rows":
      case "documents":
      case "settings":
      case "members":
      case "finish":
        return writeStep(ctx, run, { phase: cursor.phase, entry: cursor.entry, offset: cursor.offset }, deps);
      default:
        throw new PermanentJobError("Restore is in an unknown state");
    }
  };
}

export const importStep: StepWork = makeImportStep();
