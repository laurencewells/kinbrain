// Converts a Kinbrain `.kbk` backup into a plain SQLite file plus a documents folder, with no
// Kinbrain server involved. Usage: npm run backup:sqlite <file.kbk> [outDir]
// Reuses the portable backup modules; the format is described in docs/backup-format.md.

import { createHash } from "node:crypto";
import { createWriteStream, mkdirSync, rmSync, statSync } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { KBK_MAX_HEADER_BYTES, openKbk } from "../src/backup/cipher";
import { decodeCell, ZIP_NAME_PATTERN, type BackupManifest, type DocumentIndexEntry } from "../src/backup/format";
import { checkLocalHeader, KbkReader, SEALED_CHUNK, streamStretch, type StepRun } from "../src/backup/kbkReader";
import { crc32Update, zipReadDirectory, type ZipEntry } from "../src/backup/zip";

export interface ConvertInput {
  file: string;
  passphrase: string;
  outDir: string;
}
export interface ConvertResult {
  sqlitePath: string;
  documentsDir: string;
  tables: number;
  rows: number;
  documents: number;
  shredded: number;
  /** Documents written under a different name than the backup's, because Windows cannot hold the original. */
  renamed: { from: string; to: string }[];
}

class ConvertError extends Error {}

const IDENT = /^[a-z_][a-z0-9_]*$/;
const MANIFEST_MAX = 16 * 1024 * 1024;
const STRETCH_BYTES = 16 * SEALED_CHUNK;
const quote = (id: string) => `"${id.replace(/"/g, '""')}"`;

/** Gives `KbkReader` (written for R2) the one call it makes, backed by a local file. */
function fileBucket(handle: FileHandle): R2Bucket {
  return {
    async get(_key: string, opts: { range: { offset: number; length: number } }) {
      const { offset, length } = opts.range;
      const buf = new Uint8Array(length);
      let got = 0;
      while (got < length) {
        const { bytesRead } = await handle.read(buf, got, length - got, offset + got);
        if (bytesRead === 0) break;
        got += bytesRead;
      }
      return { arrayBuffer: async () => buf.buffer.slice(0, got) };
    },
  } as unknown as R2Bucket;
}

async function readDirectory(reader: KbkReader): Promise<ZipEntry[]> {
  for (let tail = 65_557; ; tail *= 4) {
    const size = Math.min(tail, reader.zipSize);
    const bytes = await reader.read(reader.zipSize - size, reader.zipSize, () => new ConvertError("Backup file is damaged (directory)"));
    try {
      return zipReadDirectory(bytes, reader.zipSize);
    } catch (err) {
      if (size >= reader.zipSize || !/outside the data read/.test((err as Error).message)) throw err;
    }
  }
}

/** Streams an entry through `onBytes`/`onLine`, checking its size and CRC. */
async function streamEntry(
  reader: KbkReader,
  e: ZipEntry,
  onBytes: (b: Uint8Array) => void | Promise<void>,
  onLine: ((l: Uint8Array) => void) | null,
): Promise<void> {
  const dataStart = await checkLocalHeader(reader, e);
  let crc = 0;
  let offset = 0;
  while (offset < e.size) {
    const run: StepRun = { reader, budget: reader.fetched + STRETCH_BYTES, progressed: false };
    const pending: Uint8Array[] = [];
    const next = await streamStretch(run, e.name, dataStart, e.size, offset, (b) => pending.push(b), onLine);
    if (next === null) throw new ConvertError(`Backup file is damaged (${e.name})`);
    for (const b of pending) {
      crc = crc32Update(crc, b);
      await onBytes(b);
    }
    offset = next;
  }
  if (crc !== e.crc) throw new ConvertError(`Backup file is damaged (${e.name}: checksum mismatch)`);
}

