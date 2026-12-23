import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createKbk, wrapFileKeyForJob, WrongPassphraseError } from "../src/backup/cipher";
import { bytesToBase64 } from "../src/backup/base64";
import {
  handleJobsBatch,
  handleJobsDeadLetter,
  queueKind,
  retryDelaySeconds,
  runStep,
  type JobHooks,
  type StepResult,
  type StepWork,
} from "../src/backup/runner";
import { JOB_HOOKS, JOB_WORK } from "../src/backup/jobs";
import { MemoryTransport, type JobMessage, type JobTransport } from "../src/backup/transport";
import type { KinbrainEnv } from "../src/env";
import type { JobKind } from "../src/backup/jobStore";

const kenv = env as unknown as KinbrainEnv;

afterEach(async () => {
  await reset();
});

let n = 0;
async function makeJob(opts: { keys?: boolean } = {}) {
  const familyId = `runner-fam-${++n}`;
  const jobId = `bk_runner${String(n).padStart(6, "0")}`;
  const stub = kenv.KINBRAIN_DO.get(kenv.KINBRAIN_DO.idFromName(familyId));
  const kbk = await createKbk("correct horse battery", 100_000);
  await stub.backupCreateJob(
    {
      id: jobId,
      familyId,
      kind: "export",
      status: "running",
      r2Key: `_backups/${familyId}/${jobId}.kbk`,
      createdBy: "u1",
      notifyRecipient: "a@example.com",
      ...(opts.keys === false
        ? {}
        : {
            wrappedFileKey: await wrapFileKeyForJob(kenv, kbk.fileKey),
            kbkHeader: bytesToBase64(kbk.headerBytes),
          }),
    },
    Date.now(),
  );
  return { familyId, jobId, stub, msg: (step: number): JobMessage => ({ familyId, jobId, step }) };
}

const result = (done = false): StepResult => ({ cursor: { at: 1 }, writerState: {}, counts: { rows: 1 }, done });

function workOf(fn: StepWork): Record<JobKind, StepWork> {
  return { export: fn, import: fn };
}

function hooks(): JobHooks & { onDone: ReturnType<typeof vi.fn>; onFailed: ReturnType<typeof vi.fn> } {
  return { onDone: vi.fn(async () => {}), onFailed: vi.fn(async () => {}) };
}

