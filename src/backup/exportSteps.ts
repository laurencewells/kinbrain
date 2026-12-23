// The export job's step function: turns the household's point-in-time snapshot into an
// encrypted `.kbk` in R2, about 8 MiB per queue step.
//
// Every step is a pure function of the snapshot, the job row and the saved writer state, so a
// step that is redone after a crash re-seals the same plaintext under each chunk index (the
// AES-GCM nonce must never repeat with different plaintext). Nothing here reads the clock.
//
// How the bytes flow: the zip is written as a sequence of "units" (a local header, one JSONL
// line, a whole file, a data descriptor, the central directory). A step writes units until it
// holds exactly EXPORT_PART_TARGET_BYTES of zip plaintext, cutting the last unit part-way if it
// has to; the cursor's `offset` says how much of that unit is already out, and the next step
// regenerates the unit and writes the rest. A unit's effects (CRC, hash, counts, cursor) are
// committed only once all of its bytes are out. So every step but the last seals exactly
// CHUNKS_PER_PART chunks, and every R2 part but the last is exactly EXPORT_PART_BYTES long
// (R2 requires equal part sizes). The `.kbk` header sits in front of the first part, so the
// sealed bytes are shifted by the header's length: those few bytes (`carry`) wait for the
// next part.

import pkg from "../../package.json";
import { getEncryptedHouseholdObject } from "../security/r2Vault";
import { base64ToBytes, bytesToBase64 } from "./base64";
import { KBK_CHUNK_BYTES, KBK_TAG_BYTES, sealChunk } from "./cipher";
import { PermanentJobError } from "./errors";
import {
  BACKUP_FORMAT,
  BACKUP_FORMAT_VERSION,
  INCLUDED_TABLES,
  type BackupManifest,
  type DocumentIndexEntry,
  type JsonCell,
} from "./format";
import type { DocOutcome, ZipEntryRow } from "./jobStore";
import type { StepContext, StepResult, StepWork } from "./runner";
import { sha256Hex, sha256Init, sha256Update, type Sha256State } from "./sha256";
import {
  ZIP_MAX_ENTRIES,
  ZipLimitError,
  zipBeginEntry,
  zipEndEntry,
  zipFinish,
  zipWriteData,
  type ZipWriterState,
} from "./zip";

/** Zip plaintext a step writes before it stops (every step but the last writes exactly this). */
export const EXPORT_PART_TARGET_BYTES = 8 * 1024 * 1024;
export const EXPORT_PAGE_ROWS = 500;
const CHUNKS_PER_PART = EXPORT_PART_TARGET_BYTES / KBK_CHUNK_BYTES;
/** Size of every R2 part but the last: CHUNKS_PER_PART sealed chunks. */
export const EXPORT_PART_BYTES = CHUNKS_PER_PART * (KBK_CHUNK_BYTES + KBK_TAG_BYTES);

type Phase = "tables" | "settings" | "members" | "documents" | "index" | "manifest" | "directory" | "done";

export interface ExportCursor {
  phase: Phase;
  /** Index into INCLUDED_TABLES (tables phase). */
  table: number;
  /** Last snapshot rowid fully written (tables, documents and index phases). */
  afterRowid: number;
  /** Where the current zip entry is: its local header, its data, or its data descriptor. */
  stage: "begin" | "data" | "end";
  /** Bytes of the current unit already written by an earlier step. */
  offset: number;
}

interface TableStat {
  name: string;
  columns: string[];
  row_count: number;
  sha256: string;
}

export interface ExportWriterState {
  membersJson?: string;
  /** The app version at step 0, so a deploy mid-export can't change the manifest. */
  appVersion: string;
  zip: ZipWriterState;
  /** Index of the next chunk to seal. */
  chunkIndex: number;
  /** base64 of sealed bytes not yet uploaded (the header-length tail of the last part). */
  carry: string;
  uploadId: string;
  parts: { partNumber: number; etag: string }[];
  /** Zip entries written so far, so the entry limit is enforced as they are produced. */
  entryCount: number;
  /** Running SHA-256 of the open line-by-line entry (a table or the document index). */
  tableHash: Sha256State | null;
  tableRows: number;
  /** SHA-256 hex of the open whole-file entry (settings, members, a document, the manifest). */
  fileSha: string | null;
  tables: TableStat[];
  docTotals: { count: number; bytes: number };
}

