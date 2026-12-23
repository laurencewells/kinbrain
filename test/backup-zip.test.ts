import { describe, expect, it } from "vitest";
import { PermanentJobError } from "../src/backup/errors";
import {
  ZIP_MAX_BYTES,
  ZIP_MAX_ENTRIES,
  ZipFormatError,
  ZipLimitError,
  crc32Update,
  zipBeginEntry,
  zipDataOffset,
  zipEndEntry,
  zipFinish,
  zipReadDirectory,
  zipWriteData,
  type ZipEntry,
  type ZipWriterState,
} from "../src/backup/zip";

const enc = (s: string) => new TextEncoder().encode(s);
const roundTrip = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

function bitwiseCrc(data: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of data) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

const big = new Uint8Array(100_000).map((_, i) => (i * 31 + 7) & 0xff);

function build(): Uint8Array {
  let s: ZipWriterState = { offset: 0, open: null };
  const parts: Uint8Array[] = [];
  const entries: ZipEntry[] = [];
  const add = (name: string, chunks: Uint8Array[]) => {
    let r: { state: ZipWriterState; bytes: Uint8Array } = zipBeginEntry(
      s,
      name,
    );
    parts.push(r.bytes);
    s = roundTrip(r.state);
    for (const c of chunks) {
      r = zipWriteData(s, c);
      parts.push(r.bytes);
      s = roundTrip(r.state);
    }
    const e = zipEndEntry(s);
    parts.push(e.bytes);
    s = roundTrip(e.state);
    entries.push(roundTrip(e.entry));
  };
  add("a.txt", []);
  add("tables/nodes.jsonl", [big.subarray(0, 40_000), big.subarray(40_000)]);
  parts.push(zipFinish(s, entries));
  return concat(parts);
}

describe("zip", () => {
  it("writes a zip that a standard reader opens", () => {
    const zip = build();
    const entries = zipReadDirectory(
      zip.subarray(Math.max(0, zip.length - 70_000)),
      zip.length,
    );
    expect(entries.map((e) => e.name)).toEqual(["a.txt", "tables/nodes.jsonl"]);
    expect(entries[0]).toMatchObject({ size: 0, crc: 0, headerOffset: 0 });
    expect(entries[1]!.size).toBe(100_000);
    expect(entries[1]!.crc).toBe(crc32Update(0, big));
    expect(entries[1]!.crc).toBe(bitwiseCrc(big));
    const o = zipDataOffset(entries[1]!);
    expect(zip.subarray(o, o + 100_000)).toEqual(big);
    expect(zipDataOffset(entries[0]!)).toBe(30 + 5);
  });

  it("is deterministic", () => {
    expect(build()).toEqual(build());
  });

  it("refuses over the limits", () => {
    expect(() =>
      zipBeginEntry({ offset: ZIP_MAX_BYTES - 10, open: null }, "a.txt"),
    ).toThrow(ZipLimitError);
    const { state } = zipBeginEntry({ offset: 0, open: null }, "a.txt");
    expect(() =>
      zipWriteData({ ...state, offset: ZIP_MAX_BYTES - 2 }, enc("abcd")),
    ).toThrow("Backup is larger than 4 GB");
    // 0xffff is the zip64 marker the reader refuses, so the writer stops one short of it.
    expect(ZIP_MAX_ENTRIES).toBe(0xfffe);
    const many = Array.from({ length: 0xffff }, (_, i) => ({
      name: `f${i}`,
      headerOffset: 0,
      crc: 0,
      size: 0,
    }));
    expect(() => zipFinish({ offset: 0, open: null }, many)).toThrow(
      "Backup has too many files",
    );
    // A directory at offset 0xffffffff (the zip64 marker) is never written.
    expect(() => zipFinish({ offset: ZIP_MAX_BYTES, open: null }, [])).toThrow("Backup is larger than 4 GB");
    expect(() => zipBeginEntry({ offset: ZIP_MAX_BYTES, open: null }, "a")).toThrow("Backup is larger than 4 GB");
    expect(new ZipLimitError("x")).toBeInstanceOf(PermanentJobError);
  });

  it("rejects garbage", () => {
    expect(() => zipReadDirectory(new Uint8Array(100), 100)).toThrow(
      ZipFormatError,
    );
    expect(new ZipFormatError("x")).toBeInstanceOf(PermanentJobError);
  });

  it("refuses a name over 65535 bytes", () => {
    expect(() =>
      zipBeginEntry({ offset: 0, open: null }, "a".repeat(0x10000)),
    ).toThrow(ZipLimitError);
  });
});

