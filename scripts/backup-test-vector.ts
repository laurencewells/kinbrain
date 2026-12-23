// Builds small `.kbk` files from fixed content without a Kinbrain server. The converter test
// uses `buildKbk`; running this file writes the published test vector:
//   npx tsx scripts/backup-test-vector.ts
// The vector's passphrase is a throwaway, published in docs/backup-format.md.

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { createKbk, KBK_CHUNK_BYTES, sealChunk } from "../src/backup/cipher";
import { encodeCell, type SqlValue } from "../src/backup/format";
import { zipBeginEntry, zipEndEntry, zipFinish, zipWriteData, type ZipEntry, type ZipWriterState } from "../src/backup/zip";

export const VECTOR_PASSPHRASE = "kinbrain test vector";
export const VECTOR_ITERATIONS = 100_000;
export const VECTOR_PATH = "docs/backup-format/test-vector.kbk";

const utf8 = new TextEncoder();
const sha256Hex = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

export interface VectorTable {
  name: string;
  columns: string[];
  rows: SqlValue[][];
}
export interface VectorDocument {
  doc_id: string;
  folder: string;
  filename: string;
  mime_type: string;
  bytes: Uint8Array;
}
export interface VectorContent {
  tables: VectorTable[];
  documents: VectorDocument[];
  /** Document ids listed in the index as shredded: no zip entry. */
  shredded?: string[];
  /** Writes a wrong sha256 in the index for the last document. */
  badLastDocSha?: boolean;
  /** Lists the first document twice in the index (for tests of bad input). */
  repeatFirstDoc?: boolean;
  /** Extra zip entries, written verbatim before the manifest (for tests of bad input). */
  extraFiles?: { name: string; bytes: Uint8Array }[];
  /** Replaces the manifest's table list entries (for tests of bad input). */
  mutateManifest?: (m: Record<string, unknown>) => void;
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

export function buildZip(files: { name: string; bytes: Uint8Array }[]): Uint8Array {
  let state: ZipWriterState = { offset: 0, open: null };
  const parts: Uint8Array[] = [];
  const entries: ZipEntry[] = [];
  for (const f of files) {
    const b = zipBeginEntry(state, f.name);
    parts.push(b.bytes);
    const w = zipWriteData(b.state, f.bytes);
    parts.push(w.bytes);
    const e = zipEndEntry(w.state);
    parts.push(e.bytes);
    entries.push(e.entry);
    state = e.state;
  }
  parts.push(zipFinish(state, entries));
  return concat(parts);
}

export async function sealZip(zip: Uint8Array, passphrase: string, iterations: number): Promise<Uint8Array> {
  const kbk = await createKbk(passphrase, iterations);
  const parts: Uint8Array[] = [kbk.headerBytes];
  const full = Math.floor(zip.length / KBK_CHUNK_BYTES);
  for (let i = 0; i < full; i++) {
    parts.push(await sealChunk(kbk, i, zip.subarray(i * KBK_CHUNK_BYTES, (i + 1) * KBK_CHUNK_BYTES), false));
  }
  // The last chunk carries the last flag, even when it is empty.
  parts.push(await sealChunk(kbk, full, zip.subarray(full * KBK_CHUNK_BYTES), true));
  return concat(parts);
}

export function buildBackupZip(c: VectorContent): Uint8Array {
  const files: { name: string; bytes: Uint8Array }[] = [];
  const tables = c.tables.map((t) => {
    const lines = t.rows.map((r) => {
      const obj: Record<string, unknown> = {};
      t.columns.forEach((col, i) => (obj[col] = encodeCell(r[i] ?? null)));
      return JSON.stringify(obj) + "\n";
    });
    const bytes = utf8.encode(lines.join(""));
    files.push({ name: `tables/${t.name}.jsonl`, bytes });
    return { name: t.name, columns: [...t.columns], row_count: t.rows.length, sha256: sha256Hex(bytes) };
  });
  files.push({ name: "settings.json", bytes: utf8.encode(JSON.stringify({ household_config: { timezone: "Europe/London" } })) });
  files.push({ name: "members.json", bytes: utf8.encode(JSON.stringify([{ email: "admin@example.com", role: "admin", status: "active" }])) });
  for (const d of c.documents) {
    files.push({ name: `documents/${d.folder}/${d.filename}`, bytes: d.bytes });
  }
  const index = c.documents
    .map((d, i) =>
      JSON.stringify({
        doc_id: d.doc_id,
        path: `documents/${d.folder}/${d.filename}`,
        original_r2_key: `docs/${d.doc_id}`,
        mime_type: d.mime_type,
        size_bytes: d.bytes.length,
        sha256: c.badLastDocSha && i === c.documents.length - 1 ? "0".repeat(64) : sha256Hex(d.bytes),
        status: "ok",
      }) + "\n",
    )
    .join("") +
    (c.shredded ?? [])
      .map(
        (id) =>
          JSON.stringify({ doc_id: id, path: null, original_r2_key: `docs/${id}`, mime_type: null, size_bytes: 10, sha256: null, status: "shredded" }) +
          "\n",
      )
      .join("");
  const repeated = c.repeatFirstDoc ? (index.split("\n")[0] ?? "") + "\n" : "";
  files.push({ name: "documents/index.jsonl", bytes: utf8.encode(index + repeated) });
  for (const f of c.extraFiles ?? []) files.push(f);
  const manifest: Record<string, unknown> = {
    format: "kinbrain-backup",
    format_version: 1,
    app_version: "test",
    created_at: "2026-12-21T09:30:00.000Z",
    created_by: "admin@example.com",
    source_household_id: "household-test",
    snapshot_at: "2026-12-21T09:30:00.000Z",
    tables,
    documents: { count: c.documents.length, total_bytes: c.documents.reduce((n, d) => n + d.bytes.length, 0) },
    complete: true,
  };
  c.mutateManifest?.(manifest);
  files.push({ name: "manifest.json", bytes: utf8.encode(JSON.stringify(manifest, null, 2)) });
  return buildZip(files);
}

export const VECTOR_CONTENT: VectorContent = {
  tables: [
    {
      name: "nodes",
      columns: ["id", "kind", "title", "embedding"],
      rows: [
        ["n1", "note", "Bin day is Thursday", new Uint8Array([0, 1, 2, 255]).buffer],
        ["n2", "note", "Caf\u00e9 \u2615 plans", null],
      ],
    },
    { name: "todos", columns: ["id", "text", "done"], rows: [["t1", "Buy milk", 0]] },
  ],
  documents: [
    {
      doc_id: "doc-1",
      folder: "doc-1",
      filename: "hello.txt",
      mime_type: "text/plain",
      bytes: utf8.encode("Hello from a Kinbrain backup\n"),
    },
  ],
};

export async function buildKbk(c: VectorContent, passphrase: string, iterations = VECTOR_ITERATIONS): Promise<Uint8Array> {
  return sealZip(buildBackupZip(c), passphrase, iterations);
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop()!)) {
  const file = await buildKbk(VECTOR_CONTENT, VECTOR_PASSPHRASE);
  writeFileSync(VECTOR_PATH, file);
  console.log(`wrote ${VECTOR_PATH} (${file.length} bytes)`);
}
