import { reset, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { openKbk } from "../src/backup/cipher";
import type { JobMessage } from "../src/backup/transport";
import type { EmailSender, OtpEmailParams } from "../src/email/resend";
import type { KinbrainEnv } from "../src/env";
import { createApp } from "../src/index";
import { consumeOtp } from "../src/security/mobileAuth";
import { putPortalUser } from "../src/security/routing";
import { PASSPHRASE, doStub, drain, seedHousehold, withPartSpy } from "./helpers/backupFixtures";
import { signInMobile } from "./helpers/mobileSession";

const kenv = env as unknown as KinbrainEnv;
const BASE = "https://kinbrain.example.com/api/mobile";

afterEach(async () => {
  await reset();
});

class CaptureEmailSender implements EmailSender {
  lastCode = "";
  async sendOtp(params: OtpEmailParams): Promise<void> {
    this.lastCode = params.code;
  }
}

let counter = 0;

/** A household with an admin and a member, an app that captures emailed codes, and a queue spy. */
async function setup(opts: { queue?: boolean } = {}) {
  const familyId = `bk-routes-${++counter}-${crypto.randomUUID().slice(0, 6)}`;
  const admin = `admin-${familyId}@example.com`;
  const member = `member-${familyId}@example.com`;
  await putPortalUser(kenv, { email: admin, familyId, role: "admin", status: "active" });
  await putPortalUser(kenv, { email: member, familyId, role: "member", status: "active" });
  const sent: JobMessage[] = [];
  const testEnv = (opts.queue === false
    ? ({ ...kenv, JOBS_QUEUE: undefined } as KinbrainEnv)
    : { ...kenv, JOBS_QUEUE: { send: async (m: JobMessage) => void sent.push(m) } }) as KinbrainEnv;
  const sender = new CaptureEmailSender();
  const app = createApp({ mobileEmailSender: sender, disableQueue: true });
  const call = (method: string, path: string, token: string, body?: unknown, headers: Record<string, string> = {}) =>
    app.fetch(
      new Request(`${BASE}${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, "content-type": "application/json", ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      testEnv,
    );
  const adminToken = await signInMobile(kenv, admin);
  const memberToken = await signInMobile(kenv, member);
  /** Asks for a backup code and returns it. */
  const freshCode = async (token = adminToken) => {
    sender.lastCode = "";
    const res = await call("POST", "/backup/code", token);
    expect(res.status).toBe(200);
    return sender.lastCode;
  };
  const startExport = async (passphrase = PASSPHRASE) => {
    const res = await call("POST", "/backup/export", adminToken, { code: await freshCode(), passphrase });
    return res;
  };
  return { familyId, admin, member, adminToken, memberToken, sent, testEnv, sender, app, call, freshCode, startExport };
}

// Each test runs whole restores or exports through the DO, which under a loaded full run can pass 5 s.
describe("backup routes", { timeout: 30_000 }, () => {
  it("members can't back up", async () => {
    const t = await setup();
    expect((await t.call("POST", "/backup/code", t.memberToken)).status).toBe(403);
    expect((await t.call("POST", "/backup/export", t.memberToken, { code: "123456", passphrase: PASSPHRASE })).status).toBe(403);
    expect((await t.call("GET", "/backup/jobs/bk_aaaaaaaaaaaa", t.memberToken)).status).toBe(403);
  });

  it("needs a fresh code, not the sign-in code", async () => {
    const t = await setup();
    // A real sign-in code for the admin, as the sign-in flow would email it.
    const req = await t.app.fetch(
      new Request(`${BASE}/auth/request-code`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: t.admin }),
      }),
      t.testEnv,
    );
    expect(req.status).toBe(200);
    const signinCode = t.sender.lastCode;
    const wrong = await t.call("POST", "/backup/export", t.adminToken, { code: signinCode, passphrase: PASSPHRASE });
    expect(wrong.status).toBe(401);

    const code = await t.freshCode();
    const first = await t.call("POST", "/backup/export", t.adminToken, { code, passphrase: PASSPHRASE });
    expect(first.status).toBe(202);
    // Let the job finish so the household isn't busy; the code itself is what must be spent.
    const { jobId: firstJob } = (await first.json()) as { jobId: string };
    await drain(kenv, { familyId: t.familyId, jobId: firstJob, r2Key: "", snapshotAt: 0 });
    const again = await t.call("POST", "/backup/export", t.adminToken, { code, passphrase: PASSPHRASE });
    expect(again.status).toBe(401);

    // And a backup code does not sign anyone in.
    const verify = await t.app.fetch(
      new Request(`${BASE}/auth/verify-code`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: t.admin, code }),
      }),
      t.testEnv,
    );
    expect(verify.status).toBe(401);
  });

  it("needs a session", async () => {
    const t = await setup();
    for (const [method, path] of [
      ["POST", "/backup/code"],
      ["POST", "/backup/export"],
      ["GET", "/backup/jobs"],
      ["GET", "/backup/jobs/bk_aaaaaaaaaaaa"],
      ["GET", "/backup/jobs/bk_aaaaaaaaaaaa/download"],
      ["DELETE", "/backup/jobs/bk_aaaaaaaaaaaa"],
    ] as const) {
      const res = await t.app.fetch(new Request(`${BASE}${path}`, { method }), t.testEnv);
      expect(`${method} ${path} ${res.status}`).toBe(`${method} ${path} 401`);
    }
  });

  it("short passphrase refused", async () => {
    const t = await setup();
    const res = await t.startExport("elevenchars"); // 11 characters
    expect(res.status).toBe(400);
    const jobs = await runInDurableObject(doStub(kenv, t.familyId), async (_i, state) =>
      state.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM backup_jobs").one().n,
    );
    expect(jobs).toBe(0);
    expect(t.sent).toHaveLength(0);
  });

  it("second start refused", async () => {
    const t = await setup();
    const first = await t.startExport();
    expect(first.status).toBe(202);
    const { jobId } = (await first.json()) as { jobId: string };
    expect(jobId).toMatch(/^bk_[a-z0-9]{12}$/);
    expect(t.sent).toEqual([{ familyId: t.familyId, jobId, step: 0 }]);
    // A busy household is refused before the emailed code is spent.
    const code = await t.freshCode();
    const second = await t.call("POST", "/backup/export", t.adminToken, { code, passphrase: PASSPHRASE });
    expect(second.status).toBe(409);
    const stillGood = await consumeOtp(t.testEnv, { email: t.admin, code, purpose: "backup", nowMs: Date.now() });
    expect(stillGood).toBe("ok");
    expect(((await second.json()) as { error: string }).error).toBe("A backup or restore is already running.");
  });

  it("says so when the jobs queue isn't set up", async () => {
    const t = await setup({ queue: false });
    const code = await t.freshCode();
    const res = await t.call("POST", "/backup/export", t.adminToken, { code, passphrase: PASSPHRASE });
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toBe("Backups aren't set up on this server.");
    // The code was not spent on a backup that couldn't start.
    expect(await consumeOtp(kenv, { email: t.admin, code, purpose: "backup", nowMs: Date.now() })).toBe("ok");
    // Nothing was snapshotted or audited as started.
    const leftovers = await runInDurableObject(doStub(kenv, t.familyId), async (_i, state) => ({
      audits: state.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'backup.export.start'").one().n,
      snapshots: state.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE '_bk_%'").one().n,
    }));
    expect(leftovers).toEqual({ audits: 0, snapshots: 0 });
    // No job was made, so nothing blocks a retry.
    expect(await doStub(kenv, t.familyId).backupHasActiveJob()).toBe(false);
    const jobs = await runInDurableObject(doStub(kenv, t.familyId), async (_i, state) =>
      state.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM backup_jobs").one().n,
    );
    expect(jobs).toBe(0);
  });

  it("download supports resume", async () => {
    const t = await setup();
    await seedHousehold(kenv, t.familyId);
    const { jobId } = (await (await t.startExport()).json()) as { jobId: string };

    const early = await t.call("GET", `/backup/jobs/${jobId}/download`, t.adminToken);
    expect(early.status).toBe(409);

    const job = await drain(kenv, { familyId: t.familyId, jobId, r2Key: "", snapshotAt: 0 });
    expect(job.status).toBe("ready");

    const status = (await (await t.call("GET", `/backup/jobs/${jobId}`, t.adminToken)).json()) as Record<string, unknown>;
    expect(status).toMatchObject({ id: jobId, kind: "export", status: "ready", error: null });
    expect(typeof status.expiresAt).toBe("number");

    const full = await t.call("GET", `/backup/jobs/${jobId}/download`, t.adminToken);
    expect(full.status).toBe(200);
    expect(full.headers.get("accept-ranges")).toBe("bytes");
    expect(full.headers.get("content-disposition")).toMatch(
      new RegExp(`^attachment; filename="kinbrain-backup-${t.familyId}-\\d{8}-\\d{4}\\.kbk"$`),
    );
    const bytes = new Uint8Array(await full.arrayBuffer());
    const opened = await openKbk(PASSPHRASE, bytes);
    expect(opened.headerBytes.length).toBeGreaterThan(0);

    const tail = await t.call("GET", `/backup/jobs/${jobId}/download`, t.adminToken, undefined, { Range: "bytes=10-" });
    expect(tail.status).toBe(206);
    expect(tail.headers.get("content-range")).toBe(`bytes 10-${bytes.length - 1}/${bytes.length}`);
    expect(new Uint8Array(await tail.arrayBuffer())).toEqual(bytes.subarray(10));

    const mid = await t.call("GET", `/backup/jobs/${jobId}/download`, t.adminToken, undefined, { Range: "bytes=2-5" });
    expect(mid.status).toBe(206);
    expect(new Uint8Array(await mid.arrayBuffer())).toEqual(bytes.subarray(2, 6));

    const past = await t.call("GET", `/backup/jobs/${jobId}/download`, t.adminToken, undefined, {
      Range: `bytes=${bytes.length}-`,
    });
    expect(past.status).toBe(416);
    expect(past.headers.get("content-range")).toBe(`bytes */${bytes.length}`);

    const del = await t.call("DELETE", `/backup/jobs/${jobId}`, t.adminToken);
    expect(del.status).toBe(200);
    expect(await kenv.MEDIA_BUCKET.head(`_backups/${t.familyId}/${jobId}.kbk`)).toBeNull();
    const after = (await (await t.call("GET", `/backup/jobs/${jobId}`, t.adminToken)).json()) as { status: string };
    expect(after.status).toBe("expired");
  });

  it("an expired backup can't be downloaded", async () => {
    const t = await setup();
    const { jobId } = (await (await t.startExport()).json()) as { jobId: string };
    await drain(kenv, { familyId: t.familyId, jobId, r2Key: "", snapshotAt: 0 });
    await runInDurableObject(doStub(kenv, t.familyId), async (_i, state) => {
      state.storage.sql.exec("UPDATE backup_jobs SET expires_at = ? WHERE id = ?", Date.now() - 1000, jobId);
    });
    const res = await t.call("GET", `/backup/jobs/${jobId}/download`, t.adminToken);
    expect(res.status).toBe(410);
    expect(((await res.json()) as { error: string }).error).toBe("This backup has expired.");
  });

  it("only a finished backup can be deleted", async () => {
    const t = await setup();
    const { jobId } = (await (await t.startExport()).json()) as { jobId: string };
    expect((await t.call("DELETE", `/backup/jobs/${jobId}`, t.adminToken)).status).toBe(409);
    const status = (await (await t.call("GET", `/backup/jobs/${jobId}`, t.adminToken)).json()) as { status: string };
    expect(status.status).toBe("running");
  });

  it("tells an admin whose person has no app recipient in their own chat", async () => {
    const t = await setup();
    await putPortalUser(kenv, { email: t.admin, familyId: t.familyId, role: "admin", status: "active", personId: "person:nobody" });
    const { jobId } = (await (await t.startExport()).json()) as { jobId: string };
    await drain(kenv, { familyId: t.familyId, jobId, r2Key: "", snapshotAt: 0 });
    const history = (await (await t.call("GET", "/chat/history", t.adminToken)).json()) as { messages: { text: string }[] };
    expect(history.messages.map((m) => m.text)).toContain("Your backup is ready to download. It will be deleted in 7 days.");
  });

  it("other households can't see the job", async () => {
    const a = await setup();
    const b = await setup();
    const { jobId } = (await (await a.startExport()).json()) as { jobId: string };
    expect((await b.call("GET", `/backup/jobs/${jobId}`, b.adminToken)).status).toBe(404);
    expect((await b.call("GET", `/backup/jobs/${jobId}/download`, b.adminToken)).status).toBe(404);
    expect((await b.call("DELETE", `/backup/jobs/${jobId}`, b.adminToken)).status).toBe(404);
  });

  it("lists the household's recent jobs, admin only", async () => {
    const a = await setup();
    const b = await setup();
    expect((await a.call("GET", "/backup/jobs", a.memberToken)).status).toBe(403);
    expect(((await (await a.call("GET", "/backup/jobs", a.adminToken)).json()) as { jobs: unknown[] }).jobs).toEqual([]);

    const { jobId } = (await (await a.startExport()).json()) as { jobId: string };
    await drain(kenv, { familyId: a.familyId, jobId, r2Key: "", snapshotAt: 0 });
    const list = (await (await a.call("GET", "/backup/jobs", a.adminToken)).json()) as {
      jobs: { id: string; kind: string; status: string; expiresAt: number }[];
    };
    expect(list.jobs).toHaveLength(1);
    expect(list.jobs[0]).toMatchObject({ id: jobId, kind: "export", status: "ready" });
    expect(typeof list.jobs[0]!.expiresAt).toBe("number");

    // Another household never sees it.
    expect(((await (await b.call("GET", "/backup/jobs", b.adminToken)).json()) as { jobs: unknown[] }).jobs).toEqual([]);

    // A lapsed backup is listed, marked expired (not omitted).
    await runInDurableObject(doStub(kenv, a.familyId), async (_i, state) => {
      state.storage.sql.exec("UPDATE backup_jobs SET expires_at = ? WHERE id = ?", Date.now() - 1000, jobId);
    });
    const lapsed = (await (await a.call("GET", "/backup/jobs", a.adminToken)).json()) as { jobs: { status: string }[] };
    expect(lapsed.jobs[0]!.status).toBe("expired");
  });

  it("the job list says whether a restore can go in, and whether a failed one is being undone", async () => {
    const t = await setup();
    type State = { empty: boolean; emptyReason?: string; rollbackPending: boolean };
    const state = async () => (await (await t.call("GET", "/backup/jobs", t.adminToken)).json()) as State;
    expect(await state()).toMatchObject({ empty: true, rollbackPending: false });
    expect((await state()).emptyReason).toBeUndefined();

    await doStub(kenv, t.familyId).upsertShoppingItem({ name: "Bread", actor: "Rob", nowIso: new Date().toISOString() });
    expect(await state()).toMatchObject({ empty: false, emptyReason: "The household already has shopping items.", rollbackPending: false });

    // A failed import that emptied the household and hasn't been rolled back.
    await runInDurableObject(doStub(kenv, t.familyId), async (_i, s) => {
      s.storage.sql.exec(
        "INSERT INTO backup_jobs (id, family_id, kind, status, heartbeat_at, r2_key, created_by, notify_recipient, created_at) VALUES ('bk_pending00001', ?, 'import', 'failed', 0, 'k', 'u', 'n', 0)",
        t.familyId,
      );
      s.storage.sql.exec("INSERT INTO backup_job_objects (job_id, kind, ref) VALUES ('bk_pending00001', 'prepared', 'bk_pending00001')");
    });
    expect((await state()).rollbackPending).toBe(true);
  });

  it("an abandoned restore upload can be cancelled, which frees the slot", async () => {
    const t = await setup();
    const started = await t.call("POST", "/backup/uploads", t.adminToken);
    expect(started.status).toBe(200);
    const { jobId } = (await started.json()) as { jobId: string };
    expect((await t.call("POST", "/backup/uploads", t.adminToken)).status).toBe(409);
    expect((await t.call("DELETE", `/backup/jobs/${jobId}`, t.memberToken)).status).toBe(403);

    let aborted = 0;
    const res = await t.app.fetch(
      new Request(`${BASE}/backup/jobs/${jobId}`, { method: "DELETE", headers: { Authorization: `Bearer ${t.adminToken}` } }),
      withPartSpy(t.testEnv, () => {}, { onAbort: () => void aborted++ }),
    );
    expect(res.status).toBe(200);
    expect(aborted).toBe(1);
    const job = (await (await t.call("GET", `/backup/jobs/${jobId}`, t.adminToken)).json()) as { status: string; error: string };
    expect(job).toMatchObject({ status: "failed", error: "Upload cancelled" });
    expect((await t.call("POST", "/backup/uploads", t.adminToken)).status).toBe(200);
  });

  it("a finished upload is listed as uploaded; a running import can't be cancelled", async () => {
    const t = await setup();
    const { jobId } = (await (await t.call("POST", "/backup/uploads", t.adminToken)).json()) as { jobId: string };
    const before = (await (await t.call("GET", `/backup/jobs/${jobId}`, t.adminToken)).json()) as Record<string, unknown>;
    expect(before.uploaded).toBeUndefined();

    const part = await t.app.fetch(
      new Request(`${BASE}/backup/uploads/${jobId}/parts/1`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${t.adminToken}`, "content-length": "1024" },
        body: new Uint8Array(1024),
      }),
      t.testEnv,
    );
    expect(part.status).toBe(200);
    expect((await t.call("POST", `/backup/uploads/${jobId}/complete`, t.adminToken)).status).toBe(200);
    const list = (await (await t.call("GET", "/backup/jobs", t.adminToken)).json()) as { jobs: { id: string; uploaded?: boolean; status: string }[] };
    expect(list.jobs[0]).toMatchObject({ id: jobId, status: "uploading", uploaded: true });

    // Once the import is running it can't be cancelled.
    await runInDurableObject(doStub(kenv, t.familyId), async (_i, state) => {
      state.storage.sql.exec("UPDATE backup_jobs SET status = 'running' WHERE id = ?", jobId);
    });
    expect((await t.call("DELETE", `/backup/jobs/${jobId}`, t.adminToken)).status).toBe(409);
    const after = (await (await t.call("GET", `/backup/jobs/${jobId}`, t.adminToken)).json()) as { status: string };
    expect(after.status).toBe("running");
  });

  it("only a ready export or an unfinished upload can be deleted", async () => {
    const t = await setup();
    const { jobId } = (await (await t.startExport()).json()) as { jobId: string };
    await drain(kenv, { familyId: t.familyId, jobId, r2Key: "", snapshotAt: 0 });
    await t.call("DELETE", `/backup/jobs/${jobId}`, t.adminToken);
    // A finished (here: expired) job stays 409.
    expect((await t.call("DELETE", `/backup/jobs/${jobId}`, t.adminToken)).status).toBe(409);
  });

  it("admin is told when it's ready", async () => {
    const t = await setup();
    await seedHousehold(kenv, t.familyId);
    const { jobId } = (await (await t.startExport()).json()) as { jobId: string };
    await drain(kenv, { familyId: t.familyId, jobId, r2Key: "", snapshotAt: 0 });

    const history = (await (await t.call("GET", "/chat/history", t.adminToken)).json()) as {
      messages: { text: string }[];
    };
    expect(history.messages.map((m) => m.text)).toContain(
      "Your backup is ready to download. It will be deleted in 7 days.",
    );
    const actions = await runInDurableObject(doStub(kenv, t.familyId), async (_i, state) =>
      state.storage.sql
        .exec<{ actor: string; action: string; target: string }>(
          "SELECT actor, action, target FROM audit_log WHERE action LIKE 'backup.%' ORDER BY rowid",
        )
        .toArray(),
    );
    expect(actions.map((a) => a.action)).toEqual(["backup.export.start", "backup.export.ready"]);
    expect(actions.every((a) => a.actor === t.admin && a.target === jobId)).toBe(true);
  });

  it("admin is told when it fails", async () => {
    const t = await setup();
    const { jobId } = (await (await t.startExport()).json()) as { jobId: string };
    await drain(kenv, { familyId: t.familyId, jobId, r2Key: "", snapshotAt: 0 }, {
      work: async () => {
        const { PermanentJobError } = await import("../src/backup/errors");
        throw new PermanentJobError("Something broke");
      },
    });
    const history = (await (await t.call("GET", "/chat/history", t.adminToken)).json()) as {
      messages: { text: string }[];
    };
    expect(history.messages.map((m) => m.text)).toContain("Your backup didn't finish: Something broke.");
    const status = (await (await t.call("GET", `/backup/jobs/${jobId}`, t.adminToken)).json()) as { status: string; error: string };
    expect(status).toMatchObject({ status: "failed", error: "Something broke" });
  });
});