interface Unit {
  bytes: Uint8Array;
  commit(): void;
}

interface SnapshotRow {
  rowid: number;
  cells: JsonCell[];
}

interface DocRef {
  rowid: number;
  id: string;
  r2Key: string;
  path: string;
  mimeType: string | null;
  sizeHint: number;
}

type DocRead = { ok: true; bytes: Uint8Array } | { ok: false };

const utf8 = new TextEncoder();
const TOO_MANY = "Backup has too many files";
export const DOCUMENT_GONE = "A document was deleted while the backup was running. Please start the backup again.";

const start = (phase: Phase): ExportCursor => ({ phase, table: 0, afterRowid: 0, stage: "begin", offset: 0 });

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

async function sha256HexOf(bytes: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as unknown as BufferSource));
  let s = "";
  for (const b of d) s += b.toString(16).padStart(2, "0");
  return s;
}

/** `documents/<id>/<filename>`, made to fit the import's zip name pattern. */
function documentPath(rowid: number, id: string, filename: string): string {
  const dir = /^[A-Za-z0-9_-]+$/.test(id) ? id : `${id.replace(/[^A-Za-z0-9_-]/g, "_")}-${rowid}`;
  let name = filename.replace(/[/\\\u0000-\u001f\u007f]/g, "_").trim().slice(0, 200);
  if (name === "" || /^\.+$/.test(name)) name = "document";
  return `documents/${dir}/${name}`;
}

class ExportRun {
  cursor: ExportCursor;
  readonly state: ExportWriterState;
  readonly counts: Record<string, number>;
  readonly newEntries: ZipEntryRow[] = [];
  private readonly out: Uint8Array[] = [];
  buffered = 0;

  private page: { table: string; from: number; columns: string[]; rows: SnapshotRow[]; complete: boolean } | null =
    null;
  private committedEntries: ZipEntryRow[] | null = null;
  private entryMap: Map<string, ZipEntryRow> | null = null;
  private settingsBytes: Uint8Array | null = null;
  private readonly docReads = new Map<number, DocRead>();

  constructor(
    private readonly ctx: StepContext,
    cursor: ExportCursor,
    state: ExportWriterState,
  ) {
    this.cursor = cursor;
    this.state = state;
    this.counts = { rows: 0, documents: 0, shredded: 0, ...ctx.job.counts };
  }

  /** Writes units until exactly `target` bytes are buffered or the zip is finished. */
  async fill(target: number): Promise<void> {
    while (this.cursor.phase !== "done" && this.buffered < target) {
      const unit = await this.nextUnit();
      if (!unit) continue;
      const rest = unit.bytes.subarray(this.cursor.offset);
      const room = target - this.buffered;
      if (rest.length > room) {
        this.push(rest.subarray(0, room));
        this.cursor.offset += room;
        return;
      }
      this.push(rest);
      this.cursor.offset = 0;
      unit.commit();
    }
  }

  takePlaintext(): Uint8Array {
    return concat(this.out);
  }

  private push(bytes: Uint8Array): void {
    if (bytes.length === 0) return;
    this.out.push(bytes);
    this.buffered += bytes.length;
  }

  // ---- units ----

  private beginUnit(name: string, then: () => void): Unit {
    if (this.state.entryCount >= ZIP_MAX_ENTRIES) throw new ZipLimitError(TOO_MANY);
    const r = zipBeginEntry(this.state.zip, name);
    return {
      bytes: r.bytes,
      commit: () => {
        this.state.zip = r.state;
        this.cursor.stage = "data";
        then();
      },
    };
  }

