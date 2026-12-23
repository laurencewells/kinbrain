// The registry the queue consumer runs: one step function per job kind, plus the hooks
// fired when a job finishes or fails. Later tasks replace the entries.

import { exportStep } from "./exportSteps";
import { importStep } from "./importSteps";
import { restoreSummary } from "./importWrite";
import type { BackupJob, JobKind } from "./jobStore";
import type { JobHooks, StepWork } from "./runner";

export const JOB_WORK: Record<JobKind, StepWork> = {
  export: exportStep,
  import: importStep,
};

const MULTIPART_GONE = /not found|no such|does not exist|10024/i;

/** Runs one hook step; a failure is logged and the next step still runs. */
async function step(name: string, jobId: string, fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
  } catch (err) {
    console.error(
      JSON.stringify({ message: `backup hook step failed: ${name}`, jobId, error: err instanceof Error ? err.message : String(err) }),
    );
  }
}

// The runner has already marked the job ready or failed; hooks only do the extras. Each step is
// isolated, so one failing doesn't skip the rest. A snapshot that wasn't dropped is left for the
// later daily sweep; an import whose rollback failed here is retried by the alarm's sweep.
export const JOB_HOOKS: JobHooks = {
  async onDone(ctx) {
    const { job, stub } = ctx;
    if (job.kind === "export") {
      await step("audit", job.id, () => stub.recordAudit(job.createdBy, "backup.export.ready", job.id, JSON.stringify(job.counts)));
      await step("notice", job.id, () =>
        stub.backupNotify(job.notifyRecipient, "Your backup is ready to download. It will be deleted in 7 days.", job.createdBy),
      );
    }
    if (job.kind === "import") {
      // The context holds the job as the last step found it: the report is on the saved job.
      const saved = (await stub.backupGetJob(job.id).catch(() => null)) as unknown as BackupJob | null;
      const counts = saved?.counts ?? job.counts;
      await step("audit", job.id, () => stub.recordAudit(job.createdBy, "backup.import.done", job.id, JSON.stringify(counts)));
      await step("notice", job.id, () => stub.backupNotify(job.notifyRecipient, restoreSummary(counts), job.createdBy));
      await step("delete upload", job.id, () => ctx.env.MEDIA_BUCKET.delete(job.r2Key));
    }
    await step("drop snapshot", job.id, () => stub.backupDropSnapshot(job.id));
  },
  async onFailed(ctx, reason) {
    const { job, stub, env } = ctx;
    if (job.kind === "export") {
      const uploadId = job.writerState?.uploadId;
      if (typeof uploadId === "string" && uploadId) {
        await step("abort upload", job.id, async () => {
          try {
            await env.MEDIA_BUCKET.resumeMultipartUpload(job.r2Key, uploadId).abort();
          } catch (err) {
            if (!MULTIPART_GONE.test(err instanceof Error ? err.message : String(err))) throw err;
          }
        });
      }
      await step("notice", job.id, () =>
        stub.backupNotify(job.notifyRecipient, `Your backup didn't finish: ${reason.replace(/[.\s]+$/, "")}.`, job.createdBy),
      );
      await step("audit", job.id, () => stub.recordAudit(job.createdBy, "backup.export.failed", job.id, reason));
    }
    if (job.kind === "import") {
      // Rollback first; the notice and audit row (sent once, with the job's saved reason) follow
      // only once the household is put back, so a later rollback can't erase them. A rollback that
      // fails here is retried by the sweep, which then sends them.
      await step("rollback", job.id, () => stub.backupSettleFailedImport(job.id));
      await step("delete upload", job.id, () => env.MEDIA_BUCKET.delete(job.r2Key));
      return;
    }
    await step("drop snapshot", job.id, () => stub.backupDropSnapshot(job.id));
  },
};
