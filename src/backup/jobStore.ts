// Durable Object SQL for backup/restore jobs, their zip entries, the objects
// they touched, and the point-in-time snapshot tables. Every function takes the
// DO's `SqlStorage` so it can be tested without the full Durable Object.

import {
  INCLUDED_TABLES,
  decodeCell,
  encodeCell,
  isAllowedSetting,
  redactSetting,
  type JsonCell,
  type SqlValue,
} from "./format";
import type { ZipEntry } from "./zip";

/** Another job is already uploading, snapshotting or running. The route turns this into a 409. */
export class JobBusyError extends Error {
  constructor(message = "another backup or restore is already in progress") {
    super(message);
    this.name = new.target.name;
  }
}

export type JobKind = "export" | "import";
export type JobStatus = "uploading" | "snapshotting" | "running" | "ready" | "failed" | "expired";

export interface ZipEntryRow extends ZipEntry {
  seq: number;
  sha256: string | null;
}

export interface BackupJob {
  id: string;
  familyId: string;
  kind: JobKind;
  status: JobStatus;
  step: number;
  // `any` (not `unknown`): Workers RPC types collapse a BackupJob with unknown fields to `never`.
  cursor: Record<string, any>;
  writerState: Record<string, any>;
  /** Progress numbers, and for an import the report (some entries are lists of names). */
  counts: Record<string, any>;
  attempts: number;
  stalls: number;
  heartbeatAt: number;
  wrappedFileKey: string | null;
  /** base64 of the `.kbk` header bytes */
  kbkHeader: string | null;
  r2Key: string;
  createdBy: string;
  notifyRecipient: string;
  error: string | null;
  createdAt: number;
  snapshotAt: number | null;
  expiresAt: number | null;
}

export interface JobObject {
  kind: string;
  ref: string;
  detail: string | null;
}

const JOB_ID_PATTERN = /^bk_[a-z0-9]{12}$/;
const ACTIVE = "('uploading','snapshotting','running')";

function assertJobId(jobId: string): void {
  if (!JOB_ID_PATTERN.test(jobId)) throw new Error("invalid backup job id");
}

function snapshotTableName(jobId: string, table: string): string {
  assertJobId(jobId);
  if (table !== "settings" && !INCLUDED_TABLES.includes(table)) {
    throw new Error(`table not in backups: ${table}`);
  }
  return `"_bk_${jobId}_${table}"`;
}

export function ensureBackupSchema(sql: SqlStorage): void {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS backup_jobs (
      id TEXT PRIMARY KEY,
      family_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      status TEXT NOT NULL,
      step INTEGER NOT NULL DEFAULT 0,
      cursor TEXT NOT NULL DEFAULT '{}',
      writer_state TEXT NOT NULL DEFAULT '{}',
      counts TEXT NOT NULL DEFAULT '{}',
      attempts INTEGER NOT NULL DEFAULT 0,
      stalls INTEGER NOT NULL DEFAULT 0,
      heartbeat_at INTEGER NOT NULL,
      wrapped_file_key TEXT,
      kbk_header TEXT,
      r2_key TEXT NOT NULL,
      created_by TEXT NOT NULL,
      notify_recipient TEXT NOT NULL,
      error TEXT,
      created_at INTEGER NOT NULL,
      snapshot_at INTEGER,
      expires_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS backup_job_entries (
      job_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      name TEXT NOT NULL,
      header_offset INTEGER NOT NULL,
      crc INTEGER NOT NULL,
      size INTEGER NOT NULL,
      sha256 TEXT,
      PRIMARY KEY (job_id, seq)
    );
    CREATE TABLE IF NOT EXISTS backup_job_objects (
      job_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      ref TEXT NOT NULL,
      detail TEXT
    );
    CREATE INDEX IF NOT EXISTS backup_job_objects_by_ref ON backup_job_objects (job_id, kind, ref);
  `);
}

interface JobRow extends Record<string, SqlStorageValue> {
  id: string;
  family_id: string;
  kind: string;
  status: string;
  step: number;
  cursor: string;
  writer_state: string;
  counts: string;
  attempts: number;
  stalls: number;
  heartbeat_at: number;
  wrapped_file_key: string | null;
  kbk_header: string | null;
  r2_key: string;
  created_by: string;
  notify_recipient: string;
  error: string | null;
  created_at: number;
  snapshot_at: number | null;
  expires_at: number | null;
}

function rowToJob(r: JobRow): BackupJob {
  return {
    id: r.id,
    familyId: r.family_id,
    kind: r.kind as JobKind,
    status: r.status as JobStatus,
    step: r.step,
    cursor: JSON.parse(r.cursor),
    writerState: JSON.parse(r.writer_state),
    counts: JSON.parse(r.counts),
    attempts: r.attempts,
    stalls: r.stalls,
    heartbeatAt: r.heartbeat_at,
    wrappedFileKey: r.wrapped_file_key,
    kbkHeader: r.kbk_header,
    r2Key: r.r2_key,
    createdBy: r.created_by,
    notifyRecipient: r.notify_recipient,
    error: r.error,
    createdAt: r.created_at,
    snapshotAt: r.snapshot_at,
    expiresAt: r.expires_at,
  };
}

/**
 * True while a job is uploading, snapshotting or running, or a failed import still has to be rolled
 * back: that rollback restores every table, so nothing new may start (or write) before it has run.
 */
export function hasActiveJob(sql: SqlStorage): boolean {
  return (
    sql.exec(`SELECT 1 FROM backup_jobs WHERE status IN ${ACTIVE} LIMIT 1`).toArray().length > 0 ||
    hasRollbackPending(sql)
  );
}

/**
 * Whether a restore is writing into the household right now: an import that is running and has
 * emptied it (prepare) but not yet finished. Briefings and reminders wait until it is done.
 */
export function isImportWriting(sql: SqlStorage): boolean {
  return (
    sql
      .exec(
        `SELECT 1 FROM backup_jobs j WHERE j.kind = 'import' AND j.status = 'running'
           AND EXISTS (SELECT 1 FROM backup_job_objects o WHERE o.job_id = j.id AND o.kind = 'prepared') LIMIT 1`,
      )
      .toArray().length > 0
  );
}

/** Whether some failed import emptied the household and hasn't been rolled back yet. */
export function hasRollbackPending(sql: SqlStorage): boolean {
  return sql.exec(`${AWAITING_ROLLBACK} LIMIT 1`).toArray().length > 0;
}

export function createJob(
  sql: SqlStorage,
  input: {
    id: string;
    familyId: string;
    kind: JobKind;
    status: "uploading" | "running";
    r2Key: string;
    createdBy: string;
    notifyRecipient: string;
    wrappedFileKey?: string;
    kbkHeader?: string;
    /** Initial writer state, e.g. the export route's `{ membersJson }`. */
    writerState?: Record<string, any>;
  },
  nowMs: number,
): BackupJob {
  assertJobId(input.id);
  if (hasActiveJob(sql)) throw new JobBusyError();
  sql.exec(
    `INSERT INTO backup_jobs (id, family_id, kind, status, heartbeat_at, wrapped_file_key, kbk_header,
       r2_key, created_by, notify_recipient, created_at, writer_state)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    input.id,
    input.familyId,
    input.kind,
    input.status,
    nowMs,
    input.wrappedFileKey ?? null,
    input.kbkHeader ?? null,
    input.r2Key,
    input.createdBy,
    input.notifyRecipient,
    nowMs,
    JSON.stringify(input.writerState ?? {}),
  );
  return getJob(sql, input.id)!;
}