  /** Data whose effects are applied on commit (the CRC is only computed once all of it is out). */
  private dataUnit(bytes: Uint8Array, then: () => void): Unit {
    return {
      bytes,
      commit: () => {
        this.state.zip = zipWriteData(this.state.zip, bytes).state;
        then();
      },
    };
  }

  private endUnit(sha256: string, then: () => void): Unit {
    const r = zipEndEntry(this.state.zip);
    return {
      bytes: r.bytes,
      commit: () => {
        this.state.zip = r.state;
        this.newEntries.push({ ...r.entry, seq: this.state.entryCount, sha256 });
        this.state.entryCount += 1;
        then();
      },
    };
  }

  /** A zip entry written as one piece of data (settings, members, the manifest). */
  private async wholeFileUnit(name: string, content: () => Promise<Uint8Array>, next: Phase): Promise<Unit> {
    switch (this.cursor.stage) {
      case "begin":
        return this.beginUnit(name, () => {});
      case "data": {
        const bytes = await content();
        const sha = await sha256HexOf(bytes);
        return this.dataUnit(bytes, () => {
          this.state.fileSha = sha;
          this.cursor.stage = "end";
        });
      }
      case "end":
        return this.endUnit(this.state.fileSha!, () => {
          this.state.fileSha = null;
          this.cursor = start(next);
        });
    }
  }

  private async nextUnit(): Promise<Unit | null> {
    const c = this.cursor;
    switch (c.phase) {
      case "tables":
        return this.tableUnit();
      case "settings":
        return this.wholeFileUnit("settings.json", () => this.settingsJson(), "members");
      case "members":
        return this.wholeFileUnit("members.json", async () => utf8.encode(this.state.membersJson ?? "[]"), "documents");
      case "documents":
        return this.documentUnit();
      case "index":
        return this.indexUnit();
      case "manifest":
        return this.wholeFileUnit("manifest.json", async () => utf8.encode(JSON.stringify(this.manifest(), null, 2)), "directory");
      case "directory": {
        const entries = await this.allEntries();
        if (entries.length > ZIP_MAX_ENTRIES) throw new ZipLimitError(TOO_MANY);
        return {
          bytes: zipFinish(this.state.zip, entries),
          commit: () => {
            this.cursor = start("done");
          },
        };
      }
      case "done":
        return null;
    }
  }

  private async tableUnit(): Promise<Unit | null> {
    const c = this.cursor;
    const table = INCLUDED_TABLES[c.table];
    if (table === undefined) {
      this.cursor = start("settings");
      return null;
    }
    switch (c.stage) {
      case "begin":
        return this.beginUnit(`tables/${table}.jsonl`, () => {
          this.state.tableHash = sha256Init();
          this.state.tableRows = 0;
          c.afterRowid = 0;
        });
      case "data": {
        const { columns, row } = await this.rowAfter(table, c.afterRowid);
        if (!row) {
          c.stage = "end";
          return null;
        }
        const obj: Record<string, JsonCell> = {};
        columns.forEach((col, i) => (obj[col] = row.cells[i] ?? null));
        const line = utf8.encode(JSON.stringify(obj) + "\n");
        return this.dataUnit(line, () => {
          this.state.tableHash = sha256Update(this.state.tableHash!, line);
          this.state.tableRows += 1;
          this.counts.rows = (this.counts.rows ?? 0) + 1;
          c.afterRowid = row.rowid;
        });
      }
      case "end": {
        const { columns } = await this.rowAfter(table, c.afterRowid);
        const sha = sha256Hex(this.state.tableHash!);
        return this.endUnit(sha, () => {
          this.state.tables.push({ name: table, columns, row_count: this.state.tableRows, sha256: sha });
          this.state.tableHash = null;
          this.state.tableRows = 0;
          this.cursor = { ...start("tables"), table: c.table + 1 };
        });
      }
    }
  }

