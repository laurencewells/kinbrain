import { reset } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { makeImportStep } from "../src/backup/importSteps";
import type { BackupJob } from "../src/backup/jobStore";
import { zipBeginEntry, zipEndEntry, zipFinish, zipWriteData, type ZipEntry, type ZipWriterState } from "../src/backup/zip";
import { PASSPHRASE, doStub, seedHousehold } from "./helpers/backupFixtures";
import { buildZip, concat, encrypt, exportedBundle, kenv, PART_BYTES, replaceFile, setup, utf8, withTable } from "./helpers/restoreFixtures";

const NOT_EMPTY = "Restore only works into an empty household.";

afterEach(async () => {
  await reset();
});

// Each test runs whole restores or exports through the DO, which under a loaded full run can pass 5 s.
describe("restore verify pass", { timeout: 30_000 }, () => {
  it("a good bundle passes verification and is then written", async () => {
    const t = await setup();
    const { file, bundle } = await exportedBundle();
    const job = await t.restore(file);
    expect(job.error).toBeNull();
    expect(job.status).toBe("ready");
    expect(job.counts.entries).toBe(bundle.entries.length);
    expect(job.counts.documents).toBe(2);
    expect(job.counts.documents_restored).toBe(2);
    expect(await t.householdRows()).toBeGreaterThan(0);
    // The upload state holds nothing secret; the file key is only ever stored BYOK-wrapped.
    expect(JSON.stringify(job.writerState)).not.toContain(PASSPHRASE);
  });

  it("verification and writing resume across many small steps", async () => {
    const t = await setup();
    const { file } = await exportedBundle({ pad: 600 });
    // The smallest cap is two sealed chunks per step: the file can't be read in fewer steps.
    const job = await t.restore(file, makeImportStep(1));
    expect(job.error).toBeNull();
    expect(job.status).toBe("ready");
    expect(job.step).toBeGreaterThan(Math.ceil(file.length / (2 * 65552)));
    // Every row the bundle holds was written, once.
    const written = Object.entries(job.counts).filter(([k]) => k.startsWith("rows:")).reduce((n, [, v]) => n + Number(v), 0);
    expect(written).toBe(job.counts.rows);
  });

  it("a finished cursor does nothing", async () => {
    const job = { cursor: { phase: "done" }, writerState: { a: 1 }, counts: { rows: 3 } } as unknown as BackupJob;
    const untouchable = new Proxy({}, { get: () => { throw new Error("touched"); } });
    const result = await makeImportStep()({ job, env: untouchable, stub: untouchable } as never);
    expect(result).toEqual({ cursor: { phase: "done" }, writerState: { a: 1 }, counts: { rows: 3 }, done: true });
  });

  it("a truncated bundle is rejected", async () => {
    const t = await setup();
    const { file } = await exportedBundle({ pad: 300 });
    expect(file.length).toBeGreaterThan(200_000);
    const job = await t.restore(file.subarray(0, file.length - 100_000));
    expect(job.status).toBe("failed");
    expect(job.error).toBe("Backup is incomplete");
    expect(await t.householdRows()).toBe(0);
  });

  it("a hash mismatch is rejected", async () => {
    const t = await setup();
    const { files } = await exportedBundle();
    const changed = replaceFile(files(), "tables/todos.jsonl", (s) => s.replace("Book the MOT", "Book the MOX"));
    const job = await t.restore(await encrypt(buildZip(changed)));
    expect(job.status).toBe("failed");
    expect(job.error).toBe("Backup file is damaged (tables/todos.jsonl)");
    expect(await t.householdRows()).toBe(0);
  });

  it("a changed document is rejected", async () => {
    const t = await setup();
    const { files } = await exportedBundle();
    const name = files().find(([n]) => n.endsWith("letter.txt"))![0];
    const job = await t.restore(await encrypt(buildZip(replaceFile(files(), name, (s) => s.replace("Friday", "Monday")))));
    expect(job.status).toBe("failed");
    expect(job.error).toBe(`Backup file is damaged (${name})`);
  });

  it("a bad cell is a permanent failure naming the table", async () => {
    const t = await setup();
    const { files } = await exportedBundle();
    // A well-formed line whose cell isn't a backup value; the manifest's hash and row count match it.
    const todos = new TextDecoder().decode(files().find(([n]) => n === "tables/todos.jsonl")![1]);
    const bad = await withTable(files(), "todos", todos + '{"id":{"$base64":"!!"}}\n');
    const job = await t.restore(await encrypt(buildZip(bad)));
    expect(job.status).toBe("failed");
    expect(job.error).toBe("Backup file is damaged (tables/todos.jsonl)");
    expect(job.attempts).toBe(0);
  });

  it("a line longer than the limit is refused, whatever the step size", async () => {
    const { files } = await exportedBundle();
    const long = `{"id":"${"x".repeat(4 * 1024 * 1024 + 100)}"}`;
    for (const [label, file] of [
      ["ends the entry", await encrypt(buildZip(await withTable(files(), "todos", long)))],
      ["ends in a newline", await encrypt(buildZip(await withTable(files(), "todos", long + "\n")))],
    ] as const) {
      for (const step of [undefined, makeImportStep(1)]) {
        const t = await setup();
        const job = await t.restore(file, step);
        expect(`${label}: ${job.error}`).toBe(`${label}: Backup file is damaged (tables/todos.jsonl)`);
      }
    }
  });

  it("overlapping entries are refused", async () => {
    const t = await setup();
    const { files } = await exportedBundle();
    // documents/a/a.txt holds a whole second entry (header, data, descriptor) inside its data,
    // and the directory lists that inner entry too.
    const begin = zipBeginEntry({ offset: 0, open: null }, "documents/b/b.txt");
    const data = zipWriteData(begin.state, utf8.encode("hello"));
    const end = zipEndEntry(data.state);
    const inner = concat([begin.bytes, data.bytes, end.bytes]);
    let s: ZipWriterState = { offset: 0, open: null };
    const out: Uint8Array[] = [];
    const entries: ZipEntry[] = [];
    for (const [name, bytes] of [...files(), ["documents/a/a.txt", inner] as [string, Uint8Array]]) {
      const b = zipBeginEntry(s, name);
      const d = zipWriteData(b.state, bytes);
      const e = zipEndEntry(d.state);
      out.push(b.bytes, d.bytes, e.bytes);
      entries.push(e.entry);
      if (name === "documents/a/a.txt") {
        entries.push({ ...end.entry, headerOffset: b.state.offset });
      }
      s = e.state;
    }
    out.push(zipFinish(s, entries));
    const job = await t.restore(await encrypt(concat(out)));
    expect(job.status).toBe("failed");
    expect(job.error).toBe("Backup file is damaged");
  });

  it("wrong passphrase is refused at the click", async () => {
    const t = await setup();
    const { file } = await exportedBundle();
    const jobId = await t.upload(file);
    const res = await t.startImport(jobId, "not the right passphrase");
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe("That passphrase doesn't open this backup.");
    expect((await t.job(jobId)).status).toBe("uploading");
    expect(t.sent).toHaveLength(0);
    // The upload is still there, so the right passphrase works without uploading again.
    const retry = await t.startImport(jobId);
    expect(retry.status).toBe(202);
    const job = await t.job(jobId);
    expect(job.status).toBe("running");
    expect(job.wrappedFileKey).toBeTruthy();
    expect(job.kbkHeader).toBeTruthy();
    expect(t.sent).toEqual([{ familyId: t.familyId, jobId, step: 0 }]);
  });

  it("a newer format is refused", async () => {
    const t = await setup();
    const { files } = await exportedBundle();
    const newer = replaceFile(files(), "manifest.json", (s) => s.replace('"format_version": 1', '"format_version": 2'));
    const job = await t.restore(await encrypt(buildZip(newer)));
    expect(job.status).toBe("failed");
    expect(job.error).toBe("Backup was made by a newer version of Kinbrain");
  });

  it("an unfinished bundle is refused", async () => {
    const t = await setup();
    const { files } = await exportedBundle();
    const unfinished = replaceFile(files(), "manifest.json", (s) => s.replace('"complete": true', '"complete": false'));
    const job = await t.restore(await encrypt(buildZip(unfinished)));
    expect(job.error).toBe("Backup is incomplete");
  });

  it("path tricks are refused", async () => {
    const t = await setup();
    const { files } = await exportedBundle();
    for (const trick of ["documents/../../x", "documents/a/..", "documents/a/.", "../manifest.json"]) {
      const job = await t.restore(await encrypt(buildZip([...files(), [trick, utf8.encode("x")]])));
      expect(`${trick}: ${job.status}`).toBe(`${trick}: failed`);
      expect(job.error).toMatch(/^Backup file is damaged/);
    }
    expect(await t.householdRows()).toBe(0);
  });

  it("a local header that disagrees with the directory is refused", async () => {
    const t = await setup();
    const { files } = await exportedBundle();
    const zip = buildZip(files());
    // Rename the members.json local header to members.jsoN; the directory still says members.json.
    const name = utf8.encode("members.json");
    let at = -1;
    for (let i = 0; i + 30 + name.length <= zip.length; i++) {
      if (zip[i] === 0x50 && zip[i + 1] === 0x4b && zip[i + 2] === 3 && zip[i + 3] === 4) {
        if (name.every((b, j) => zip[i + 30 + j] === b)) {
          at = i;
          break;
        }
      }
    }
    expect(at).toBeGreaterThanOrEqual(0);
    zip[at + 30 + name.length - 1] = "N".charCodeAt(0);
    const job = await t.restore(await encrypt(zip));
    expect(job.status).toBe("failed");
    expect(job.error).toBe("Backup file is damaged (members.json)");
  });

  it("a household with only people can restore; anything else in its brain can't", async () => {
    const t = await setup();
    await doStub(kenv, t.familyId).commitMutation({ nodes: [{ id: "person:rob", type: "Person", label: "Rob" }], edges: [] } as never);
    const ok = await t.call("POST", "/backup/uploads");
    expect(ok.status).toBe(200);

    const other = await setup();
    await doStub(kenv, other.familyId).commitMutation({ nodes: [{ id: "place:home", type: "Place", label: "Home" }], edges: [] } as never);
    expect(await doStub(kenv, other.familyId).backupIsEmptyForRestore()).toEqual({
      empty: false,
      reason: "The household already has things in its brain.",
    });
    const res = await other.call("POST", "/backup/uploads");
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe(NOT_EMPTY);
  });

  it("a non-empty household can't start a restore", async () => {
    const t = await setup();
    await seedHousehold(kenv, t.familyId);
    const res = await t.call("POST", "/backup/uploads");
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe(NOT_EMPTY);
    const active = await doStub(kenv, t.familyId).backupHasActiveJob();
    expect(active).toBe(false);
  });
});

