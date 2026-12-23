// The export API under /api/mobile/backup/*: a fresh emailed code, start a job, poll it, and
// download the finished encrypted file. Admin only. The work itself runs on the jobs queue.

import type { Context, Hono } from "hono";
import type { KinbrainEnv } from "../env";
import type { FamilyPortalOptions } from "../portal/routes";
import { resolveFamilySession } from "../security/familySession";
import { consumeOtp, issueOtp, OtpRateLimitError, resolveOtpSender } from "../security/mobileAuth";
import { listPortalUsers, normalizePortalEmail } from "../security/routing";
import { bytesToBase64 } from "./base64";
import { createKbk, KBK_MAX_HEADER_BYTES, MIN_PASSPHRASE_LENGTH, openKbk, WrongPassphraseError, wrapFileKeyForJob } from "./cipher";
import { PermanentJobError } from "./errors";
import type { MemberRecord } from "./format";
import type { BackupJob, UploadPart } from "./jobStore";
import { abortJobUpload } from "./sweep";
import { queueTransport } from "./transport";

const ADMIN_ONLY = "Only a household admin can do that.";
const BUSY = "A backup or restore is already running.";
const NOT_SET_UP = "Backups aren't set up on this server.";
const NOT_EMPTY = "Restore only works into an empty household.";
const WRONG_PASSPHRASE = "That passphrase doesn't open this backup.";

/** Restore uploads come in parts of this size (the last may be shorter). */
export const RESTORE_PART_BYTES = 8 * 1024 * 1024;
const MAX_PARTS = 10_000;
/** 513 full parts is about 4 GiB, the largest zip a backup can hold. */
const MAX_RESTORE_PARTS = 513;
/** Longest passphrase accepted at restore; anything longer can't be one we made. */
const MAX_PASSPHRASE_CHARS = 1024;

function newJobId(): string {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  let id = "";
  const buf = new Uint8Array(1);
  while (id.length < 12) {
    crypto.getRandomValues(buf);
    if (buf[0]! < 252) id += chars[buf[0]! % 36];
  }
  return `bk_${id}`;
}

function two(n: number): string {
  return String(n).padStart(2, "0");
}

