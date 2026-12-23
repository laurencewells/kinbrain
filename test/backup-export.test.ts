import { reset, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { DOCUMENT_GONE, EXPORT_PART_BYTES, EXPORT_PART_TARGET_BYTES, exportStep } from "../src/backup/exportSteps";
import { runStep, type JobHooks } from "../src/backup/runner";
import { MemoryTransport } from "../src/backup/transport";
import { BACKUP_FORMAT, INCLUDED_TABLES, ZIP_NAME_PATTERN, type BackupManifest, type DocumentIndexEntry } from "../src/backup/format";
import { JOB_HOOKS, JOB_WORK } from "../src/backup/jobs";
import type { BackupJob } from "../src/backup/jobStore";
import { KBK_CHUNK_BYTES, KBK_TAG_BYTES, openKbk } from "../src/backup/cipher";
import { ZIP_MAX_ENTRIES, ZipLimitError } from "../src/backup/zip";
import { putEncryptedHouseholdObject } from "../src/security/r2Vault";
import { sha256Hex, sha256Init, sha256Update } from "../src/backup/sha256";
import type { KinbrainEnv } from "../src/env";
import pkg from "../package.json";
import {
  AI_KEY,
  FEED_TOKEN,
  MCP_PREFIX,
  MEMBERS,
  PASSPHRASE,
  doStub,
  drain as drainWithHooks,
  liveTablesAsJsonl,
  openBundle,
  padConversation,
  withPartSpy,
  seedHousehold,
  startExport,
} from "./helpers/backupFixtures";
import { signInMobile } from "./helpers/mobileSession";
import { createOpsApp } from "../src/ops/index";

const kenv = env as unknown as KinbrainEnv;

// These tests compare bundles from back-to-back exports of one household, so the finish hooks
// must not add audit rows or chat messages between them. The real hooks are covered in
// backup-routes.test.ts.
const QUIET_HOOKS: JobHooks = {
  onDone: async (ctx) => ctx.stub.backupDropSnapshot(ctx.job.id),
  onFailed: async (ctx) => ctx.stub.backupDropSnapshot(ctx.job.id),
};
const drain: typeof drainWithHooks = (e, s, o = {}) => drainWithHooks(e, s, { hooks: QUIET_HOOKS, ...o });
const MiB = 1024 * 1024;

afterEach(async () => {
  await reset();
});

function hashText(text: string): string {
  return sha256Hex(sha256Update(sha256Init(), new TextEncoder().encode(text)));
}

function countLines(text: string): number {
  return text === "" ? 0 : text.split("\n").length - 1;
}

// Each test runs whole restores or exports through the DO, which under a loaded full run can pass 5 s.
describe("backup export", { timeout: 30_000 }, () => {
  it("is the registered export work", () => {
    expect(JOB_WORK.export).toBe(exportStep);
  });

  it("round trip at the zip level", async () => {
    const familyId = "bk-export-roundtrip";
    const seeded = await seedHousehold(kenv, familyId);
    // One table emptied, so the empty-table case is covered.
    await runInDurableObject(doStub(kenv, familyId), async (_i, state) => {
      state.storage.sql.exec("DELETE FROM reminders");
    });
    const started = await startExport(kenv, familyId);
    const job = await drain(kenv, started);
    expect(job.status).toBe("ready");

    const bundle = await openBundle(kenv, started.r2Key);
    for (const name of bundle.names) expect(name).toMatch(ZIP_NAME_PATTERN);
    expect(bundle.names[bundle.names.length - 1]).toBe("manifest.json");
    const manifest = JSON.parse(bundle.text("manifest.json")) as BackupManifest;
    expect(manifest).toMatchObject({
      format: BACKUP_FORMAT,
      format_version: 1,
      app_version: pkg.version,
      created_at: new Date(started.snapshotAt).toISOString(),
      snapshot_at: new Date(started.snapshotAt).toISOString(),
      created_by: "rob@example.com",
      source_household_id: familyId,
      complete: true,
    });
    expect(manifest.tables.map((t) => t.name)).toEqual([...INCLUDED_TABLES]);
    for (const t of manifest.tables) {
      const text = bundle.text(`tables/${t.name}.jsonl`);
      expect(t.row_count, t.name).toBe(countLines(text));
      expect(t.sha256, t.name).toBe(hashText(text));
      if (t.name !== "reminders") expect(t.row_count, t.name).toBeGreaterThan(0);
      for (const line of text.split("\n").filter(Boolean)) {
        expect(Object.keys(JSON.parse(line))).toEqual(t.columns);
      }
    }
    expect(manifest.tables.find((t) => t.name === "reminders")).toMatchObject({ row_count: 0, sha256: hashText("") });
    expect(manifest.tables.find((t) => t.name === "reminders")!.columns.length).toBeGreaterThan(0);

    const settings = JSON.parse(bundle.text("settings.json")) as Record<string, unknown>;
    expect(Object.keys(settings)).toEqual(expect.arrayContaining(["guard_settings", "custom_icon", "household_ai_config"]));
    expect(JSON.parse(bundle.text("members.json"))).toEqual(MEMBERS);

    const index = bundle
      .text("documents/index.jsonl")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as DocumentIndexEntry);
    expect(index.map((e) => e.doc_id)).toEqual(seeded.docs.map((d) => d.id));
    let totalBytes = 0;
    for (const d of seeded.docs) {
      const e = index.find((x) => x.doc_id === d.id)!;
      expect(e).toMatchObject({ status: "ok", original_r2_key: d.r2Key, mime_type: d.mimeType, size_bytes: d.bytes.length });
      expect(e.path).toMatch(/^documents\//);
      expect(bundle.bytes(e.path!)).toEqual(d.bytes);
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", d.bytes));
      expect(e.sha256).toBe([...digest].map((b) => b.toString(16).padStart(2, "0")).join(""));
      totalBytes += d.bytes.length;
    }
    expect(manifest.documents).toEqual({ count: 2, total_bytes: totalBytes });
  });

  it("point in time", async () => {
    const familyId = "bk-export-pit";
    const seeded = await seedHousehold(kenv, familyId);
    const stub = doStub(kenv, familyId);
    // Enough chat history that the export takes more than one step.
    await padConversation(kenv, familyId, 15_000);
    const clickTime = await liveTablesAsJsonl(kenv, familyId);
    const started = await startExport(kenv, familyId);

    // The family keeps using the app after step 0: none of this may reach the bundle.
    let changedAfterStep = -1;
    const job = await drain(kenv, started, {
      afterStep: async (step) => {
        if (changedAfterStep >= 0) return;
        changedAfterStep = step;
        await stub.applyTodoOps([{ op: "upsert", id: seeded.todoIds[0], title: "Call the plumber (edited)" }] as never, {
          actorName: "Rob",
        });
        await stub.deleteTodo(seeded.todoIds[1]!, { hard: true });
        await stub.upsertShoppingItem({ name: "Bread", actor: "Rob" });
        // Deleting a document the way the app does (portal DELETE /node/:id): drop the node,
        // then its R2 object. Crypto-shredding is household-wide only, so it isn't used here.
        const removed = await stub.deleteNode(seeded.docs[1]!.id);
        expect(removed).toEqual({ deleted: true, r2Key: seeded.docs[1]!.r2Key });
        await kenv.MEDIA_BUCKET.delete(removed.r2Key!);
      },
    });
    expect(job.status).toBe("ready");
    expect(changedAfterStep).toBe(0);
    expect(job.step).toBeGreaterThan(1);

    const live = await liveTablesAsJsonl(kenv, familyId);
    expect(live.todos).not.toBe(clickTime.todos);
    expect(live.shopping_items).not.toBe(clickTime.shopping_items);

    const bundle = await openBundle(kenv, started.r2Key);
    for (const t of INCLUDED_TABLES) expect(bundle.text(`tables/${t}.jsonl`), t).toBe(clickTime[t]);

    const index = bundle
      .text("documents/index.jsonl")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as DocumentIndexEntry);
    expect(index.find((e) => e.doc_id === seeded.docs[0]!.id)?.status).toBe("ok");
    expect(index.find((e) => e.doc_id === seeded.docs[1]!.id)).toMatchObject({ status: "shredded", path: null, sha256: null });
    const manifest = JSON.parse(bundle.text("manifest.json")) as BackupManifest;
    expect(manifest.documents).toEqual({ count: 1, total_bytes: seeded.docs[0]!.bytes.length });
  }, 60_000);

  it("a step that runs twice gives the same bundle", async () => {
    const familyId = "bk-export-twice";
    await seedHousehold(kenv, familyId);
    await padConversation(kenv, familyId, 15_000); // more than one step, so redone steps re-upload parts
    const a = await startExport(kenv, familyId, "bk_aaaaaaaaaaaa");
    expect((await drain(kenv, a)).status).toBe("ready");
    const b = await startExport(kenv, familyId, "bk_bbbbbbbbbbbb");
    const jobB = await drain(kenv, b, { twice: true, redo: true });
    expect(jobB.status).toBe("ready");
    expect(jobB.step).toBeGreaterThan(1);

    const za = await openBundle(kenv, a.r2Key);
    const zb = await openBundle(kenv, b.r2Key);
    expect(zb.names).toEqual(za.names);
    for (const name of za.names) {
      if (name === "manifest.json") continue;
      expect(zb.bytes(name), name).toEqual(za.bytes(name));
    }
    // Same household, so only the two jobs' snapshot times differ.
    const strip = (text: string) => {
      const m = JSON.parse(text) as Record<string, unknown>;
      delete m.created_at;
      delete m.snapshot_at;
      return m;
    };
    expect(strip(zb.text("manifest.json"))).toEqual(strip(za.text("manifest.json")));
  }, 60_000);

  it("a finished step returns done again without doing anything", async () => {
    const familyId = "bk-export-finished";
    await seedHousehold(kenv, familyId);
    const started = await startExport(kenv, familyId);
    const job = await drain(kenv, started);
    expect(job.cursor.phase).toBe("done");
    const before = await kenv.MEDIA_BUCKET.head(started.r2Key);
    const result = await exportStep({
      env: kenv,
      familyId,
      job,
      stub: doStub(kenv, familyId) as never,
      kbk: undefined as never,
    });
    expect(result).toMatchObject({ done: true, cursor: job.cursor, writerState: job.writerState, counts: job.counts });
    expect(result.entries ?? []).toEqual([]);
    expect((await kenv.MEDIA_BUCKET.head(started.r2Key))?.etag).toBe(before?.etag);
  });

  it("a zip that is an exact multiple of 64 KiB ends with an empty last chunk", async () => {
    const familyId = "bk-export-aligned";
    const seeded = await seedHousehold(kenv, familyId);
    const doc = seeded.docs[0]!;
    let size = doc.bytes.length;
    let zipLength = 0;
    let r2Key = "";
    // Grow one document until the zip lands on a chunk boundary (its index line can grow a digit).
    for (let attempt = 0; attempt < 4; attempt++) {
      await putEncryptedHouseholdObject(kenv, { familyId, r2Key: doc.r2Key, data: new Uint8Array(size).fill(3) });
      const started = await startExport(kenv, familyId);
      expect((await drain(kenv, started)).status).toBe("ready");
      zipLength = (await openBundle(kenv, started.r2Key)).zip.length;
      r2Key = started.r2Key;
      if (zipLength % KBK_CHUNK_BYTES === 0) break;
      size += KBK_CHUNK_BYTES - (zipLength % KBK_CHUNK_BYTES);
    }
    expect(zipLength % KBK_CHUNK_BYTES).toBe(0);
    const file = await kenv.MEDIA_BUCKET.get(r2Key);
    const kbk = await openKbk(PASSPHRASE, new Uint8Array(await file!.arrayBuffer()));
    const fullChunks = zipLength / KBK_CHUNK_BYTES;
    // n full chunks, then an empty last chunk (its tag only).
    expect(file!.size).toBe(kbk.headerBytes.length + fullChunks * (KBK_CHUNK_BYTES + KBK_TAG_BYTES) + KBK_TAG_BYTES);
  });

  it("enforces the zip entry limit as entries are produced", async () => {
    const familyId = "bk-export-limit";
    const started = await startExport(kenv, familyId);
    const job = (await doStub(kenv, familyId).backupGetJob(started.jobId)) as unknown as BackupJob;
    const ctx = {
      env: kenv,
      familyId,
      stub: doStub(kenv, familyId) as never,
      kbk: undefined as never,
      job: {
        ...job,
        cursor: { phase: "tables", table: 0, afterRowid: 0, stage: "begin", offset: 0 },
        writerState: {
          zip: { offset: 0, open: null },
          chunkIndex: 0,
          carry: "",
          uploadId: "u",
          parts: [],
          entryCount: ZIP_MAX_ENTRIES,
          tableHash: null,
          tableRows: 0,
          fileSha: null,
          tables: [],
          docTotals: { count: 0, bytes: 0 },
        },
      },
    };
    await expect(exportStep(ctx)).rejects.toBeInstanceOf(ZipLimitError);
  });

  it("a document gone before the export reaches it is listed as shredded", async () => {
    const familyId = "bk-export-gone-early";
    const seeded = await seedHousehold(kenv, familyId);
    const started = await startExport(kenv, familyId);
    await kenv.MEDIA_BUCKET.delete(seeded.docs[0]!.r2Key);
    expect((await drain(kenv, started)).status).toBe("ready");

    const objects = await doStub(kenv, familyId).backupListObjects(started.jobId);
    expect(objects.filter((o) => o.kind === "doc_outcome").map((o) => o.detail)).toEqual(["shredded", "ok"]);
    const bundle = await openBundle(kenv, started.r2Key);
    const index = bundle.text("documents/index.jsonl").split("\n").filter(Boolean).map((l) => JSON.parse(l) as DocumentIndexEntry);
    expect(index.map((e) => e.status)).toEqual(["shredded", "ok"]);
    expect(bundle.names.filter((n) => n.startsWith("documents/") && n !== "documents/index.jsonl")).toEqual([index[1]!.path]);
  });

  it("a redone step obeys the recorded shredded outcome even if the document comes back", async () => {
    const familyId = "bk-export-redo-shredded";
    const seeded = await seedHousehold(kenv, familyId);
    const doc = seeded.docs[1]!;
    const started = await startExport(kenv, familyId);
    await kenv.MEDIA_BUCKET.delete(doc.r2Key);

    const first = new Map<number, Uint8Array>();
    const second = new Map<number, Uint8Array>();
    const job = await drain(kenv, started, {
      work: async (ctx) => {
        // Attempt 1 sees the document missing, records "shredded", uploads, then crashes.
        await expect(
          exportStep({ ...ctx, env: withPartSpy(kenv, (n, b) => first.set(n, b), { failComplete: true }) }),
        ).rejects.toThrow("crashed");
        // The document is back before the redo.
        await putEncryptedHouseholdObject(kenv, { familyId, r2Key: doc.r2Key, data: doc.bytes });
        return exportStep({ ...ctx, env: withPartSpy(kenv, (n, b) => second.set(n, b)) });
      },
    });
    expect(job.status).toBe("ready");
    expect(first.size).toBeGreaterThan(0);
    expect(second).toEqual(first);

    const bundle = await openBundle(kenv, started.r2Key);
    const index = bundle.text("documents/index.jsonl").split("\n").filter(Boolean).map((l) => JSON.parse(l) as DocumentIndexEntry);
    expect(index.find((e) => e.doc_id === doc.id)).toMatchObject({ status: "shredded", path: null, sha256: null });
  });

  it(
    "a document deleted after its header was written fails the job",
    async () => {
      const familyId = "bk-export-gone-mid-header";
      const seeded = await seedHousehold(kenv, familyId);
      const stub = doStub(kenv, familyId);
      await padConversation(kenv, familyId, 8_800);
      await runInDurableObject(stub, async (_i, state) => {
        state.storage.sql.exec("UPDATE conversation_messages SET text = 'x' WHERE id = 'pad-id-0'");
      });
      // Tune one message's length until the first document's local header starts 10 bytes
      // before the end of step 0's plaintext, so step 0 ends inside that header.
      const target = EXPORT_PART_TARGET_BYTES - 10;
      let tuner = 1;
      let headerOffset = -1;
      for (let attempt = 0; attempt < 3 && headerOffset !== target; attempt++) {
        const probe = await startExport(kenv, familyId);
        expect((await drain(kenv, probe)).status).toBe("ready");
        const bundle = await openBundle(kenv, probe.r2Key);
        headerOffset = bundle.entries.find((e) => e.name.startsWith("documents/") && e.name !== "documents/index.jsonl")!
          .headerOffset;
        if (headerOffset === target) break;
        tuner += target - headerOffset;
        expect(tuner).toBeGreaterThan(0);
        expect(tuner).toBeLessThan(1_900_000);
        await runInDurableObject(stub, async (_i, state) => {
          state.storage.sql.exec("UPDATE conversation_messages SET text = ? WHERE id = 'pad-id-0'", "x".repeat(tuner));
        });
      }
      expect(headerOffset).toBe(target);

      const started = await startExport(kenv, familyId);
      const transport = new MemoryTransport();
      // The real hooks run here (no bundles are compared): the failed job's upload must be aborted.
      let aborted = 0;
      const spyEnv = withPartSpy(kenv, () => {}, { onAbort: () => void aborted++ });
      await runStep(spyEnv, transport, { familyId, jobId: started.jobId, step: 0 }, JOB_WORK, JOB_HOOKS);
      const afterStep0 = (await stub.backupGetJob(started.jobId)) as unknown as BackupJob;
      expect(afterStep0.cursor).toMatchObject({ phase: "documents", stage: "begin", offset: 10 });

      await kenv.MEDIA_BUCKET.delete(seeded.docs[0]!.r2Key);
      for (let msg = transport.next(); msg; msg = transport.next()) {
        await runStep(spyEnv, transport, msg, JOB_WORK, JOB_HOOKS);
      }
      const job = (await stub.backupGetJob(started.jobId)) as unknown as BackupJob;
      expect(job.status).toBe("failed");
      expect(job.error).toBe(DOCUMENT_GONE);
      expect(aborted).toBe(1);
      expect(await kenv.MEDIA_BUCKET.head(started.r2Key)).toBeNull();
    },
    120_000,
  );

  it("secrets never leave", async () => {
    const familyId = "bk-export-secrets";
    const ops = await createOpsApp().fetch(
      new Request("https://ops.kinbrain.example.com/ops/api/households", {
        method: "POST",
        headers: { Authorization: "Bearer test-verify-token", "Content-Type": "application/json" },
        body: JSON.stringify({ familyId, adminEmail: "rob@example.com", adminLabel: "Rob" }),
      }),
      kenv,
    );
    expect(ops.status).toBe(200);
    const mobileToken = await signInMobile(kenv, "rob@example.com");
    expect(mobileToken).toMatch(/^kinbrain_mob_/);
    await seedHousehold(kenv, familyId);
    const secrets = await runInDurableObject(doStub(kenv, familyId), async (_i, state) => ({
      feed: state.storage.sql.exec("SELECT COUNT(*) AS n FROM calendar_feed_tokens").one().n,
      mcp: state.storage.sql.exec("SELECT COUNT(*) AS n FROM mcp_tokens").one().n,
      push: state.storage.sql.exec("SELECT COUNT(*) AS n FROM push_subscriptions").one().n,
    }));
    expect(secrets).toEqual({ feed: 1, mcp: 1, push: 1 });

    const started = await startExport(kenv, familyId);
    expect((await drain(kenv, started)).status).toBe("ready");
    const bundle = await openBundle(kenv, started.r2Key);
    const latin1 = (b: Uint8Array) => new TextDecoder("latin1").decode(b);
    const text = latin1(bundle.zip);
    for (const secret of ["kinbrain_mob_", mobileToken, "f".repeat(64), "wrappedKey", AI_KEY, FEED_TOKEN, "secret-endpoint"]) {
      expect(text.includes(secret), secret).toBe(false);
    }
    // The MCP token itself is never stored; the app's own audit log names its short visible
    // prefix (as the token list does). That audit row is the only place the prefix appears.
    const withMcp = bundle.names.filter((n) => latin1(bundle.bytes(n)).includes("kinbrain_mcp_"));
    expect(withMcp).toEqual(["tables/audit_log.jsonl"]);
    const mcpLines = bundle.text("tables/audit_log.jsonl").split("\n").filter((l) => l.includes("kinbrain_mcp_"));
    expect(mcpLines.map((l) => JSON.parse(l))).toEqual([expect.objectContaining({ action: "mcp_token_mint", target: MCP_PREFIX })]);
  });

  it(
    "large table spans parts",
    async () => {
      const familyId = "bk-export-large";
      const ROWS = 30_000;
      await padConversation(kenv, familyId, ROWS);

      const partSizes = new Map<number, number>();
      const spyEnv = withPartSpy(kenv, (n, bytes) => partSizes.set(n, bytes.byteLength));

      const started = await startExport(kenv, familyId);
      expect((await drain(kenv, started, { env: spyEnv })).status).toBe("ready");

      const sizes = [...partSizes.entries()].sort((x, y) => x[0] - y[0]).map(([, s]) => s);
      expect(sizes.length).toBeGreaterThan(1);
      for (const s of sizes.slice(0, -1)) {
        expect(s).toBeGreaterThanOrEqual(5 * MiB);
        expect(s).toBe(EXPORT_PART_BYTES); // R2 requires every part but the last to be the same size
      }
      expect(sizes[sizes.length - 1]).toBeLessThanOrEqual(EXPORT_PART_BYTES);

      const bundle = await openBundle(kenv, started.r2Key);
      const text = bundle.text("tables/conversation_messages.jsonl");
      expect(countLines(text)).toBe(ROWS);
      expect(text.length).toBeGreaterThan(16 * MiB);
    },
    180_000,
  );
});
