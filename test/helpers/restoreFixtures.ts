// Shared fixtures for restore tests: a target household with signed-in members, the upload and
// import routes, an in-memory runner for the import job, and helpers to build and edit bundles.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect } from "vitest";
import { createKbk, KBK_CHUNK_BYTES, sealChunk } from "../../src/backup/cipher";
import { INCLUDED_TABLES } from "../../src/backup/format";
import { JOB_HOOKS, JOB_WORK } from "../../src/backup/jobs";
import type { BackupJob, JobKind } from "../../src/backup/jobStore";
import { runStep, type JobHooks, type StepWork } from "../../src/backup/runner";
import { MemoryTransport, type JobMessage } from "../../src/backup/transport";
import { zipBeginEntry, zipEndEntry, zipFinish, zipWriteData, type ZipEntry, type ZipWriterState } from "../../src/backup/zip";
import type { EmailSender, OtpEmailParams } from "../../src/email/resend";
import type { KinbrainEnv } from "../../src/env";
import { createApp } from "../../src/index";
import { putPortalUser } from "../../src/security/routing";
import { PASSPHRASE, doStub, drain, openBundle, padConversation, seedHousehold, startExport, withPartSpy } from "./backupFixtures";
import { signInMobile } from "./mobileSession";

export const kenv = env as unknown as KinbrainEnv;
const BASE = "https://kinbrain.example.com/api/mobile";
export const PART_BYTES = 8 * 1024 * 1024;

class CaptureEmailSender implements EmailSender {
  lastCode = "";
  async sendOtp(params: OtpEmailParams): Promise<void> {
    this.lastCode = params.code;
  }
}

let counter = 0;

export interface SetupOptions {
  failComplete?: boolean;
  /** The restoring admin's email (default: one unique to the household). */
  admin?: string;
  /** Hooks the import runs with (default: JOB_HOOKS). */
  hooks?: JobHooks;
}

/** A target household with an admin and a member, an app that captures emailed codes, and a queue spy. */
export async function setup(opts: SetupOptions = {}) {
  const familyId = `bk-restore-${++counter}-${crypto.randomUUID().slice(0, 6)}`;
  const admin = opts.admin ?? `admin-${familyId}@example.com`;
  const member = `member-${familyId}@example.com`;
  await putPortalUser(kenv, { email: admin, familyId, role: "admin", status: "active" });
  await putPortalUser(kenv, { email: member, familyId, role: "member", status: "active" });
  const sent: JobMessage[] = [];
  const baseEnv = opts.failComplete ? withPartSpy(kenv, () => {}, { failComplete: true }) : kenv;
  const testEnv = { ...baseEnv, JOBS_QUEUE: { send: async (m: JobMessage) => void sent.push(m) } } as unknown as KinbrainEnv;
  const sender = new CaptureEmailSender();
  const app = createApp({ mobileEmailSender: sender, disableQueue: true });
  const adminToken = await signInMobile(kenv, admin);
  const memberToken = await signInMobile(kenv, member);
  const request = (method: string, path: string, token: string, body?: BodyInit, type = "application/json", extra: Record<string, string> = {}) =>
    app.fetch(
      new Request(`${BASE}${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, "content-type": type, ...extra },
        body,
      }),
      testEnv,
    );
  const call = (method: string, path: string, body?: unknown, token = adminToken) =>
    request(method, path, token, body === undefined ? undefined : JSON.stringify(body));
  const putPart = (jobId: string, n: number | string, bytes: Uint8Array, token = adminToken) =>
    request("PUT", `/backup/uploads/${jobId}/parts/${n}`, token, bytes as unknown as BodyInit, "application/octet-stream", {
      "content-length": String(bytes.length),
    });
  const freshCode = async () => {
    sender.lastCode = "";
    const res = await call("POST", "/backup/code");
    expect(res.status).toBe(200);
    return sender.lastCode;
  };
  /** Uploads a whole file through the part routes and returns the job id. */
  const upload = async (file: Uint8Array): Promise<string> => {
    const res = await call("POST", "/backup/uploads");
    expect(res.status).toBe(200);
    const { jobId, partBytes } = (await res.json()) as { jobId: string; partBytes: number };
    expect(partBytes).toBe(PART_BYTES);
    for (let i = 0, n = 1; i < file.length; i += partBytes, n++) {
      const put = await putPart(jobId, n, file.subarray(i, i + partBytes));
      expect(put.status).toBe(200);
    }
    expect((await call("POST", `/backup/uploads/${jobId}/complete`)).status).toBe(200);
    return jobId;
  };
  const startImport = async (jobId: string, passphrase = PASSPHRASE) =>
    call("POST", "/backup/import", { jobId, code: await freshCode(), passphrase });
  const job = async (jobId: string) => (await doStub(kenv, familyId).backupGetJob(jobId)) as unknown as BackupJob;
  /** Runs the import's steps in memory until nothing is left to send. */
  const run = async (jobId: string, importWork?: StepWork): Promise<BackupJob> => {
    const work: Record<JobKind, StepWork> = importWork ? { ...JOB_WORK, import: importWork } : JOB_WORK;
    const transport = new MemoryTransport();
    let msg: JobMessage | undefined = { familyId, jobId, step: 0 };
    let guard = 0;
    while (msg) {
      if (++guard > 2000) throw new Error("import did not finish");
      await runStep(kenv, transport, msg, work, opts.hooks ?? JOB_HOOKS);
      msg = transport.next();
    }
    return job(jobId);
  };
  /** Uploads, starts and runs a restore of `file`; returns the finished job. */
  const restore = async (file: Uint8Array, importWork?: StepWork) => {
    const jobId = await upload(file);
    const res = await startImport(jobId);
    expect(res.status).toBe(202);
    return run(jobId, importWork);
  };
  /** Rows in the household's own tables (audit rows and the restore's own chat notices aside). */
  const householdRows = () =>
    runInDurableObject(doStub(kenv, familyId), async (_i, state) => {
      const sql = state.storage.sql;
      let n = 0;
      for (const t of INCLUDED_TABLES) {
        if (t === "audit_log") continue;
        n += sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM "${t}"`).one().n;
      }
      const notices = sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM conversation_messages WHERE id LIKE 'backup:%'").one().n;
      const noticeEpisodes = sql
        .exec<{ n: number }>(
          `SELECT COUNT(*) AS n FROM episodes WHERE id IN (SELECT episode_id FROM conversation_messages WHERE id LIKE 'backup:%')
             AND id NOT IN (SELECT episode_id FROM conversation_messages WHERE id NOT LIKE 'backup:%' AND episode_id IS NOT NULL)`,
        )
        .one().n;
      return n - notices - noticeEpisodes;
    });
  return { request, familyId, admin, adminToken, memberToken, sent, testEnv, call, putPart, freshCode, upload, startImport, job, run, restore, householdRows };
}

