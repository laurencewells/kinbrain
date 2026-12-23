// The Durable Object alarm's backup work, as plain functions over storage and env so they can be
// unit-tested. Each piece is independent: the DO runs them one by one, each in its own try/catch.

import type { KinbrainEnv } from "../env";
import {
  STALL_AFTER_MS,
  bumpStall,
  deleteFinishedBookkeeping,
  dropSnapshot,
  getJob,
  listExpiredReadyJobs,
  listImportsAwaitingRollback,
  listSnapshotJobIds,
  listStaleUploadingJobs,
  listStalledJobs,
  markExpired,
  markFailed,
  type BackupJob,
} from "./jobStore";
import type { JobMessage } from "./transport";

export const MAX_STALLS = 3;
export const SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const UPLOAD_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** Re-check an active job this long after its last heartbeat. */
export const WATCHDOG_INTERVAL_MS = STALL_AFTER_MS;

const MULTIPART_GONE = /not found|no such|does not exist|10024/i;

type Bucket = Pick<KinbrainEnv["MEDIA_BUCKET"], "delete" | "resumeMultipartUpload">;
export interface SweepEnv {
  MEDIA_BUCKET: Bucket;
  JOBS_QUEUE?: { send(msg: JobMessage): Promise<unknown> };
}

export function logSweepError(piece: string, err: unknown): void {
  console.error(JSON.stringify({ message: `backup sweep failed: ${piece}`, error: err instanceof Error ? err.message : String(err) }));
}

/** Aborts a job's multipart upload; an upload that is already gone is fine. */
export async function abortJobUpload(env: SweepEnv, job: BackupJob): Promise<void> {
  const uploadId = job.writerState?.uploadId;
  if (typeof uploadId !== "string" || !uploadId) return;
  try {
    await env.MEDIA_BUCKET.resumeMultipartUpload(job.r2Key, uploadId).abort();
  } catch (err) {
    if (!MULTIPART_GONE.test(err instanceof Error ? err.message : String(err))) throw err;
  }
}

/**
 * Re-sends the current step of each stalled job and counts the stall. The third stall fails the
 * job: its multipart upload is aborted and its snapshot dropped here, because the runner's hooks
 * only run for failures the runner saw. `onFailed` rolls an import back, then sends the notice and audit row.
 */
export async function runWatchdog(
  storage: DurableObjectStorage,
  env: SweepEnv,
  nowMs: number,
  onFailed: (job: BackupJob, reason: string) => Promise<void>,
): Promise<void> {
  // An import's snapshot is kept: its rollback (run from `onFailed`, or the alarm's rollback piece) reads it.
  const sql = storage.sql;
  for (const job of listStalledJobs(sql, nowMs)) {
    try {
      const stalls = bumpStall(sql, job.id, nowMs);
      if (stalls >= MAX_STALLS) {
        const reason = "Stopped responding";
        if (!markFailed(sql, job.id, reason)) continue;
        for (const [name, fn] of [
          ["abort upload", () => abortJobUpload(env, job)],
          ...(job.kind === "export" ? ([["drop snapshot", async () => dropSnapshot(storage, job.id)]] as const) : []),
          ["notify", () => onFailed(job, reason)],
        ] as const) {
          try {
            await fn();
          } catch (err) {
            logSweepError(`${name} ${job.id}`, err);
          }
        }
        continue;
      }
      if (!env.JOBS_QUEUE) {
        console.error(JSON.stringify({ message: "backup watchdog cannot re-send: JOBS_QUEUE is not bound", jobId: job.id }));
        continue;
      }
      await env.JOBS_QUEUE.send({ familyId: job.familyId, jobId: job.id, step: job.step });
    } catch (err) {
      logSweepError(`watchdog ${job.id}`, err);
    }
  }
}

/**
 * When the next alarm for backups should fire. Only a `running` job needs the short watchdog
 * cadence (ten minutes after its heartbeat). An `uploading` job needs one look at the 24 h mark.
 * A pending rollback is retried every ten minutes. Otherwise a daily sweep is enough.
 */
export function nextSweepMs(jobs: BackupJob[], nowMs: number, rollbackPending = false): number {
  // A failed import still to roll back blocks every new job: retry it on the watchdog cadence.
  let next = nowMs + (rollbackPending ? WATCHDOG_INTERVAL_MS : SWEEP_INTERVAL_MS);
  for (const job of jobs) {
    if (job.status === "running") {
      next = Math.min(next, Math.max(job.heartbeatAt + WATCHDOG_INTERVAL_MS, nowMs + 60_000));
    } else if (job.status === "uploading") {
      next = Math.min(next, Math.max(job.createdAt + UPLOAD_MAX_AGE_MS + 1000, nowMs + 60_000));
    }
  }
  return next;
}

/** Drops `_bk_` tables whose job is not active (and isn't a failed import still to roll back). */
export function sweepSnapshots(storage: DurableObjectStorage): void {
  const awaiting = new Set(listImportsAwaitingRollback(storage.sql));
  for (const id of listSnapshotJobIds(storage.sql)) {
    const job = getJob(storage.sql, id);
    if (job && (job.status === "uploading" || job.status === "snapshotting" || job.status === "running")) continue;
    // A failed import's snapshot is what its rollback reads: kept until the rollback has run.
    if (job?.kind === "import" && job.status === "failed" && awaiting.has(id)) continue;
    dropSnapshot(storage, id);
  }
}

/** Deletes the file of each ready backup past its expiry, then marks it expired. */
export async function sweepExpiredBackups(storage: DurableObjectStorage, env: SweepEnv, nowMs: number): Promise<void> {
  for (const job of listExpiredReadyJobs(storage.sql, nowMs)) {
    try {
      await env.MEDIA_BUCKET.delete(job.r2Key);
      markExpired(storage.sql, job.id);
    } catch (err) {
      logSweepError(`expire ${job.id}`, err);
    }
  }
}

/** Fails restore uploads older than a day, aborting the upload and removing what was stored. */
export async function sweepAbandonedUploads(storage: DurableObjectStorage, env: SweepEnv, nowMs: number): Promise<void> {
  for (const job of listStaleUploadingJobs(storage.sql, nowMs - UPLOAD_MAX_AGE_MS)) {
    try {
      await abortJobUpload(env, job);
      await env.MEDIA_BUCKET.delete(job.r2Key);
      markFailed(storage.sql, job.id, "Upload not finished");
    } catch (err) {
      logSweepError(`abandoned upload ${job.id}`, err);
    }
  }
}

export { deleteFinishedBookkeeping };