async function readWhole(reader: KbkReader, e: ZipEntry, limit: number): Promise<Uint8Array> {
  if (e.size > limit) throw new ConvertError(`${e.name} is too large`);
  const parts: Uint8Array[] = [];
  await streamEntry(reader, e, (b) => void parts.push(b), null);
  const out = new Uint8Array(e.size);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

const parseJson = (bytes: Uint8Array, what: string): unknown => {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes));
  } catch {
    throw new ConvertError(`${what} is not valid JSON`);
  }
};

function checkManifest(raw: unknown): BackupManifest {
  const m = raw as Partial<BackupManifest> | null;
  if (!m || typeof m !== "object" || m.format !== "kinbrain-backup") throw new ConvertError("This is not a Kinbrain backup");
  if (m.format_version !== 1) throw new ConvertError("This backup was made by a newer version of Kinbrain");
  if (m.complete !== true) throw new ConvertError("Backup is incomplete");
  if (!Array.isArray(m.tables)) throw new ConvertError("Backup manifest is invalid");
  const seen = new Set<string>();
  for (const t of m.tables) {
    if (typeof t?.name !== "string" || !IDENT.test(t.name)) throw new ConvertError("Backup has an unsafe table name");
    if (seen.has(t.name)) throw new ConvertError("Backup lists a table twice");
    seen.add(t.name);
    if (!Array.isArray(t.columns) || t.columns.length === 0 || new Set(t.columns).size !== t.columns.length) {
      throw new ConvertError("Backup has an invalid column list");
    }
    for (const c of t.columns) {
      if (typeof c !== "string" || !IDENT.test(c)) throw new ConvertError("Backup has an unsafe column name");
    }
    if (!Number.isInteger(t.row_count) || typeof t.sha256 !== "string") throw new ConvertError("Backup manifest is invalid");
  }
  return m as BackupManifest;
}

/** A whole number is stored as INTEGER (JSON cannot tell 3 from 3.0), any other number as REAL. */
function toSqliteValue(v: unknown): string | number | bigint | null | Uint8Array {
  const cell = decodeCell(v);
  if (cell instanceof ArrayBuffer) return new Uint8Array(cell);
  if (typeof cell === "number" && Number.isSafeInteger(cell)) return BigInt(cell);
  return cell;
}

const RESERVED_DEVICE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/**
 * Replaces what Windows cannot hold: `: < > " | ? *` and control characters become "_", trailing
 * dots and spaces are dropped (an empty name becomes "document"), a device name gets a "_" in front.
 */