export function getJob(sql: SqlStorage, id: string): BackupJob | null {
  const rows = sql.exec<JobRow>("SELECT * FROM backup_jobs WHERE id = ?", id).toArray();
  const row = rows[0];
  return row ? rowToJob(row) : null;
}

/** The household's newest jobs, newest first. */
export function listRecentJobs(sql: SqlStorage, limit: number): BackupJob[] {
  return sql
    .exec<JobRow>("SELECT * FROM backup_jobs ORDER BY created_at DESC, rowid DESC LIMIT ?", limit)
    .toArray()
    .map(rowToJob);
}

/**
 * Advances a job from `step` to `step + 1` exactly once. A replay (queue
 * redelivery) finds `step` already moved, changes nothing and returns false.
 *
 * A step that finishes clears the job's stall count: only stalls in a row fail a job.
 *
 * The entries and the step move commit together in one `transactionSync`: a
 * throw part-way rolls everything back. INSERT OR REPLACE keeps a replay from
 * duplicating entries.
 */
export function finishStep(
  storage: DurableObjectStorage,
  id: string,
  step: number,
  out: {
    cursor: Record<string, any>;
    writerState: Record<string, any>;
    counts: Record<string, any>;
    entries?: ZipEntryRow[];
  },
  nowMs: number,
): boolean {
  const sql = storage.sql;
  return storage.transactionSync(() => {
    const current = sql
      .exec("SELECT 1 FROM backup_jobs WHERE id = ? AND step = ? AND status = 'running'", id, step)
      .toArray();
    if (current.length === 0) return false;
    for (const e of out.entries ?? []) {
      sql.exec(
        `INSERT OR REPLACE INTO backup_job_entries (job_id, seq, name, header_offset, crc, size, sha256)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        id,
        e.seq,
        e.name,
        e.headerOffset,
        e.crc,
        e.size,
        e.sha256,
      );
    }
    sql.exec(
      `UPDATE backup_jobs SET step = step + 1, attempts = 0, stalls = 0, heartbeat_at = ?,
         cursor = ?, writer_state = ?, counts = ?
       WHERE id = ? AND step = ? AND status = 'running'`,
      nowMs,
      JSON.stringify(out.cursor),
      JSON.stringify(out.writerState),
      JSON.stringify(out.counts),
      id,
      step,
    );
    return true;
  });
}

export function recordFailedAttempt(sql: SqlStorage, id: string): number {
  sql.exec("UPDATE backup_jobs SET attempts = attempts + 1 WHERE id = ?", id);
  const rows = sql.exec<{ attempts: number }>("SELECT attempts FROM backup_jobs WHERE id = ?", id).toArray();
  return rows[0]?.attempts ?? 0;
}

/** Only changes a job that is still active, so a late call can't revive or overwrite a finished job. Returns whether it changed one. */
export function markFailed(sql: SqlStorage, id: string, reason: string): boolean {
  const cursor = sql.exec(
    `UPDATE backup_jobs SET status = 'failed', error = ?, wrapped_file_key = NULL WHERE id = ? AND status IN ${ACTIVE}`,
    reason,
    id,
  );
  return cursor.rowsWritten > 0;
}

/** Fails a restore upload that is still taking parts; false when it is anything else by now. */
export function cancelUpload(sql: SqlStorage, id: string): boolean {
  const cursor = sql.exec(
    `UPDATE backup_jobs SET status = 'failed', error = 'Upload cancelled', wrapped_file_key = NULL
     WHERE id = ? AND kind = 'import' AND status = 'uploading'`,
    id,
  );
  return cursor.rowsWritten > 0;
}

/** Like markFailed: only changes a job that is still active. */
export function markReady(sql: SqlStorage, id: string, expiresAt: number): boolean {
  const cursor = sql.exec(
    `UPDATE backup_jobs SET status = 'ready', expires_at = ?, wrapped_file_key = NULL WHERE id = ? AND status IN ${ACTIVE}`,
    expiresAt,
    id,
  );
  return cursor.rowsWritten > 0;
}

/** A finished backup the admin deleted (or that aged out). Only a `ready` job can expire. */
export function markExpired(sql: SqlStorage, id: string): boolean {
  const cursor = sql.exec("UPDATE backup_jobs SET status = 'expired' WHERE id = ? AND status = 'ready'", id);
  return cursor.rowsWritten > 0;
}

/**
 * Copies every included table, and the allow-listed (redacted) settings, into
 * `_bk_<jobId>_*` tables inside one synchronous transaction, so the copy is the
 * exact state at this instant. Settings come from the synchronous KV API
 * (`storage.kv`), so there is no await between the reads and the copy.
 */
export function takeSnapshot(sql: SqlStorage, storage: DurableObjectStorage, jobId: string): number {
  assertJobId(jobId);
  return storage.transactionSync(() => copySnapshot(sql, storage, jobId));
}

/** takeSnapshot's body, for callers already inside a `transactionSync`. */
function copySnapshot(sql: SqlStorage, storage: DurableObjectStorage, jobId: string): number {
  // Idempotent: a queue redelivery must not copy (or fail) twice.
  const existing = sql
    .exec<{ snapshot_at: number | null }>("SELECT snapshot_at FROM backup_jobs WHERE id = ?", jobId)
    .toArray()[0]?.snapshot_at;
  if (existing != null) return existing;
  const snapshotAt = Date.now();
  for (const t of INCLUDED_TABLES) {
    const name = snapshotTableName(jobId, t);
    sql.exec(`CREATE TABLE ${name} AS SELECT rowid AS _rowid, * FROM "${t}"`);
    sql.exec(`CREATE INDEX "_bk_${jobId}_${t}__rowid" ON ${name} (_rowid)`);
  }
  const settings = snapshotTableName(jobId, "settings");
  sql.exec(`CREATE TABLE ${settings} (key TEXT NOT NULL, value TEXT NOT NULL)`);
  for (const [key, value] of storage.kv.list()) {
    if (!isAllowedSetting(key)) continue;
    sql.exec(`INSERT INTO ${settings} (key, value) VALUES (?, ?)`, key, JSON.stringify(redactSetting(key, value)));
  }
  sql.exec("UPDATE backup_jobs SET snapshot_at = ? WHERE id = ?", snapshotAt, jobId);
  return snapshotAt;
}

export function readSnapshotPage(
  sql: SqlStorage,
  jobId: string,
  table: string,
  afterRowid: number,
  limit: number,
): { columns: string[]; rows: { rowid: number; cells: JsonCell[] }[] } {
  const name = snapshotTableName(jobId, table);
  const order = table === "settings" ? "rowid" : "_rowid";
  const select = table === "settings" ? "rowid AS _rowid, *" : "*";
  const cursor = sql.exec(
    `SELECT ${select} FROM ${name} WHERE ${order} > ? ORDER BY ${order} LIMIT ?`,
    afterRowid,
    limit,
  );
  const columns = cursor.columnNames.slice(1);
  const rows = Array.from(cursor.raw<SqlValue[]>(), (r) => ({
    rowid: r[0] as number,
    cells: r.slice(1).map((v) => encodeCell(v)),
  }));
  return { columns, rows };
}

export function listSnapshotJobIds(sql: SqlStorage): string[] {
  const names = sql
    .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE '\\_bk\\_%' ESCAPE '\\'")
    .toArray()
    .map((r) => r.name);
  const ids = new Set<string>();
  for (const n of names) {
    const m = /^_bk_(bk_[a-z0-9]{12})_/.exec(n);
    if (m?.[1]) ids.add(m[1]);
  }
  return [...ids].sort();
}

export function dropSnapshot(storage: DurableObjectStorage, jobId: string): void {
  assertJobId(jobId);
  const sql = storage.sql;
  const prefix = `_bk_${jobId}_`;
  const names = sql
    .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE '\\_bk\\_%' ESCAPE '\\'")
    .toArray()
    .map((r) => r.name)
    .filter((n) => n.startsWith(prefix));
  storage.transactionSync(() => {
    for (const n of names) sql.exec(`DROP TABLE "${n}"`);
  });
}

export function listEntries(sql: SqlStorage, jobId: string): ZipEntryRow[] {
  return sql
    .exec<{ seq: number; name: string; header_offset: number; crc: number; size: number; sha256: string | null }>(
      "SELECT seq, name, header_offset, crc, size, sha256 FROM backup_job_entries WHERE job_id = ? ORDER BY seq",
      jobId,
    )
    .toArray()
    .map((r) => ({
      seq: r.seq,
      name: r.name,
      headerOffset: r.header_offset,
      crc: r.crc,
      size: r.size,
      sha256: r.sha256,
    }));
}

/**
 * What a job touched, so a redone step and a rollback know it:
 * - `r2`: a document object an import wrote (`ref` the key, `detail` the document id);
 * - `portal_created` / `portal_relinked`: a sign-in an import created, or whose Person it changed
 *   (`ref` the email, `detail` the old link as `{"personId": …}`);
 * - `doc_outcome`: what an export saw at a document;
 * - `prepared`: the import emptied the household (its snapshot is what rollback restores);
 * - `rows_receipt`: the rows one import step inserted (`ref` the step), so a redo inserts nothing;
 * - `setting_written`: a setting the import wrote (`ref` the key);
 * - `rolled_back`: the import's rollback has finished;
 * - `rollback_failed`: one rollback attempt that failed (counted, to stop retrying every ten minutes);
 * - `notified`: a notice about the failed import was sent (`ref` `failed` or `stuck`), so it is sent once.
 *
 * `rolled_back` and `notified` outlive the rest of a job's bookkeeping, so a late caller neither
 * rolls the job back again nor repeats its notice.
 */
export type JobObjectKind =
  | "r2"
  | "portal_created"
  | "portal_relinked"
  | "doc_outcome"
  | "prepared"
  | "rows_receipt"
  | "setting_written"
  | "rolled_back"
  | "rollback_failed"
  | "notified";

export type DocOutcome = "ok" | "shredded";

/**
 * Records what an export saw when it first reached a document (`ref` = the snapshot rowid) and
 * returns the stored answer. The first write wins, so a redone step obeys the first outcome and
 * never seals different plaintext under a chunk index that may already be sealed. Synchronous,
 * so the check and the insert cannot interleave with another call.
 */
export function recordDocOutcome(sql: SqlStorage, jobId: string, docRowid: number, outcome: DocOutcome): DocOutcome {
  assertJobId(jobId);
  const ref = String(docRowid);
  const existing = sql
    .exec<{ detail: string | null }>(
      "SELECT detail FROM backup_job_objects WHERE job_id = ? AND kind = 'doc_outcome' AND ref = ? ORDER BY rowid LIMIT 1",
      jobId,
      ref,
    )
    .toArray()[0];
  if (existing) return existing.detail === "ok" ? "ok" : "shredded";
  addObject(sql, jobId, "doc_outcome", ref, outcome);
  return outcome;
}

export function addObject(sql: SqlStorage, jobId: string, kind: JobObjectKind, ref: string, detail?: string): void {
  sql.exec("INSERT INTO backup_job_objects (job_id, kind, ref, detail) VALUES (?, ?, ?, ?)", jobId, kind, ref, detail ?? null);
}

export function listObjects(sql: SqlStorage, jobId: string): JobObject[] {
  return sql
    .exec<{ kind: string; ref: string; detail: string | null }>(
      "SELECT kind, ref, detail FROM backup_job_objects WHERE job_id = ? ORDER BY rowid",
      jobId,
    )
    .toArray();
}

// ---- Watchdog and sweep queries ----

/** A `running` job is stalled when nothing has touched it for this long. */
export const STALL_AFTER_MS = 600_000;

/** Running jobs whose heartbeat is older than ten minutes. */
export function listStalledJobs(sql: SqlStorage, nowMs: number): BackupJob[] {
  return sql
    .exec<JobRow>("SELECT * FROM backup_jobs WHERE status = 'running' AND heartbeat_at < ? ORDER BY created_at", nowMs - STALL_AFTER_MS)
    .toArray()
    .map(rowToJob);
}

/**
 * Counts one more stall and returns the new total. The heartbeat moves to `nowMs` in the same
 * statement, so the next stall can only be counted a full stall window later.
 */
export function bumpStall(sql: SqlStorage, id: string, nowMs: number): number {
  sql.exec("UPDATE backup_jobs SET stalls = stalls + 1, heartbeat_at = ? WHERE id = ?", nowMs, id);
  return sql.exec<{ stalls: number }>("SELECT stalls FROM backup_jobs WHERE id = ?", id).toArray()[0]?.stalls ?? 0;
}

/** Ready jobs whose file has passed `expires_at`. */
export function listExpiredReadyJobs(sql: SqlStorage, nowMs: number): BackupJob[] {
  return sql
    .exec<JobRow>("SELECT * FROM backup_jobs WHERE status = 'ready' AND expires_at IS NOT NULL AND expires_at <= ?", nowMs)
    .toArray()
    .map(rowToJob);
}

/** Restore uploads created before `cutoffMs` that never finished. */
export function listStaleUploadingJobs(sql: SqlStorage, cutoffMs: number): BackupJob[] {
  return sql
    .exec<JobRow>("SELECT * FROM backup_jobs WHERE status = 'uploading' AND created_at < ?", cutoffMs)
    .toArray()
    .map(rowToJob);
}

// Bookkeeping rows (entries, objects) belong to a job while it works. Export rows are done with once
// the job is no longer active. An import's rows are what its rollback uses to undo what it wrote, so
// a failed import keeps them until it has been rolled back (or never emptied the household).
const AWAITING_ROLLBACK = `SELECT j.id FROM backup_jobs j WHERE j.kind = 'import' AND j.status = 'failed'
  AND EXISTS (SELECT 1 FROM backup_job_objects o WHERE o.job_id = j.id AND o.kind = 'prepared')
  AND NOT EXISTS (SELECT 1 FROM backup_job_objects o WHERE o.job_id = j.id AND o.kind = 'rolled_back')`;

const FINISHED_BOOKKEEPING_JOBS = `SELECT id FROM backup_jobs WHERE
  (kind = 'export' AND status NOT IN ${ACTIVE})
  OR (kind = 'import' AND status IN ('ready','expired'))
  OR (kind = 'import' AND status = 'failed' AND id NOT IN (${AWAITING_ROLLBACK}))`;

/** Failed imports that emptied the household and haven't been rolled back yet. */
export function listImportsAwaitingRollback(sql: SqlStorage): string[] {
  return sql.exec<{ id: string }>(`${AWAITING_ROLLBACK} ORDER BY j.created_at`).toArray().map((r) => r.id);
}

export function deleteFinishedBookkeeping(sql: SqlStorage): void {
  sql.exec(`DELETE FROM backup_job_entries WHERE job_id IN (${FINISHED_BOOKKEEPING_JOBS})`);
  sql.exec(
    `DELETE FROM backup_job_objects WHERE job_id IN (${FINISHED_BOOKKEEPING_JOBS}) AND kind NOT IN ('rolled_back', 'notified')`,
  );
}

/** Failed rollback attempts after which the retry drops to the daily sweep and the admin is told. */
export const MAX_ROLLBACK_FAILURES = 6;

/** Counts one failed rollback attempt of an import and returns the total so far. */
export function recordRollbackFailure(sql: SqlStorage, jobId: string): number {
  assertJobId(jobId);
  addObject(sql, jobId, "rollback_failed", jobId);
  return rollbackFailures(sql, jobId);
}

export function rollbackFailures(sql: SqlStorage, jobId: string): number {
  return (
    sql
      .exec<{ n: number }>("SELECT COUNT(*) AS n FROM backup_job_objects WHERE job_id = ? AND kind = 'rollback_failed'", jobId)
      .toArray()[0]?.n ?? 0
  );
}

/**
 * Whether a pending rollback should be retried on the ten-minute cadence: some failed import still
 * to roll back has failed fewer than MAX_ROLLBACK_FAILURES times. Past that, the daily sweep retries.
 */
export function hasRollbackRetryDue(sql: SqlStorage): boolean {
  return (
    sql
      .exec(
        `${AWAITING_ROLLBACK} AND (SELECT COUNT(*) FROM backup_job_objects o WHERE o.job_id = j.id AND o.kind = 'rollback_failed') < ? LIMIT 1`,
        MAX_ROLLBACK_FAILURES,
      )
      .toArray().length > 0
  );
}

/**
 * Claims the right to send one notice about a job (`what` names which). True only the first time,
 * so a notice is sent once whoever gets there first. Synchronous: the check and the record can't interleave.
 */
export function claimNotice(sql: SqlStorage, jobId: string, what: "failed" | "stuck"): boolean {
  assertJobId(jobId);
  if (findObject(sql, jobId, "notified", what)) return false;
  addObject(sql, jobId, "notified", what);
  return true;
}

/** What one rollback attempt came to: it ran to the end, there was nothing (more) to undo, or it failed. */
export type RollbackResult = "done" | "nothing" | "error";

export function listActiveJobs(sql: SqlStorage): BackupJob[] {
  return sql.exec<JobRow>(`SELECT * FROM backup_jobs WHERE status IN ${ACTIVE}`).toArray().map(rowToJob);
}

// ---- Restore uploads ----

/** Tables that must be empty before a restore; nodes may hold only Person rows. */
const RESTORE_EMPTY_TABLES: readonly [string, string][] = [
  ["calendar_events", "calendar events"],
  ["todos", "to-dos"],
  ["shopping_items", "shopping items"],
  ["reminders", "reminders"],
  ["conversation_messages", "chat messages"],
];

/** A restore only goes into a household with no data of its own yet (people are allowed). */
export function isHouseholdEmptyForRestore(sql: SqlStorage): { empty: boolean; reason?: string } {
  for (const [table, what] of RESTORE_EMPTY_TABLES) {
    // The app's own backup and restore notices (e.g. "Your restore didn't finish") don't count,
    // or a failed restore would block the next try.
    const own = table === "conversation_messages" ? " WHERE id NOT LIKE 'backup:%'" : "";
    if (sql.exec(`SELECT 1 FROM "${table}"${own} LIMIT 1`).toArray().length > 0) {
      return { empty: false, reason: `The household already has ${what}.` };
    }
  }
  if (sql.exec("SELECT 1 FROM nodes WHERE type <> 'Person' LIMIT 1").toArray().length > 0) {
    return { empty: false, reason: "The household already has things in its brain." };
  }
  return { empty: true };
}

export interface UploadPart {
  partNumber: number;
  etag: string;
  size: number;
}

/** Edits the writer state of a restore upload that is still taking parts. Synchronous, so it can't interleave. */
function editUpload(sql: SqlStorage, id: string, edit: (ws: Record<string, any>) => void): boolean {
  const row = sql
    .exec<{ writer_state: string }>(
      "SELECT writer_state FROM backup_jobs WHERE id = ? AND kind = 'import' AND status = 'uploading'",
      id,
    )
    .toArray()[0];
  if (!row) return false;
  const ws = JSON.parse(row.writer_state) as Record<string, any>;
  if (ws.completed) return false;
  edit(ws);
  sql.exec("UPDATE backup_jobs SET writer_state = ? WHERE id = ?", JSON.stringify(ws), id);
  return true;
}

/** Records (or replaces) one uploaded part. False when the job isn't an open restore upload. */
export function recordUploadPart(sql: SqlStorage, id: string, part: UploadPart): boolean {
  return editUpload(sql, id, (ws) => {
    const parts = (Array.isArray(ws.parts) ? ws.parts : []) as UploadPart[];
    ws.parts = [...parts.filter((p) => p.partNumber !== part.partNumber), part].sort((a, b) => a.partNumber - b.partNumber);
  });
}

/** Marks the upload finished: no more parts are taken. */
export function markUploadComplete(sql: SqlStorage, id: string, size: number): boolean {
  return editUpload(sql, id, (ws) => {
    ws.completed = true;
    ws.size = size;
  });
}

/**
 * Moves a finished restore upload to `running` with the job's wrapped file key and header, ready
 * for step 0. False when the job isn't a finished upload (so a second click can't start it twice).
 */
export function beginImport(sql: SqlStorage, id: string, wrappedFileKey: string, kbkHeader: string, nowMs: number): boolean {
  const row = sql
    .exec<{ writer_state: string }>(
      "SELECT writer_state FROM backup_jobs WHERE id = ? AND kind = 'import' AND status = 'uploading'",
      id,
    )
    .toArray()[0];
  if (!row || !(JSON.parse(row.writer_state) as Record<string, any>).completed) return false;
  sql.exec(
    `UPDATE backup_jobs SET status = 'running', step = 0, attempts = 0, heartbeat_at = ?, cursor = '{}',
       wrapped_file_key = ?, kbk_header = ?
     WHERE id = ? AND status = 'uploading'`,
    nowMs,
    wrappedFileKey,
    kbkHeader,
    id,
  );
  return true;
}

// ---- Restore writes ----
//
// Every write an import step makes goes through one of these, each first checking that the job is
// still running the step that asks (a stale or duplicate delivery, or a write landing after the job
// failed, changes nothing and reports `stale`).

export type Stale = { ok: false; stale: true };
export const ROLLBACK_PENDING = "An earlier restore is still being undone. Try again later.";
const STALE: Stale = { ok: false, stale: true };

function isCurrentStep(sql: SqlStorage, jobId: string, step: number): boolean {
  return (
    sql.exec("SELECT 1 FROM backup_jobs WHERE id = ? AND step = ? AND status = 'running' AND kind = 'import'", jobId, step).toArray()
      .length > 0
  );
}

function findObject(sql: SqlStorage, jobId: string, kind: JobObjectKind, ref?: string): JobObject | null {
  const rows =
    ref === undefined
      ? sql.exec<{ kind: string; ref: string; detail: string | null }>(
          "SELECT kind, ref, detail FROM backup_job_objects WHERE job_id = ? AND kind = ? ORDER BY rowid LIMIT 1",
          jobId,
          kind,
        )
      : sql.exec<{ kind: string; ref: string; detail: string | null }>(
          "SELECT kind, ref, detail FROM backup_job_objects WHERE job_id = ? AND kind = ? AND ref = ? ORDER BY rowid LIMIT 1",
          jobId,
          kind,
          ref,
        );
  return rows.toArray()[0] ?? null;
}

/**
 * The import's first write: re-checks that the household is still empty, records that the import
 * is about to change it, snapshots it (what rollback restores), then deletes every included row.
 * One transaction, so a household is never emptied without its snapshot and its `prepared` row.
 */
export function prepareImport(
  storage: DurableObjectStorage,
  jobId: string,
  step: number,
): { ok: true } | { ok: false; reason: string } | Stale {
  assertJobId(jobId);
  const sql = storage.sql;
  return storage.transactionSync(() => {
    if (!isCurrentStep(sql, jobId, step)) return STALE;
    if (!findObject(sql, jobId, "prepared")) {
      // An older failed import's rollback would put back its own snapshot over this restore.
      if (hasRollbackPending(sql)) return { ok: false as const, reason: ROLLBACK_PENDING };
      const check = isHouseholdEmptyForRestore(sql);
      if (!check.empty) return { ok: false as const, reason: check.reason ?? "Restore only works into an empty household." };
      addObject(sql, jobId, "prepared", jobId);
      copySnapshot(sql, storage, jobId);
    }
    for (const t of [...INCLUDED_TABLES].reverse()) sql.exec(`DELETE FROM "${t}"`);
    return { ok: true as const };
  });
}

export interface RowBatch {
  table: string;
  columns: string[];
  rows: JsonCell[][];
}

/** What one rows step inserted, and where it left off. Stored, so a redone step returns it unchanged. */
export interface RowsReceipt {
  /** Rows inserted per table. */
  rows: Record<string, number>;
  /** `dropped:<table>.<column>` → rows that carried a column the household doesn't have. */
  dropped: Record<string, number>;
  cursor: Record<string, any>;
}

class RowsRejected extends Error {
  constructor(readonly table: string) {
    super(`rows rejected for ${table}`);
  }
}

function tableColumns(sql: SqlStorage, table: string): Set<string> {
  return new Set(sql.exec<{ name: string }>(`PRAGMA table_info("${table}")`).toArray().map((c) => c.name));
}

/**
 * Inserts one step's rows in one transaction. Only columns the household's table has are written
 * (others are counted in `dropped`); missing columns take their defaults. Identifiers come only from
 * INCLUDED_TABLES and PRAGMA table_info; every value is a `?` parameter. A redone step finds its
 * receipt and inserts nothing. A row the table refuses (a constraint) reports the table as damaged.
 */
export type InsertRowsOutcome = { ok: true; receipt: RowsReceipt } | { ok: false; damaged: string } | Stale;

export function insertRows(
  storage: DurableObjectStorage,
  jobId: string,
  step: number,
  batches: RowBatch[],
  cursor: Record<string, any>,
): InsertRowsOutcome {
  assertJobId(jobId);
  const sql = storage.sql;
  try {
    return storage.transactionSync(() => {
      if (!isCurrentStep(sql, jobId, step)) return STALE;
      const done = findObject(sql, jobId, "rows_receipt", String(step));
      if (done) return { ok: true as const, receipt: JSON.parse(done.detail ?? "{}") as RowsReceipt };
      const receipt: RowsReceipt = { rows: {}, dropped: {}, cursor };
      const known = new Map<string, Set<string>>();
      for (const batch of batches) {
        const { table } = batch;
        if (!INCLUDED_TABLES.includes(table)) throw new Error(`table not in backups: ${table}`);
        if (!known.has(table)) known.set(table, tableColumns(sql, table));
        const target = known.get(table)!;
        const keep: number[] = [];
        batch.columns.forEach((c, i) => {
          if (target.has(c)) keep.push(i);
          else receipt.dropped[`dropped:${table}.${c}`] = (receipt.dropped[`dropped:${table}.${c}`] ?? 0) + batch.rows.length;
        });
        // A row with no column this household knows is left out (its columns are counted as dropped).
        if (keep.length === 0) continue;
        const statement = `INSERT OR REPLACE INTO "${table}" (${keep.map((i) => `"${batch.columns[i]}"`).join(", ")}) VALUES (${keep.map(() => "?").join(", ")})`;
        for (const row of batch.rows) {
          try {
            sql.exec(statement, ...keep.map((i) => decodeCell(row[i] ?? null)));
          } catch {
            throw new RowsRejected(table);
          }
        }
        receipt.rows[table] = (receipt.rows[table] ?? 0) + batch.rows.length;
      }
      addObject(sql, jobId, "rows_receipt", String(step), JSON.stringify(receipt));
      return { ok: true as const, receipt };
    });
  } catch (err) {
    if (err instanceof RowsRejected) return { ok: false, damaged: err.table };
    throw err;
  }
}

/**
 * Records, before the write happens, something an import step is about to write outside its tables
 * (an R2 object, a sign-in). The first record of a `(kind, ref)` wins and is returned, so a redone
 * step keeps the original `detail` (e.g. a sign-in's Person before it was relinked). Two different
 * documents claiming one key, or one document claiming two keys, is a `conflict`.
 */
export function recordImportWrite(
  sql: SqlStorage,
  jobId: string,
  step: number,
  kind: "r2" | "portal_created" | "portal_relinked",
  ref: string,
  detail: string | null,
): { ok: true; detail: string | null } | { ok: false; conflict: true } | Stale {
  assertJobId(jobId);
  if (!isCurrentStep(sql, jobId, step)) return STALE;
  const existing = findObject(sql, jobId, kind, ref);
  if (kind === "r2") {
    if (existing && existing.detail !== detail) return { ok: false, conflict: true };
    const other = sql
      .exec("SELECT 1 FROM backup_job_objects WHERE job_id = ? AND kind = 'r2' AND detail = ? AND ref <> ? LIMIT 1", jobId, detail, ref)
      .toArray();
    if (other.length > 0) return { ok: false, conflict: true };
  }
  if (existing) return { ok: true, detail: existing.detail };
  addObject(sql, jobId, kind, ref, detail ?? undefined);
  return { ok: true, detail };
}

/** Points a restored Document node at its new object. `missing` when no such Document was restored. */
export function repointDocument(
  sql: SqlStorage,
  jobId: string,
  step: number,
  docId: string,
  r2Key: string,
  dekVersion: number,
): "ok" | "missing" | "stale" {
  if (!isCurrentStep(sql, jobId, step)) return "stale";
  const row = sql.exec<{ props: string | null }>("SELECT props FROM nodes WHERE id = ? AND type = 'Document'", docId).toArray()[0];
  if (!row) return "missing";
  let props: Record<string, unknown>;
  try {
    const parsed = JSON.parse(row.props ?? "{}") as unknown;
    props = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    props = {};
  }
  props.r2_key = r2Key;
  props.dek_version = dekVersion;
  sql.exec("UPDATE nodes SET props = ? WHERE id = ? AND type = 'Document'", JSON.stringify(props), docId);
  return "ok";
}

/**
 * Marks a restored Document node whose file the backup didn't carry (its index line says
 * `shredded`) as shredded, the way the app's own shred does: no object key or DEK version, and the
 * shredded flags, so the app shows it as deleted. A node already marked keeps its first marks.
 */
export function markDocumentShredded(
  sql: SqlStorage,
  jobId: string,
  step: number,
  docId: string,
  actor: string,
  nowIso: string,
): "ok" | "missing" | "stale" {
  if (!isCurrentStep(sql, jobId, step)) return "stale";
  const row = sql.exec<{ props: string | null }>("SELECT props FROM nodes WHERE id = ? AND type = 'Document'", docId).toArray()[0];
  if (!row) return "missing";
  let props: Record<string, unknown>;
  try {
    const parsed = JSON.parse(row.props ?? "{}") as unknown;
    props = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    props = {};
  }
  delete props.r2_key;
  delete props.dek_version;
  if (props.shredded !== true) {
    props.shredded = true;
    props.shredded_at = nowIso;
    props.shredded_by = actor;
  }
  sql.exec("UPDATE nodes SET props = ? WHERE id = ? AND type = 'Document'", JSON.stringify(props), docId);
  return "ok";
}

export const AI_CONFIG_SETTING = "household_ai_config";

/**
 * Writes the bundle's settings, filtered again by the allow-list. The AI config (provider and models
 * only, never a key) is written only when the household has none. Each key is recorded before it is
 * written, so rollback puts back exactly the keys the import changed. Returns the keys written.
 */
export function writeImportSettings(
  storage: DurableObjectStorage,
  jobId: string,
  step: number,
  settings: Record<string, unknown>,
  actor: string,
  nowIso: string,
): { ok: true; written: string[] } | Stale {
  assertJobId(jobId);
  const sql = storage.sql;
  return storage.transactionSync(() => {
    if (!isCurrentStep(sql, jobId, step)) return STALE;
    const written: string[] = [];
    for (const [key, raw] of Object.entries(settings)) {
      if (!isAllowedSetting(key) || raw === undefined) continue;
      const recorded = findObject(sql, jobId, "setting_written", key) !== null;
      let value: unknown = raw;
      if (key === AI_CONFIG_SETTING) {
        if (!recorded && storage.kv.get(key) !== undefined) continue;
        const v = redactSetting(key, raw) as Record<string, unknown>;
        if (typeof v.provider !== "string" || typeof v.model !== "string") continue;
        value = { ...v, updatedAt: nowIso, updatedBy: actor };
      }
      if (!recorded) addObject(sql, jobId, "setting_written", key);
      storage.kv.put(key, value);
      written.push(key);
    }
    return { ok: true as const, written };
  });
}

/**
 * The SQL half of an import's rollback, in one transaction: puts every included table back as the
 * snapshot holds it (rowids too), restores or removes each setting the import wrote, and records
 * that the rollback is done. Does nothing when it has already run. A household that was never
 * emptied has nothing to restore.
 */
export function rollbackImportData(storage: DurableObjectStorage, jobId: string): void {
  assertJobId(jobId);
  const sql = storage.sql;
  storage.transactionSync(() => {
    if (findObject(sql, jobId, "rolled_back")) return;
    if (findObject(sql, jobId, "prepared")) {
      const columnsOf = (t: string) =>
        new Set(sql.exec<{ name: string }>(`PRAGMA table_info(${snapshotTableName(jobId, t)})`).toArray().map((c) => c.name));
      // The settings table is always made with the rest: without it, the snapshot itself is gone.
      if (columnsOf("settings").size === 0) throw new Error("restore snapshot is missing settings");
      // A table added to backups since the snapshot was taken has no copy: it was empty then
      // (this version didn't have it), so it is put back empty.
      const snapshots = new Map<string, Set<string>>();
      for (const t of INCLUDED_TABLES) snapshots.set(t, columnsOf(t));
      for (const t of [...INCLUDED_TABLES].reverse()) sql.exec(`DELETE FROM "${t}"`);
      for (const t of INCLUDED_TABLES) {
        const have = snapshots.get(t)!;
        if (have.size === 0) continue;
        const cols = [...tableColumns(sql, t)].filter((c) => have.has(c)).map((c) => `"${c}"`);
        sql.exec(
          `INSERT INTO "${t}" (rowid, ${cols.join(", ")}) SELECT _rowid, ${cols.join(", ")} FROM ${snapshotTableName(jobId, t)} ORDER BY _rowid`,
        );
      }
      const keys = sql
        .exec<{ ref: string }>("SELECT ref FROM backup_job_objects WHERE job_id = ? AND kind = 'setting_written'", jobId)
        .toArray()
        .map((r) => r.ref);
      for (const key of keys) {
        // The AI config was only ever written into a household that had none.
        const before =
          key === AI_CONFIG_SETTING
            ? undefined
            : sql.exec<{ value: string }>(`SELECT value FROM ${snapshotTableName(jobId, "settings")} WHERE key = ?`, key).toArray()[0];
        if (before) storage.kv.put(key, JSON.parse(before.value));
        else storage.kv.delete(key);
      }
    }
    addObject(sql, jobId, "rolled_back", jobId);
  });
}

/** Whether an import's rollback has already finished. */
export function isRolledBack(sql: SqlStorage, jobId: string): boolean {
  return findObject(sql, jobId, "rolled_back") !== null;
}

/** The Person link a `portal_relinked` record saved, or null. */
export function oldPersonId(detail: string | null): string | null {
  try {
    const parsed = JSON.parse(detail ?? "{}") as { personId?: unknown };
    return typeof parsed.personId === "string" && parsed.personId ? parsed.personId : null;
  } catch {
    return null;
  }
}