// Each test runs whole restores or exports through the DO, which under a loaded full run can pass 5 s.
describe("restore upload routes", { timeout: 30_000 }, () => {
  it("members can't upload", async () => {
    const t = await setup();
    expect((await t.call("POST", "/backup/uploads", undefined, t.memberToken)).status).toBe(403);
    expect((await t.putPart("bk_aaaaaaaaaaaa", 1, new Uint8Array(4), t.memberToken)).status).toBe(403);
    expect((await t.call("POST", "/backup/uploads/bk_aaaaaaaaaaaa/complete", undefined, t.memberToken)).status).toBe(403);
    expect((await t.call("POST", "/backup/import", { jobId: "bk_aaaaaaaaaaaa", code: "123456", passphrase: PASSPHRASE }, t.memberToken)).status).toBe(403);
  });

  it("a second upload is refused while one is open", async () => {
    const t = await setup();
    const first = await t.call("POST", "/backup/uploads");
    expect(first.status).toBe(200);
    const { jobId } = (await first.json()) as { jobId: string };
    const job = await t.job(jobId);
    expect(job.kind).toBe("import");
    expect(job.status).toBe("uploading");
    expect(job.r2Key).toBe(`_restore/${t.familyId}/${jobId}.kbk`);
    expect(typeof job.writerState.uploadId).toBe("string");
    expect((await t.call("POST", "/backup/uploads")).status).toBe(409);
  });

  it("part numbers and sizes are checked", async () => {
    const t = await setup();
    const { jobId } = (await (await t.call("POST", "/backup/uploads")).json()) as { jobId: string };
    expect((await t.putPart(jobId, 0, new Uint8Array(4))).status).toBe(400);
    expect((await t.putPart(jobId, 10_001, new Uint8Array(4))).status).toBe(400);
    const tooMany = await t.putPart(jobId, 514, new Uint8Array(4));
    expect(tooMany.status).toBe(413);
    expect(((await tooMany.json()) as { error: string }).error).toBe("This backup is too large to restore.");
    // Without a Content-Length (a streamed body) the part is refused before it is read.
    const stream = new ReadableStream({
      start(c) {
        c.enqueue(new Uint8Array(4));
        c.close();
      },
    });
    const noLength = await t.request("PUT", `/backup/uploads/${jobId}/parts/1`, t.adminToken, stream, "application/octet-stream");
    expect(noLength.status).toBe(411);
    expect((await t.putPart(jobId, "1x", new Uint8Array(4))).status).toBe(400);
    expect((await t.putPart(jobId, 1, new Uint8Array(0))).status).toBe(400);
    expect((await t.putPart(jobId, 1, new Uint8Array(PART_BYTES + 1))).status).toBe(413);
    // A short part that isn't the last can't be completed.
    expect((await t.putPart(jobId, 1, new Uint8Array(10))).status).toBe(200);
    expect((await t.putPart(jobId, 2, new Uint8Array(10))).status).toBe(200);
    expect((await t.call("POST", `/backup/uploads/${jobId}/complete`)).status).toBe(400);
    // A gap in the part numbers can't either.
    const gap = await setup();
    const { jobId: gapJob } = (await (await gap.call("POST", "/backup/uploads")).json()) as { jobId: string };
    expect((await gap.putPart(gapJob, 2, new Uint8Array(10))).status).toBe(200);
    expect((await gap.call("POST", `/backup/uploads/${gapJob}/complete`)).status).toBe(400);
  });

  it("an R2 failure at completion asks for the file again", async () => {
    const t = await setup({ failComplete: true });
    const { jobId } = (await (await t.call("POST", "/backup/uploads")).json()) as { jobId: string };
    expect((await t.putPart(jobId, 1, new Uint8Array(10))).status).toBe(200);
    const res = await t.call("POST", `/backup/uploads/${jobId}/complete`);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe("The upload didn't finish cleanly. Please upload the file again.");
    expect((await t.job(jobId)).writerState.completed).toBeUndefined();
  });

  it("another household's upload is not found", async () => {
    const t = await setup();
    const other = await setup();
    const { jobId } = (await (await other.call("POST", "/backup/uploads")).json()) as { jobId: string };
    expect((await t.putPart(jobId, 1, new Uint8Array(4))).status).toBe(404);
    expect((await t.call("POST", `/backup/uploads/${jobId}/complete`)).status).toBe(404);
  });

  it("a finished upload takes no more parts and can't start twice", async () => {
    const t = await setup();
    const { file } = await exportedBundle();
    const jobId = await t.upload(file);
    expect((await t.putPart(jobId, 2, new Uint8Array(4))).status).toBe(409);
    const job = await t.job(jobId);
    expect(job.writerState.completed).toBe(true);
    expect(job.writerState.size).toBe(file.length);
    expect(job.wrappedFileKey).toBeNull();
    expect((await t.startImport(jobId)).status).toBe(202);
    expect((await t.startImport(jobId)).status).toBe(409);
  });

  it("a file that isn't a backup ends the restore so another can start", async () => {
    const t = await setup();
    const jobId = await t.upload(utf8.encode("just some text, not a backup at all"));
    const res = await t.startImport(jobId);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe("This file isn't a Kinbrain backup.");
    expect((await t.job(jobId)).status).toBe("failed");
    expect(await kenv.MEDIA_BUCKET.head(`_restore/${t.familyId}/${jobId}.kbk`)).toBeNull();
    expect((await t.call("POST", "/backup/uploads")).status).toBe(200);
  });

  it("import needs the upload finished", async () => {
    const t = await setup();
    const { jobId } = (await (await t.call("POST", "/backup/uploads")).json()) as { jobId: string };
    expect((await t.startImport(jobId)).status).toBe(409);
  });
});
