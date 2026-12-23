import { reset, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import {
  JobBusyError,
  addObject,
  createJob,
  dropSnapshot,
  finishStep,
  getJob,
  listEntries,
  listObjects,
  listSnapshotJobIds,
  markFailed,
  markReady,
  readSnapshotPage,
  recordFailedAttempt,
  takeSnapshot,
  type ZipEntryRow,
} from "../src/backup/jobStore";

afterEach(async () => {
  await reset();
});

let n = 0;
function freshStub() {
  return env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName(`backup-jobs-${++n}`));
}

function jobInput(id: string) {
  return {
    id,
    familyId: "fam1",
    kind: "export" as const,
    status: "running" as const,
    r2Key: `_backups/fam1/${id}.kbk`,
    createdBy: "u1",
    notifyRecipient: "a@example.com",
  };
}

const JOB = "bk_abcdefghij12";

function insertTodo(sql: SqlStorage, id: string, title: string) {
  sql.exec(
    "INSERT INTO todos (id, title, created_at, updated_at) VALUES (?, ?, 'now', 'now')",
    id,
    title,
  );
}

describe("backup job store", () => {
  it("snapshot is the click-time state", async () => {
    const stub = freshStub();
    const up = (id: string, title: string) =>
      stub.applyTodoOps([{ op: "upsert", id, title }], { actorName: "Robin" });
    await up("todo:a", "alpha");
    await up("todo:b", "beta");
    await stub.backupTakeSnapshot(JOB);
    await up("todo:a", "changed");
    await stub.deleteTodo("todo:b", { hard: true });
    await up("todo:c", "gamma");
    const page = await stub.backupReadSnapshotPage(JOB, "todos", 0, 100);
    const idCol = page.columns.indexOf("id");
    const titleCol = page.columns.indexOf("title");
    expect(page.columns).not.toContain("_rowid");
    expect(page.rows.map((r) => [r.cells[idCol], r.cells[titleCol]]).sort()).toEqual([
      ["todo:a", "alpha"],
      ["todo:b", "beta"],
    ]);
    const next = await stub.backupReadSnapshotPage(JOB, "todos", page.rows[0]!.rowid, 100);
    expect(next.rows).toHaveLength(1);
  });

  it("finishStep only advances once", async () => {
    const stub = freshStub();
    await runInDurableObject(stub, async (_inst, state) => {
      const sql = state.storage.sql;
      createJob(sql, jobInput(JOB), 1000);
      // Two stalls earlier: a step that finishes clears them.
      sql.exec("UPDATE backup_jobs SET stalls = 2 WHERE id = ?", JOB);
      const e1: ZipEntryRow = { seq: 0, name: "a.txt", headerOffset: 0, crc: 1, size: 2, sha256: null };
      const e2: ZipEntryRow = { seq: 1, name: "b.txt", headerOffset: 9, crc: 3, size: 4, sha256: "ff" };
      const out = { cursor: { t: 1 }, writerState: {}, counts: { rows: 1 } };
      expect(finishStep(state.storage, JOB, 0, { ...out, entries: [e1] }, 2000)).toBe(true);
      expect(finishStep(state.storage, JOB, 0, { ...out, entries: [e2] }, 3000)).toBe(false);
      const job = getJob(sql, JOB)!;
      expect(job.step).toBe(1);
      expect(job.heartbeatAt).toBe(2000);
      expect(job.stalls).toBe(0);
      expect(job.cursor).toEqual({ t: 1 });
      expect(listEntries(sql, JOB)).toEqual([e1]);
      expect(recordFailedAttempt(sql, JOB)).toBe(1);
    });
  });

  it("finishStep rolls back entries and step when it throws part-way", async () => {
    const stub = freshStub();
    await runInDurableObject(stub, async (_inst, state) => {
      const sql = state.storage.sql;
      createJob(sql, jobInput(JOB), 1000);
      const good: ZipEntryRow = { seq: 0, name: "a.txt", headerOffset: 0, crc: 1, size: 2, sha256: null };
      const bad = {
        ...good,
        seq: 1,
        get name(): string {
          throw new Error("boom");
        },
      } as ZipEntryRow;
      const out = { cursor: { t: 1 }, writerState: {}, counts: {}, entries: [good, bad] };
      expect(() => finishStep(state.storage, JOB, 0, out, 2000)).toThrow();
      expect(listEntries(sql, JOB)).toEqual([]);
      const job = getJob(sql, JOB)!;
      expect(job.step).toBe(0);
      expect(job.heartbeatAt).toBe(1000);
    });
  });

  it("one active job per household", async () => {
    const stub = freshStub();
    await runInDurableObject(stub, async (_inst, state) => {
      const sql = state.storage.sql;
      createJob(sql, jobInput(JOB), 1000);
      expect(() => createJob(sql, jobInput("bk_zzzzzzzzzz99"), 1001)).toThrow(JobBusyError);
      markReady(sql, JOB, 9999);
      expect(getJob(sql, JOB)!.status).toBe("ready");
      expect(getJob(sql, JOB)!.expiresAt).toBe(9999);
      expect(createJob(sql, jobInput("bk_zzzzzzzzzz99"), 1002).status).toBe("running");
    });
  });

  it("refuses unknown tables and bad job ids", async () => {
    const stub = freshStub();
    await runInDurableObject(stub, async (_inst, state) => {
      const sql = state.storage.sql;
      takeSnapshot(sql, state.storage, JOB);
      expect(() => readSnapshotPage(sql, JOB, "mcp_tokens", 0, 10)).toThrow();
      expect(() => readSnapshotPage(sql, "x; DROP", "todos", 0, 10)).toThrow();
      expect(() => takeSnapshot(sql, state.storage, "x; DROP")).toThrow();
      expect(() => dropSnapshot(state.storage, "x; DROP")).toThrow();
    });
  });

  it("settings snapshot redacts and filters", async () => {
    const stub = freshStub();
    await runInDurableObject(stub, async (_inst, state) => {
      const sql = state.storage.sql;
      await state.storage.put("household_ai_config", { provider: "openai", apiKey: "sk-secret" });
      await state.storage.put("r2_keyring", { k: "secret" });
      await state.storage.put("chatClearedAt:web:u1", 5);
      takeSnapshot(sql, state.storage, JOB);
      const page = readSnapshotPage(sql, JOB, "settings", 0, 100);
      const k = page.columns.indexOf("key");
      const v = page.columns.indexOf("value");
      const byKey = Object.fromEntries(page.rows.map((r) => [r.cells[k] as string, r.cells[v] as string]));
      expect(JSON.parse(byKey["household_ai_config"]!)).toEqual({ provider: "openai" });
      expect(byKey["chatClearedAt:web:u1"]).toBe("5");
      expect(byKey["r2_keyring"]).toBeUndefined();
      expect(JSON.stringify(byKey)).not.toContain("sk-secret");
    });
  });

  it("dropSnapshot removes every _bk_ table", async () => {
    const stub = freshStub();
    await runInDurableObject(stub, async (_inst, state) => {
      const sql = state.storage.sql;
      takeSnapshot(sql, state.storage, JOB);
      const OTHER = "bk_other0000001";
      takeSnapshot(sql, state.storage, OTHER);
      expect(listSnapshotJobIds(sql)).toEqual([JOB, OTHER].sort());
      dropSnapshot(state.storage, JOB);
      expect(listSnapshotJobIds(sql)).toEqual([OTHER]);
      const mine = sql
        .exec<{ c: number }>("SELECT COUNT(*) AS c FROM sqlite_master WHERE name LIKE ?", `%${JOB}%`)
        .one().c;
      expect(mine).toBe(0);
      expect(readSnapshotPage(sql, OTHER, "todos", 0, 10).rows).toEqual([]);
      dropSnapshot(state.storage, OTHER);
      expect(listSnapshotJobIds(sql)).toEqual([]);
    });
  });

  it("takeSnapshot is idempotent", async () => {
    const stub = freshStub();
    await runInDurableObject(stub, async (_inst, state) => {
      const sql = state.storage.sql;
      createJob(sql, jobInput(JOB), 1000);
      const first = takeSnapshot(sql, state.storage, JOB);
      await new Promise((r) => setTimeout(r, 5));
      expect(takeSnapshot(sql, state.storage, JOB)).toBe(first);
      expect(getJob(sql, JOB)!.snapshotAt).toBe(first);
    });
  });

  it("markReady and markFailed only change active jobs", async () => {
    const stub = freshStub();
    await runInDurableObject(stub, async (_inst, state) => {
      const sql = state.storage.sql;
      createJob(sql, jobInput(JOB), 1000);
      markFailed(sql, JOB, "stalled");
      markReady(sql, JOB, 5000);
      expect(getJob(sql, JOB)).toMatchObject({ status: "failed", error: "stalled", expiresAt: null });
      createJob(sql, jobInput("bk_zzzzzzzzzz99"), 2000);
      markReady(sql, "bk_zzzzzzzzzz99", 5000);
      markFailed(sql, "bk_zzzzzzzzzz99", "late");
      expect(getJob(sql, "bk_zzzzzzzzzz99")).toMatchObject({ status: "ready", error: null, expiresAt: 5000 });
    });
  });

  it("snapshot tables are indexed on _rowid", async () => {
    const stub = freshStub();
    await runInDurableObject(stub, async (_inst, state) => {
      const sql = state.storage.sql;
      takeSnapshot(sql, state.storage, JOB);
      const plan = sql
        .exec(`EXPLAIN QUERY PLAN SELECT * FROM "_bk_${JOB}_todos" WHERE _rowid > 0 ORDER BY _rowid LIMIT 5`)
        .toArray()
        .map((r) => JSON.stringify(r))
        .join(" ");
      expect(plan).toContain("USING");
      expect(plan).toContain("_rowid");
    });
  });

  it("records objects and the DO exposes the RPC wrappers", async () => {
    const stub = freshStub();
    await runInDurableObject(stub, async (_inst, state) => {
      const sql = state.storage.sql;
      createJob(sql, jobInput(JOB), 1000);
      addObject(sql, JOB, "r2", "k1", "d");
      expect(listObjects(sql, JOB)).toEqual([{ kind: "r2", ref: "k1", detail: "d" }]);
    });
    const job = await stub.backupGetJob(JOB);
    expect(job?.id).toBe(JOB);
    expect(await stub.backupListEntries(JOB)).toEqual([]);
  });

  it("a document outcome is recorded once: the first write wins", async () => {
    const stub = freshStub();
    await stub.backupCreateJob(jobInput(JOB), 1);
    expect(await stub.backupRecordDocOutcome(JOB, 7, "shredded")).toBe("shredded");
    expect(await stub.backupRecordDocOutcome(JOB, 7, "ok")).toBe("shredded");
    expect(await stub.backupRecordDocOutcome(JOB, 8, "ok")).toBe("ok");
    expect(await stub.backupRecordDocOutcome(JOB, 8, "shredded")).toBe("ok");
    const outcomes = (await stub.backupListObjects(JOB)).filter((o) => o.kind === "doc_outcome");
    expect(outcomes).toEqual([
      { kind: "doc_outcome", ref: "7", detail: "shredded" },
      { kind: "doc_outcome", ref: "8", detail: "ok" },
    ]);
  });
});