describe("zipReadDirectory on untrusted input", () => {
  const good = build();
  const read = (z: Uint8Array, total = z.length) => zipReadDirectory(z, total);
  const eocd = good.length - 22;
  const dirStart = new DataView(good.buffer).getUint32(eocd + 16, true);
  const firstEntry = dirStart; // central header of a.txt
  const mutate = (fn: (v: DataView, z: Uint8Array) => void, from = 0) => {
    const z = good.slice();
    fn(new DataView(z.buffer), z);
    return z.subarray(from);
  };

  it("accepts the unmodified zip", () => {
    expect(read(good)).toHaveLength(2);
  });

  it("rejects a tail shorter than 22 bytes", () => {
    expect(() => read(new Uint8Array(10))).toThrow(ZipFormatError);
  });

  it("rejects a directory offset before the tail", () => {
    const z = good.subarray(dirStart + 1);
    expect(() => read(z, good.length)).toThrow(ZipFormatError);
  });

  it("rejects a directory past the file", () => {
    expect(() =>
      read(mutate((v) => v.setUint32(eocd + 16, good.length + 100, true))),
    ).toThrow(ZipFormatError);
    expect(() => read(good, good.length - 5)).toThrow(ZipFormatError);
  });

  it("rejects an inflated entry count", () => {
    expect(() => read(mutate((v) => v.setUint16(eocd + 10, 50, true)))).toThrow(
      ZipFormatError,
    );
  });

  it("rejects a truncated directory", () => {
    expect(() =>
      read(mutate((v) => v.setUint32(eocd + 12, 100_000, true))),
    ).toThrow(ZipFormatError);
  });

  it("rejects an entry whose size or offset is beyond the file", () => {
    expect(() =>
      read(mutate((v) => v.setUint32(firstEntry + 24, 1_000_000, true))),
    ).toThrow(ZipFormatError);
    expect(() =>
      read(mutate((v) => v.setUint32(firstEntry + 42, good.length + 5, true))),
    ).toThrow(ZipFormatError);
  });

  it("rejects a non-stored method", () => {
    expect(() =>
      read(mutate((v) => v.setUint16(firstEntry + 10, 8, true))),
    ).toThrow(ZipFormatError);
  });

  it("rejects an encrypted entry", () => {
    expect(() =>
      read(mutate((v) => v.setUint16(firstEntry + 8, 0x0809, true))),
    ).toThrow(ZipFormatError);
  });

  it("rejects mismatched compressed and uncompressed sizes", () => {
    expect(() =>
      read(mutate((v) => v.setUint32(firstEntry + 20, 3, true))),
    ).toThrow(ZipFormatError);
  });

  it("rejects the zip64 marker", () => {
    expect(() =>
      read(mutate((v) => v.setUint32(firstEntry + 24, 0xffffffff, true))),
    ).toThrow(ZipFormatError);
    expect(() =>
      read(mutate((v) => v.setUint32(firstEntry + 20, 0xffffffff, true))),
    ).toThrow(ZipFormatError);
    expect(() =>
      read(mutate((v) => v.setUint32(firstEntry + 42, 0xffffffff, true))),
    ).toThrow(ZipFormatError);
    expect(() =>
      read(mutate((v) => v.setUint32(eocd + 16, 0xffffffff, true))),
    ).toThrow(ZipFormatError);
  });

  it("rejects invalid UTF-8 in a name", () => {
    expect(() => read(mutate((_v, z) => (z[firstEntry + 46] = 0xff)))).toThrow(
      ZipFormatError,
    );
  });
});