  private async documentUnit(): Promise<Unit | null> {
    const c = this.cursor;
    const doc = await this.docAfter(c.afterRowid);
    if (!doc) {
      this.cursor = start("index");
      return null;
    }
    switch (c.stage) {
      case "begin": {
        if (c.offset > 0) {
          // The local header is already partly out, so the outcome was recorded as ok: finish it.
          return this.beginUnit(doc.path, () => {});
        }
        // Decide the document's fate once, durably, before any of its bytes are sealed. A redo
        // obeys the stored answer whatever the vault says now.
        const read = await this.readDoc(doc);
        const outcome = (await this.ctx.stub.backupRecordDocOutcome(
          this.ctx.job.id,
          doc.rowid,
          read.ok ? "ok" : "shredded",
        )) as DocOutcome;
        if (outcome === "shredded") {
          // Gone since the snapshot (deleted or shredded): listed in the index as shredded.
          c.afterRowid = doc.rowid;
          this.counts.shredded = (this.counts.shredded ?? 0) + 1;
          return null;
        }
        if (!read.ok) throw new PermanentJobError(DOCUMENT_GONE);
        return this.beginUnit(doc.path, () => {});
      }
      case "data": {
        const read = await this.readDoc(doc);
        if (!read.ok) throw new PermanentJobError(DOCUMENT_GONE);
        const sha = await sha256HexOf(read.bytes);
        return this.dataUnit(read.bytes, () => {
          this.state.fileSha = sha;
          c.stage = "end";
        });
      }
      case "end": {
        const size = this.state.zip.open?.size ?? 0;
        return this.endUnit(this.state.fileSha!, () => {
          this.state.fileSha = null;
          this.state.docTotals = { count: this.state.docTotals.count + 1, bytes: this.state.docTotals.bytes + size };
          this.counts.documents = (this.counts.documents ?? 0) + 1;
          this.cursor = { ...start("documents"), afterRowid: doc.rowid };
        });
      }
    }
  }

  private async indexUnit(): Promise<Unit | null> {
    const c = this.cursor;
    switch (c.stage) {
      case "begin":
        return this.beginUnit("documents/index.jsonl", () => {
          this.state.tableHash = sha256Init();
          c.afterRowid = 0;
        });
      case "data": {
        const doc = await this.docAfter(c.afterRowid);
        if (!doc) {
          c.stage = "end";
          return null;
        }
        // A document is in the zip exactly when its entry was written; otherwise it was shredded.
        const written = (await this.entriesByName()).get(doc.path);
        const entry: DocumentIndexEntry = written
          ? {
              doc_id: doc.id,
              path: doc.path,
              original_r2_key: doc.r2Key,
              mime_type: doc.mimeType,
              size_bytes: written.size,
              sha256: written.sha256,
              status: "ok",
            }
          : {
              doc_id: doc.id,
              path: null,
              original_r2_key: doc.r2Key,
              mime_type: doc.mimeType,
              size_bytes: doc.sizeHint,
              sha256: null,
              status: "shredded",
            };
        const line = utf8.encode(JSON.stringify(entry) + "\n");
        return this.dataUnit(line, () => {
          this.state.tableHash = sha256Update(this.state.tableHash!, line);
          c.afterRowid = doc.rowid;
        });
      }
      case "end":
        return this.endUnit(sha256Hex(this.state.tableHash!), () => {
          this.state.tableHash = null;
          this.cursor = start("manifest");
        });
    }
  }

  private manifest(): BackupManifest {
    const job = this.ctx.job;
    const snapshotAt = new Date(job.snapshotAt!).toISOString();
    return {
      format: BACKUP_FORMAT,
      format_version: BACKUP_FORMAT_VERSION,
      app_version: this.state.appVersion,
      created_at: snapshotAt,
      created_by: job.createdBy,
      source_household_id: this.ctx.familyId,
      snapshot_at: snapshotAt,
      tables: this.state.tables,
      documents: { count: this.state.docTotals.count, total_bytes: this.state.docTotals.bytes },
      complete: true,
    };
  }

  // ---- snapshot reads ----

  private async readPage(table: string, after: number) {
    return (await this.ctx.stub.backupReadSnapshotPage(this.ctx.job.id, table, after, EXPORT_PAGE_ROWS)) as {
      columns: string[];
      rows: SnapshotRow[];
    };
  }