function safePart(part: string): string {
  let p = part.replace(/[:<>"|?*\u0000-\u001f]/g, "_").replace(/[. ]+$/, "");
  if (p === "") p = "document";
  return RESERVED_DEVICE.test(p) ? `_${p}` : p;
}

const safePath = (entryName: string) => entryName.split("/").map(safePart).join("/");

/**
 * On-disk names for zip document paths. A document that keeps its name has first claim on it
 * (compared case-insensitively); the others get "-2", "-3"... before the extension until free.
 */
function planNames(entryNames: string[]): Map<string, string> {
  const claimed = new Set<string>();
  const plan = new Map<string, string>();
  const later: [string, string][] = [];
  for (const name of entryNames) {
    const safe = safePath(name);
    if (safe === name && !claimed.has(safe.toLowerCase())) {
      claimed.add(safe.toLowerCase());
      plan.set(name, safe);
    } else later.push([name, safe]);
  }
  for (const [name, safe] of later) {
    let candidate = safe;
    const dot = safe.lastIndexOf(".");
    const split = dot > safe.lastIndexOf("/") + 1 ? dot : safe.length;
    for (let n = 2; claimed.has(candidate.toLowerCase()); n++) candidate = `${safe.slice(0, split)}-${n}${safe.slice(split)}`;
    claimed.add(candidate.toLowerCase());
    plan.set(name, candidate);
  }
  return plan;
}

export async function convertBackup(input: ConvertInput): Promise<ConvertResult> {
  const outDir = resolve(input.outDir);
  const name = basename(input.file).replace(/\.kbk$/i, "") || "backup";
  const sqlitePath = join(outDir, `${name}.sqlite`);
  const documentsDir = join(outDir, "documents");
  const size = statSync(input.file).size;
  mkdirSync(outDir, { recursive: true });
  try {
    statSync(sqlitePath);
    throw new ConvertError(`${sqlitePath} already exists; remove it or pick another folder`);
  } catch (err) {
    if (err instanceof ConvertError) throw err;
  }

  const handle = await open(input.file, "r");
  let db: DatabaseSync | null = null;
  const written: string[] = [];
  const createdDirs: (string | undefined)[] = [];
  const result: ConvertResult = { sqlitePath, documentsDir, tables: 0, rows: 0, documents: 0, shredded: 0, renamed: [] };
  try {
    const prefix = new Uint8Array(Math.min(size, KBK_MAX_HEADER_BYTES));
    await handle.read(prefix, 0, prefix.length, 0);
    const kbk = await openKbk(input.passphrase, prefix);
    const reader = new KbkReader(fileBucket(handle), "", kbk, size);

    const entries = await readDirectory(reader);
    const byName = new Map<string, ZipEntry>();
    for (const e of entries) {
      const leaf = e.name.split("/").pop();
      if (!ZIP_NAME_PATTERN.test(e.name) || leaf === "." || leaf === ".." || byName.has(e.name)) {
        throw new ConvertError(`Backup contains an entry with a name that is not allowed: ${JSON.stringify(e.name)}`);
      }
      byName.set(e.name, e);
    }
    const manifestEntry = byName.get("manifest.json");
    if (!manifestEntry) throw new ConvertError("Backup is incomplete");
    const manifest = checkManifest(parseJson(await readWhole(reader, manifestEntry, MANIFEST_MAX), "manifest.json"));

    db = new DatabaseSync(sqlitePath);
    db.exec("BEGIN");
    for (const t of manifest.tables) {
      const entry = byName.get(`tables/${t.name}.jsonl`);
      if (!entry) throw new ConvertError(`Backup is incomplete (tables/${t.name}.jsonl is missing)`);
      db.exec(`CREATE TABLE ${quote(t.name)} (${t.columns.map(quote).join(", ")})`);
      const insert = db.prepare(`INSERT INTO ${quote(t.name)} VALUES (${t.columns.map(() => "?").join(", ")})`);
      const hash = createHash("sha256");
      let rows = 0;
      await streamEntry(
        reader,
        entry,
        (b) => void hash.update(b),
        (line) => {
          let obj: unknown;
          try {
            obj = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(line));
          } catch {
            throw new ConvertError(`Backup file is damaged (${entry.name})`);
          }
          if (obj === null || typeof obj !== "object" || Array.isArray(obj)) throw new ConvertError(`Backup file is damaged (${entry.name})`);
          const rec = obj as Record<string, unknown>;
          insert.run(...t.columns.map((c) => toSqliteValue(rec[c] ?? null)));
          rows++;
        },
      );
      if (rows !== t.row_count || hash.digest("hex") !== t.sha256) throw new ConvertError(`Backup file is damaged (${entry.name})`);
      result.tables++;
      result.rows += rows;
    }
    db.exec("COMMIT");
    db.close();
    db = null;

    const indexEntry = byName.get("documents/index.jsonl");
    if (!indexEntry) throw new ConvertError("Backup is incomplete (documents/index.jsonl is missing)");
    const index: DocumentIndexEntry[] = [];
    await streamEntry(reader, indexEntry, () => {}, (line) => {
      index.push(parseJson(line, "documents/index.jsonl") as DocumentIndexEntry);
    });
    createdDirs.push(mkdirSync(documentsDir, { recursive: true }));
    const docs: { d: DocumentIndexEntry; entry: ZipEntry }[] = [];
    const listed = new Set<string>();
    for (const d of index) {
      if (d.status === "shredded") {
        result.shredded++;
        continue;
      }
      const entry = typeof d.path === "string" ? byName.get(d.path) : undefined;
      if (d.status !== "ok" || !entry || !entry.name.startsWith("documents/") || entry.name === "documents/index.jsonl") {
        throw new ConvertError(`Backup file is damaged (documents/index.jsonl)`);
      }
      // Two index lines for one file is a damaged index, not a file that "already exists".
      if (listed.has(entry.name)) throw new ConvertError(`Backup file is damaged (documents/index.jsonl)`);
      listed.add(entry.name);
      docs.push({ d, entry });
    }
    const plan = planNames(docs.map((x) => x.entry.name));
    for (const { d, entry } of docs) {
      const diskPath = plan.get(entry.name)!;
      if (diskPath !== entry.name) result.renamed.push({ from: entry.name, to: diskPath });
      const target = resolve(outDir, diskPath);
      if (!target.startsWith(documentsDir + sep)) throw new ConvertError(`Backup contains an entry with a name that is not allowed: ${JSON.stringify(entry.name)}`);
      createdDirs.push(mkdirSync(dirname(target), { recursive: true }));
      const out = createWriteStream(target, { flags: "wx" });
      try {
        await once(out, "open");
      } catch (err) {
        out.destroy();
        if ((err as NodeJS.ErrnoException).code === "EEXIST") {
          throw new ConvertError(`${target} already exists \u2014 convert into an empty folder (pass a different output folder)`);
        }
        throw err;
      }
      written.push(target);
      const hash = createHash("sha256");
      try {
        await streamEntry(reader, entry, async (b) => {
          hash.update(b);
          if (!out.write(b)) await once(out, "drain");
        }, null);
      } finally {
        out.end();
        await once(out, "close");
      }
      if (hash.digest("hex") !== d.sha256) throw new ConvertError(`Backup file is damaged (${entry.name})`);
      result.documents++;
    }
    return result;
  } catch (err) {
    try {
      db?.close();
    } catch {
      /* already closed */
    }
    rmSync(sqlitePath, { force: true });
    for (const f of written) rmSync(f, { force: true });
    for (const d of createdDirs) if (d) rmSync(d, { recursive: true, force: true });
    throw err;
  } finally {
    await handle.close();
  }
}

// ---- command line ----

function askPassphrase(prompt: string): Promise<string> {
  process.stderr.write(prompt);
  let muted = false;
  const output = new Writable({
    write(chunk, _enc, cb) {
      if (!muted) process.stderr.write(chunk);
      cb();
    },
  });
  const rl = createInterface({ input: process.stdin, output, terminal: Boolean(process.stdin.isTTY) });
  muted = true;
  return new Promise((res, rej) => {
    rl.once("line", (line) => {
      res(line);
      rl.close();
      if (process.stdin.isTTY) process.stderr.write("\n");
    });
    rl.once("close", () => rej(new ConvertError("No passphrase given")));
  });
}

async function main(): Promise<void> {
  const [file, outDir] = process.argv.slice(2);
  if (!file) {
    console.error("Usage: npm run backup:sqlite <file.kbk> [outDir]");
    process.exit(2);
  }
  try {
    const passphrase = await askPassphrase("Backup passphrase: ");
    const r = await convertBackup({ file, passphrase, outDir: outDir ?? dirname(resolve(file)) });
    for (const x of r.renamed) console.error(`renamed ${x.from} \u2192 ${x.to.split("/").pop()}`);
    console.log(`Wrote ${r.sqlitePath} (${r.tables} tables, ${r.rows} rows)`);
    console.log(`Wrote ${r.documents} documents to ${r.documentsDir}${r.shredded ? ` (${r.shredded} were already deleted and are not in the backup)` : ""}`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`Could not convert the backup: ${message}`);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