/** `YYYYMMDD-HHmm` in UTC. */
function stamp(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}${two(d.getUTCMonth() + 1)}${two(d.getUTCDate())}-${two(d.getUTCHours())}${two(d.getUTCMinutes())}`;
}

/** A single `bytes=start-end` or `bytes=start-` range; null when absent or not that form. */
function parseRange(header: string | undefined, size: number): { start: number; end: number } | "unsatisfiable" | null {
  const m = /^bytes=(\d+)-(\d*)$/.exec(header?.trim() ?? "");
  if (!m) return null;
  const start = Number(m[1]);
  const end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  if (start >= size || end < start) return "unsatisfiable";
  return { start, end };
}

export function registerBackupRoutes(api: Hono<{ Bindings: KinbrainEnv }>, options?: FamilyPortalOptions): void {
  const nowFn = options?.now ?? Date.now;

  async function adminSession(c: Context<{ Bindings: KinbrainEnv }>) {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return { error: c.json({ error: session.error }, session.status) } as const;
    if (session.role !== "admin") return { error: c.json({ error: ADMIN_ONLY }, 403) } as const;
    return { session } as const;
  }
  const stubFor = (env: KinbrainEnv, familyId: string) => env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName(familyId));

  api.post("/backup/code", async (c) => {
    const auth = await adminSession(c);
    if ("error" in auth) return auth.error;
    const email = normalizePortalEmail(auth.session.email);
    try {
      const sender = await resolveOtpSender(c.env, c.req.url, options?.emailSender);
      await issueOtp(c.env, { email, purpose: "backup", sender, nowMs: nowFn() });
    } catch (error) {
      if (error instanceof OtpRateLimitError) {
        return c.json({ error: "Too many codes requested. Try again later." }, 429);
      }
      console.error(
        JSON.stringify({ message: "backup code send failed", error: error instanceof Error ? error.message : String(error) }),
      );
      return c.json({ error: "Could not send the code right now. Try again shortly." }, 503);
    }
    return c.json({ ok: true });
  });

  api.post("/backup/export", async (c) => {
    const auth = await adminSession(c);
    if ("error" in auth) return auth.error;
    const { session } = auth;

    const body = (await c.req.json().catch(() => null)) as { code?: unknown; passphrase?: unknown } | null;
    const code = typeof body?.code === "string" ? body.code.trim() : "";
    const passphrase = typeof body?.passphrase === "string" ? body.passphrase : "";
    // Checked before the code is consumed, so a typo doesn't burn the emailed code.
    if ([...passphrase].length < MIN_PASSPHRASE_LENGTH) {
      return c.json({ error: `Choose a passphrase of at least ${MIN_PASSPHRASE_LENGTH} characters.` }, 400);
    }
    if (!/^\d{6}$/.test(code)) return c.json({ error: "Enter the 6-digit code." }, 400);

    // A busy household is refused before the code is spent or the key derivation runs; the
    // transactional create below is still the real guard.
    const stub = stubFor(c.env, session.familyId);
    if (await stub.backupHasActiveJob()) return c.json({ error: BUSY }, 409);
    // Without a queue nothing could run the job: refused before the code is spent or a job made.
    const queue = c.env.JOBS_QUEUE;
    if (!queue) return c.json({ error: NOT_SET_UP }, 503);

    const email = normalizePortalEmail(session.email);
    const outcome = await consumeOtp(c.env, { email, code, purpose: "backup", nowMs: nowFn() });
    if (outcome !== "ok") {
      return c.json({ error: outcome === "invalid" ? "Incorrect code. Check the email and try again." : "Code expired or invalid. Request a new code." }, 401);
    }

    const members: MemberRecord[] = (await listPortalUsers(c.env, session.familyId)).map((u) => ({
      email: u.email,
      role: u.role,
      ...(u.personId ? { personId: u.personId } : {}),
      ...(u.label ? { label: u.label } : {}),
      status: u.status,
    }));

    const kbk = await createKbk(passphrase);
    const id = newJobId();
    const started = await stub.backupStartJob(
      {
        id,
        familyId: session.familyId,
        kind: "export",
        status: "running",
        r2Key: `_backups/${session.familyId}/${id}.kbk`,
        createdBy: email,
        notifyRecipient: session.personId ?? `portal:${email}`,
        wrappedFileKey: await wrapFileKeyForJob(c.env, kbk.fileKey),
        kbkHeader: bytesToBase64(kbk.headerBytes),
        writerState: { membersJson: JSON.stringify(members) },
      },
      nowFn(),
    );
    if (!started.ok) return c.json({ error: BUSY }, 409);

    try {
      const snapshotAt = await stub.backupTakeSnapshot(id);
      await stub.recordAudit(email, "backup.export.start", id, JSON.stringify({ snapshotAt }));
      await queueTransport(queue).send({ familyId: session.familyId, jobId: id, step: 0 });
    } catch (err) {
      await stub.backupMarkFailed(id, "The backup couldn't be started.");
      await stub.backupDropSnapshot(id);
      throw err;
    }
    return c.json({ jobId: id }, 202);
  });

  async function loadJob(c: Context<{ Bindings: KinbrainEnv }>, familyId: string): Promise<BackupJob | null> {
    const job = (await stubFor(c.env, familyId).backupGetJob(c.req.param("id")!)) as unknown as BackupJob | null;
    return job && job.familyId === familyId ? job : null;
  }

  /** The household's own restore upload that is still taking parts, or an error response. */
  async function openUpload(c: Context<{ Bindings: KinbrainEnv }>, familyId: string) {
    const job = await loadJob(c, familyId);
    if (!job || job.kind !== "import") return { error: c.json({ error: "Not found." }, 404) } as const;
    if (job.status !== "uploading" || job.writerState.completed || typeof job.writerState.uploadId !== "string") {
      return { error: c.json({ error: "This upload is already finished." }, 409) } as const;
    }
    return { job, uploadId: job.writerState.uploadId as string } as const;
  }

  // ---- Restore: upload the `.kbk` in parts, then start the import with a fresh code ----

  api.post("/backup/uploads", async (c) => {
    const auth = await adminSession(c);
    if ("error" in auth) return auth.error;
    const { session } = auth;
    const stub = stubFor(c.env, session.familyId);
    if (await stub.backupHasActiveJob()) return c.json({ error: BUSY }, 409);
    if (!(await stub.backupIsEmptyForRestore()).empty) return c.json({ error: NOT_EMPTY }, 409);

    const email = normalizePortalEmail(session.email);
    const id = newJobId();
    const r2Key = `_restore/${session.familyId}/${id}.kbk`;
    const upload = await c.env.MEDIA_BUCKET.createMultipartUpload(r2Key, {
      httpMetadata: { contentType: "application/octet-stream" },
    });
    const started = await stub.backupStartJob(
      {
        id,
        familyId: session.familyId,
        kind: "import",
        status: "uploading",
        r2Key,
        createdBy: email,
        notifyRecipient: session.personId ?? `portal:${email}`,
        writerState: { uploadId: upload.uploadId, parts: [] },
      },
      nowFn(),
    );
    if (!started.ok) {
      await upload.abort().catch(() => {});
      return c.json({ error: BUSY }, 409);
    }
    return c.json({ jobId: id, partBytes: RESTORE_PART_BYTES });
  });

  api.put("/backup/uploads/:id/parts/:n", async (c) => {
    const auth = await adminSession(c);
    if ("error" in auth) return auth.error;
    const nText = c.req.param("n") ?? "";
    const n = /^\d{1,5}$/.test(nText) ? Number(nText) : NaN;
    if (!(n >= 1 && n <= MAX_PARTS)) return c.json({ error: `Part numbers run from 1 to ${MAX_PARTS}.` }, 400);
    if (n > MAX_RESTORE_PARTS) return c.json({ error: "This backup is too large to restore." }, 413);
    // The size is known before the body is read, so an oversized part is never buffered.
    const lengthHeader = c.req.header("content-length") ?? "";
    if (!/^\d+$/.test(lengthHeader)) return c.json({ error: "Send each part with its Content-Length." }, 411);
    const declared = Number(lengthHeader);
    if (declared > RESTORE_PART_BYTES) return c.json({ error: "That part is too big." }, 413);
    if (declared === 0) return c.json({ error: "That part is empty." }, 400);

    const open = await openUpload(c, auth.session.familyId);
    if ("error" in open) return open.error;
    const body = new Uint8Array(await c.req.arrayBuffer());
    if (body.length !== declared) return c.json({ error: "That part didn't arrive whole." }, 400);

    const part = await c.env.MEDIA_BUCKET.resumeMultipartUpload(open.job.r2Key, open.uploadId).uploadPart(n, body);
    const recorded: UploadPart = { partNumber: part.partNumber, etag: part.etag, size: body.length };
    if (!(await stubFor(c.env, auth.session.familyId).backupRecordUploadPart(open.job.id, recorded))) {
      return c.json({ error: "This upload is already finished." }, 409);
    }
    return c.json({ etag: part.etag });
  });

  api.post("/backup/uploads/:id/complete", async (c) => {
    const auth = await adminSession(c);
    if ("error" in auth) return auth.error;
    const open = await openUpload(c, auth.session.familyId);
    if ("error" in open) return open.error;
    const parts = ((open.job.writerState.parts ?? []) as UploadPart[]).slice().sort((a, b) => a.partNumber - b.partNumber);
    // Parts 1..k with none missing, and every part but the last a full part.
    const whole =
      parts.length > 0 &&
      parts.every((p, i) => p.partNumber === i + 1 && (i === parts.length - 1 || p.size === RESTORE_PART_BYTES));
    if (!whole) return c.json({ error: "Some parts of the upload are missing or the wrong size." }, 400);

    let object: R2Object;
    try {
      object = await c.env.MEDIA_BUCKET.resumeMultipartUpload(open.job.r2Key, open.uploadId).complete(
        parts.map((p) => ({ partNumber: p.partNumber, etag: p.etag })),
      );
    } catch (err) {
      console.error(
        JSON.stringify({ message: "restore upload complete failed", jobId: open.job.id, error: err instanceof Error ? err.message : String(err) }),
      );
      return c.json({ error: "The upload didn't finish cleanly. Please upload the file again." }, 400);
    }
    if (!(await stubFor(c.env, auth.session.familyId).backupMarkUploadComplete(open.job.id, object.size))) {
      return c.json({ error: "This upload is already finished." }, 409);
    }
    return c.json({ ok: true, size: object.size });
  });

  api.post("/backup/import", async (c) => {
    const auth = await adminSession(c);
    if ("error" in auth) return auth.error;
    const { session } = auth;

    const body = (await c.req.json().catch(() => null)) as { jobId?: unknown; code?: unknown; passphrase?: unknown } | null;
    const jobId = typeof body?.jobId === "string" ? body.jobId : "";
    const code = typeof body?.code === "string" ? body.code.trim() : "";
    const passphrase = typeof body?.passphrase === "string" ? body.passphrase : "";
    if (passphrase.length === 0 || [...passphrase].length > MAX_PASSPHRASE_CHARS) {
      return c.json({ error: "Enter the backup's passphrase." }, 400);
    }
    if (!/^\d{6}$/.test(code)) return c.json({ error: "Enter the 6-digit code." }, 400);
    if (!c.env.JOBS_QUEUE) return c.json({ error: NOT_SET_UP }, 503);

    const stub = stubFor(c.env, session.familyId);
    const job = /^bk_[a-z0-9]{12}$/.test(jobId) ? ((await stub.backupGetJob(jobId)) as unknown as BackupJob | null) : null;
    if (!job || job.familyId !== session.familyId || job.kind !== "import") return c.json({ error: "Not found." }, 404);
    if (job.status !== "uploading" || !job.writerState.completed) {
      return c.json({ error: "This restore can't be started: finish uploading the backup first." }, 409);
    }

    const email = normalizePortalEmail(session.email);
    const outcome = await consumeOtp(c.env, { email, code, purpose: "backup", nowMs: nowFn() });
    if (outcome !== "ok") {
      return c.json({ error: outcome === "invalid" ? "Incorrect code. Check the email and try again." : "Code expired or invalid. Request a new code." }, 401);
    }

    const head = await c.env.MEDIA_BUCKET.head(job.r2Key);
    if (!head) return c.json({ error: "The uploaded backup is no longer available." }, 404);
    const prefix = await c.env.MEDIA_BUCKET.get(job.r2Key, {
      range: { offset: 0, length: Math.min(head.size, KBK_MAX_HEADER_BYTES) },
    });
    if (!prefix) return c.json({ error: "The uploaded backup is no longer available." }, 404);
    let kbk;
    try {
      kbk = await openKbk(passphrase, new Uint8Array(await prefix.arrayBuffer()));
    } catch (err) {
      // A wrong passphrase leaves the upload in place, so the admin can try again.
      if (err instanceof WrongPassphraseError) return c.json({ error: WRONG_PASSPHRASE }, 400);
      if (err instanceof PermanentJobError) {
        // No passphrase can open this file: end the restore so the household can upload another.
        await stub.backupMarkFailed(job.id, "Not a Kinbrain backup");
        await c.env.MEDIA_BUCKET.delete(job.r2Key);
        return c.json({ error: "This file isn't a Kinbrain backup." }, 400);
      }
      throw err;
    }

    const begun = await stub.backupBeginImport(
      job.id,
      await wrapFileKeyForJob(c.env, kbk.fileKey),
      bytesToBase64(kbk.headerBytes),
      nowFn(),
    );
    if (!begun) return c.json({ error: "This restore has already started." }, 409);
    try {
      await stub.recordAudit(email, "backup.import.start", job.id, JSON.stringify({ size: head.size }));
      await queueTransport(c.env.JOBS_QUEUE).send({ familyId: session.familyId, jobId: job.id, step: 0 });
    } catch (err) {
      await stub.backupMarkFailed(job.id, "The restore couldn't be started.");
      throw err;
    }
    return c.json({ jobId: job.id }, 202);
  });

  /** A job as the app sees it. A ready export past its expiry shows as `expired`. */
  function jobJson(job: BackupJob) {
    const lapsed = job.kind === "export" && job.status === "ready" && job.expiresAt !== null && job.expiresAt <= nowFn();
    return {
      id: job.id,
      kind: job.kind,
      status: lapsed ? "expired" : job.status,
      counts: job.counts,
      error: job.error,
      snapshotAt: job.snapshotAt,
      expiresAt: job.expiresAt,
      ...(job.writerState?.report ? { report: job.writerState.report } : {}),
      // A restore upload whose parts are all in: only the passphrase and code are left.
      ...(job.kind === "import" && job.status === "uploading" && job.writerState?.completed ? { uploaded: true } : {}),
    };
  }

  api.get("/backup/jobs", async (c) => {
    const auth = await adminSession(c);
    if ("error" in auth) return auth.error;
    const stub = stubFor(c.env, auth.session.familyId);
    const jobs = (await stub.backupListRecentJobs(5)) as unknown as BackupJob[];
    // Household-level state for the app: whether a restore can go in at all, and why not.
    const [check, rollbackPending] = await Promise.all([stub.backupIsEmptyForRestore(), stub.backupHasRollbackPending()]);
    return c.json({
      jobs: jobs.filter((j) => j.familyId === auth.session.familyId).map(jobJson),
      empty: check.empty,
      ...(check.empty ? {} : { emptyReason: check.reason ?? "Restore only works into an empty household." }),
      rollbackPending,
    });
  });

  api.get("/backup/jobs/:id", async (c) => {
    const auth = await adminSession(c);
    if ("error" in auth) return auth.error;
    const job = await loadJob(c, auth.session.familyId);
    if (!job) return c.json({ error: "Not found." }, 404);
    return c.json(jobJson(job));
  });

  api.get("/backup/jobs/:id/download", async (c) => {
    const auth = await adminSession(c);
    if ("error" in auth) return auth.error;
    const job = await loadJob(c, auth.session.familyId);
    if (!job || job.kind !== "export") return c.json({ error: "Not found." }, 404);
    if (job.status !== "ready") return c.json({ error: "This backup isn't ready to download." }, 409);
    if (job.expiresAt !== null && job.expiresAt <= nowFn()) return c.json({ error: "This backup has expired." }, 410);

    const head = await c.env.MEDIA_BUCKET.head(job.r2Key);
    if (!head) return c.json({ error: "This backup is no longer available." }, 404);
    const headers = new Headers({
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename="kinbrain-backup-${auth.session.familyId}-${stamp(job.snapshotAt ?? job.createdAt)}.kbk"`,
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, no-store",
    });

    const range = parseRange(c.req.header("range"), head.size);
    if (range === "unsatisfiable") {
      headers.set("Content-Range", `bytes */${head.size}`);
      return new Response(null, { status: 416, headers });
    }
    if (range) {
      const part = await c.env.MEDIA_BUCKET.get(job.r2Key, {
        range: { offset: range.start, length: range.end - range.start + 1 },
      });
      if (!part) return c.json({ error: "This backup is no longer available." }, 404);
      headers.set("Content-Range", `bytes ${range.start}-${range.end}/${head.size}`);
      headers.set("Content-Length", String(range.end - range.start + 1));
      return new Response(part.body, { status: 206, headers });
    }
    const full = await c.env.MEDIA_BUCKET.get(job.r2Key);
    if (!full) return c.json({ error: "This backup is no longer available." }, 404);
    headers.set("Content-Length", String(head.size));
    return new Response(full.body, { status: 200, headers });
  });

  api.delete("/backup/jobs/:id", async (c) => {
    const auth = await adminSession(c);
    if ("error" in auth) return auth.error;
    const job = await loadJob(c, auth.session.familyId);
    if (!job) return c.json({ error: "Not found." }, 404);
    // An abandoned restore upload can be cancelled, which frees the household's one job slot.
    if (job.kind === "import" && job.status === "uploading") {
      // The database decides: a job that has started running by now is not cancelled.
      if (!(await stubFor(c.env, auth.session.familyId).backupCancelUpload(job.id))) {
        return c.json({ error: "This restore has already started." }, 409);
      }
      await abortJobUpload(c.env, job);
      await c.env.MEDIA_BUCKET.delete(job.r2Key);
      return c.json({ ok: true });
    }
    if (job.kind !== "export") return c.json({ error: "A restore can only be cancelled while it is uploading." }, 409);
    if (job.status !== "ready") return c.json({ error: "Only a finished backup can be deleted." }, 409);
    await c.env.MEDIA_BUCKET.delete(job.r2Key);
    await stubFor(c.env, auth.session.familyId).backupMarkExpired(job.id);
    return c.json({ ok: true });
  });
}
