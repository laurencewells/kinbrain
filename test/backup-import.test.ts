import { reset, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PermanentJobError } from "../src/backup/errors";
import { encodeCell, INCLUDED_TABLES, isAllowedSetting, type SqlValue } from "../src/backup/format";
import { makeImportStep } from "../src/backup/importSteps";
import { DEFAULT_WRITE_DEPS, NEXT_STEPS, restoreSummary } from "../src/backup/importWrite";
import { prepareImport, ROLLBACK_PENDING } from "../src/backup/jobStore";
import type { JobHooks, StepWork } from "../src/backup/runner";
import { getEncryptedHouseholdObject } from "../src/security/r2Vault";
import { getPortalUser, listPortalUsers, putPortalUser } from "../src/security/routing";
import { doStub } from "./helpers/backupFixtures";
import { buildZip, encrypt, exportedBundle, kenv, replaceFile, setup, utf8, withTable } from "./helpers/restoreFixtures";

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

/** Hooks that do nothing, so a test sees only what the steps wrote. */
const QUIET_HOOKS: JobHooks = { onDone: async () => {}, onFailed: async () => {} };

type Row = Record<string, unknown>;

/** A row in a comparable form: keys sorted, and a document's own object key and DEK version left out. */
function normalize(table: string, row: Row): string {
  const out: Row = {};
  for (const k of Object.keys(row).sort()) out[k] = row[k];
  if (table === "nodes" && out.type === "Document" && typeof out.props === "string") {
    const props = JSON.parse(out.props) as Row;
    delete props.r2_key;
    delete props.dek_version;
    out.props = JSON.stringify(props, Object.keys(props).sort());
  }
  return JSON.stringify(out);
}

/**
 * Every included table of a household, each as sorted normalized rows. Audit rows for a household's
 * own document key are left out on both sides: B makes its own when the restore first stores a document.
 */
async function liveTables(familyId: string, opts: { withoutFailureNotice?: boolean } = {}): Promise<Record<string, string[]>> {
  // With `withoutFailureNotice`, the restore's own failure notice, its episode and its audit row are left out.
  const own = opts.withoutFailureNotice;
  const where: Record<string, string> = {
    audit_log: own ? " WHERE action NOT IN ('provision_r2_dek', 'backup.import.failed')" : " WHERE action <> 'provision_r2_dek'",
    ...(own
      ? {
          conversation_messages: " WHERE id NOT LIKE 'backup:%'",
          episodes: " WHERE id NOT IN (SELECT episode_id FROM conversation_messages WHERE id LIKE 'backup:%' AND episode_id IS NOT NULL)",
        }
      : {}),
  };
  return runInDurableObject(doStub(kenv, familyId), async (_i, state) => {
    const out: Record<string, string[]> = {};
    for (const t of INCLUDED_TABLES) {
      const cursor = state.storage.sql.exec(`SELECT * FROM "${t}"${where[t] ?? ""}`);
      const cols = cursor.columnNames;
      out[t] = [...cursor.raw<SqlValue[]>()]
        .map((r) => {
          const row: Row = {};
          cols.forEach((c, i) => (row[c] = encodeCell(r[i] as SqlValue)));
          return normalize(t, row);
        })
        .sort();
    }
    return out;
  });
}

/** The bundle's tables in the same form. */
function bundleTables(text: (name: string) => string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const t of INCLUDED_TABLES) {
    out[t] = text(`tables/${t}.jsonl`)
      .split("\n")
      .filter((l) => l !== "")
      .map((l) => JSON.parse(l) as Row)
      .filter((r) => !(t === "audit_log" && r.action === "provision_r2_dek"))
      .map((r) => normalize(t, r))
      .sort();
  }
  return out;
}

async function settingsOf(familyId: string): Promise<Record<string, unknown>> {
  return runInDurableObject(doStub(kenv, familyId), async (_i, state) => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of state.storage.kv.list()) if (isAllowedSetting(k)) out[k] = v;
    return out;
  });
}

async function r2Keys(prefix: string): Promise<string[]> {
  return (await kenv.MEDIA_BUCKET.list({ prefix })).objects.map((o) => o.key).sort();
}

async function snapshotTables(familyId: string, jobId: string): Promise<string[]> {
  return runInDurableObject(doStub(kenv, familyId), async (_i, state) =>
    state.storage.sql
      .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE ?", `_bk_${jobId}_%`)
      .toArray()
      .map((r) => r.name),
  );
}

async function portalState(familyId: string) {
  return (await listPortalUsers(kenv, familyId)).map((u) => ({ email: u.email, role: u.role, personId: u.personId ?? null })).sort((a, b) => a.email.localeCompare(b.email));
}