/** Exports a seeded household and returns the `.kbk` bytes and its opened zip. */
export async function exportedBundle(opts: { pad?: number; beforeExport?: (familyId: string) => Promise<void> } = {}) {
  const familyId = `bk-source-${++counter}-${crypto.randomUUID().slice(0, 6)}`;
  const seeded = await seedHousehold(kenv, familyId);
  if (opts.pad) await padConversation(kenv, familyId, opts.pad);
  await opts.beforeExport?.(familyId);
  const started = await startExport(kenv, familyId);
  const done = await drain(kenv, started);
  expect(done.status).toBe("ready");
  const obj = await kenv.MEDIA_BUCKET.get(started.r2Key);
  const file = new Uint8Array(await obj!.arrayBuffer());
  const bundle = await openBundle(kenv, started.r2Key);
  const files = (): [string, Uint8Array][] => bundle.entries.map((e) => [e.name, bundle.bytes(e.name).slice()]);
  return { familyId, seeded, file, bundle, files };
}

/** A store-only zip with our writer. */
export function buildZip(files: [string, Uint8Array][]): Uint8Array {
  let s: ZipWriterState = { offset: 0, open: null };
  const out: Uint8Array[] = [];
  const entries: ZipEntry[] = [];
  for (const [name, data] of files) {
    const b = zipBeginEntry(s, name);
    out.push(b.bytes);
    const d = zipWriteData(b.state, data);
    out.push(d.bytes);
    const e = zipEndEntry(d.state);
    out.push(e.bytes);
    entries.push(e.entry);
    s = e.state;
  }
  out.push(zipFinish(s, entries));
  return concat(out);
}

export function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** Encrypts a zip into a `.kbk` under PASSPHRASE. */
export async function encrypt(zip: Uint8Array): Promise<Uint8Array> {
  const kbk = await createKbk(PASSPHRASE, 100_000);
  const sealed: Uint8Array[] = [kbk.headerBytes];
  const full = Math.floor(zip.length / KBK_CHUNK_BYTES);
  for (let i = 0; i < full; i++) {
    sealed.push(await sealChunk(kbk, i, zip.subarray(i * KBK_CHUNK_BYTES, (i + 1) * KBK_CHUNK_BYTES), false));
  }
  sealed.push(await sealChunk(kbk, full, zip.subarray(full * KBK_CHUNK_BYTES), true));
  return concat(sealed);
}

export const utf8 = new TextEncoder();

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as unknown as BufferSource));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Replaces a table's JSONL and fixes the manifest's hash and row count to match, so only the rows
 * can be at fault. With `columns`, the manifest's column list for the table is replaced too.
 */
export async function withTable(
  files: [string, Uint8Array][],
  table: string,
  text: string,
  columns?: string[],
): Promise<[string, Uint8Array][]> {
  const bytes = utf8.encode(text);
  const rows = text.split("\n").filter((l) => l !== "").length;
  const sha = await sha256Hex(bytes);
  return files.map(([n, b]): [string, Uint8Array] => {
    if (n === `tables/${table}.jsonl`) return [n, bytes];
    if (n !== "manifest.json") return [n, b];
    const m = JSON.parse(new TextDecoder().decode(b)) as { tables: { name: string; row_count: number; sha256: string; columns: string[] }[] };
    const entry = m.tables.find((x) => x.name === table)!;
    entry.row_count = rows;
    entry.sha256 = sha;
    if (columns) entry.columns = columns;
    return [n, utf8.encode(JSON.stringify(m, null, 2))];
  });
}

export function replaceFile(files: [string, Uint8Array][], name: string, edit: (text: string) => string): [string, Uint8Array][] {
  return files.map(([n, b]) => [n, n === name ? utf8.encode(edit(new TextDecoder().decode(b))) : b]);
}
