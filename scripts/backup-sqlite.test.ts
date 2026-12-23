import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { convertBackup } from "./backup-sqlite";
import {
  VECTOR_CONTENT,
  VECTOR_PASSPHRASE,
  VECTOR_PATH,
  buildBackupZip,
  buildKbk,
  sealZip,
  type VectorContent,
} from "./backup-test-vector";

const PASS = "correct horse battery";
const enc = (s: string) => new TextEncoder().encode(s);
const root = mkdtempSync(join(tmpdir(), "kbk-test-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;
const fresh = () => {
  const dir = join(root, `case${n++}`);
  mkdirSync(dir);
  return dir;
};
async function write(c: VectorContent, pass = PASS): Promise<{ file: string; out: string }> {
  const dir = fresh();
  const file = join(dir, "household.kbk");
  writeFileSync(file, await buildKbk(c, pass));
  return { file, out: join(dir, "out") };
}

describe("backup:sqlite converter", () => {
  it("turns a backup into a sqlite file and a documents folder", async () => {
    const { file, out } = await write(VECTOR_CONTENT);
    const res = await convertBackup({ file, passphrase: PASS, outDir: out });
    expect(res.sqlitePath).toBe(join(out, "household.sqlite"));
    const db = new DatabaseSync(res.sqlitePath, { readOnly: true });
    expect((db.prepare("SELECT count(*) AS c FROM nodes").get() as { c: number }).c).toBe(2);
    expect((db.prepare("SELECT count(*) AS c FROM todos").get() as { c: number }).c).toBe(1);
    const blob = (db.prepare("SELECT embedding FROM nodes WHERE id = 'n1'").get() as { embedding: Uint8Array }).embedding;
    expect([...blob]).toEqual([0, 1, 2, 255]);
    expect((db.prepare("SELECT title, embedding FROM nodes WHERE id = 'n2'").get() as { title: string; embedding: null })).toEqual(
      expect.objectContaining({ title: "Caf\u00e9 \u2615 plans", embedding: null }),
    );
    db.close();
    expect(readFileSync(join(res.documentsDir, "doc-1", "hello.txt"), "utf8")).toBe("Hello from a Kinbrain backup\n");
  });

  it("keeps whole numbers as INTEGER and other numbers as REAL", async () => {
    const { file, out } = await write({
      ...VECTOR_CONTENT,
      tables: [{ name: "todos", columns: ["id", "done", "score"], rows: [["t1", 1, 1.5]] }],
    });
    const res = await convertBackup({ file, passphrase: PASS, outDir: out });
    const db = new DatabaseSync(res.sqlitePath, { readOnly: true });
    expect(db.prepare("SELECT typeof(done) AS d, typeof(score) AS s FROM todos").get()).toEqual(
      expect.objectContaining({ d: "integer", s: "real" }),
    );
    db.close();
  });

  it("opens a zip whose size is an exact multiple of 64 KiB (empty final chunk)", async () => {
    const make = (size: number): VectorContent => ({
      ...VECTOR_CONTENT,
      documents: [{ doc_id: "pad", folder: "pad", filename: "pad.bin", mime_type: "application/octet-stream", bytes: new Uint8Array(size).fill(7) }],
    });
    const base = buildBackupZip(make(100_000)).length;
    const size = 100_000 + (Math.ceil(base / 65536) * 65536 - base);
    const zip = buildBackupZip(make(size));
    expect(zip.length % 65536).toBe(0);
    const dir = fresh();
    const file = join(dir, "exact.kbk");
    writeFileSync(file, await sealZip(zip, PASS, 100_000));
    const res = await convertBackup({ file, passphrase: PASS, outDir: join(dir, "out") });
    expect(readFileSync(join(res.documentsDir, "pad", "pad.bin")).length).toBe(size);
  });

  it("writes Windows-unsafe document names under safe names, without collisions", async () => {
    const doc = (filename: string, text: string) => ({
      doc_id: "z",
      folder: "z",
      filename,
      mime_type: "text/plain",
      bytes: enc(text),
    });
    const { file, out } = await write({
      ...VECTOR_CONTENT,
      documents: [
        ...VECTOR_CONTENT.documents,
        doc("con.txt", "A"),
        doc("a:b.txt", "B"),
        doc("NUL", "C"),
        doc("_con.txt", "D"),
        doc("a_b.txt", "E"),
      ],
    });
    const res = await convertBackup({ file, passphrase: PASS, outDir: out });
    const read = (name: string) => readFileSync(join(res.documentsDir, "z", name), "utf8");
    expect(read("_con-2.txt")).toBe("A");
    expect(read("_con.txt")).toBe("D");
    expect(read("a_b-2.txt")).toBe("B");
    expect(read("a_b.txt")).toBe("E");
    expect(read("_NUL")).toBe("C");
    expect(res.renamed).toContainEqual({ from: "documents/z/con.txt", to: "documents/z/_con-2.txt" });
    expect(res.renamed).toHaveLength(3);
  });

  it("writes a document named con.txt as _con.txt", async () => {
    const { file, out } = await write({
      ...VECTOR_CONTENT,
      documents: [{ doc_id: "z", folder: "z", filename: "con.txt", mime_type: "text/plain", bytes: enc("x") }],
    });
    const res = await convertBackup({ file, passphrase: PASS, outDir: out });
    expect(readFileSync(join(res.documentsDir, "z", "_con.txt"), "utf8")).toBe("x");
    expect(res.renamed).toEqual([{ from: "documents/z/con.txt", to: "documents/z/_con.txt" }]);
  });

  it("removes the sqlite file and written documents when a document fails its hash", async () => {
    const { file, out } = await write({
      ...VECTOR_CONTENT,
      documents: [
        ...VECTOR_CONTENT.documents,
        { doc_id: "z", folder: "z", filename: "bad.txt", mime_type: "text/plain", bytes: enc("x") },
      ],
      badLastDocSha: true,
    });
    await expect(convertBackup({ file, passphrase: PASS, outDir: out })).rejects.toThrow(/damaged/i);
    expect(existsSync(join(out, "household.sqlite"))).toBe(false);
    expect(existsSync(join(out, "documents"))).toBe(false);
  });

  it("fails without touching an earlier conversion's documents in the same folder", async () => {
    const dir = fresh();
    const out = join(dir, "out");
    const a = join(dir, "a.kbk");
    const b = join(dir, "b.kbk");
    writeFileSync(a, await buildKbk(VECTOR_CONTENT, PASS));
    writeFileSync(b, await buildKbk(VECTOR_CONTENT, PASS));
    const first = await convertBackup({ file: a, passphrase: PASS, outDir: out });
    const doc = join(first.documentsDir, "doc-1", "hello.txt");
    const before = readFileSync(doc);
    await expect(convertBackup({ file: b, passphrase: PASS, outDir: out })).rejects.toThrow(
      /hello\.txt already exists \u2014 convert into an empty folder \(pass a different output folder\)/,
    );
    expect(readFileSync(doc).equals(before)).toBe(true);
    expect(existsSync(first.sqlitePath)).toBe(true);
    expect(existsSync(join(out, "b.sqlite"))).toBe(false);
  });

  it("makes names Windows cannot hold safe and compares names case-insensitively", async () => {
    const doc = (filename: string, text: string) => ({
      doc_id: "z",
      folder: "z",
      filename,
      mime_type: "text/plain",
      bytes: enc(text),
    });
    const { file, out } = await write({
      ...VECTOR_CONTENT,
      documents: [doc("A.txt", "1"), doc("a.txt", "2"), doc('q?*|<>"x.txt', "3"), doc("end. . ", "4"), doc("...", "5")],
    });
    const res = await convertBackup({ file, passphrase: PASS, outDir: out });
    const read = (name: string) => readFileSync(join(res.documentsDir, "z", name), "utf8");
    expect(read("A.txt")).toBe("1");
    expect(read("a-2.txt")).toBe("2");
    expect(read("q______x.txt")).toBe("3");
    expect(read("end")).toBe("4");
    expect(read("document")).toBe("5");
  });

  it("opens the published test vector", async () => {
    const out = join(fresh(), "out");
    const res = await convertBackup({ file: VECTOR_PATH, passphrase: VECTOR_PASSPHRASE, outDir: out });
    const db = new DatabaseSync(res.sqlitePath, { readOnly: true });
    expect((db.prepare("SELECT count(*) AS c FROM nodes").get() as { c: number }).c).toBe(2);
    db.close();
  });

  it("handles a zip larger than several chunks, with an empty table", async () => {
    const big = new Uint8Array(300_000).map((_, i) => i % 251);
    const { file, out } = await write({
      tables: [
        { name: "nodes", columns: ["id"], rows: Array.from({ length: 5000 }, (_, i) => [`row-${i}`]) },
        { name: "todos", columns: ["id"], rows: [] },
      ],
      documents: [{ doc_id: "d", folder: "d", filename: "big.bin", mime_type: "application/octet-stream", bytes: big }],
    });
    const res = await convertBackup({ file, passphrase: PASS, outDir: out });
    const db = new DatabaseSync(res.sqlitePath, { readOnly: true });
    expect((db.prepare("SELECT count(*) AS c FROM nodes").get() as { c: number }).c).toBe(5000);
    expect((db.prepare("SELECT count(*) AS c FROM todos").get() as { c: number }).c).toBe(0);
    db.close();
    expect(Buffer.compare(readFileSync(join(res.documentsDir, "d", "big.bin")), big)).toBe(0);
  });

  it("rejects a wrong passphrase and leaves nothing behind", async () => {
    const { file, out } = await write(VECTOR_CONTENT);
    await expect(convertBackup({ file, passphrase: "not the passphrase", outDir: out })).rejects.toThrow(/passphrase/i);
    expect(existsSync(join(out, "household.sqlite"))).toBe(false);
  });

  it("rejects a damaged file and removes the partial sqlite", async () => {
    const { file, out } = await write(VECTOR_CONTENT);
    const bytes = readFileSync(file);
    bytes[bytes.length - 40]! ^= 0xff;
    writeFileSync(file, bytes);
    await expect(convertBackup({ file, passphrase: PASS, outDir: out })).rejects.toThrow(/damaged/i);
    expect(existsSync(join(out, "household.sqlite"))).toBe(false);
  });

  it("refuses to overwrite an existing sqlite file", async () => {
    const { file, out } = await write(VECTOR_CONTENT);
    await convertBackup({ file, passphrase: PASS, outDir: out });
    await expect(convertBackup({ file, passphrase: PASS, outDir: out })).rejects.toThrow(/already exists/i);
  });

  it("refuses an unsafe table or column name from the manifest", async () => {
    for (const bad of ['x"; DROP TABLE nodes; --', "Nodes", "1abc"]) {
      const { file, out } = await write({
        ...VECTOR_CONTENT,
        mutateManifest: (m) => {
          (m.tables as { name: string }[])[0]!.name = bad;
        },
      });
      await expect(convertBackup({ file, passphrase: PASS, outDir: out })).rejects.toThrow(/table name/i);
    }
    const { file, out } = await write({
      ...VECTOR_CONTENT,
      mutateManifest: (m) => {
        (m.tables as { columns: string[] }[])[0]!.columns[1] = 'k" TEXT); --';
      },
    });
    await expect(convertBackup({ file, passphrase: PASS, outDir: out })).rejects.toThrow(/column name/i);
  });

  it("refuses zip names outside the allowed pattern", async () => {
    for (const name of ["documents/abc/..", "../evil.txt", "documents/abc/sub/x"]) {
      const { file, out } = await write({ ...VECTOR_CONTENT, extraFiles: [{ name, bytes: enc("x") }] });
      await expect(convertBackup({ file, passphrase: PASS, outDir: out })).rejects.toThrow(/name/i);
    }
  });

  it("refuses an incomplete manifest", async () => {
    const { file, out } = await write({ ...VECTOR_CONTENT, mutateManifest: (m) => (m.complete = false) });
    await expect(convertBackup({ file, passphrase: PASS, outDir: out })).rejects.toThrow(/incomplete/i);
  });

  it("calls two index lines for one file a damaged index, not a file that already exists", async () => {
    const { file, out } = await write({ ...VECTOR_CONTENT, repeatFirstDoc: true });
    await expect(convertBackup({ file, passphrase: PASS, outDir: out })).rejects.toThrow("Backup file is damaged (documents/index.jsonl)");
    expect(existsSync(join(out, "household.sqlite"))).toBe(false);
  });

  it("skips shredded documents", async () => {
    const { file, out } = await write({ ...VECTOR_CONTENT, shredded: ["gone-1"] });
    const res = await convertBackup({ file, passphrase: PASS, outDir: out });
    expect(res.shredded).toBe(1);
    expect(readdirSync(res.documentsDir)).toEqual(["doc-1"]);
  });
});
