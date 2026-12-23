// Runs one job step per queue message. The Durable Object holds all progress; a message only
// says "do step N of job J". finishStep is the single commit point, so a duplicate or replayed
// message does the work at most once and a crash before the next send is repaired on redelivery.

import type { KinbrainEnv } from "../env";
import type { KinbrainDO } from "../KinbrainDO";
import { base64ToBytes } from "./base64";
import { kbkFromParts, unwrapFileKeyForJob, type OpenKbk } from "./cipher";
import { PermanentJobError } from "./errors";
import type { BackupJob, JobKind, ZipEntryRow } from "./jobStore";
import { JOB_HOOKS, JOB_WORK } from "./jobs";
import { queueTransport, type JobMessage, type JobTransport } from "./transport";

export { PermanentJobError };

/** What a failure hook can rely on even when the job's key could not be opened. */
export interface JobRef {
  env: KinbrainEnv;
  familyId: string;
  job: BackupJob;
  stub: DurableObjectStub<KinbrainDO>;
}

export interface StepContext extends JobRef {
  kbk: OpenKbk;
}

export interface StepResult {
  cursor: Record<string, any>;
  writerState: Record<string, any>;
  counts: Record<string, any>;
  entries?: ZipEntryRow[];
  done: boolean;
}

export type StepWork = (ctx: StepContext) => Promise<StepResult>;

export interface JobHooks {
  onDone(ctx: StepContext): Promise<void>;
  onFailed(ctx: JobRef, reason: string): Promise<void>;
}

export type StepOutcome = "skipped" | "advanced" | "done" | "failed";

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

/** Seconds to wait before retrying after `attempts` failed attempts: 30, 60, 120, 240, then 480. */
export function retryDelaySeconds(attempts: number): number {
  return 30 * 2 ** Math.min(Math.max(0, attempts), 4);
}

function stubFor(env: KinbrainEnv, familyId: string): DurableObjectStub<KinbrainDO> {
  return env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName(familyId)) as DurableObjectStub<KinbrainDO>;
}

async function runHook(name: string, jobId: string, hook: () => Promise<void>): Promise<void> {
  try {
    await hook();
  } catch (err) {
    console.error(
      JSON.stringify({ message: `backup job ${name} hook failed`, jobId, error: err instanceof Error ? err.message : String(err) }),
    );
  }
}

export async function runStep(
  env: KinbrainEnv,
  transport: JobTransport,
  msg: JobMessage,
  work: Record<JobKind, StepWork>,
  hooks: JobHooks,
): Promise<StepOutcome> {
  const stub = stubFor(env, msg.familyId);
  const job = (await stub.backupGetJob(msg.jobId)) as unknown as BackupJob | null;
  if (!job) return "skipped";
  if (job.status !== "running" || job.step !== msg.step) {
    // Replay of a finished step: the work is already saved. A failed send leaves `attempts` above
    // zero (finishStep resets it, the catch below raises it), so only then is the next message
    // missing; a plain duplicate delivery must not send a second copy.
    if (job.status === "running" && job.step === msg.step + 1 && job.attempts > 0) {
      await transport.send({ ...msg, step: job.step });
    }
    return "skipped";
  }

  const ref: JobRef = { env, familyId: msg.familyId, job, stub };
  try {
    if (!job.wrappedFileKey || !job.kbkHeader) throw new PermanentJobError("Backup key missing");
    const fileKey = await unwrapFileKeyForJob(env, job.wrappedFileKey);
    const kbk = kbkFromParts(base64ToBytes(job.kbkHeader), fileKey);
    const ctx: StepContext = { ...ref, kbk };

    const result = await work[job.kind](ctx);
    const saved = await stub.backupFinishStep(
      job.id,
      job.step,
      { cursor: result.cursor, writerState: result.writerState, counts: result.counts, entries: result.entries },
      Date.now(),
    );
    if (!saved) return "skipped";
    if (result.done) {
      // The runner commits the finished state; a hook that fails afterwards must not cause a retry.
      if (await stub.backupMarkReady(job.id, Date.now() + SEVEN_DAYS_MS)) {
        await runHook("onDone", job.id, () => hooks.onDone(ctx));
      }
      return "done";
    }
    await transport.send({ ...msg, step: job.step + 1 });
    return "advanced";
  } catch (err) {
    if (err instanceof PermanentJobError) {
      if (await stub.backupMarkFailed(job.id, err.message)) {
        await runHook("onFailed", job.id, () => hooks.onFailed(ref, err.message));
      }
      return "failed";
    }
    await stub.backupRecordFailedAttempt(job.id);
    throw err;
  }
}

export async function handleJobsBatch(
  batch: MessageBatch<JobMessage>,
  env: KinbrainEnv,
  overrides?: { work?: Record<JobKind, StepWork>; hooks?: JobHooks; transport?: JobTransport },
): Promise<void> {
  const work = overrides?.work ?? JOB_WORK;
  const hooks = overrides?.hooks ?? JOB_HOOKS;
  for (const message of batch.messages) {
    const transport = overrides?.transport ?? (env.JOBS_QUEUE ? queueTransport(env.JOBS_QUEUE) : undefined);
    try {
      if (!transport) throw new Error("JOBS_QUEUE binding is not configured");
      await runStep(env, transport, message.body, work, hooks);
      message.ack();
    } catch (err) {
      console.error(
        JSON.stringify({
          message: "backup job step failed",
          jobId: message.body?.jobId,
          step: message.body?.step,
          attempts: message.attempts,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
      message.retry({ delaySeconds: retryDelaySeconds(Math.max(0, (message.attempts ?? 1) - 1)) });
    }
  }
}

export async function handleJobsDeadLetter(
  batch: MessageBatch<JobMessage>,
  env: KinbrainEnv,
  overrides?: { hooks?: JobHooks },
): Promise<void> {
  const hooks = overrides?.hooks ?? JOB_HOOKS;
  const reason = "Stopped after repeated errors";
  for (const message of batch.messages) {
    try {
      const { familyId, jobId } = message.body;
      const stub = stubFor(env, familyId);
      const job = (await stub.backupGetJob(jobId)) as unknown as BackupJob | null;
      // Only the step that kept failing ends the job: a dead letter for a step the job has
      // since finished (or a job that already ended) is old news.
      if (job && job.status === "running" && job.step === message.body.step && (await stub.backupMarkFailed(jobId, reason))) {
        await runHook("onFailed", jobId, () => hooks.onFailed({ env, familyId, job, stub }, reason));
      }
    } catch (err) {
      console.error(
        JSON.stringify({
          message: "backup dead-letter handling failed",
          jobId: message.body?.jobId,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
    message.ack();
  }
}

export function queueKind(name: string): "incoming" | "jobs" | "jobs-dlq" {
  if (/-jobs-dlq(-dev)?$/.test(name)) return "jobs-dlq";
  if (/-jobs(-dev)?$/.test(name)) return "jobs";
  return "incoming";
}
