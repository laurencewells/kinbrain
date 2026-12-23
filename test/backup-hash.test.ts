import { describe, expect, it } from "vitest";
import { sha256Hex, sha256Init, sha256Update } from "../src/backup/sha256";
import { crc32Update } from "../src/backup/zip";

const enc = (s: string) => new TextEncoder().encode(s);
const toHex = (b: ArrayBuffer) =>
  [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

describe("sha256", () => {
  it("matches WebCrypto across arbitrary splits and a JSON round trip", async () => {
    const data = new Uint8Array(200_003);
    for (let i = 0; i < data.length; i += 65_536) {
      crypto.getRandomValues(data.subarray(i, Math.min(i + 65_536, data.length)));
    }
    const expected = toHex(await crypto.subtle.digest("SHA-256", data));
    let s = sha256Init();
    let prev = 0;
    for (const cut of [0, 1, 63, 64, 65, 1000, 65_536, 200_003]) {
      s = sha256Update(s, data.subarray(prev, cut));
      prev = cut;
      s = JSON.parse(JSON.stringify(s));
    }
    expect(sha256Hex(s)).toBe(expected);
  });

  it("hashes empty input", () =>
    expect(sha256Hex(sha256Init())).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    ));

  it("matches WebCrypto at padding boundaries and leaves the input state untouched", async () => {
    for (const n of [55, 56, 57, 63, 64, 119, 120, 128]) {
      const d = new Uint8Array(n).fill(0x61);
      const s0 = sha256Init();
      const s1 = sha256Update(s0, d);
      expect(s0).toEqual(sha256Init());
      expect(sha256Hex(s1)).toBe(toHex(await crypto.subtle.digest("SHA-256", d)));
    }
  });
});

describe("crc32", () => {
  it("known values", () => {
    expect(crc32Update(0, enc("123456789"))).toBe(0xcbf43926);
    expect(crc32Update(crc32Update(0, enc("1234")), enc("56789"))).toBe(0xcbf43926);
  });
});
