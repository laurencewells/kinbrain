import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { PermanentJobError } from "../src/backup/errors";
import {
  KBK_CHUNK_BYTES,
  KBK_MAX_HEADER_BYTES,
  KBK_ITERATIONS,
  KBK_TAG_BYTES,
  KbkFormatError,
  WrongPassphraseError,
  chunkCount,
  chunkOffset,
  createKbk,
  kbkFromParts,
  openChunk,
  openKbk,
  sealChunk,
  unwrapFileKeyForJob,
  wrapFileKeyForJob,
} from "../src/backup/cipher";
import type { KinbrainEnv } from "../src/env";

const PASS = "correct horse battery";
const ITER = 100_000;

describe("kbk cipher", () => {
  it("round-trips a stream whose length is an exact multiple of 64 KiB", async () => {
    const k = await createKbk(PASS, ITER);
    const a = new Uint8Array(KBK_CHUNK_BYTES).fill(7);
    const b = new Uint8Array(KBK_CHUNK_BYTES).fill(9);
    const s0 = await sealChunk(k, 0, a, false);
    const s1 = await sealChunk(k, 1, b, false);
    const s2 = await sealChunk(k, 2, new Uint8Array(0), true);
    const sealed = [s0, s1, s2];
    expect(s0.length).toBe(KBK_CHUNK_BYTES + KBK_TAG_BYTES);
    expect(s2.length).toBe(KBK_TAG_BYTES);
    const total = k.headerBytes.length + sealed.reduce((n, s) => n + s.length, 0);
    expect(chunkCount(total, k.headerBytes.length)).toBe(3);
    expect(chunkOffset(k.headerBytes.length, 2)).toBe(
      k.headerBytes.length + 2 * (KBK_CHUNK_BYTES + KBK_TAG_BYTES)
    );

    const file = new Uint8Array(total);
    file.set(k.headerBytes, 0);
    let o = k.headerBytes.length;
    for (const s of sealed) {
      file.set(s, o);
      o += s.length;
    }
    const opened = await openKbk(PASS, file.subarray(0, KBK_MAX_HEADER_BYTES));
    expect(opened.fileKey).toEqual(k.fileKey);
    expect(opened.headerBytes).toEqual(k.headerBytes);
    expect(await openChunk(opened, 0, s0, false)).toEqual(a);
    expect(await openChunk(opened, 1, s1, false)).toEqual(b);
    expect((await openChunk(opened, 2, s2, true)).length).toBe(0);
  });

  it("chunkCount is at least 1 for an empty body", () => {
    expect(chunkCount(100, 100)).toBe(1);
  });

  it("wrong passphrase fails before any chunk", async () => {
    const k = await createKbk(PASS, ITER);
    const err = await openKbk("wrong passphrase!", k.headerBytes).catch((e) => e);
    expect(err).toBeInstanceOf(WrongPassphraseError);
    expect(err).toBeInstanceOf(PermanentJobError);
  });

  it("detects truncation, reordering and tampering", async () => {
    const k = await createKbk(PASS, ITER);
    const c0 = await sealChunk(k, 0, new Uint8Array(100).fill(1), false);
    const c1 = await sealChunk(k, 1, new Uint8Array(100).fill(2), true);
    await expect(openChunk(k, 1, c1, false)).rejects.toBeInstanceOf(KbkFormatError);
    await expect(openChunk(k, 0, c1, false)).rejects.toBeInstanceOf(KbkFormatError);
    await expect(openChunk(k, 1, c0, true)).rejects.toBeInstanceOf(KbkFormatError);
    await expect(openChunk(k, 0, c1, true)).rejects.toBeInstanceOf(KbkFormatError);

    const bad = new Uint8Array(k.headerBytes);
    const at = bad.length - 3; // inside the JSON, keeps it parseable-ish
    bad[at] = (bad[at] ?? 0) ^ 1;
    const tampered = { ...k, headerBytes: bad };
    await expect(openChunk(tampered, 0, c0, false)).rejects.toBeInstanceOf(KbkFormatError);
    await expect(openChunk(tampered, 1, c1, true)).rejects.toBeInstanceOf(KbkFormatError);
    // and the passphrase open of a tampered header fails too
    await expect(openKbk(PASS, bad)).rejects.toBeInstanceOf(PermanentJobError);
  });

  it("a hostile iteration count is refused", async () => {
    const k = await createKbk(PASS, ITER);
    const withIter = (n: number) => {
      const json = JSON.stringify({ ...k.header, iterations: n });
      const body = new TextEncoder().encode(json);
      const out = new Uint8Array(4 + body.length);
      new DataView(out.buffer).setUint32(0, body.length);
      out.set(body, 4);
      return out;
    };
    await expect(openKbk(PASS, withIter(1e9))).rejects.toBeInstanceOf(KbkFormatError);
    await expect(openKbk(PASS, withIter(10))).rejects.toBeInstanceOf(KbkFormatError);
  });

  it("rejects malformed headers", async () => {
    const k = await createKbk(PASS, ITER);
    const enc = (h: unknown) => {
      const body = new TextEncoder().encode(JSON.stringify(h));
      const out = new Uint8Array(4 + body.length);
      new DataView(out.buffer).setUint32(0, body.length);
      out.set(body, 4);
      return out;
    };
    await expect(openKbk(PASS, enc({ ...k.header, chunk_bytes: 1024 }))).rejects.toBeInstanceOf(KbkFormatError);
    await expect(openKbk(PASS, enc({ ...k.header, version: 2 }))).rejects.toBeInstanceOf(KbkFormatError);
    await expect(openKbk(PASS, enc({ ...k.header, salt: "AAAA" }))).rejects.toBeInstanceOf(KbkFormatError);
    await expect(openKbk(PASS, new Uint8Array([0, 0]))).rejects.toBeInstanceOf(KbkFormatError);
    await expect(openKbk(PASS, new Uint8Array([0, 0, 0xff, 0xff, 1]))).rejects.toBeInstanceOf(KbkFormatError);
  });

  it("rejects passphrases under 16 characters and defaults to the Workers maximum of 100000 iterations", async () => {
    await expect(createKbk("short", ITER)).rejects.toBeInstanceOf(PermanentJobError);
    await expect(createKbk("fifteen chars!!", ITER)).rejects.toBeInstanceOf(PermanentJobError);
    // Cloudflare Workers refuse PBKDF2 above 100,000 iterations ("iteration counts above 100000
    // are not supported"); the local test runtime doesn't enforce it, so this pins it.
    expect(KBK_ITERATIONS).toBeLessThanOrEqual(100_000);
    const k = await createKbk(PASS);
    expect(k.header.iterations).toBe(100_000);
  });

  it("an NFD-typed passphrase opens a file made with NFC", async () => {
    const nfc = "caf\u00e9 au lait 123";
    const k = await createKbk(nfc, ITER);
    const opened = await openKbk(nfc.normalize("NFD"), k.headerBytes);
    expect(opened.fileKey).toEqual(k.fileKey);
  });

  it("rejects a wrapped_file_key of the wrong length and a short file key", async () => {
    const k = await createKbk(PASS, ITER);
    const json = new TextEncoder().encode(JSON.stringify({ ...k.header, wrapped_file_key: "AAAA" }));
    const hb = new Uint8Array(4 + json.length);
    new DataView(hb.buffer).setUint32(0, json.length);
    hb.set(json, 4);
    await expect(openKbk(PASS, hb)).rejects.toBeInstanceOf(KbkFormatError);
    expect(() => kbkFromParts(k.headerBytes, new Uint8Array(16))).toThrow(PermanentJobError);
    await expect(createKbk("short", ITER)).rejects.toBeInstanceOf(PermanentJobError);
  });

  it("kbkFromParts rebuilds a working handle", async () => {
    const k = await createKbk(PASS, ITER);
    const r = kbkFromParts(k.headerBytes, k.fileKey);
    expect(r.header).toEqual(k.header);
    const c = await sealChunk(k, 0, new Uint8Array([1, 2, 3]), true);
    expect(await openChunk(r, 0, c, true)).toEqual(new Uint8Array([1, 2, 3]));
  });

  it("BYOK wrap round-trips", async () => {
    const key = crypto.getRandomValues(new Uint8Array(32));
    const wrapped = await wrapFileKeyForJob(env as unknown as KinbrainEnv, key);
    expect(typeof wrapped).toBe("string");
    expect(await unwrapFileKeyForJob(env as unknown as KinbrainEnv, wrapped)).toEqual(key);
  });
});
