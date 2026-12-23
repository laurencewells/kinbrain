// Shared fixtures for backup tests: seed a household, start an export job the way the
// route will, drain the job queue in memory, and decrypt the finished `.kbk`.

import { runInDurableObject } from "cloudflare:test";
import { bytesToBase64 } from "../../src/backup/base64";
import { chunkCount, chunkOffset, createKbk, openChunk, openKbk, wrapFileKeyForJob } from "../../src/backup/cipher";
import { INCLUDED_TABLES, encodeCell, type MemberRecord, type SqlValue } from "../../src/backup/format";
import { JOB_HOOKS, JOB_WORK } from "../../src/backup/jobs";
import type { BackupJob, JobKind } from "../../src/backup/jobStore";
import { runStep, type JobHooks, type StepWork } from "../../src/backup/runner";
import { MemoryTransport, type JobMessage } from "../../src/backup/transport";
import { zipDataOffset, zipReadDirectory, type ZipEntry } from "../../src/backup/zip";
import type { KinbrainEnv } from "../../src/env";
import { putEncryptedHouseholdObject } from "../../src/security/r2Vault";

export const PASSPHRASE = "correct horse battery staple";
export const AI_KEY = "sk-test-SECRETAIKEY-1234567890";
export const FEED_TOKEN = "feedtok_SECRETFEED_0123456789abcdef";
export const MCP_PREFIX = "kinbrain_mcp_a1b2c3d4";

export const MEMBERS: MemberRecord[] = [
  { email: "rob@example.com", role: "admin", personId: "person:rob", label: "Rob", status: "active" },
  { email: "viv@example.com", role: "member", label: "Viv", status: "active" },
];

export function doStub(env: KinbrainEnv, familyId: string) {
  return env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName(familyId));
}

export interface SeededDoc {
  id: string;
  r2Key: string;
  filename: string;
  mimeType: string;
  bytes: Uint8Array;
}

export interface Seeded {
  docs: SeededDoc[];
  todoIds: string[];
}

/**
 * Seeds every included table (through the app's RPCs where there is a simple one, raw SQL
 * for the rest), a few settings, the secret-bearing excluded tables, and two documents.
 */
