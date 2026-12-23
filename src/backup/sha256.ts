// Incremental SHA-256 (FIPS 180-4) whose state is plain JSON, so a hash can be
// carried across separate job steps. Portable: no Workers or Node APIs.

import { base64ToBytes, bytesToBase64 } from "./base64";

export interface Sha256State {
  h: number[];
  /** Base64 of the buffered bytes not yet hashed (always fewer than 64). */
  tail: string;
  /** Total bytes fed so far. */
  length: number;
}

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const INIT = [
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
];

const W = new Uint32Array(64);

/** Compress one 64-byte block at `off` into `h` (mutated). */
function compress(h: Uint32Array, data: Uint8Array, off: number): void {
  for (let i = 0; i < 16; i++) {
    const j = off + i * 4;
    W[i] = ((data[j]! << 24) | (data[j + 1]! << 16) | (data[j + 2]! << 8) | data[j + 3]!) >>> 0;
  }
  for (let i = 16; i < 64; i++) {
    const w15 = W[i - 15]!;
    const w2 = W[i - 2]!;
    const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
    const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
    W[i] = (W[i - 16]! + s0 + W[i - 7]! + s1) >>> 0;
  }
  let a = h[0]!, b = h[1]!, c = h[2]!, d = h[3]!, e = h[4]!, f = h[5]!, g = h[6]!, hh = h[7]!;
  for (let i = 0; i < 64; i++) {
    const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
    const ch = (e & f) ^ (~e & g);
    const t1 = (hh + S1 + ch + K[i]! + W[i]!) >>> 0;
    const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
    const maj = (a & b) ^ (a & c) ^ (b & c);
    const t2 = (S0 + maj) >>> 0;
    hh = g; g = f; f = e;
    e = (d + t1) >>> 0;
    d = c; c = b; b = a;
    a = (t1 + t2) >>> 0;
  }
  h[0] = (h[0]! + a) >>> 0; h[1] = (h[1]! + b) >>> 0; h[2] = (h[2]! + c) >>> 0; h[3] = (h[3]! + d) >>> 0;
  h[4] = (h[4]! + e) >>> 0; h[5] = (h[5]! + f) >>> 0; h[6] = (h[6]! + g) >>> 0; h[7] = (h[7]! + hh) >>> 0;
}

export function sha256Init(): Sha256State {
  return { h: [...INIT], tail: "", length: 0 };
}

/** Pure: returns a new state and leaves `s` untouched. */
export function sha256Update(s: Sha256State, data: Uint8Array): Sha256State {
  const h = Uint32Array.from(s.h);
  const tail = s.tail ? base64ToBytes(s.tail) : new Uint8Array(0);
  let buf: Uint8Array;
  if (tail.length === 0) {
    buf = data;
  } else {
    buf = new Uint8Array(tail.length + data.length);
    buf.set(tail, 0);
    buf.set(data, tail.length);
  }
  const full = buf.length - (buf.length % 64);
  for (let off = 0; off < full; off += 64) compress(h, buf, off);
  return {
    h: Array.from(h),
    tail: full < buf.length ? bytesToBase64(buf.subarray(full)) : "",
    length: s.length + data.length,
  };
}

export function sha256Hex(s: Sha256State): string {
  const h = Uint32Array.from(s.h);
  const tail = s.tail ? base64ToBytes(s.tail) : new Uint8Array(0);
  const padLen = tail.length < 56 ? 64 : 128;
  const pad = new Uint8Array(padLen);
  pad.set(tail, 0);
  pad[tail.length] = 0x80;
  const bits = s.length * 8;
  const view = new DataView(pad.buffer);
  view.setUint32(padLen - 8, Math.floor(bits / 0x100000000));
  view.setUint32(padLen - 4, bits >>> 0);
  for (let off = 0; off < padLen; off += 64) compress(h, pad, off);
  let out = "";
  for (let i = 0; i < 8; i++) out += h[i]!.toString(16).padStart(8, "0");
  return out;
}
