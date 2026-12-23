// The `.kbk` envelope: a length-prefixed JSON header followed by AES-256-GCM
// chunks of 64 KiB. Portable (WebCrypto only) so a Node CLI can import it;
// the two BYOK helpers at the bottom are the only code that touches `env`.

import { decryptSecret, encryptSecret, resolveByokMasterKey } from "../security/cryptoBox";
import type { KinbrainEnv } from "../env";
import { base64ToBytes, bytesToBase64 } from "./base64";
import { PermanentJobError } from "./errors";

export const KBK_CHUNK_BYTES = 65536;
export const KBK_TAG_BYTES = 16;
// Cloudflare Workers refuse PBKDF2 above 100,000 iterations, so this is the Workers maximum.
// The count is stored in each file's header, so a later version can raise it without breaking old backups.
export const KBK_ITERATIONS = 100_000;
// 16 rather than 12, to make up for the iteration cap above.
export const MIN_PASSPHRASE_LENGTH = 16;

const MIN_ITERATIONS = 100_000;
const MAX_ITERATIONS = 10_000_000;
const MAX_HEADER_JSON_BYTES = 4096;
export const KBK_MAX_HEADER_BYTES = 4 + MAX_HEADER_JSON_BYTES;
const SALT_BYTES = 16;
const NONCE_PREFIX_BYTES = 7;
const FILE_KEY_BYTES = 32;
const WRAPPED_FILE_KEY_BYTES = FILE_KEY_BYTES + KBK_TAG_BYTES;
const FILE_KEY_AD = new TextEncoder().encode("kinbrain-backup-file-key");

export class WrongPassphraseError extends PermanentJobError {
  constructor(message = "Wrong passphrase") {
    super(message);
  }
}

export class KbkFormatError extends PermanentJobError {}

export interface KbkHeader {
  format: "kinbrain-backup-encrypted";
  version: 1;
  kdf: "PBKDF2-SHA256";
  iterations: number;
  salt: string;
  wrapped_file_key: string;
  cipher: "AES-256-GCM";
  chunk_bytes: 65536;
  nonce_prefix: string;
}

export interface OpenKbk {
  header: KbkHeader;
  /** The whole length-prefixed header, used as additional data for every chunk. */
  headerBytes: Uint8Array;
  fileKey: Uint8Array;
}

const bs = (b: Uint8Array) => b as unknown as BufferSource;

async function passphraseKey(passphrase: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", bs(new TextEncoder().encode(passphrase)), "PBKDF2", false, [
    "deriveKey",
  ]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt: bs(salt), iterations },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

const zeroNonce = () => new Uint8Array(12);

export async function createKbk(passphrase: string, iterations: number = KBK_ITERATIONS): Promise<OpenKbk> {
  passphrase = passphrase.normalize("NFC");
  if ([...passphrase].length < MIN_PASSPHRASE_LENGTH) {
    throw new PermanentJobError(`Passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters`);
  }
  const fileKey = crypto.getRandomValues(new Uint8Array(FILE_KEY_BYTES));
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const noncePrefix = crypto.getRandomValues(new Uint8Array(NONCE_PREFIX_BYTES));
  const wrapKey = await passphraseKey(passphrase, salt, iterations);
  const wrapped = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: bs(zeroNonce()), additionalData: bs(FILE_KEY_AD) },
      wrapKey,
      bs(fileKey)
    )
  );
  const header: KbkHeader = {
    format: "kinbrain-backup-encrypted",
    version: 1,
    kdf: "PBKDF2-SHA256",
    iterations,
    salt: bytesToBase64(salt),
    wrapped_file_key: bytesToBase64(wrapped),
    cipher: "AES-256-GCM",
    chunk_bytes: KBK_CHUNK_BYTES,
    nonce_prefix: bytesToBase64(noncePrefix),
  };
  const json = new TextEncoder().encode(JSON.stringify(header));
  const headerBytes = new Uint8Array(4 + json.length);
  new DataView(headerBytes.buffer).setUint32(0, json.length);
  headerBytes.set(json, 4);
  return { header, headerBytes, fileKey };
}

function decodeFixed(value: unknown, length: number, name: string): Uint8Array {
  if (typeof value !== "string") throw new KbkFormatError(`Backup header ${name} is invalid`);
  let bytes: Uint8Array;
  try {
    bytes = base64ToBytes(value);
  } catch {
    throw new KbkFormatError(`Backup header ${name} is invalid`);
  }
  if (bytes.length !== length) throw new KbkFormatError(`Backup header ${name} is invalid`);
  return bytes;
}

