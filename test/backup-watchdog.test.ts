import { reset, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { KinbrainEnv } from "../src/env";
import type { BackupJob } from "../src/backup/jobStore";
import { nextSweepMs } from "../src/backup/sweep";
import { deleteAllFamilyR2Objects } from "../src/security/r2Vault";

const kenv = env as unknown as KinbrainEnv;
const MIN = 60_000;
const DAY = 24 * 60 * MIN;

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

let n = 0;
function fresh() {
  const familyId = `watchdog-fam-${++n}`;
  const stub = kenv.KINBRAIN_DO.get(kenv.KINBRAIN_DO.idFromName(familyId));
  return { familyId, stub };
}
const jobId = (i: number) => `bk_watchd${String(i).padStart(6, "0")}`;

function input(familyId: string, id: string, status: "running" | "uploading" = "running") {
  return {
    id,
    familyId,
    kind: "export" as const,
    status,
    r2Key: `_backups/${familyId}/${id}.kbk`,
    createdBy: "admin@example.com",
    notifyRecipient: "portal:admin@example.com",
  };
}

const setRow = (ctx: ReturnType<typeof fresh>, id: string, sql: string, ...args: (number | string)[]) =>
  runInDurableObject(ctx.stub, async (_i: unknown, state: DurableObjectState) => {
    state.storage.sql.exec(sql, ...args);
  });

/** Starts a job through the DO (which schedules the sweep), then edits its row. */
async function startJob(
  ctx: ReturnType<typeof fresh>,
  id: string,
  patch: Record<string, number | string> = {},
  status: "running" | "uploading" = "running",
  kind: "export" | "import" = "export",
) {
  const started = await ctx.stub.backupStartJob({ ...input(ctx.familyId, id, status), kind }, Date.now());
  expect(started.ok).toBe(true);
  await runInDurableObject(ctx.stub, async (_inst: unknown, state: DurableObjectState) => {
    for (const [col, val] of Object.entries(patch)) {
      state.storage.sql.exec(`UPDATE backup_jobs SET ${col} = ? WHERE id = ?`, val, id);
    }
  });
}

/** Replaces the queue the DO sees with a spy. */
async function spyQueue(ctx: ReturnType<typeof fresh>) {
  const send = vi.fn(async () => {});
  await runInDurableObject(ctx.stub, async (inst: unknown) => {
    (inst as unknown as { env: Record<string, unknown> }).env.JOBS_QUEUE = { send };
  });
  return send;
}

const row = (ctx: ReturnType<typeof fresh>, id: string) =>
  runInDurableObject(ctx.stub, async (_inst: unknown, state: DurableObjectState) =>
    state.storage.sql.exec("SELECT status, stalls, error FROM backup_jobs WHERE id = ?", id).toArray()[0] as {
      status: string;
      stalls: number;
      error: string | null;
    },
  );

describe("backup watchdog and sweeps", () => {
  it("a lost message is re-sent", async () => {
    const ctx = fresh();
    const id = jobId(1);
    await startJob(ctx, id, { heartbeat_at: Date.now() - 11 * MIN, step: 4 });
    const send = await spyQueue(ctx);
    await runDurableObjectAlarm(ctx.stub);
    expect(send).toHaveBeenCalledWith({ familyId: ctx.familyId, jobId: id, step: 4 });
    expect((await row(ctx, id)).stalls).toBe(1);
  });

  it("a re-send moves the heartbeat, so alarms a minute apart count one stall", async () => {
    const ctx = fresh();
    const id = jobId(20);
    await startJob(ctx, id, { heartbeat_at: Date.now() - 11 * MIN });
    const send = await spyQueue(ctx);
    await runDurableObjectAlarm(ctx.stub);
    await runDurableObjectAlarm(ctx.stub);
    expect((await row(ctx, id)).stalls).toBe(1);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("stalls go from 0 to failed over three ten-minute windows", async () => {
    const ctx = fresh();
    const id = jobId(21);
    await startJob(ctx, id, { heartbeat_at: Date.now() - 11 * MIN });
    const send = await spyQueue(ctx);
    for (const expected of [1, 2]) {
      await runDurableObjectAlarm(ctx.stub);
      expect(await row(ctx, id)).toMatchObject({ status: "running", stalls: expected });
      // Ten minutes pass: the job's heartbeat is now that much older.
      await setRow(ctx, id, "UPDATE backup_jobs SET heartbeat_at = heartbeat_at - ? WHERE id = ?", 11 * MIN, id);
    }
    await runDurableObjectAlarm(ctx.stub);
    expect(await row(ctx, id)).toMatchObject({ status: "failed", stalls: 3, error: "Stopped responding" });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("a stalled import is failed with restore wording and rolled back", async () => {
    const ctx = fresh();
    const id = jobId(22);
    await startJob(ctx, id, { heartbeat_at: Date.now() - 11 * MIN, stalls: 2 }, "running", "import");
    // The import had emptied the household (its snapshot holds Bread) and written Milk.
    await ctx.stub.upsertShoppingItem({ name: "Bread", actor: "Rob", nowIso: new Date().toISOString() });
    await ctx.stub.backupTakeSnapshot(id);
    await runInDurableObject(ctx.stub, async (_i: unknown, state: DurableObjectState) => {
      state.storage.sql.exec("INSERT INTO backup_job_objects (job_id, kind, ref) VALUES (?, 'prepared', ?)", id, id);
      state.storage.sql.exec("DELETE FROM shopping_items");
    });
    await ctx.stub.upsertShoppingItem({ name: "Milk", actor: "Rob", nowIso: new Date().toISOString() });
    await runDurableObjectAlarm(ctx.stub);
    expect((await row(ctx, id)).status).toBe("failed");
    await runInDurableObject(ctx.stub, async (_i: unknown, state: DurableObjectState) => {
      const sql = state.storage.sql;
      expect(sql.exec("SELECT name FROM shopping_items").toArray()).toEqual([{ name: "Bread" }]);
      const audit = sql.exec("SELECT action FROM audit_log WHERE target = ?", id).toArray();
      expect(audit).toEqual([{ action: "backup.import.failed" }]);
      const msgs = sql.exec("SELECT text FROM conversation_messages WHERE id LIKE 'backup:%'").toArray();
      expect(msgs).toEqual([{ text: "Your restore didn't finish: Stopped responding." }]);
      expect(sql.exec("SELECT 1 FROM sqlite_master WHERE name LIKE ?", `_bk_${id}_%`).toArray()).toHaveLength(0);
    });
  });

  it("a failed import's bookkeeping survives the sweep until it is rolled back; a failed export's does not", async () => {
    const ctx = fresh();
    const imp = jobId(23);
    const exp = jobId(24);
    const done = jobId(27);
    await startJob(ctx, imp, {}, "running", "import");
    await runInDurableObject(ctx.stub, async (_i: unknown, state: DurableObjectState) => {
      const sql = state.storage.sql;
      sql.exec("UPDATE backup_jobs SET status = 'failed' WHERE id = ?", imp);
      // It emptied the household, but its snapshot is missing: the rollback can't run.
      sql.exec("INSERT INTO backup_job_objects (job_id, kind, ref) VALUES (?, 'prepared', ?)", imp, imp);
      sql.exec("INSERT INTO backup_job_objects (job_id, kind, ref) VALUES (?, 'portal_created', 'p1')", imp);
      sql.exec("INSERT INTO backup_jobs (id, family_id, kind, status, heartbeat_at, r2_key, created_by, notify_recipient, created_at) VALUES (?, 'f', 'export', 'failed', 0, 'k', 'u', 'n', 0)", exp);
      sql.exec("INSERT INTO backup_job_objects (job_id, kind, ref) VALUES (?, 'r2', 'x')", exp);
      // A failed import that was rolled back is done with.
      sql.exec("INSERT INTO backup_jobs (id, family_id, kind, status, heartbeat_at, r2_key, created_by, notify_recipient, created_at) VALUES (?, 'f', 'import', 'failed', 0, 'k', 'u', 'n', 0)", done);
      sql.exec("INSERT INTO backup_job_objects (job_id, kind, ref) VALUES (?, 'prepared', ?)", done, done);
      sql.exec("INSERT INTO backup_job_objects (job_id, kind, ref) VALUES (?, 'rolled_back', ?)", done, done);
      state.storage.kv.put("alarm_next_backup_sweep_ms", Date.now() - 1);
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await runDurableObjectAlarm(ctx.stub);
    expect(errors.mock.calls.some((c) => String(c[0]).includes("restore snapshot is missing"))).toBe(true);
    await runInDurableObject(ctx.stub, async (_i: unknown, state: DurableObjectState) => {
      const left = state.storage.sql.exec("SELECT DISTINCT job_id FROM backup_job_objects WHERE kind <> 'rolled_back'").toArray();
      expect(left).toEqual([{ job_id: imp }]);
      // A rolled-back import keeps only its marker, so it is never rolled back (or announced) again.
      expect(state.storage.sql.exec("SELECT kind FROM backup_job_objects WHERE job_id = ?", done).toArray()).toEqual([
        { kind: "rolled_back" },
      ]);
    });
  });

  it("a table added to backups after the snapshot is put back empty, not a rollback that fails forever", async () => {
    const ctx = fresh();
    const id = jobId(28);
    await startJob(ctx, id, {}, "running", "import");
    await ctx.stub.upsertShoppingItem({ name: "Bread", actor: "Rob", nowIso: new Date().toISOString() });
    await ctx.stub.backupTakeSnapshot(id);
    await runInDurableObject(ctx.stub, async (_i: unknown, state: DurableObjectState) => {
      const sql = state.storage.sql;
      sql.exec("INSERT INTO backup_job_objects (job_id, kind, ref) VALUES (?, 'prepared', ?)", id, id);
      // As if shopping_items had joined the included tables after this snapshot was taken.
      sql.exec(`DROP TABLE "_bk_${id}_shopping_items"`);
      sql.exec("UPDATE backup_jobs SET status = 'failed', error = 'Disk full' WHERE id = ?", id);
    });
    await ctx.stub.upsertShoppingItem({ name: "Milk", actor: "Rob", nowIso: new Date().toISOString() });
    expect(await ctx.stub.backupSettleFailedImport(id)).toBe("done");
    expect(await ctx.stub.backupHasActiveJob()).toBe(false);
    await runInDurableObject(ctx.stub, async (_i: unknown, state: DurableObjectState) => {
      expect(state.storage.sql.exec("SELECT name FROM shopping_items").toArray()).toEqual([]);
    });
  });

  it("a rollback that keeps failing tells the admin once and drops to the daily sweep, still blocking", async () => {
    const ctx = fresh();
    const id = jobId(29);
    await startJob(ctx, id, {}, "running", "import");
    await runInDurableObject(ctx.stub, async (_i: unknown, state: DurableObjectState) => {
      const sql = state.storage.sql;
      // It emptied the household, but its snapshot is gone: every rollback attempt fails.
      sql.exec("INSERT INTO backup_job_objects (job_id, kind, ref) VALUES (?, 'prepared', ?)", id, id);
      sql.exec("UPDATE backup_jobs SET status = 'failed', error = 'Disk full' WHERE id = ?", id);
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const told = () =>
      runInDurableObject(ctx.stub, async (_i: unknown, state: DurableObjectState) => ({
        notices: state.storage.sql.exec<{ text: string }>("SELECT text FROM conversation_messages WHERE id LIKE 'backup:%'").toArray(),
        audit: state.storage.sql.exec("SELECT action FROM audit_log WHERE target = ?", id).toArray(),
        next: state.storage.kv.get<number>("alarm_next_backup_sweep_ms")!,
      }));
    for (let attempt = 1; attempt <= 7; attempt++) {
      await runInDurableObject(ctx.stub, async (_i: unknown, state: DurableObjectState) => {
        state.storage.kv.put("alarm_next_backup_sweep_ms", Date.now() - 1);
      });
      await runDurableObjectAlarm(ctx.stub);
      const now = await told();
      if (attempt < 6) {
        expect(now.notices).toEqual([]);
        expect(now.next).toBeLessThanOrEqual(Date.now() + 10 * MIN);
      } else {
        expect(now.notices).toHaveLength(1);
        expect(now.notices[0]!.text).toMatch(/^Your restore couldn't be undone automatically\./);
        expect(now.audit).toEqual([{ action: "backup.import.rollback_stuck" }]);
        expect(now.next).toBeGreaterThan(Date.now() + 23 * 60 * MIN);
      }
    }
    expect(await ctx.stub.backupHasActiveJob()).toBe(true);
  });

  it("while a restore writes the household, briefings and reminders wait", async () => {
    const ctx = fresh();
    const id = jobId(30);
    await startJob(ctx, id, {}, "running", "import");
    const made = await ctx.stub.createReminder({ title: "Bottles out", in_minutes: 5 });
    expect(made.ok).toBe(true);
    await runInDurableObject(ctx.stub, async (_i: unknown, state: DurableObjectState) => {
      const sql = state.storage.sql;
      sql.exec("INSERT INTO backup_job_objects (job_id, kind, ref) VALUES (?, 'prepared', ?)", id, id);
      sql.exec("UPDATE reminders SET fire_at_ms = ?", Date.now() - 1000);
      state.storage.kv.put("alarm_next_briefing_ms", Date.now() - 1);
    });
    const logs = vi.spyOn(console, "log").mockImplementation(() => {});
    const reminder = () =>
      runInDurableObject(ctx.stub, async (_i: unknown, state: DurableObjectState) => ({
        status: state.storage.sql.exec<{ status: string }>("SELECT status FROM reminders").one().status,
        alarm: (await state.storage.getAlarm())!,
      }));
    await runDurableObjectAlarm(ctx.stub);
    const held = await reminder();
    expect(held.status).toBe("scheduled");
    // Looked at again in a minute, not straight away.
    expect(held.alarm).toBeGreaterThan(Date.now() + 30_000);
    const said = logs.mock.calls.map((c) => String(c[0]));
    expect(said.some((l) => l.includes("daily briefing triggered"))).toBe(false);
    expect(said.some((l) => l.includes("a restore is in progress"))).toBe(true);

    // Once the restore is done, the reminder goes out.
    await setRow(ctx, id, "UPDATE backup_jobs SET status = 'ready' WHERE id = ?", id);
    await runDurableObjectAlarm(ctx.stub);
    expect((await reminder()).status).not.toBe("scheduled");
  });

  it("only running jobs poll every ten minutes; uploads wait for the 24 h mark", async () => {
    const now = 1_000_000_000_000;
    const job = (status: "running" | "uploading", over: Partial<BackupJob>) => ({ status, heartbeatAt: now, createdAt: now, ...over }) as BackupJob;
    expect(nextSweepMs([], now)).toBe(now + DAY);
    expect(nextSweepMs([job("running", {})], now)).toBe(now + 10 * MIN);
    expect(nextSweepMs([job("uploading", { createdAt: now - 2 * 60 * MIN, heartbeatAt: now - 2 * 60 * MIN })], now)).toBe(now - 2 * 60 * MIN + DAY + 1000);
    // An upload that is overdue is looked at soon, but not in a tight loop.
    expect(nextSweepMs([job("uploading", { createdAt: now - 3 * DAY })], now)).toBe(now + MIN);
    expect(nextSweepMs([job("uploading", {})], now)).toBe(now + DAY);
    // A rollback still to run is retried every ten minutes.
    expect(nextSweepMs([], now, true)).toBe(now + 10 * MIN);
  });

  it("an alarm with an upload pending schedules the 24 h mark, not a poll", async () => {
    const ctx = fresh();
    const created = Date.now() - 2 * 60 * MIN;
    await startJob(ctx, jobId(25), { created_at: created, heartbeat_at: created }, "uploading");
    await runInDurableObject(ctx.stub, async (_i: unknown, state: DurableObjectState) => {
      state.storage.kv.put("alarm_next_backup_sweep_ms", Date.now() - 1);
    });
    await runDurableObjectAlarm(ctx.stub);
    const next = await runInDurableObject(ctx.stub, async (_i: unknown, state: DurableObjectState) =>
      state.storage.kv.get<number>("alarm_next_backup_sweep_ms"),
    );
    expect(next).toBe(created + DAY + 1000);
  });

  it("wipe aborts an active job's multipart upload and ignores one that is gone", async () => {
    const ctx = fresh();
    await startJob(ctx, jobId(26), { writer_state: '{"uploadId":"up9"}' });
    const abort = vi.fn(async () => {
      throw new Error("The specified multipart upload does not exist (10024)");
    });
    const resume = vi.spyOn(kenv.MEDIA_BUCKET, "resumeMultipartUpload").mockReturnValue({ abort } as never);
    await ctx.stub.wipeHouseholdData();
    expect(resume).toHaveBeenCalledWith(`_backups/${ctx.familyId}/${jobId(26)}.kbk`, "up9");
    expect(abort).toHaveBeenCalledTimes(1);
  });

  it("deleting a household's R2 objects refuses an empty or slashed family id", async () => {
    await expect(deleteAllFamilyR2Objects(kenv, "")).rejects.toThrow();
    await expect(deleteAllFamilyR2Objects(kenv, "a/b")).rejects.toThrow();
  });

  it("a job with a recent heartbeat is left alone", async () => {
    const ctx = fresh();
    const id = jobId(2);
    await startJob(ctx, id);
    const send = await spyQueue(ctx);
    await runDurableObjectAlarm(ctx.stub);
    expect(send).not.toHaveBeenCalled();
    expect((await row(ctx, id)).stalls).toBe(0);
  });

  it("three stalls fail the job", async () => {
    const ctx = fresh();
    const id = jobId(3);
    await startJob(ctx, id, { heartbeat_at: Date.now() - 11 * MIN, stalls: 2, writer_state: '{"uploadId":"u1"}' });
    await runInDurableObject(ctx.stub, async (_inst: unknown, state: DurableObjectState) => {
      state.storage.sql.exec(`CREATE TABLE "_bk_${id}_todos" (x)`);
    });
    const abort = vi.fn(async () => {});
    vi.spyOn(kenv.MEDIA_BUCKET, "resumeMultipartUpload").mockReturnValue({ abort } as never);
    const send = await spyQueue(ctx);
    await runDurableObjectAlarm(ctx.stub);
    expect(await row(ctx, id)).toMatchObject({ status: "failed", stalls: 3, error: "Stopped responding" });
    expect(send).not.toHaveBeenCalled();
    const left = await ctx.stub.backupHasActiveJob();
    expect(left).toBe(false);
    await runInDurableObject(ctx.stub, async (_inst: unknown, state: DurableObjectState) => {
      const tables = state.storage.sql.exec("SELECT name FROM sqlite_master WHERE name LIKE '\\_bk\\_%' ESCAPE '\\'").toArray();
      expect(tables).toEqual([]);
      const audit = state.storage.sql.exec("SELECT action, target FROM audit_log WHERE action = 'backup.export.failed'").toArray();
      expect(audit).toEqual([{ action: "backup.export.failed", target: id }]);
    });
  });

  it("starting a job schedules the sweep ten minutes after its heartbeat", async () => {
    const ctx = fresh();
    const before = Date.now();
    await startJob(ctx, jobId(4));
    const next = await runInDurableObject(ctx.stub, async (_inst: unknown, state: DurableObjectState) =>
      state.storage.get<number>("alarm_next_backup_sweep_ms"),
    );
    expect(next).toBeGreaterThanOrEqual(before + 10 * MIN);
    expect(next).toBeLessThanOrEqual(Date.now() + 10 * MIN);
  });

  it("expired backups and abandoned uploads are cleaned up", async () => {
    const ctx = fresh();
    const readyId = jobId(5);
    const uploadId = jobId(6);
    const old = Date.now() - 2 * DAY;
    await startJob(ctx, readyId);
    await runInDurableObject(ctx.stub, async (_inst: unknown, state: DurableObjectState) => {
      const sql = state.storage.sql;
      sql.exec("UPDATE backup_jobs SET status='ready', expires_at = ? WHERE id = ?", Date.now() - MIN, readyId);
      sql.exec("INSERT INTO backup_job_entries (job_id, seq, name, header_offset, crc, size) VALUES (?, 0, 'a', 0, 0, 0)", readyId);
      sql.exec("INSERT INTO backup_job_objects (job_id, kind, ref) VALUES (?, 'r2', 'x')", readyId);
    });
    await startJob(ctx, uploadId, { created_at: old, heartbeat_at: old, writer_state: '{"uploadId":"up1"}' }, "uploading");
    const readyKey = `_backups/${ctx.familyId}/${readyId}.kbk`;
    await kenv.MEDIA_BUCKET.put(readyKey, "x");
    const abort = vi.fn(async () => {});
    vi.spyOn(kenv.MEDIA_BUCKET, "resumeMultipartUpload").mockReturnValue({ abort } as never);

    await runInDurableObject(ctx.stub, async (_inst: unknown, state: DurableObjectState) => {
      state.storage.kv.put("alarm_next_backup_sweep_ms", Date.now() - 1);
    });
    await runDurableObjectAlarm(ctx.stub);

    expect(await kenv.MEDIA_BUCKET.get(readyKey)).toBeNull();
    expect(abort).toHaveBeenCalledTimes(1);
    expect((await row(ctx, readyId)).status).toBe("expired");
    expect(await row(ctx, uploadId)).toMatchObject({ status: "failed", error: "Upload not finished" });
    await runInDurableObject(ctx.stub, async (_inst: unknown, state: DurableObjectState) => {
      const sql = state.storage.sql;
      expect(sql.exec("SELECT 1 FROM backup_job_entries").toArray()).toEqual([]);
      expect(sql.exec("SELECT 1 FROM backup_job_objects").toArray()).toEqual([]);
      // Next sweep is a day away now that nothing is active.
      expect(state.storage.kv.get<number>("alarm_next_backup_sweep_ms")).toBeGreaterThan(Date.now() + DAY - MIN);
    });
    const again = await ctx.stub.backupStartJob(input(ctx.familyId, jobId(7)), Date.now());
    expect(again.ok).toBe(true);
  });

  it("left-over snapshot tables are dropped", async () => {
    const ctx = fresh();
    const doneId = jobId(8);
    const liveId = jobId(9);
    await runInDurableObject(ctx.stub, async (_inst: unknown, state: DurableObjectState) => {
      state.storage.sql.exec(`CREATE TABLE "_bk_${doneId}_todos" (x)`);
    });
    await startJob(ctx, liveId);
    await runInDurableObject(ctx.stub, async (_inst: unknown, state: DurableObjectState) => {
      state.storage.sql.exec(`CREATE TABLE "_bk_${liveId}_todos" (x)`);
      state.storage.kv.put("alarm_next_backup_sweep_ms", Date.now() - 1);
    });
    await runDurableObjectAlarm(ctx.stub);
    const names = await runInDurableObject(ctx.stub, async (_inst: unknown, state: DurableObjectState) =>
      state.storage.sql
        .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE name LIKE '\\_bk\\_%' ESCAPE '\\'")
        .toArray()
        .map((r) => r.name),
    );
    expect(names).toEqual([`_bk_${liveId}_todos`]);
  });

  it("a failing piece does not stop the others", async () => {
    const ctx = fresh();
    const id = jobId(10);
    await startJob(ctx, id);
    await runInDurableObject(ctx.stub, async (_inst: unknown, state: DurableObjectState) => {
      const sql = state.storage.sql;
      sql.exec("UPDATE backup_jobs SET status='ready', expires_at = ? WHERE id = ?", Date.now() - MIN, id);
      sql.exec(`CREATE TABLE "_bk_${id}_todos" (x)`);
      state.storage.kv.put("alarm_next_backup_sweep_ms", Date.now() - 1);
    });
    vi.spyOn(kenv.MEDIA_BUCKET, "delete").mockRejectedValue(new Error("r2 down"));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await runDurableObjectAlarm(ctx.stub);
    expect(errors.mock.calls.some((c) => String(c[0]).includes("r2 down"))).toBe(true);
    expect((await row(ctx, id)).status).toBe("ready");
    const tables = await runInDurableObject(ctx.stub, async (_inst: unknown, state: DurableObjectState) =>
      state.storage.sql.exec("SELECT name FROM sqlite_master WHERE name LIKE '\\_bk\\_%' ESCAPE '\\'").toArray(),
    );
    expect(tables).toEqual([]);
  });

  it("wipe removes backups", async () => {
    const ctx = fresh();
    const other = `${ctx.familyId}-other`;
    const keys = [
      `${ctx.familyId}/docs/a`,
      `_backups/${ctx.familyId}/${jobId(11)}.kbk`,
      `_restore/${ctx.familyId}/${jobId(12)}.kbk`,
    ];
    const keep = [`_backups/${other}/${jobId(13)}.kbk`, `${other}/docs/b`];
    for (const k of [...keys, ...keep]) await kenv.MEDIA_BUCKET.put(k, "x");
    await startJob(ctx, jobId(14));
    await runInDurableObject(ctx.stub, async (_inst: unknown, state: DurableObjectState) => {
      state.storage.sql.exec(`CREATE TABLE "_bk_${jobId(14)}_todos" (x)`);
    });

    expect(await deleteAllFamilyR2Objects(kenv, ctx.familyId)).toBe(3);
    await ctx.stub.wipeHouseholdData();

    for (const k of keys) expect(await kenv.MEDIA_BUCKET.get(k)).toBeNull();
    for (const k of keep) expect(await kenv.MEDIA_BUCKET.get(k)).not.toBeNull();
    await runInDurableObject(ctx.stub, async (_inst: unknown, state: DurableObjectState) => {
      const sql = state.storage.sql;
      expect(sql.exec("SELECT 1 FROM backup_jobs").toArray()).toEqual([]);
      expect(sql.exec("SELECT name FROM sqlite_master WHERE name LIKE '\\_bk\\_%' ESCAPE '\\'").toArray()).toEqual([]);
      expect(state.storage.kv.get("alarm_next_backup_sweep_ms")).toBeUndefined();
    });
  });
});