export async function seedHousehold(env: KinbrainEnv, familyId: string): Promise<Seeded> {
  const stub = doStub(env, familyId);
  const now = "2037-12-21T08:00:00.000Z";

  await stub.setGuardSettings({ paused: false });
  await stub.setCustomIcon({ mimeType: "image/png", dataBase64: "AAAA" }, "Rob");
  await stub.setAiConfig({ provider: "anthropic", model: "claude-sonnet-5-5", apiKey: AI_KEY, updatedBy: "Rob" });
  await stub.updateBriefingSettings({ briefingHour: 8, timezone: "Europe/London" });
  await stub.clearChatView("telegram", "rob", now);

  const docs: SeededDoc[] = [
    {
      id: "doc:boiler-manual",
      r2Key: `${familyId}/docs/boiler-manual.pdf`,
      filename: "boiler manual.pdf",
      mimeType: "application/pdf",
      bytes: new Uint8Array(Array.from({ length: 70_000 }, (_, i) => (i * 31) % 251)),
    },
    {
      id: "doc_school_letter",
      r2Key: `${familyId}/docs/school-letter.txt`,
      filename: "school/letter.txt",
      mimeType: "text/plain",
      bytes: new TextEncoder().encode("Dear parents, the school trip is on Friday."),
    },
  ];
  for (const d of docs) {
    await putEncryptedHouseholdObject(env, { familyId, r2Key: d.r2Key, data: d.bytes });
  }
  await stub.commitMutation({
    nodes: [
      { id: "person:rob", type: "Person", label: "Rob" },
      { id: "person:viv", type: "Person", label: "Viv" },
      ...docs.map((d) => ({
        id: d.id,
        type: "Document",
        label: d.filename,
        props: { r2_key: d.r2Key, filename: d.filename, mime_type: d.mimeType, size_bytes: String(d.bytes.length) },
      })),
    ],
    edges: [{ source_id: "person:rob", target_id: "person:viv", relation: "MARRIED_TO" }],
  } as never);

  await stub.applyTodoOps(
    [
      { op: "upsert", title: "Call the plumber about the boiler" },
      { op: "upsert", title: "Book the MOT" },
    ] as never,
    { actorName: "Rob", nowIso: now },
  );
  const todoIds = await runInDurableObject(stub, async (_i, state) =>
    state.storage.sql.exec<{ id: string }>("SELECT id FROM todos ORDER BY rowid").toArray().map((r) => r.id),
  );
  await stub.upsertShoppingItem({ name: "Milk", quantity: "2", actor: "Rob", nowIso: now });
  await stub.recordAudit("Rob", "seed", "household", "seeded for backup tests");

  // Secret-bearing tables that must never be exported.
  await stub.saveMcpToken({
    tokenHash: "f".repeat(64),
    tokenPrefix: MCP_PREFIX,
    familyId,
    label: "Claude",
    scope: "read",
    createdBy: "Rob",
    createdAt: now,
    revoked: false,
  } as never);
  await stub.saveCalendarFeedToken({ token: FEED_TOKEN, familyId, label: "Phone", createdBy: "Rob", createdAt: now });
  const p256 = new Uint8Array(65);
  p256[0] = 4;
  p256.fill(7, 1);
  const push = await stub.upsertPushSubscription({
    recipientId: "rob",
    endpoint: "https://fcm.googleapis.com/fcm/send/secret-endpoint",
    p256dh: b64url(p256),
    auth: b64url(new Uint8Array(16).fill(9)),
  });
  if (!push.ok) throw new Error(`push seed failed: ${push.error}`);

  // Every included table still empty gets one generic row, so the round trip covers them all.
  await runInDurableObject(stub, async (_i, state) => {
    const sql = state.storage.sql;
    for (const t of INCLUDED_TABLES) {
      const n = sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM "${t}"`).one().n;
      if (n > 0) continue;
      const cols = sql
        .exec<{ name: string; type: string; pk: number }>(`PRAGMA table_info("${t}")`)
        .toArray()
        .filter((c) => !(c.pk === 1 && /INTEGER/i.test(c.type)));
      const fixed: Record<string, SqlValue> = { ...GENERIC_VALUES, "todo_links.todo_id": todoIds[0]!, "todo_completions.todo_id": todoIds[0]! };
      const values = cols.map((c) =>
        fixed[`${t}.${c.name}`] !== undefined
          ? fixed[`${t}.${c.name}`]
          : /INT|REAL|NUM/i.test(c.type)
            ? 1
            : `${t}-${c.name}-1`,
      );
      try {
        sql.exec(
          `INSERT INTO "${t}" (${cols.map((c) => `"${c.name}"`).join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`,
          ...values,
        );
      } catch (err) {
        throw new Error(`seeding ${t}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  });
  return { docs, todoIds };
}

/** Values for columns with CHECK constraints, keyed `table.column`. */
const GENERIC_VALUES: Record<string, SqlValue> = {
  "calendar_events.kind": "event",
  "calendar_events.status": "confirmed",
  "calendar_links.relation": "ABOUT",
  "todos.status": "open",
  "todos.priority": "normal",
  "todo_links.relation": "ABOUT",
  "calendar_links.event_id": "calendar_events-id-1",
  "calendar_links.node_id": "person:rob",
  "todo_links.node_id": "person:rob",
};

function b64url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Every included table as the JSONL the bundle should hold, read from the live tables. */
export async function liveTablesAsJsonl(env: KinbrainEnv, familyId: string): Promise<Record<string, string>> {
  return runInDurableObject(doStub(env, familyId), async (_i, state) => {
    const out: Record<string, string> = {};
    for (const t of INCLUDED_TABLES) {
      const cursor = state.storage.sql.exec(`SELECT * FROM "${t}" ORDER BY rowid`);
      const cols = cursor.columnNames;
      let text = "";
      for (const row of cursor.raw<SqlValue[]>()) {
        const obj: Record<string, unknown> = {};
        cols.forEach((c, i) => (obj[c] = encodeCell(row[i] as SqlValue)));
        text += JSON.stringify(obj) + "\n";
      }
      out[t] = text;
    }
    return out;
  });
}

/** Adds `rows` conversation messages of about 600 bytes each (raw SQL, one transaction). */
export async function padConversation(env: KinbrainEnv, familyId: string, rows: number): Promise<void> {
  await runInDurableObject(doStub(env, familyId), async (_i, state) => {
    const sql = state.storage.sql;
    const cols = sql
      .exec<{ name: string; type: string; pk: number }>("PRAGMA table_info(conversation_messages)")
      .toArray()
      .filter((c) => !(c.pk === 1 && /INTEGER/i.test(c.type)));
    const pad = "lorem ipsum dolor sit amet ".repeat(23).slice(0, 600);
    state.storage.transactionSync(() => {
      for (let i = 0; i < rows; i++) {
        const values = cols.map((c) =>
          c.name === "text" ? `${i} ${pad}` : /INT|REAL|NUM/i.test(c.type) ? i : `pad-${c.name}-${i}`,
        );
        sql.exec(
          `INSERT INTO conversation_messages (${cols.map((c) => `"${c.name}"`).join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`,
          ...values,
        );
      }
    });
  });
}

export interface StartedExport {
  familyId: string;
  jobId: string;
  r2Key: string;
  snapshotAt: number;
}

let jobCounter = 0;

/** Creates and snapshots an export job the way the export route does. */
export async function startExport(env: KinbrainEnv, familyId: string, jobId?: string): Promise<StartedExport> {
  const id = jobId ?? `bk_${String(++jobCounter).padStart(12, "0")}`;
  const stub = doStub(env, familyId);
  const kbk = await createKbk(PASSPHRASE, 100_000);
  const r2Key = `_backups/${familyId}/${id}.kbk`;
  await stub.backupCreateJob(
    {
      id,
      familyId,
      kind: "export",
      status: "running",
      r2Key,
      createdBy: "rob@example.com",
      notifyRecipient: "rob@example.com",
      wrappedFileKey: await wrapFileKeyForJob(env, kbk.fileKey),
      kbkHeader: bytesToBase64(kbk.headerBytes),
      writerState: { membersJson: JSON.stringify(MEMBERS) },
    },
    Date.now(),
  );
  const snapshotAt = await stub.backupTakeSnapshot(id);
  return { familyId, jobId: id, r2Key, snapshotAt };
}

export interface DrainOptions {
  /** Deliver every queue message twice. */
  twice?: boolean;
  /** Run the step's work twice (a crash after uploading, before saving) and keep the second result. */
  redo?: boolean;
  /** The env steps run with (e.g. one with a wrapped bucket). */
  env?: KinbrainEnv;
  /** The export work to run in place of JOB_WORK.export. */
  work?: StepWork;
  /** The hooks to run when the job finishes or fails, in place of JOB_HOOKS. */
  hooks?: JobHooks;
  /** Called after each step has run, with that step's number. */
  afterStep?: (step: number) => Promise<void>;
}

/** Runs the job's steps over a MemoryTransport until nothing is left to send. Returns the job. */
export async function drain(env: KinbrainEnv, started: StartedExport, opts: DrainOptions = {}): Promise<BackupJob> {
  const runEnv = opts.env ?? env;
  const transport = new MemoryTransport();
  const base: Record<JobKind, StepWork> = opts.work ? { ...JOB_WORK, export: opts.work } : JOB_WORK;
  const work: Record<JobKind, StepWork> = opts.redo
    ? {
        ...base,
        export: async (ctx) => {
          const first = await base.export(ctx);
          const second = await base.export(ctx);
          // The bytes written must match; only upload bookkeeping may differ (a redone step 0
          // opens a new multipart upload, a redone last step finds the object already there).
          const same = (r: typeof first) =>
            JSON.stringify({ ...r, writerState: { ...r.writerState, uploadId: undefined, parts: undefined } });
          if (same(first) !== same(second)) throw new Error("a redone step gave a different result");
          return second;
        },
      }
    : base;
  let msg: JobMessage | undefined = { familyId: started.familyId, jobId: started.jobId, step: 0 };
  let guard = 0;
  while (msg) {
    if (++guard > 1000) throw new Error("export did not finish");
    const hooks = opts.hooks ?? JOB_HOOKS;
    await runStep(runEnv, transport, msg, work, hooks);
    if (opts.twice) await runStep(runEnv, transport, msg, work, hooks);
    await opts.afterStep?.(msg.step);
    msg = transport.next();
  }
  const job = (await doStub(env, started.familyId).backupGetJob(started.jobId)) as unknown as BackupJob;
  return job;
}

/**
 * An env whose bucket reports every multipart part uploaded (number and a copy of the bytes).
 * With `failComplete`, completing the upload throws, as if the step crashed right there.
 */
export function withPartSpy(
  env: KinbrainEnv,
  onPart: (partNumber: number, bytes: Uint8Array) => void,
  opts: { failComplete?: boolean; onAbort?: () => void } = {},
): KinbrainEnv {
  const bucket = env.MEDIA_BUCKET;
  return {
    ...env,
    MEDIA_BUCKET: new Proxy(bucket, {
      get(target, prop) {
        if (prop === "resumeMultipartUpload") {
          return (key: string, uploadId: string) => {
            const upload = target.resumeMultipartUpload(key, uploadId);
            return {
              uploadPart: async (n: number, value: Uint8Array) => {
                onPart(n, value.slice());
                return upload.uploadPart(n, value);
              },
              complete: async (parts: R2UploadedPart[]) => {
                if (opts.failComplete) throw new Error("crashed before completing the upload");
                return upload.complete(parts);
              },
              abort: () => {
                opts.onAbort?.();
                return upload.abort();
              },
            };
          };
        }
        const v = Reflect.get(target, prop);
        return typeof v === "function" ? v.bind(target) : v;
      },
    }),
  } as KinbrainEnv;
}

export interface OpenedBundle {
  zip: Uint8Array;
  entries: ZipEntry[];
  names: string[];
  bytes(name: string): Uint8Array;
  text(name: string): string;
}

/** Decrypts the finished `.kbk` in R2 with the passphrase and opens its zip directory. */
export async function openBundle(env: KinbrainEnv, r2Key: string): Promise<OpenedBundle> {
  const obj = await env.MEDIA_BUCKET.get(r2Key);
  if (!obj) throw new Error(`no backup at ${r2Key}`);
  const file = new Uint8Array(await obj.arrayBuffer());
  const kbk = await openKbk(PASSPHRASE, file);
  const headerLength = kbk.headerBytes.length;
  const n = chunkCount(file.length, headerLength);
  const plain: Uint8Array[] = [];
  let total = 0;
  for (let i = 0; i < n; i++) {
    const start = chunkOffset(headerLength, i);
    const end = Math.min(file.length, chunkOffset(headerLength, i + 1));
    const p = await openChunk(kbk, i, file.subarray(start, end), i === n - 1);
    plain.push(p);
    total += p.length;
  }
  const zip = new Uint8Array(total);
  let o = 0;
  for (const p of plain) {
    zip.set(p, o);
    o += p.length;
  }
  const entries = zipReadDirectory(zip, zip.length);
  const byName = new Map(entries.map((e) => [e.name, e]));
  const bytes = (name: string) => {
    const e = byName.get(name);
    if (!e) throw new Error(`no zip entry ${name}`);
    const off = zipDataOffset(e);
    return zip.subarray(off, off + e.size);
  };
  return {
    zip,
    entries,
    names: entries.map((e) => e.name),
    bytes,
    text: (name) => new TextDecoder().decode(bytes(name)),
  };
}