  /** The first snapshot row after `after`, reading a page at a time. */
  private async rowAfter(table: string, after: number): Promise<{ columns: string[]; row: SnapshotRow | null }> {
    const p = this.page;
    if (p && p.table === table && after >= p.from) {
      const row = p.rows.find((r) => r.rowid > after);
      if (row) return { columns: p.columns, row };
      if (p.complete) return { columns: p.columns, row: null };
    }
    const fresh = await this.readPage(table, after);
    this.page = {
      table,
      from: after,
      columns: fresh.columns,
      rows: fresh.rows,
      complete: fresh.rows.length < EXPORT_PAGE_ROWS,
    };
    return { columns: fresh.columns, row: fresh.rows[0] ?? null };
  }

  /** The next Document node with a string `props.r2_key` after `after`, in rowid order. */
  private async docAfter(after: number): Promise<DocRef | null> {
    let at = after;
    for (;;) {
      const { columns, row } = await this.rowAfter("nodes", at);
      if (!row) return null;
      at = row.rowid;
      const cell = (name: string) => row.cells[columns.indexOf(name)];
      if (cell("type") !== "Document") continue;
      let props: Record<string, unknown>;
      try {
        const raw = cell("props");
        props = typeof raw === "string" ? (JSON.parse(raw) as Record<string, unknown>) : {};
      } catch {
        continue;
      }
      if (props === null || typeof props !== "object") continue;
      const r2Key = props.r2_key;
      if (typeof r2Key !== "string" || r2Key.length === 0) continue;
      const id = String(cell("id"));
      const filename = typeof props.filename === "string" ? props.filename : (r2Key.split("/").pop() ?? "");
      const size = Number(props.size_bytes);
      return {
        rowid: row.rowid,
        id,
        r2Key,
        path: documentPath(row.rowid, id, filename),
        mimeType: typeof props.mime_type === "string" ? props.mime_type : null,
        sizeHint: Number.isFinite(size) && size >= 0 ? size : 0,
      };
    }
  }

  private async readDoc(doc: DocRef): Promise<DocRead> {
    const cached = this.docReads.get(doc.rowid);
    if (cached) return cached;
    const res = await getEncryptedHouseholdObject(this.ctx.env, { familyId: this.ctx.familyId, r2Key: doc.r2Key });
    let read: DocRead;
    if (res.status === "ok") read = { ok: true, bytes: res.data };
    else if (res.status === "corrupted") throw new PermanentJobError(`Document ${doc.id} could not be decrypted`);
    else read = { ok: false }; // not_found, forbidden or shredded
    this.docReads.set(doc.rowid, read);
    return read;
  }

  private async settingsJson(): Promise<Uint8Array> {
    if (this.settingsBytes) return this.settingsBytes;
    const out: Record<string, unknown> = {};
    let after = 0;
    for (;;) {
      const page = await this.readPage("settings", after);
      for (const r of page.rows) out[String(r.cells[0])] = JSON.parse(String(r.cells[1]));
      if (page.rows.length < EXPORT_PAGE_ROWS) break;
      after = page.rows[page.rows.length - 1]!.rowid;
    }
    this.settingsBytes = utf8.encode(JSON.stringify(out));
    return this.settingsBytes;
  }

  /**
   * Entries by name, built once per step. Only the index phase uses it, after every document
   * entry is written, so entries added later in the step (the index, the manifest) don't matter.
   */
  private async entriesByName(): Promise<Map<string, ZipEntryRow>> {
    if (!this.entryMap) this.entryMap = new Map((await this.allEntries()).map((e) => [e.name, e]));
    return this.entryMap;
  }

  /** Entries saved by earlier steps followed by the ones this step has written. */
  private async allEntries(): Promise<ZipEntryRow[]> {
    if (!this.committedEntries) {
      this.committedEntries = (await this.ctx.stub.backupListEntries(this.ctx.job.id)) as ZipEntryRow[];
    }
    return [...this.committedEntries, ...this.newEntries];
  }
}

