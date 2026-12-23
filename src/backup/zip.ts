// Store-only zip writer (serializable state, deterministic output) and a
// central-directory reader. Portable: no Workers or Node APIs.

import { PermanentJobError } from "./errors";

export class ZipFormatError extends PermanentJobError {}
export class ZipLimitError extends PermanentJobError {}

export const ZIP_MAX_BYTES = 0xffff_ffff;
/** 0xffff in the entry count is the zip64 marker, which the reader refuses. */
export const ZIP_MAX_ENTRIES = 0xfffe;

let crcTable: Uint32Array | undefined;

function table(): Uint32Array {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  return crcTable;
}

/** Start with `0`; the result is the final CRC (unsigned 32-bit) and can be fed back in. */
export function crc32Update(crc: number, data: Uint8Array): number {
  const t = table();
  let c = ~crc >>> 0;
  for (let i = 0; i < data.length; i++)
    c = t[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
  return ~c >>> 0;
}

export interface ZipEntry {
  name: string;
  headerOffset: number;
  crc: number;
  size: number;
}

/** Finished entries are not kept here; the caller stores each one `zipEndEntry` returns. */
export interface ZipWriterState {
  offset: number;
  open: ZipEntry | null;
}

const ZIP64 = 0xffff_ffff;
const TOO_BIG = "Backup is larger than 4 GB";
const TOO_MANY = "Backup has too many files";
const FLAGS = 0x0808; // bit 3 data descriptor, bit 11 UTF-8 names
const DOS_TIME = 0;
const DOS_DATE = (1 << 5) | 1; // 1980-01-01
const utf8 = new TextEncoder();

function checkOffset(n: number): void {
  if (n > ZIP_MAX_BYTES) throw new ZipLimitError(TOO_BIG);
}

export function zipBeginEntry(
  s: ZipWriterState,
  name: string,
): { state: ZipWriterState; bytes: Uint8Array } {
  if (s.open) throw new Error("zip entry already open");
  const nameBytes = utf8.encode(name);
  if (nameBytes.length > 0xffff)
    throw new ZipLimitError("Zip entry name is too long");
  const bytes = new Uint8Array(30 + nameBytes.length);
  const v = new DataView(bytes.buffer);
  v.setUint32(0, 0x04034b50, true);
  v.setUint16(4, 20, true);
  v.setUint16(6, FLAGS, true);
  v.setUint16(8, 0, true); // stored
  v.setUint16(10, DOS_TIME, true);
  v.setUint16(12, DOS_DATE, true);
  // CRC and sizes (14..25) stay 0: they follow in the data descriptor
  v.setUint16(26, nameBytes.length, true);
  v.setUint16(28, 0, true);
  bytes.set(nameBytes, 30);
  checkOffset(s.offset + bytes.length);
  return {
    state: {
      offset: s.offset + bytes.length,
      open: { name, headerOffset: s.offset, crc: 0, size: 0 },
    },
    bytes,
  };
}

export function zipWriteData(
  s: ZipWriterState,
  data: Uint8Array,
): { state: ZipWriterState; bytes: Uint8Array } {
  if (!s.open) throw new Error("no zip entry open");
  checkOffset(s.offset + data.length);
  checkOffset(s.open.size + data.length);
  return {
    state: {
      offset: s.offset + data.length,
      open: {
        ...s.open,
        crc: crc32Update(s.open.crc, data),
        size: s.open.size + data.length,
      },
    },
    bytes: data,
  };
}

export function zipEndEntry(s: ZipWriterState): {
  state: ZipWriterState;
  bytes: Uint8Array;
  entry: ZipEntry;
} {
  if (!s.open) throw new Error("no zip entry open");
  const bytes = new Uint8Array(16);
  const v = new DataView(bytes.buffer);
  v.setUint32(0, 0x08074b50, true);
  v.setUint32(4, s.open.crc, true);
  v.setUint32(8, s.open.size, true);
  v.setUint32(12, s.open.size, true);
  checkOffset(s.offset + bytes.length);
  return {
    state: { offset: s.offset + bytes.length, open: null },
    bytes,
    entry: s.open,
  };
}

export function zipFinish(s: ZipWriterState, entries: ZipEntry[]): Uint8Array {
  if (s.open) throw new Error("zip entry still open");
  if (entries.length > ZIP_MAX_ENTRIES) throw new ZipLimitError(TOO_MANY);
  const names = entries.map((e) => utf8.encode(e.name));
  const dirSize = names.reduce((n, nb) => n + 46 + nb.length, 0);
  checkOffset(s.offset + dirSize + 22);
  const out = new Uint8Array(dirSize + 22);
  const v = new DataView(out.buffer);
  let o = 0;
  entries.forEach((e, i) => {
    const nb = names[i]!;
    v.setUint32(o, 0x02014b50, true);
    v.setUint16(o + 4, 20, true); // version made by
    v.setUint16(o + 6, 20, true); // version needed
    v.setUint16(o + 8, FLAGS, true);
    v.setUint16(o + 10, 0, true);
    v.setUint16(o + 12, DOS_TIME, true);
    v.setUint16(o + 14, DOS_DATE, true);
    v.setUint32(o + 16, e.crc, true);
    v.setUint32(o + 20, e.size, true);
    v.setUint32(o + 24, e.size, true);
    v.setUint16(o + 28, nb.length, true);
    // extra, comment, disk, internal and external attributes (30..41) stay 0
    v.setUint32(o + 42, e.headerOffset, true);
    out.set(nb, o + 46);
    o += 46 + nb.length;
  });
  v.setUint32(o, 0x06054b50, true);
  v.setUint16(o + 8, entries.length, true);
  v.setUint16(o + 10, entries.length, true);
  v.setUint32(o + 12, dirSize, true);
  v.setUint32(o + 16, s.offset, true);
  return out;
}

/** `tail` is the last `min(totalSize, 65_557 + directory size)` bytes of the zip. */
export function zipReadDirectory(
  tail: Uint8Array,
  totalSize: number,
): ZipEntry[] {
  const v = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  let eocd = -1;
  for (
    let i = tail.length - 22;
    i >= 0 && i >= tail.length - 22 - 0xffff;
    i--
  ) {
    if (v.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ZipFormatError("Not a zip file");
  const count = v.getUint16(eocd + 10, true);
  const dirSize = v.getUint32(eocd + 12, true);
  const dirOffset = v.getUint32(eocd + 16, true);
  if (dirSize === ZIP64 || dirOffset === ZIP64 || count === 0xffff)
    throw new ZipFormatError("Zip64 is not supported");
  if (dirOffset + dirSize > totalSize)
    throw new ZipFormatError("Zip directory is past the end of the file");
  const tailStart = totalSize - tail.length;
  const dirPos = dirOffset - tailStart;
  if (dirPos < 0 || dirPos + dirSize > tail.length)
    throw new ZipFormatError("Zip directory is outside the data read");
  const dec = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
  const entries: ZipEntry[] = [];
  let o = dirPos;
  for (let i = 0; i < count; i++) {
    if (o + 46 > dirPos + dirSize || v.getUint32(o, true) !== 0x02014b50) {
      throw new ZipFormatError("Bad zip directory entry");
    }
    const nameLen = v.getUint16(o + 28, true);
    const extraLen = v.getUint16(o + 30, true);
    const commentLen = v.getUint16(o + 32, true);
    if (o + 46 + nameLen > dirPos + dirSize)
      throw new ZipFormatError("Bad zip directory entry");
    let name: string;
    try {
      name = dec.decode(tail.subarray(o + 46, o + 46 + nameLen));
    } catch {
      throw new ZipFormatError("Bad zip entry name");
    }
    const flags = v.getUint16(o + 8, true);
    const method = v.getUint16(o + 10, true);
    const csize = v.getUint32(o + 20, true);
    const size = v.getUint32(o + 24, true);
    const headerOffset = v.getUint32(o + 42, true);
    if (csize === ZIP64 || size === ZIP64 || headerOffset === ZIP64)
      throw new ZipFormatError("Zip64 is not supported");
    if (method !== 0) throw new ZipFormatError("Zip entry is compressed");
    if (flags & 1) throw new ZipFormatError("Zip entry is encrypted");
    if (csize !== size) throw new ZipFormatError("Zip entry sizes disagree");
    if (headerOffset + 30 + nameLen + size > dirOffset)
      throw new ZipFormatError("Zip entry runs past the data");
    entries.push({ name, crc: v.getUint32(o + 16, true), size, headerOffset });
    o += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/** Our writer never writes extra fields; the reader checks this against the local header. */
export function zipDataOffset(e: ZipEntry): number {
  return e.headerOffset + 30 + utf8.encode(e.name).length;
}