/** An import that runs each step twice, keeping the second result, as a crash before saving would. */
function redone(step: StepWork): StepWork {
  return async (ctx) => {
    await step(ctx);
    return step(ctx);
  };
}

/** The import with a document writer that fails on the `n`th document. */
function failingOnDocument(n: number, message = "Disk full"): StepWork {
  let calls = 0;
  return makeImportStep(undefined, {
    ...DEFAULT_WRITE_DEPS,
    putDocument: async (env, input) => {
      if (++calls === n) throw new PermanentJobError(message);
      return DEFAULT_WRITE_DEPS.putDocument(env, input);
    },
  });
}

/** Seeds the target with setup Person nodes, as a new household has, and returns its tables. */
async function seedPeople(familyId: string) {
  await doStub(kenv, familyId).commitMutation({
    nodes: [
      { id: "person:setup-a", type: "Person", label: "Setup A" },
      { id: "person:setup-b", type: "Person", label: "Setup B" },
    ],
    edges: [],
  } as never);
}

// Each test runs whole restores or exports through the DO, which under a loaded full run can pass 5 s.
describe("restore write pass", { timeout: 30_000 }, () => {
  it("round trip", async () => {
    const t = await setup({ hooks: QUIET_HOOKS });
    const { bundle, file, seeded } = await exportedBundle();
    await seedPeople(t.familyId);
    const job = await t.restore(file);
    expect(job.error).toBeNull();
    expect(job.status).toBe("ready");
    expect(job.counts.documents_restored).toBe(2);

    // Table by table, B holds exactly what A's bundle holds.
    expect(await liveTables(t.familyId)).toEqual(bundleTables(bundle.text));

    // The allow-listed settings are equal (the AI config keeps only its provider and models).
    const settings = await settingsOf(t.familyId);
    const expected = JSON.parse(bundle.text("settings.json")) as Record<string, unknown>;
    const { household_ai_config: ai, ...rest } = settings;
    const { household_ai_config: aiExpected, ...restExpected } = expected;
    expect(rest).toEqual(restExpected);
    expect(ai).toMatchObject(aiExpected as Record<string, unknown>);

    // Each document is under B's prefix and decrypts there to the original bytes.
    const docs = await runInDurableObject(doStub(kenv, t.familyId), async (_i, state) =>
      state.storage.sql
        .exec<{ id: string; props: string }>("SELECT id, props FROM nodes WHERE type = 'Document' ORDER BY id")
        .toArray()
        .map((r) => ({ id: r.id, props: JSON.parse(r.props) as Record<string, unknown> })),
    );
    expect(docs).toHaveLength(2);
    for (const d of docs) {
      const key = d.props.r2_key as string;
      expect(key.startsWith(`${t.familyId}/`)).toBe(true);
      expect(typeof d.props.dek_version).toBe("number");
      const read = await getEncryptedHouseholdObject(kenv, { familyId: t.familyId, r2Key: key });
      expect(read.status).toBe("ok");
      const original = seeded.docs.find((s) => s.id === d.id)!;
      expect(read.status === "ok" && [...read.data]).toEqual([...original.bytes]);
    }

    // The FTS index was filled by the triggers.
    const found = await runInDurableObject(doStub(kenv, t.familyId), async (_i, state) =>
      state.storage.sql.exec<{ node_id: string }>("SELECT node_id FROM nodes_fts WHERE nodes_fts MATCH 'boiler'").toArray().map((r) => r.node_id),
    );
    expect(found).toContain("doc:boiler-manual");
  });

  it("every write step can be redone without duplicating anything", async () => {
    const t = await setup({ hooks: QUIET_HOOKS });
    const { bundle, file } = await exportedBundle({ pad: 200 });
    const job = await t.restore(file, redone(makeImportStep(1)));
    expect(job.error).toBeNull();
    expect(job.status).toBe("ready");
    expect(job.counts.documents_restored).toBe(2);
    expect(await liveTables(t.familyId)).toEqual(bundleTables(bundle.text));
    expect(await r2Keys(`${t.familyId}/`)).toHaveLength(2);
  });

  it("an older bundle fills defaults", async () => {
    const t = await setup({ hooks: QUIET_HOOKS });
    const { files } = await exportedBundle({
      beforeExport: async (familyId) => {
        await runInDurableObject(doStub(kenv, familyId), async (_i, state) => {
          state.storage.sql.exec("UPDATE todos SET timezone = 'America/New_York'");
        });
      },
    });
    const all = files();
    const manifest = JSON.parse(new TextDecoder().decode(all.find(([n]) => n === "manifest.json")![1])) as {
      tables: { name: string; columns: string[] }[];
    };
    const columns = manifest.tables.find((x) => x.name === "todos")!.columns.filter((c) => c !== "timezone");
    const todos = new TextDecoder()
      .decode(all.find(([n]) => n === "tables/todos.jsonl")![1])
      .split("\n")
      .filter((l) => l !== "")
      .map((l) => {
        const row = JSON.parse(l) as Row;
        expect(row.timezone).toBe("America/New_York");
        delete row.timezone;
        return JSON.stringify(row) + "\n";
      })
      .join("");
    const job = await t.restore(await encrypt(buildZip(await withTable(all, "todos", todos, columns))));
    expect(job.error).toBeNull();
    expect(job.status).toBe("ready");
    const zones = await runInDurableObject(doStub(kenv, t.familyId), async (_i, state) =>
      state.storage.sql.exec<{ timezone: string }>("SELECT timezone FROM todos").toArray().map((r) => r.timezone),
    );
    expect(zones).toEqual(["Europe/London", "Europe/London"]);
  });

  it("a newer bundle drops unknown columns and tables, and reports them", async () => {
    const t = await setup({ hooks: QUIET_HOOKS });
    const { files } = await exportedBundle();
    const all = files();
    const todos = new TextDecoder()
      .decode(all.find(([n]) => n === "tables/todos.jsonl")![1])
      .split("\n")
      .filter((l) => l !== "")
      .map((l) => JSON.stringify({ ...(JSON.parse(l) as Row), colour: "blue" }) + "\n")
      .join("");
    let changed = await withTable(all, "todos", todos);
    // A table this version has never heard of.
    const future = utf8.encode('{"id":"f1","what":"x"}\n');
    const futureSha = [...new Uint8Array(await crypto.subtle.digest("SHA-256", future))].map((b) => b.toString(16).padStart(2, "0")).join("");
    changed = replaceFile([...changed, ["tables/future_things.jsonl", future]], "manifest.json", (s) => {
      const m = JSON.parse(s) as { tables: unknown[] };
      m.tables.push({ name: "future_things", columns: ["id", "what"], row_count: 1, sha256: futureSha });
      return JSON.stringify(m);
    });
    const job = await t.restore(await encrypt(buildZip(changed)));
    expect(job.error).toBeNull();
    expect(job.status).toBe("ready");
    expect(job.counts["dropped:todos.colour"]).toBe(2);
    expect(job.counts["rows:todos"]).toBe(2);
    expect(job.counts.skipped_tables).toEqual(["future_things"]);
    const titles = await runInDurableObject(doStub(kenv, t.familyId), async (_i, state) =>
      state.storage.sql.exec<{ title: string }>("SELECT title FROM todos ORDER BY title").toArray().map((r) => r.title),
    );
    expect(titles).toEqual(["Book the MOT", "Call the plumber about the boiler"]);
  });

  it("a restore that fails halfway rolls back to empty", async () => {
    const t = await setup();
    const { file } = await exportedBundle();
    await seedPeople(t.familyId);
    const jobId = await t.upload(file);
    expect((await t.startImport(jobId)).status).toBe(202);
    const before = await liveTables(t.familyId);
    const portalsBefore = await portalState(t.familyId);
    expect(await r2Keys(`${t.familyId}/`)).toEqual([]);

    const job = await t.run(jobId, failingOnDocument(2));
    expect(job.status).toBe("failed");
    expect(job.error).toBe("Disk full");

    // Every table exactly as before (the failure notice aside), no new objects, no new sign-ins.
    expect(await liveTables(t.familyId, { withoutFailureNotice: true })).toEqual(before);
    expect(before.nodes).toHaveLength(2);
    expect(await r2Keys(`${t.familyId}/`)).toEqual([]);
    expect(await r2Keys(`_restore/${t.familyId}/`)).toEqual([]);
    expect(await portalState(t.familyId)).toEqual(portalsBefore);
    expect(await snapshotTables(t.familyId, job.id)).toEqual([]);
    await runInDurableObject(doStub(kenv, t.familyId), async (_i, state) => {
      const sql = state.storage.sql;
      expect(sql.exec("SELECT text FROM conversation_messages WHERE id LIKE 'backup:%'").toArray()).toEqual([
        { text: "Your restore didn't finish: Disk full." },
      ]);
      expect(sql.exec("SELECT action FROM audit_log WHERE target = ?", job.id).toArray()).toContainEqual({ action: "backup.import.failed" });
    });

    // A second rollback does nothing, and the household can try again.
    expect(await doStub(kenv, t.familyId).backupRollbackImport(job.id)).toBe("nothing");
    expect(await doStub(kenv, t.familyId).backupIsEmptyForRestore()).toEqual({ empty: true });
    expect((await t.call("POST", "/backup/uploads")).status).toBe(200);
  });

  it("a rollback still to run blocks new jobs until the sweep has run it", async () => {
    const t = await setup();
    const { file } = await exportedBundle();
    await seedPeople(t.familyId);
    const jobId = await t.upload(file);
    expect((await t.startImport(jobId)).status).toBe(202);
    const before = await liveTables(t.familyId);
    // The hook's rollback fails at its first R2 delete.
    const del = vi.spyOn(kenv.MEDIA_BUCKET, "delete").mockRejectedValueOnce(new Error("r2 down"));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const job = await t.run(jobId, failingOnDocument(2));
    expect(job.status).toBe("failed");
    expect(errors.mock.calls.some((c) => String(c[0]).includes("r2 down"))).toBe(true);
    del.mockRestore();

    const stub = doStub(kenv, t.familyId);
    expect(await stub.backupHasActiveJob()).toBe(true);
    expect((await t.call("POST", "/backup/uploads")).status).toBe(409);
    const told = () =>
      runInDurableObject(stub, async (_i, state) => ({
        notices: state.storage.sql.exec("SELECT text FROM conversation_messages WHERE id LIKE 'backup:%'").toArray(),
        audit: state.storage.sql.exec("SELECT action FROM audit_log WHERE target = ? AND action <> 'backup.import.start'", jobId).toArray(),
      }));
    // Nothing is said into the half-written household: the rollback would erase it.
    expect(await told()).toEqual({ notices: [], audit: [] });
    // The sweep comes back in ten minutes, not a day.
    await runInDurableObject(stub, async (_i, state) => {
      state.storage.kv.put("alarm_next_backup_sweep_ms", Date.now() - 1);
    });
    await runDurableObjectAlarm(stub);
    // Rolled back by that sweep; the next one is a day away again.
    expect(await liveTables(t.familyId, { withoutFailureNotice: true })).toEqual(before);
    expect(await stub.backupHasActiveJob()).toBe(false);
    const next = await runInDurableObject(stub, async (_i, state) => state.storage.kv.get<number>("alarm_next_backup_sweep_ms"));
    expect(next!).toBeGreaterThan(Date.now() + 23 * 60 * 60 * 1000);
    // The sweep that rolled it back sent the notice and the audit row, once.
    const once = { notices: [{ text: "Your restore didn't finish: Disk full." }], audit: [{ action: "backup.import.failed" }] };
    expect(await told()).toEqual(once);
    expect(await stub.backupSettleFailedImport(jobId)).toBe("nothing");
    await runInDurableObject(stub, async (_i, state) => {
      state.storage.kv.put("alarm_next_backup_sweep_ms", Date.now() - 1);
    });
    await runDurableObjectAlarm(stub);
    expect(await stub.backupSettleFailedImport(jobId)).toBe("nothing");
    expect(await told()).toEqual(once);
    expect((await t.call("POST", "/backup/uploads")).status).toBe(200);
  });

  it("a pending rollback refuses another import's prepare and polls every ten minutes", async () => {
    const t = await setup({ hooks: QUIET_HOOKS });
    const { file } = await exportedBundle();
    const failed = await t.restore(file, failingOnDocument(1));
    expect(failed.status).toBe("failed");
    const stub = doStub(kenv, t.familyId);
    // The sweep reschedules on the watchdog cadence while the rollback can't run.
    const spy = vi.spyOn(kenv.MEDIA_BUCKET, "delete").mockRejectedValue(new Error("r2 down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    await runInDurableObject(stub, async (_i, state) => {
      state.storage.kv.put("alarm_next_backup_sweep_ms", Date.now() - 1);
    });
    await runDurableObjectAlarm(stub);
    const next = await runInDurableObject(stub, async (_i, state) => state.storage.kv.get<number>("alarm_next_backup_sweep_ms"));
    expect(next!).toBeLessThanOrEqual(Date.now() + 10 * 60 * 1000);
    spy.mockRestore();
    // An import that is already running (started before the failure) can't empty the household.
    const outcome = await runInDurableObject(stub, async (_i, state) => {
      const sql = state.storage.sql;
      sql.exec(
        "INSERT INTO backup_jobs (id, family_id, kind, status, heartbeat_at, r2_key, created_by, notify_recipient, created_at) VALUES ('bk_second000001', ?, 'import', 'running', 0, 'k', 'u', 'n', 0)",
        t.familyId,
      );
      return prepareImport(state.storage, "bk_second000001", 0);
    });
    expect(outcome).toEqual({ ok: false, reason: ROLLBACK_PENDING });
  });

  it("a restore that fails after the members step puts sign-ins and settings back", async () => {
    // The restoring admin is the bundle's admin, so the restore relinks them; viv is created.
    const t = await setup({ admin: "rob@example.com" });
    const { file } = await exportedBundle();
    await seedPeople(t.familyId);
    const stub = doStub(kenv, t.familyId);
    await putPortalUser(kenv, { email: "rob@example.com", familyId: t.familyId, role: "admin", status: "active", personId: "person:setup-a" });
    await stub.setGuardSettings({ paused: true });
    const settingsBefore = await settingsOf(t.familyId);
    expect(settingsBefore.household_ai_config).toBeUndefined();
    const portalsBefore = await portalState(t.familyId);
    const tablesBefore = await liveTables(t.familyId);

    const step = makeImportStep();
    const job = await t.restore(file, async (ctx) => {
      if ((ctx.job.cursor as { phase?: string }).phase === "finish") {
        // By now the sign-ins and settings have been written.
        expect((await getPortalUser(kenv, "rob@example.com"))?.personId).toBe("person:rob");
        expect((await getPortalUser(kenv, "viv@example.com"))?.familyId).toBe(t.familyId);
        throw new PermanentJobError("Stopped");
      }
      return step(ctx);
    });
    expect(job.status).toBe("failed");
    expect(await portalState(t.familyId)).toEqual(portalsBefore);
    expect(await getPortalUser(kenv, "viv@example.com")).toBeNull();
    expect(await settingsOf(t.familyId)).toEqual(settingsBefore);
    const after = await liveTables(t.familyId);
    expect(after.nodes).toEqual(tablesBefore.nodes);
    expect(await r2Keys(`${t.familyId}/`)).toEqual([]);
  });

  it("a sign-in written after the job failed is undone", async () => {
    // rob is the restoring admin (relinked); viv is created. The job fails, and is rolled back,
    // between recording viv's sign-in and writing it.
    const t = await setup({ admin: "rob@example.com" });
    const { file } = await exportedBundle();
    await putPortalUser(kenv, { email: "rob@example.com", familyId: t.familyId, role: "admin", status: "active", personId: "person:setup-a" });
    const portalsBefore = await portalState(t.familyId);
    const jobId = await t.upload(file);
    expect((await t.startImport(jobId)).status).toBe(202);
    const stub = doStub(kenv, t.familyId);
    const job = await t.run(
      jobId,
      makeImportStep(undefined, {
        ...DEFAULT_WRITE_DEPS,
        putPortalUser: async (env, input) => {
          if (input.email === "viv@example.com") {
            await stub.backupMarkFailed(jobId, "Stopped responding");
            await stub.backupRollbackImport(jobId);
          }
          return DEFAULT_WRITE_DEPS.putPortalUser(env, input);
        },
      }),
    );
    expect(job.status).toBe("failed");
    expect(job.error).toBe("Stopped responding");
    expect(await getPortalUser(kenv, "viv@example.com")).toBeNull();
    expect(await portalState(t.familyId)).toEqual(portalsBefore);
  });

  it("a sign-in that joined another household just before the write is skipped, not moved", async () => {
    const t = await setup();
    const { file } = await exportedBundle();
    const other = `bk-other-${crypto.randomUUID().slice(0, 6)}`;
    const jobId = await t.upload(file);
    expect((await t.startImport(jobId)).status).toBe(202);
    let joined = false;
    const step = makeImportStep();
    const job = await t.run(jobId, async (ctx) => {
      // viv has no sign-in when the members step starts, and joins another household mid-step.
      if ((ctx.job.cursor as { phase?: string }).phase === "members" && !joined) {
        const real = kenv.USER_ROUTING.get.bind(kenv.USER_ROUTING);
        let reads = 0;
        vi.spyOn(kenv.USER_ROUTING, "get").mockImplementation((async (key: string, ...rest: unknown[]) => {
          if (key.endsWith("viv@example.com") && ++reads === 2 && !joined) {
            joined = true;
            await putPortalUser(kenv, { email: "viv@example.com", familyId: other, role: "member", status: "active" });
          }
          return (real as (...a: unknown[]) => unknown)(key, ...rest);
        }) as never);
      }
      return step(ctx);
    });
    expect(joined).toBe(true);
    expect(job.status).toBe("ready");
    expect(await getPortalUser(kenv, "viv@example.com")).toMatchObject({ familyId: other });
    expect(job.counts.skipped_members).toEqual(["viv@example.com"]);
  });

  it("a document key already in the household is never overwritten", async () => {
    const t = await setup();
    const { file, seeded } = await exportedBundle();
    const doc = seeded.docs[0]!;
    const taken = `${t.familyId}/${doc.r2Key.slice(doc.r2Key.indexOf("/") + 1)}`;
    await kenv.MEDIA_BUCKET.put(taken, "someone else's");
    const job = await t.restore(file);
    expect(job.status).toBe("failed");
    expect(job.error).toBe("Backup file is damaged (documents/index.jsonl)");
    expect(await (await kenv.MEDIA_BUCKET.get(taken))!.text()).toBe("someone else's");
    expect(await r2Keys(`${t.familyId}/`)).toEqual([taken]);
  });

  it("a row with no known column is skipped and its columns reported", async () => {
    const t = await setup({ hooks: QUIET_HOOKS });
    const { files } = await exportedBundle();
    const all = files();
    const todos = new TextDecoder().decode(all.find(([n]) => n === "tables/todos.jsonl")![1]) + '{"wings":"2","fins":"0"}\n';
    const job = await t.restore(await encrypt(buildZip(await withTable(all, "todos", todos))));
    expect(job.error).toBeNull();
    expect(job.status).toBe("ready");
    expect(job.counts["rows:todos"]).toBe(2);
    expect(job.counts["dropped:todos.wings"]).toBe(1);
    expect(job.counts["dropped:todos.fins"]).toBe(1);
  });

  it("the chat notice lists at most five names, each kept short", () => {
    const counts: Record<string, unknown> = { "rows:todos": 2, documents_restored: 0 };
    for (let i = 0; i < 8; i++) counts[`dropped:todos.${"c".repeat(100)}${i}`] = 1;
    const text = restoreSummary(counts);
    expect(text).toContain(" and 3 more.");
    // Each name is cut to 64 characters: "todos." and 57 c's, then the ellipsis.
    expect(text).not.toMatch(/c{58}/);
    expect(text.match(/todos\.c{57}…/g)).toHaveLength(5);
  });

  it("members", async () => {
    const t = await setup({ admin: "a@x.example" });
    const { files } = await exportedBundle();
    const otherFamily = `bk-other-${crypto.randomUUID().slice(0, 6)}`;
    await putPortalUser(kenv, { email: "c@x.example", familyId: otherFamily, role: "member", status: "active", personId: "person:c-elsewhere" });
    const members = [
      { email: "a@x.example", role: "member", personId: "person:rob", label: "Rob", status: "active" },
      { email: "b@x.example", role: "member", personId: "person:viv", label: "Viv", status: "active" },
      { email: "c@x.example", role: "member", personId: "person:c", label: "C", status: "active" },
    ];
    const changed = replaceFile(files(), "members.json", () => JSON.stringify(members));
    const job = await t.restore(await encrypt(buildZip(changed)));
    expect(job.error).toBeNull();
    expect(job.status).toBe("ready");

    // The restoring admin is relinked to the source Person and stays an admin, signed in.
    const a = await getPortalUser(kenv, "a@x.example");
    expect(a).toMatchObject({ familyId: t.familyId, role: "admin", status: "active", personId: "person:rob" });
    expect((await t.call("POST", "/backup/code")).status).toBe(200);
    // b had no sign-in: created here.
    expect(await getPortalUser(kenv, "b@x.example")).toMatchObject({ familyId: t.familyId, role: "member", personId: "person:viv", label: "Viv" });
    // c belongs to another household: untouched, and reported.
    expect(await getPortalUser(kenv, "c@x.example")).toMatchObject({ familyId: otherFamily, personId: "person:c-elsewhere" });
    expect(job.counts.skipped_members).toEqual(["c@x.example"]);
  });

  it("only app chats of people who sign in here are kept as notification recipients", async () => {
    const t = await setup({ hooks: QUIET_HOOKS });
    const { files } = await exportedBundle();
    const changed = replaceFile(files(), "settings.json", (text) => {
      const settings = JSON.parse(text) as Record<string, Record<string, unknown>>;
      settings.household_config = {
        ...(settings.household_config ?? { timezone: "Europe/London", briefingHour: 7, briefingMinute: 30 }),
        recipients: [
          { channel: "telegram", recipientId: "12345", personId: "person:rob" },
          { channel: "telegram", recipientId: "-100999" },
          // rob is one of the bundle's members, so signs in here once the restore has run.
          { channel: "app", recipientId: "mobile:Rob@Example.com", personId: "person:rob" },
          { channel: "app", recipientId: "mobile:stranger@example.com", personId: "person:x" },
          { channel: "email", recipientId: "rob@example.com", personId: "person:rob" },
        ],
        primaryChannels: { "person:rob": "telegram", "person:viv": "none", "person:x": "app" },
      };
      return JSON.stringify(settings);
    });
    const job = await t.restore(await encrypt(buildZip(changed)));
    expect(job.error).toBeNull();
    expect(job.status).toBe("ready");
    const config = (await settingsOf(t.familyId)).household_config as Record<string, unknown>;
    expect(config.recipients).toEqual([{ channel: "app", recipientId: "mobile:Rob@Example.com", personId: "person:rob" }]);
    expect(config.primaryChannels).toEqual({ "person:viv": "none" });
    expect(job.counts.dropped_recipients).toBe(4);
    expect(restoreSummary(job.counts)).toContain("Dropped 4 notification recipients — pair Telegram again.");
  });

  it("a sign-in here still linked to a Person the restore replaced is unlinked and reported", async () => {
    const t = await setup({ hooks: QUIET_HOOKS });
    const { file } = await exportedBundle();
    await seedPeople(t.familyId);
    const member = `member-${t.familyId}@example.com`;
    await putPortalUser(kenv, { email: t.admin, familyId: t.familyId, role: "admin", status: "active", personId: "person:setup-a" });
    await putPortalUser(kenv, { email: member, familyId: t.familyId, role: "member", status: "active", personId: "person:setup-b" });
    const job = await t.restore(file, redone(makeImportStep()));
    expect(job.error).toBeNull();
    expect(job.status).toBe("ready");
    expect(job.counts.unlinked_members).toEqual([t.admin, member].sort());
    expect(restoreSummary(job.counts)).toContain("Not linked to anyone in the restored household");
    // Unlinked, but each keeps their role; the restoring admin is still an admin and signed in.
    expect(await getPortalUser(kenv, t.admin)).toMatchObject({ role: "admin", status: "active" });
    expect((await getPortalUser(kenv, t.admin))?.personId).toBeUndefined();
    expect(await getPortalUser(kenv, member)).toMatchObject({ role: "member", status: "active" });
    expect((await getPortalUser(kenv, member))?.personId).toBeUndefined();
    expect((await t.call("POST", "/backup/code")).status).toBe(200);
  });

  it("a restore that fails after unlinking a sign-in links it back", async () => {
    const t = await setup({ hooks: QUIET_HOOKS });
    const { file } = await exportedBundle();
    await seedPeople(t.familyId);
    const member = `member-${t.familyId}@example.com`;
    await putPortalUser(kenv, { email: member, familyId: t.familyId, role: "member", status: "active", personId: "person:setup-b" });
    const step = makeImportStep();
    const job = await t.restore(file, async (ctx) => {
      if ((ctx.job.cursor as { phase?: string }).phase === "finish") {
        expect((await getPortalUser(kenv, member))?.personId).toBeUndefined();
        throw new PermanentJobError("Stopped");
      }
      return step(ctx);
    });
    expect(job.status).toBe("failed");
    expect(await doStub(kenv, t.familyId).backupSettleFailedImport(job.id)).toBe("done");
    expect((await getPortalUser(kenv, member))?.personId).toBe("person:setup-b");
  });

  it("a document the bundle lists as shredded is restored as shredded, not pointing at nothing", async () => {
    const t = await setup({ hooks: QUIET_HOOKS });
    let goneId = "";
    const { file } = await exportedBundle({
      beforeExport: async (familyId) => {
        const doc = await runInDurableObject(doStub(kenv, familyId), async (_i, state) =>
          state.storage.sql.exec<{ id: string; props: string }>("SELECT id, props FROM nodes WHERE type = 'Document' ORDER BY id LIMIT 1").one(),
        );
        goneId = doc.id;
        await kenv.MEDIA_BUCKET.delete((JSON.parse(doc.props) as { r2_key: string }).r2_key);
      },
    });
    const job = await t.restore(file, redone(makeImportStep()));
    expect(job.error).toBeNull();
    expect(job.status).toBe("ready");
    expect(job.counts.documents_restored).toBe(1);
    const props = await runInDurableObject(doStub(kenv, t.familyId), async (_i, state) =>
      JSON.parse(state.storage.sql.exec<{ props: string }>("SELECT props FROM nodes WHERE id = ?", goneId).one().props) as Record<string, unknown>,
    );
    expect(props.r2_key).toBeUndefined();
    expect(props.dek_version).toBeUndefined();
    expect(props).toMatchObject({ shredded: true, shredded_by: t.admin });
    expect(typeof props.shredded_at).toBe("string");
  });

  it("the AI key isn't restored, and the report says so", async () => {
    const t = await setup();
    const { file } = await exportedBundle();
    const jobId = await t.upload(file);
    expect((await t.startImport(jobId)).status).toBe(202);
    const job = await t.run(jobId);
    expect(job.status).toBe("ready");

    const ai = (await settingsOf(t.familyId)).household_ai_config as Record<string, unknown>;
    expect(ai).toMatchObject({ provider: "anthropic", model: "claude-sonnet-5-5" });
    expect(ai.encryptedApiKey).toBeUndefined();
    expect(JSON.stringify(ai)).not.toContain("SECRETAIKEY");
    expect(job.counts.next_steps).toBe(NEXT_STEPS);
    expect(NEXT_STEPS).toContain("Re-enter the AI key");

    // The finished-restore hooks: an audit row, a notice carrying the report, the upload and snapshot gone.
    await runInDurableObject(doStub(kenv, t.familyId), async (_i, state) => {
      const sql = state.storage.sql;
      expect(sql.exec("SELECT action FROM audit_log WHERE target = ?", jobId).toArray()).toEqual([{ action: "backup.import.done" }]);
      const notices = sql.exec<{ text: string }>("SELECT text FROM conversation_messages WHERE id LIKE 'backup:%'").toArray();
      expect(notices).toHaveLength(1);
      expect(notices[0]!.text).toMatch(/^Your restore is finished: \d+ rows and 2 documents restored\./);
      expect(notices[0]!.text).toContain("Re-enter the AI key");
    });
    expect(await kenv.MEDIA_BUCKET.head(`_restore/${t.familyId}/${jobId}.kbk`)).toBeNull();
    expect(await snapshotTables(t.familyId, jobId)).toEqual([]);
  });

  it("a household that gained data during the upload is refused before anything is deleted", async () => {
    const t = await setup();
    const { file } = await exportedBundle();
    const jobId = await t.upload(file);
    expect((await t.startImport(jobId)).status).toBe(202);
    await doStub(kenv, t.familyId).upsertShoppingItem({ name: "Bread", actor: "Someone", nowIso: new Date().toISOString() });
    const job = await t.run(jobId);
    expect(job.status).toBe("failed");
    expect(job.error).toBe("The household already has shopping items.");
    const items = await runInDurableObject(doStub(kenv, t.familyId), async (_i, state) =>
      state.storage.sql.exec<{ name: string }>("SELECT name FROM shopping_items").toArray().map((r) => r.name),
    );
    expect(items).toEqual(["Bread"]);
  });

  it("a document index line paired with another document's file is refused", async () => {
    const t = await setup();
    const { files } = await exportedBundle();
    const swapped = replaceFile(files(), "documents/index.jsonl", (s) => {
      const lines = s.split("\n").filter((l) => l !== "").map((l) => JSON.parse(l) as Row);
      const [first, second] = [lines[0]!.doc_id, lines[1]!.doc_id];
      lines[0]!.doc_id = second;
      lines[1]!.doc_id = first;
      return lines.map((l) => JSON.stringify(l) + "\n").join("");
    });
    const job = await t.restore(await encrypt(buildZip(swapped)));
    expect(job.status).toBe("failed");
    expect(job.error).toBe("Backup file is damaged (documents/index.jsonl)");
    expect(await t.householdRows()).toBe(0);
    expect(await r2Keys(`${t.familyId}/`)).toEqual([]);
  });

  it("the daily sweep rolls back a failed import its hooks didn't", async () => {
    const t = await setup({ hooks: QUIET_HOOKS });
    const { file } = await exportedBundle();
    await seedPeople(t.familyId);
    const before = await liveTables(t.familyId);
    const job = await t.restore(file, failingOnDocument(2));
    expect(job.status).toBe("failed");
    // Half written: the hooks did nothing.
    expect((await liveTables(t.familyId)).todos).toHaveLength(2);
    expect(await r2Keys(`${t.familyId}/`)).toHaveLength(1);

    await runInDurableObject(doStub(kenv, t.familyId), async (_i, state) => {
      state.storage.kv.put("alarm_next_backup_sweep_ms", Date.now() - 1);
    });
    await runDurableObjectAlarm(doStub(kenv, t.familyId));
    expect((await liveTables(t.familyId)).nodes).toEqual(before.nodes);
    expect(await t.householdRows()).toBe(before.nodes!.length);
    expect(await r2Keys(`${t.familyId}/`)).toEqual([]);
    expect(await snapshotTables(t.familyId, job.id)).toEqual([]);
    // The sweep told the admin, as the hooks didn't.
    await runInDurableObject(doStub(kenv, t.familyId), async (_i, state) => {
      const sql = state.storage.sql;
      expect(sql.exec("SELECT text FROM conversation_messages WHERE id LIKE 'backup:%'").toArray()).toEqual([
        { text: "Your restore didn't finish: Disk full." },
      ]);
      expect(sql.exec("SELECT action FROM audit_log WHERE target = ? AND action <> 'backup.import.start'", job.id).toArray()).toEqual([{ action: "backup.import.failed" }]);
    });
    // Rolled back, its bookkeeping is swept too, but for the markers that stop a second rollback or notice.
    const left = await runInDurableObject(doStub(kenv, t.familyId), async (_i, state) =>
      state.storage.sql.exec("SELECT kind, ref FROM backup_job_objects WHERE job_id = ? ORDER BY kind", job.id).toArray(),
    );
    expect(left).toEqual([
      { kind: "notified", ref: "failed" },
      { kind: "rolled_back", ref: job.id },
    ]);
  });
});