async function sealRange(ctx: StepContext, plain: Uint8Array, firstIndex: number, final: boolean): Promise<Uint8Array[]> {
  const full = Math.floor(plain.length / KBK_CHUNK_BYTES);
  const sealed: Uint8Array[] = [];
  for (let i = 0; i < full; i++) {
    const piece = plain.subarray(i * KBK_CHUNK_BYTES, (i + 1) * KBK_CHUNK_BYTES);
    sealed.push(await sealChunk(ctx.kbk, firstIndex + i, piece, false));
  }
  if (final) {
    // The last chunk carries the last flag even when it is empty.
    sealed.push(await sealChunk(ctx.kbk, firstIndex + full, plain.subarray(full * KBK_CHUNK_BYTES), true));
  } else if (full * KBK_CHUNK_BYTES !== plain.length) {
    throw new Error("export step ended part-way through a chunk");
  }
  return sealed;
}

export const exportStep: StepWork = async (ctx: StepContext): Promise<StepResult> => {
  const { env, job } = ctx;
  const saved = job.cursor as Partial<ExportCursor>;
  if (saved.phase === "done") {
    return { cursor: job.cursor, writerState: job.writerState, counts: job.counts, done: true };
  }
  if (job.snapshotAt == null) throw new PermanentJobError("Backup snapshot is missing");

  let cursor: ExportCursor;
  let state: ExportWriterState;
  if (saved.phase === undefined) {
    // First step: open the upload; the header goes in front of the first part.
    const upload = await env.MEDIA_BUCKET.createMultipartUpload(job.r2Key, {
      httpMetadata: { contentType: "application/octet-stream" },
    });
    cursor = start("tables");
    state = {
      membersJson: typeof job.writerState.membersJson === "string" ? job.writerState.membersJson : undefined,
      appVersion: pkg.version,
      zip: { offset: 0, open: null },
      chunkIndex: 0,
      carry: bytesToBase64(ctx.kbk.headerBytes),
      uploadId: upload.uploadId,
      parts: [],
      entryCount: 0,
      tableHash: null,
      tableRows: 0,
      fileSha: null,
      tables: [],
      docTotals: { count: 0, bytes: 0 },
    };
  } else {
    cursor = { ...(saved as ExportCursor) };
    state = structuredClone(job.writerState) as ExportWriterState;
  }

  const run = new ExportRun(ctx, cursor, state);
  await run.fill(EXPORT_PART_TARGET_BYTES);
  const done = run.cursor.phase === "done";

  const plain = run.takePlaintext();
  const sealed = await sealRange(ctx, plain, state.chunkIndex, done);
  const encrypted = concat([base64ToBytes(state.carry), ...sealed]);
  state.chunkIndex += sealed.length;

  const upload = env.MEDIA_BUCKET.resumeMultipartUpload(job.r2Key, state.uploadId);
  // Every part but the last is exactly EXPORT_PART_BYTES; a redone step re-uploads the same
  // bytes under the same part number.
  let o = 0;
  const uploadParts = async (until: number) => {
    while (o < until) {
      const end = Math.min(o + EXPORT_PART_BYTES, until);
      const part = await upload.uploadPart(state.parts.length + 1, encrypted.subarray(o, end));
      state.parts.push({ partNumber: part.partNumber, etag: part.etag });
      o = end;
    }
  };

  if (!done) {
    if (encrypted.length < EXPORT_PART_BYTES) throw new Error("export step produced less than a part");
    await uploadParts(EXPORT_PART_BYTES);
    state.carry = bytesToBase64(encrypted.subarray(o));
  } else {
    // A previous attempt may have completed the upload before crashing: then the object is there.
    if (!(await env.MEDIA_BUCKET.head(job.r2Key))) {
      await uploadParts(encrypted.length);
      await upload.complete(state.parts);
    }
    state.carry = "";
  }

  return {
    cursor: run.cursor as unknown as Record<string, any>,
    writerState: state as unknown as Record<string, any>,
    counts: run.counts,
    entries: run.newEntries,
    done,
  };
};