describe("backup step runner", () => {
  it("duplicate and replayed messages do the work once", async () => {
    const job = await makeJob();
    const transport = new MemoryTransport();
    const work = vi.fn(async () => result());
    const h = hooks();

    expect(await runStep(kenv, transport, job.msg(0), workOf(work), h)).toBe("advanced");
    expect(await runStep(kenv, transport, job.msg(0), workOf(work), h)).toBe("skipped");

    expect(work).toHaveBeenCalledTimes(1);
    expect(transport.sent.map((s) => s.msg.step)).toEqual([1]);
  });

  it("crash after saving but before sending", async () => {
    const job = await makeJob();
    const sent: JobMessage[] = [];
    let failNext = true;
    const transport: JobTransport = {
      async send(msg) {
        if (failNext) {
          failNext = false;
          throw new Error("queue unavailable");
        }
        sent.push(msg);
      },
    };
    const work = vi.fn(async () => result());

    await expect(runStep(kenv, transport, job.msg(0), workOf(work), hooks())).rejects.toThrow("queue unavailable");
    expect((await job.stub.backupGetJob(job.jobId))?.step).toBe(1);

    expect(await runStep(kenv, transport, job.msg(0), workOf(work), hooks())).toBe("skipped");
    expect(work).toHaveBeenCalledTimes(1);
    expect(sent.map((m) => m.step)).toEqual([1]);
  });

  it("a permanent error fails the job at once", async () => {
    const job = await makeJob();
    const transport = new MemoryTransport();
    const h = hooks();
    const work: StepWork = async () => {
      throw new WrongPassphraseError();
    };

    expect(await runStep(kenv, transport, job.msg(0), workOf(work), h)).toBe("failed");

    const stored = await job.stub.backupGetJob(job.jobId);
    expect(stored?.status).toBe("failed");
    expect(stored?.error).toBeTruthy();
    expect(h.onFailed).toHaveBeenCalledTimes(1);
    expect(h.onFailed.mock.calls[0]![0]?.job.id).toBe(job.jobId);
    expect(h.onFailed.mock.calls[0]![1]).toBe(stored?.error);
    expect(transport.sent).toEqual([]);
  });

  it("a job without its key fails permanently", async () => {
    const job = await makeJob({ keys: false });
    const work = vi.fn(async () => result());
    const h = hooks();

    expect(await runStep(kenv, new MemoryTransport(), job.msg(0), workOf(work), h)).toBe("failed");

    expect(work).not.toHaveBeenCalled();
    expect((await job.stub.backupGetJob(job.jobId))?.error).toBe("Backup key missing");
    expect(h.onFailed).toHaveBeenCalledTimes(1);
  });

  it("a missing job is skipped", async () => {
    const transport = new MemoryTransport();
    const work = vi.fn(async () => result());
    const outcome = await runStep(
      kenv,
      transport,
      { familyId: "runner-nobody", jobId: "bk_missing00001", step: 0 },
      workOf(work),
      hooks(),
    );
    expect(outcome).toBe("skipped");
    expect(work).not.toHaveBeenCalled();
  });

  it("the last step calls onDone and sends nothing", async () => {
    const job = await makeJob();
    const transport = new MemoryTransport();
    const h = hooks();

    expect(await runStep(kenv, transport, job.msg(0), workOf(async () => result(true)), h)).toBe("done");

    expect(h.onDone).toHaveBeenCalledTimes(1);
    expect(transport.sent).toEqual([]);
  });

  it("a temporary error records an attempt and rethrows", async () => {
    const job = await makeJob();
    const work: StepWork = async () => {
      throw new Error("R2 hiccup");
    };
    await expect(runStep(kenv, new MemoryTransport(), job.msg(0), workOf(work), hooks())).rejects.toThrow("R2 hiccup");
    const stored = await job.stub.backupGetJob(job.jobId);
    expect(stored?.attempts).toBe(1);
    expect(stored?.status).toBe("running");
  });

  it("temporary errors retry with backoff", async () => {
    expect([0, 1, 2, 3, 4, 5].map(retryDelaySeconds)).toEqual([30, 60, 120, 240, 480, 480]);
    expect(retryDelaySeconds(-3)).toBe(30);

    const job = await makeJob();
    const failing: StepWork = async () => {
      throw new Error("boom");
    };
    const message = (attempts: number) => ({
      body: job.msg(0),
      attempts,
      ack: vi.fn(),
      retry: vi.fn(),
    });
    const first = message(1);
    const second = message(2);
    const batch = (m: ReturnType<typeof message>) => ({ messages: [m] }) as unknown as MessageBatch<JobMessage>;
    const overrides = { work: workOf(failing), hooks: hooks(), transport: new MemoryTransport() };
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});

    await handleJobsBatch(batch(first), kenv, overrides);
    await handleJobsBatch(batch(second), kenv, overrides);
    quiet.mockRestore();

    expect(first.retry).toHaveBeenCalledWith({ delaySeconds: 30 });
    expect(second.retry).toHaveBeenCalledWith({ delaySeconds: 60 });
    expect(first.ack).not.toHaveBeenCalled();
  });

  it("acks a message whose step succeeded", async () => {
    const job = await makeJob();
    const m = { body: job.msg(0), attempts: 1, ack: vi.fn(), retry: vi.fn() };
    await handleJobsBatch({ messages: [m] } as unknown as MessageBatch<JobMessage>, kenv, {
      work: workOf(async () => result()),
      hooks: hooks(),
      transport: new MemoryTransport(),
    });
    expect(m.ack).toHaveBeenCalledTimes(1);
    expect(m.retry).not.toHaveBeenCalled();
  });

  it("the dead-letter handler fails the job and acks", async () => {
    const job = await makeJob();
    const h = hooks();
    const m = { body: job.msg(0), attempts: 6, ack: vi.fn(), retry: vi.fn() };

    await handleJobsDeadLetter({ messages: [m] } as unknown as MessageBatch<JobMessage>, kenv, { hooks: h });

    const stored = await job.stub.backupGetJob(job.jobId);
    expect(stored?.status).toBe("failed");
    expect(stored?.error).toBe("Stopped after repeated errors");
    expect(h.onFailed).toHaveBeenCalledTimes(1);
    expect(m.ack).toHaveBeenCalledTimes(1);
  });

  it("the dead-letter handler leaves a job that has moved past the dead step alone", async () => {
    const job = await makeJob();
    const h = hooks();
    // Step 0 was finished by a later delivery; its dead letter arrives afterwards.
    expect(await job.stub.backupFinishStep(job.jobId, 0, { cursor: {}, writerState: {}, counts: {} }, Date.now())).toBe(true);
    const m = { body: job.msg(0), attempts: 6, ack: vi.fn(), retry: vi.fn() };
    await handleJobsDeadLetter({ messages: [m] } as unknown as MessageBatch<JobMessage>, kenv, { hooks: h });
    expect((await job.stub.backupGetJob(job.jobId))?.status).toBe("running");
    expect(h.onFailed).not.toHaveBeenCalled();
    expect(m.ack).toHaveBeenCalledTimes(1);
  });

  it("default export work fails a job with no snapshot; default onDone marks the job ready", async () => {
    const job = await makeJob();
    expect(await runStep(kenv, new MemoryTransport(), job.msg(0), JOB_WORK, JOB_HOOKS)).toBe("failed");
    expect((await job.stub.backupGetJob(job.jobId))?.error).toBe("Backup snapshot is missing");

    const done = await makeJob();
    expect(await runStep(kenv, new MemoryTransport(), done.msg(0), workOf(async () => result(true)), JOB_HOOKS)).toBe(
      "done",
    );
    const stored = await done.stub.backupGetJob(done.jobId);
    expect(stored?.status).toBe("ready");
    expect(stored?.expiresAt).toBeGreaterThan(Date.now() + 6 * 24 * 3600 * 1000);
  });

  it("a throwing onDone still leaves the job ready, acks and sends nothing", async () => {
    const job = await makeJob();
    const transport = new MemoryTransport();
    const h = hooks();
    h.onDone.mockRejectedValue(new Error("hook broke"));
    const m = { body: job.msg(0), attempts: 1, ack: vi.fn(), retry: vi.fn() };
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});

    await handleJobsBatch({ messages: [m] } as unknown as MessageBatch<JobMessage>, kenv, {
      work: workOf(async () => result(true)),
      hooks: h,
      transport,
    });
    quiet.mockRestore();

    expect((await job.stub.backupGetJob(job.jobId))?.status).toBe("ready");
    expect(m.ack).toHaveBeenCalledTimes(1);
    expect(m.retry).not.toHaveBeenCalled();
    expect(transport.sent).toEqual([]);
  });

  it("a throwing onFailed leaves the job failed and acks", async () => {
    const job = await makeJob();
    const h = hooks();
    h.onFailed.mockRejectedValue(new Error("hook broke"));
    const m = { body: job.msg(0), attempts: 1, ack: vi.fn(), retry: vi.fn() };
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});

    await handleJobsBatch({ messages: [m] } as unknown as MessageBatch<JobMessage>, kenv, {
      work: workOf(async () => {
        throw new WrongPassphraseError();
      }),
      hooks: h,
      transport: new MemoryTransport(),
    });
    quiet.mockRestore();

    expect((await job.stub.backupGetJob(job.jobId))?.status).toBe("failed");
    expect(m.ack).toHaveBeenCalledTimes(1);
    expect(m.retry).not.toHaveBeenCalled();
  });

  it("the dead-letter handler leaves a finished job alone", async () => {
    const job = await makeJob();
    await runStep(kenv, new MemoryTransport(), job.msg(0), workOf(async () => result(true)), hooks());
    const h = hooks();
    const m = { body: job.msg(0), attempts: 6, ack: vi.fn(), retry: vi.fn() };

    await handleJobsDeadLetter({ messages: [m] } as unknown as MessageBatch<JobMessage>, kenv, { hooks: h });

    expect((await job.stub.backupGetJob(job.jobId))?.status).toBe("ready");
    expect(h.onFailed).not.toHaveBeenCalled();
    expect(m.ack).toHaveBeenCalledTimes(1);
  });

  it("runs the hooks once: a second failure of an already failed job does not call onFailed", async () => {
    const job = await makeJob();
    const h = hooks();
    const failing: StepWork = async () => {
      throw new WrongPassphraseError();
    };
    await runStep(kenv, new MemoryTransport(), job.msg(0), workOf(failing), h);
    const m = { body: job.msg(0), attempts: 6, ack: vi.fn(), retry: vi.fn() };
    await handleJobsDeadLetter({ messages: [m] } as unknown as MessageBatch<JobMessage>, kenv, { hooks: h });
    expect(h.onFailed).toHaveBeenCalledTimes(1);
  });

  it("routes batches by queue name", () => {
    expect(queueKind("kinbrain-incoming")).toBe("incoming");
    expect(queueKind("kinbrain-jobs")).toBe("jobs");
    expect(queueKind("kinbrain-jobs-dlq")).toBe("jobs-dlq");
    expect(queueKind("kinbrain-jobs-dev")).toBe("jobs");
    expect(queueKind("kinbrain-jobs-dlq-dev")).toBe("jobs-dlq");
    expect(queueKind("acme-jobs-home-incoming")).toBe("incoming");
  });
});
