// Reads the zip inside an uploaded `.kbk` for the import job: R2 range reads of whole sealed
// chunks, each opened with its index (the final one with the last flag), with a per-step read
// budget. Shared by the verify and write halves of the import.

import { chunkCount, chunkOffset, KBK_CHUNK_BYTES, KBK_TAG_BYTES, openChunk, type OpenKbk } from "./cipher";
import { PermanentJobError } from "./errors";
import type { ZipEntry } from "./zip";

/** One JSONL line may be at most this long. */
export const LINE_MAX = 4 * 1024 * 1024;
export const SEALED_CHUNK = KBK_CHUNK_BYTES + KBK_TAG_BYTES;

export const INCOMPLETE = "Backup is incomplete";
export const damaged = (name: string) => new PermanentJobError(`Backup file is damaged (${name})`);

export function concat(parts: Uint8Array[]): Uint8Array {
  if (parts.length === 1) return parts[0]!;
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** Reads plaintext ranges of the zip inside the `.kbk`, fetching and opening whole chunks. */
export class KbkReader {
  readonly headerLength: number;
  readonly chunks: number;
  readonly lastSealed: number;
  readonly zipSize: number;
  /** Ciphertext fetched by this step. */
  fetched = 0;
  private readonly cache = new Map<number, Uint8Array>();

  constructor(
    private readonly bucket: R2Bucket,
    private readonly key: string,
    private readonly kbk: OpenKbk,
    objectSize: number,
  ) {
    this.headerLength = kbk.headerBytes.length;
    this.chunks = chunkCount(objectSize, this.headerLength);
    this.lastSealed = objectSize - chunkOffset(this.headerLength, this.chunks - 1);
    if (this.lastSealed < KBK_TAG_BYTES) throw new PermanentJobError(INCOMPLETE);
    this.zipSize = (this.chunks - 1) * KBK_CHUNK_BYTES + this.lastSealed - KBK_TAG_BYTES;
  }

  private sealedSize(index: number): number {
    return index === this.chunks - 1 ? this.lastSealed : SEALED_CHUNK;
  }

  /** The largest end ≤ `end` that chunks already held or affordable within `budget` can cover. */
  affordableEnd(start: number, end: number, budget: number): number {
    let left = budget - this.fetched;
    let at = start;
    for (let i = Math.floor(start / KBK_CHUNK_BYTES); at < end; i++) {
      if (!this.cache.has(i)) {
        if (left < this.sealedSize(i)) break;
        left -= this.sealedSize(i);
      }
      at = Math.min(end, (i + 1) * KBK_CHUNK_BYTES);
    }
    return at;
  }

  /** Plaintext `[start, end)`. A chunk that won't open throws `onDamage()`. */
  async read(start: number, end: number, onDamage: () => Error): Promise<Uint8Array> {
    if (end <= start) return new Uint8Array(0);
    if (end > this.zipSize) throw onDamage();
    const first = Math.floor(start / KBK_CHUNK_BYTES);
    const last = Math.floor((end - 1) / KBK_CHUNK_BYTES);
    for (const i of [...this.cache.keys()]) if (i < first) this.cache.delete(i);
    for (let i = first; i <= last; ) {
      if (this.cache.has(i)) {
        i++;
        continue;
      }
      let j = i;
      while (j + 1 <= last && !this.cache.has(j + 1)) j++;
      const offset = chunkOffset(this.headerLength, i);
      const length = chunkOffset(this.headerLength, j) + this.sealedSize(j) - offset;
      const obj = await this.bucket.get(this.key, { range: { offset, length } });
      if (!obj) throw new PermanentJobError("The uploaded backup is no longer available");
      const bytes = new Uint8Array(await obj.arrayBuffer());
      if (bytes.length !== length) throw onDamage();
      this.fetched += length;
      for (let k = i; k <= j; k++) {
        const o = chunkOffset(this.headerLength, k) - offset;
        try {
          this.cache.set(k, await openChunk(this.kbk, k, bytes.subarray(o, o + this.sealedSize(k)), k === this.chunks - 1));
        } catch (err) {
          if (err instanceof PermanentJobError) throw onDamage();
          throw err;
        }
      }
      i = j + 1;
    }
    const parts: Uint8Array[] = [];
    for (let i = first; i <= last; i++) {
      const plain = this.cache.get(i)!;
      const base = i * KBK_CHUNK_BYTES;
      parts.push(plain.subarray(Math.max(0, start - base), Math.min(plain.length, end - base)));
    }
    const out = concat(parts);
    if (out.length !== end - start) throw onDamage();
    return out;
  }
}

/** Reads an entry's local header and returns where its data starts. Our writer never writes extra fields. */
export async function checkLocalHeader(reader: KbkReader, e: ZipEntry): Promise<number> {
  const name = new TextEncoder().encode(e.name);
  const bad = () => damaged(e.name);
  const h = await reader.read(e.headerOffset, e.headerOffset + 30 + name.length, bad);
  const v = new DataView(h.buffer, h.byteOffset, h.byteLength);
  if (v.getUint32(0, true) !== 0x04034b50) throw bad();
  if (v.getUint16(8, true) !== 0) throw bad(); // method: stored
  if (v.getUint16(26, true) !== name.length || v.getUint16(28, true) !== 0) throw bad();
  for (let i = 0; i < name.length; i++) if (h[30 + i] !== name[i]) throw bad();
  return e.headerOffset + 30 + name.length;
}

export interface StepRun {
  reader: KbkReader;
  budget: number;
  /** Whether this step has finished any piece of work yet (the first piece may exceed the budget). */
  progressed: boolean;
}

/**
 * Feeds the next stretch of an entry's data to `onBytes` (and, for line entries, each complete
 * line to `onLine`), from `offset`. Returns the new offset, or null when the step's budget is
 * spent before anything could be done.
 */
export async function streamStretch(
  run: StepRun,
  name: string,
  dataStart: number,
  size: number,
  offset: number,
  onBytes: (bytes: Uint8Array) => void,
  onLine: ((line: Uint8Array) => void) | null,
): Promise<number | null> {
  const { reader } = run;
  const at = dataStart + offset;
  const end = dataStart + size;
  let stop = reader.affordableEnd(at, end, run.budget);
  if (stop <= at) {
    if (run.progressed) return null;
    stop = Math.min(end, at + KBK_CHUNK_BYTES);
  }
  let bytes = await reader.read(at, stop, () => damaged(name));
  if (onLine) {
    let cut = stop === end ? bytes.length : bytes.lastIndexOf(0x0a) + 1;
    if (cut === 0) {
      // No whole line yet. Leave it for a fresh step, unless this step has done nothing else.
      if (run.progressed) return null;
      const longer = Math.min(end, at + LINE_MAX + 1);
      bytes = await reader.read(at, longer, () => damaged(name));
      cut = longer === end ? bytes.length : bytes.lastIndexOf(0x0a) + 1;
      if (cut === 0) throw damaged(name);
    }
    bytes = bytes.subarray(0, cut);
    let from = 0;
    while (from < bytes.length) {
      const nl = bytes.indexOf(0x0a, from);
      const lineEnd = nl < 0 ? bytes.length : nl;
      if (lineEnd - from > LINE_MAX) throw damaged(name);
      onLine(bytes.subarray(from, lineEnd));
      from = lineEnd + 1;
    }
  }
  onBytes(bytes);
  run.progressed = true;
  return offset + bytes.length;
}