/** Parses and validates the header from the first bytes of a file. */
function parseHeader(prefix: Uint8Array): { header: KbkHeader; headerBytes: Uint8Array } {
  if (prefix.length < 4) throw new KbkFormatError("Backup file is too short");
  const len = new DataView(prefix.buffer, prefix.byteOffset, prefix.byteLength).getUint32(0);
  if (len === 0 || len > MAX_HEADER_JSON_BYTES) throw new KbkFormatError("Backup header is invalid");
  if (prefix.length < 4 + len) throw new KbkFormatError("Backup file is too short");
  const headerBytes = prefix.slice(0, 4 + len);
  let h: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(headerBytes.subarray(4)));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("not an object");
    h = parsed as Record<string, unknown>;
  } catch {
    throw new KbkFormatError("Backup header is invalid");
  }
  if (h.format !== "kinbrain-backup-encrypted") throw new KbkFormatError("Not a Kinbrain backup file");
  if (h.version !== 1) throw new KbkFormatError("Unsupported backup version");
  if (h.kdf !== "PBKDF2-SHA256") throw new KbkFormatError("Unsupported key derivation");
  if (h.cipher !== "AES-256-GCM") throw new KbkFormatError("Unsupported cipher");
  if (h.chunk_bytes !== KBK_CHUNK_BYTES) throw new KbkFormatError("Unsupported chunk size");
  const it = h.iterations;
  if (typeof it !== "number" || !Number.isInteger(it) || it < MIN_ITERATIONS || it > MAX_ITERATIONS) {
    throw new KbkFormatError("Backup header iteration count is out of range");
  }
  decodeFixed(h.salt, SALT_BYTES, "salt");
  decodeFixed(h.nonce_prefix, NONCE_PREFIX_BYTES, "nonce_prefix");
  decodeFixed(h.wrapped_file_key, WRAPPED_FILE_KEY_BYTES, "wrapped_file_key");
  return { header: h as unknown as KbkHeader, headerBytes };
}

export async function openKbk(passphrase: string, prefix: Uint8Array): Promise<OpenKbk> {
  passphrase = passphrase.normalize("NFC");
  const { header, headerBytes } = parseHeader(prefix);
  const salt = decodeFixed(header.salt, SALT_BYTES, "salt");
  const wrapped = decodeFixed(header.wrapped_file_key, WRAPPED_FILE_KEY_BYTES, "wrapped_file_key");
  const wrapKey = await passphraseKey(passphrase, salt, header.iterations);
  let fileKey: Uint8Array;
  try {
    fileKey = new Uint8Array(
      await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: bs(zeroNonce()), additionalData: bs(FILE_KEY_AD) },
        wrapKey,
        bs(wrapped)
      )
    );
  } catch {
    throw new WrongPassphraseError();
  }
  if (fileKey.length !== FILE_KEY_BYTES) throw new KbkFormatError("Backup header is invalid");
  return { header, headerBytes, fileKey };
}

/** Rebuilds the open handle a step needs from the job's stored header and unwrapped key. */
export function kbkFromParts(headerBytes: Uint8Array, fileKey: Uint8Array): OpenKbk {
  if (fileKey.length !== FILE_KEY_BYTES) throw new KbkFormatError("File key must be 32 bytes");
  return { ...parseHeader(headerBytes), fileKey };
}

function chunkNonce(k: OpenKbk, index: number, last: boolean): Uint8Array {
  if (!Number.isInteger(index) || index < 0 || index > 0xffffffff) throw new RangeError("chunk index out of range");
  const prefix = base64ToBytes(k.header.nonce_prefix);
  const nonce = new Uint8Array(12);
  nonce.set(prefix, 0);
  new DataView(nonce.buffer).setUint32(NONCE_PREFIX_BYTES, index);
  nonce[11] = last ? 1 : 0;
  return nonce;
}

async function chunkKey(k: OpenKbk, usage: "encrypt" | "decrypt"): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", bs(k.fileKey), { name: "AES-GCM" }, false, [usage]);
}

/**
 * Never re-seal a chunk index with different plaintext under the same handle:
 * the GCM nonce would repeat. Retried steps must reproduce identical plaintext.
 */
export async function sealChunk(
  k: OpenKbk,
  index: number,
  plaintext: Uint8Array,
  last: boolean
): Promise<Uint8Array> {
  const key = await chunkKey(k, "encrypt");
  const iv = chunkNonce(k, index, last);
  return new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: bs(iv), additionalData: bs(k.headerBytes) },
      key,
      bs(plaintext)
    )
  );
}

export async function openChunk(
  k: OpenKbk,
  index: number,
  ciphertext: Uint8Array,
  last: boolean
): Promise<Uint8Array> {
  const key = await chunkKey(k, "decrypt");
  const iv = chunkNonce(k, index, last);
  try {
    return new Uint8Array(
      await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: bs(iv), additionalData: bs(k.headerBytes) },
        key,
        bs(ciphertext)
      )
    );
  } catch {
    throw new KbkFormatError("Backup file is damaged");
  }
}

export function chunkOffset(headerLength: number, index: number): number {
  return headerLength + index * (KBK_CHUNK_BYTES + KBK_TAG_BYTES);
}

/** Number of chunks in a file; always at least 1 because the last chunk may be empty. */
export function chunkCount(totalSize: number, headerLength: number): number {
  const body = Math.max(0, totalSize - headerLength);
  return Math.max(1, Math.ceil(body / (KBK_CHUNK_BYTES + KBK_TAG_BYTES)));
}

// --- BYOK wrap of the file key between job steps (touches `env`; the converter never calls these) ---

async function byokMaster(env: KinbrainEnv): Promise<string> {
  const master = await resolveByokMasterKey(env);
  if (!master) throw new Error("BYOK_ENCRYPTION_KEY is not configured");
  return master;
}

export async function wrapFileKeyForJob(env: KinbrainEnv, fileKey: Uint8Array): Promise<string> {
  return encryptSecret(bytesToBase64(fileKey), await byokMaster(env));
}

export async function unwrapFileKeyForJob(env: KinbrainEnv, wrapped: string): Promise<Uint8Array> {
  const key = base64ToBytes(await decryptSecret(wrapped, await byokMaster(env)));
  if (key.length !== FILE_KEY_BYTES) throw new PermanentJobError("Unwrapped file key has the wrong length");
  return key;
}
