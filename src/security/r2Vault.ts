import type { KinbrainEnv } from "../env";
import { assertFamilyR2Key } from "./routing";

/** 4-byte ASCII magic `"KNBR"` identifying a Kinbrain AES-256-GCM R2 vault envelope. */
const VAULT_MAGIC = new Uint8Array([0x4b, 0x4e, 0x42, 0x52]);
const VAULT_FORMAT_VERSION = 1;
const VAULT_HEADER_BYTES = 7; // 4 magic + 1 formatVersion + 2 uint16 dekVersion
const VAULT_IV_BYTES = 12;
const VAULT_MIN_BYTES = VAULT_HEADER_BYTES + VAULT_IV_BYTES + 16; // + 16-byte GCM tag

export interface StoredDekEntry {
  version: number;
  wrappedKey: string;
  fingerprint: string;
  status: "active" | "retired";
  createdAt: string;
  createdBy: string;
  retiredAt?: string;
}

export type PublicDekEntry = Omit<StoredDekEntry, "wrappedKey">;

export interface HouseholdKeyring {
  activeVersion: number;
  nextVersion: number;
  keys: Record<string, StoredDekEntry>;
  shreddedAt?: string;
  shreddedBy?: string;
  shredCount?: number;
}

export interface PublicVaultStatus {
  activeVersion: number;
  nextVersion: number;
  keys: PublicDekEntry[];
  shreddedAt?: string;
  shreddedBy?: string;
  shredCount: number;
  encryptedDocs: number;
  legacyUnencryptedDocs: number;
  shreddedDocs: number;
  docsByKeyVersion: Record<string, number>;
}

export type VaultReadResult =
  | {
      status: "ok";
      data: Uint8Array;
      encrypted: boolean;
      dekVersion?: number;
    }
  | { status: "not_found" }
  | { status: "forbidden" }
  | { status: "shredded"; dekVersion: number }
  | { status: "corrupted"; dekVersion?: number; error: string };

export function rawKeyToBase64(rawKey: Uint8Array): string {
  let bin = "";
  for (const b of rawKey) bin += String.fromCharCode(b);
  return btoa(bin);
}

export function base64ToRawKey(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Generates a fresh 256-bit cryptographically random Data Encryption Key (DEK).
 */
export function generateRawDek(): Uint8Array {
  const key = new Uint8Array(32);
  crypto.getRandomValues(key);
  return key;
}

/**
 * Computes a non-secret 12-hex-char SHA-256 fingerprint for UI/audit display.
 */
export async function computeKeyFingerprint(rawKey: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", rawKey);
  return Array.from(new Uint8Array(digest).slice(0, 6))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function buildVaultAad(familyId: string, r2Key: string): Uint8Array {
  return new TextEncoder().encode(`kinbrain-r2-v1:${familyId}:${r2Key}`);
}

function toUint8Array(data: ArrayBuffer | Uint8Array | string): Uint8Array {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return new TextEncoder().encode(data);
}

export function isVaultEnvelope(bytes: Uint8Array): boolean {
  if (bytes.byteLength < VAULT_MIN_BYTES) return false;
  return (
    bytes[0] === VAULT_MAGIC[0] &&
    bytes[1] === VAULT_MAGIC[1] &&
    bytes[2] === VAULT_MAGIC[2] &&
    bytes[3] === VAULT_MAGIC[3]
  );
}

export function parseVaultEnvelopeHeader(
  bytes: Uint8Array
): { formatVersion: number; dekVersion: number } | null {
  if (!isVaultEnvelope(bytes)) return null;
  const formatVersion = bytes[4]!;
  const dekVersion = ((bytes[5]! << 8) | bytes[6]!) >>> 0;
  if (formatVersion !== VAULT_FORMAT_VERSION || dekVersion < 1) {
    return null;
  }
  return { formatVersion, dekVersion };
}

/**
 * Encrypts plaintext bytes into a self-describing Kinbrain AES-256-GCM envelope
 * whose AAD binds the ciphertext to both `familyId` and `r2Key`.
 */
export async function encryptVaultEnvelope(input: {
  plaintext: Uint8Array | ArrayBuffer | string;
  rawKey: Uint8Array;
  dekVersion: number;
  familyId: string;
  r2Key: string;
}): Promise<Uint8Array> {
  if (input.rawKey.byteLength !== 32) {
    throw new Error("DEK must be exactly 32 bytes (256 bits).");
  }
  if (!Number.isInteger(input.dekVersion) || input.dekVersion < 1 || input.dekVersion > 65535) {
    throw new Error(`Invalid dekVersion: ${input.dekVersion}`);
  }

  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    input.rawKey,
    { name: "AES-GCM" },
    false,
    ["encrypt"]
  );
  const iv = new Uint8Array(VAULT_IV_BYTES);
  crypto.getRandomValues(iv);

  const plainBytes = toUint8Array(input.plaintext);
  const aad = buildVaultAad(input.familyId, input.r2Key);

  const cipherBuf = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: aad },
    cryptoKey,
    plainBytes
  );
  const cipherBytes = new Uint8Array(cipherBuf);

  const out = new Uint8Array(VAULT_HEADER_BYTES + VAULT_IV_BYTES + cipherBytes.byteLength);
  out.set(VAULT_MAGIC, 0);
  out[4] = VAULT_FORMAT_VERSION;
  out[5] = (input.dekVersion >>> 8) & 0xff;
  out[6] = input.dekVersion & 0xff;
  out.set(iv, VAULT_HEADER_BYTES);
  out.set(cipherBytes, VAULT_HEADER_BYTES + VAULT_IV_BYTES);
  return out;
}

/**
 * Decrypts and authenticates a Kinbrain AES-256-GCM envelope. Throws on any
 * key mismatch, familyId/r2Key AAD mismatch, or ciphertext tampering.
 */
export async function decryptVaultEnvelope(input: {
  envelope: Uint8Array;
  rawKey: Uint8Array;
  familyId: string;
  r2Key: string;
}): Promise<Uint8Array> {
  const header = parseVaultEnvelopeHeader(input.envelope);
  if (!header) {
    throw new Error("Invalid or unsupported vault envelope header.");
  }
  if (input.rawKey.byteLength !== 32) {
    throw new Error("DEK must be exactly 32 bytes (256 bits).");
  }

  const iv = input.envelope.subarray(
    VAULT_HEADER_BYTES,
    VAULT_HEADER_BYTES + VAULT_IV_BYTES
  );
  const ciphertext = input.envelope.subarray(VAULT_HEADER_BYTES + VAULT_IV_BYTES);
  const aad = buildVaultAad(input.familyId, input.r2Key);

  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    input.rawKey,
    { name: "AES-GCM" },
    false,
    ["decrypt"]
  );

  const plainBuf = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv, additionalData: aad },
    cryptoKey,
    ciphertext
  );
  return new Uint8Array(plainBuf);
}

/**
 * Encrypts and stores a household file in R2 using the household's active DEK.
 * Strips all sensitive metadata (filenames, subjects, sender names, MIME type)
 * from R2 headers/customMetadata so nothing leaks outside the encryption envelope.
 */
export async function putEncryptedHouseholdObject(
  env: KinbrainEnv,
  input: {
    familyId: string;
    r2Key: string;
    data: ArrayBuffer | Uint8Array | string;
    actor?: string;
  }
): Promise<{ dekVersion: number }> {
  if (!assertFamilyR2Key(input.r2Key, input.familyId)) {
    throw new Error(
      `Refusing to write R2 object outside household prefix "${input.familyId}/".`
    );
  }

  const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName(input.familyId));
  const activeDek = await stub.getOrCreateActiveDek(input.actor ?? "system");
  const rawKey = base64ToRawKey(activeDek.rawKeyBase64);

  const envelope = await encryptVaultEnvelope({
    plaintext: input.data,
    rawKey,
    dekVersion: activeDek.version,
    familyId: input.familyId,
    r2Key: input.r2Key,
  });

  await env.MEDIA_BUCKET.put(input.r2Key, envelope, {
    httpMetadata: {
      contentType: "application/octet-stream",
    },
    customMetadata: {
      familyId: input.familyId,
      dekVersion: String(activeDek.version),
      envelope: "v1",
    },
  });

  return { dekVersion: activeDek.version };
}

/**
 * Reads and decrypts a household R2 object. Supports transparent fallback for
 * legacy pre-encryption objects (lacking the `KNBR` envelope header) until migrated.
 */
export async function getEncryptedHouseholdObject(
  env: KinbrainEnv,
  input: {
    familyId: string;
    r2Key: string;
  }
): Promise<VaultReadResult> {
  if (!assertFamilyR2Key(input.r2Key, input.familyId)) {
    return { status: "forbidden" };
  }

  const obj = await env.MEDIA_BUCKET.get(input.r2Key);
  if (!obj) {
    return { status: "not_found" };
  }

  const rawBytes = new Uint8Array(await obj.arrayBuffer());
  if (!isVaultEnvelope(rawBytes)) {
    return {
      status: "ok",
      data: rawBytes,
      encrypted: false,
    };
  }

  const header = parseVaultEnvelopeHeader(rawBytes);
  if (!header) {
    return {
      status: "corrupted",
      error: "Malformed vault envelope header.",
    };
  }

  const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName(input.familyId));
  const dek = await stub.getDekForVersion(header.dekVersion);
  if (!dek) {
    return {
      status: "shredded",
      dekVersion: header.dekVersion,
    };
  }

  try {
    const plainBytes = await decryptVaultEnvelope({
      envelope: rawBytes,
      rawKey: base64ToRawKey(dek.rawKeyBase64),
      familyId: input.familyId,
      r2Key: input.r2Key,
    });
    return {
      status: "ok",
      data: plainBytes,
      encrypted: true,
      dekVersion: header.dekVersion,
    };
  } catch (error) {
    return {
      status: "corrupted",
      dekVersion: header.dekVersion,
      error:
        error instanceof Error
          ? error.message
          : "AES-GCM decryption failed.",
    };
  }
}

/**
 * Lists and deletes all R2 objects under `${familyId}/`, plus the household's backup files
 * (`_backups/${familyId}/`) and restore uploads (`_restore/${familyId}/`), in paginated batches.
 */
export async function deleteAllFamilyR2Objects(
  env: KinbrainEnv,
  familyId: string
): Promise<number> {
  // An empty id or one with a slash would widen the prefixes below to other households' keys.
  if (!familyId || familyId.includes("/")) throw new Error("invalid familyId for R2 deletion");
  let deleted = 0;
  for (const prefix of [`${familyId}/`, `_backups/${familyId}/`, `_restore/${familyId}/`]) {
    let cursor: string | undefined;
    while (true) {
      const listed = await env.MEDIA_BUCKET.list({
        prefix,
        limit: 500,
        ...(cursor ? { cursor } : {}),
      });
      const keys = listed.objects
        .map((o) => o.key)
        .filter((k) => k.startsWith(prefix) && !k.includes("..") && !k.includes("\\"));

      if (keys.length > 0) {
        await env.MEDIA_BUCKET.delete(keys);
        deleted += keys.length;
      }

      if (!listed.truncated || !listed.cursor) {
        break;
      }
      cursor = listed.cursor;
    }
  }

  return deleted;
}

/**
 * Scans all R2 objects under `${familyId}/`, encrypts legacy unencrypted objects
 * and re-encrypts older-version objects onto the household's active DEK version,
 * scrubs R2 metadata, updates `Document.props.dek_version`, and optionally prunes
 * unused retired DEK versions.
 */
export async function reencryptHouseholdR2Objects(
  env: KinbrainEnv,
  input: {
    familyId: string;
    actor: string;
    pruneRetired?: boolean;
  }
): Promise<{
  activeVersion: number;
  migratedCount: number;
  reencryptedCount: number;
  alreadyCurrentCount: number;
  skippedShreddedCount: number;
  failedCount: number;
  prunedVersions: number[];
}> {
  const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName(input.familyId));
  const activeDek = await stub.getOrCreateActiveDek(input.actor);
  const activeRawKey = base64ToRawKey(activeDek.rawKeyBase64);

  const prefix = `${input.familyId}/`;
  let cursor: string | undefined;
  let migratedCount = 0;
  let reencryptedCount = 0;
  let alreadyCurrentCount = 0;
  let skippedShreddedCount = 0;
  let failedCount = 0;
  const docUpdates: Array<{ r2Key: string; dekVersion: number }> = [];
  const remainingVersions = new Set<number>([activeDek.version]);

  while (true) {
    const listed = await env.MEDIA_BUCKET.list({
      prefix,
      limit: 200,
      ...(cursor ? { cursor } : {}),
    });

    for (const objMeta of listed.objects) {
      const r2Key = objMeta.key;
      if (!assertFamilyR2Key(r2Key, input.familyId)) continue;

      const readRes = await getEncryptedHouseholdObject(env, {
        familyId: input.familyId,
        r2Key,
      });

      if (readRes.status === "not_found" || readRes.status === "forbidden") {
        continue;
      }
      if (readRes.status === "shredded") {
        skippedShreddedCount++;
        continue;
      }
      if (readRes.status === "corrupted") {
        failedCount++;
        if (readRes.dekVersion) remainingVersions.add(readRes.dekVersion);
        continue;
      }

      if (readRes.encrypted && readRes.dekVersion === activeDek.version) {
        alreadyCurrentCount++;
        docUpdates.push({ r2Key, dekVersion: activeDek.version });
        continue;
      }

      try {
        const envelope = await encryptVaultEnvelope({
          plaintext: readRes.data,
          rawKey: activeRawKey,
          dekVersion: activeDek.version,
          familyId: input.familyId,
          r2Key,
        });
        await env.MEDIA_BUCKET.put(r2Key, envelope, {
          httpMetadata: {
            contentType: "application/octet-stream",
          },
          customMetadata: {
            familyId: input.familyId,
            dekVersion: String(activeDek.version),
            envelope: "v1",
          },
        });
        docUpdates.push({ r2Key, dekVersion: activeDek.version });
        if (readRes.encrypted) {
          reencryptedCount++;
        } else {
          migratedCount++;
        }
      } catch {
        failedCount++;
        if (readRes.dekVersion) remainingVersions.add(readRes.dekVersion);
      }
    }

    if (!listed.truncated || !listed.cursor) {
      break;
    }
    cursor = listed.cursor;
  }

  if (docUpdates.length > 0) {
    await stub.updateDocumentDekVersions(docUpdates);
  }

  let prunedVersions: number[] = [];
  if (input.pruneRetired && failedCount === 0) {
    prunedVersions = await stub.pruneRetiredDeks(
      Array.from(remainingVersions),
      input.actor
    );
  }

  await stub.recordAudit(
    input.actor,
    "reencrypt_r2_vault",
    `v${activeDek.version}`,
    `migrated=${migratedCount} reencrypted=${reencryptedCount} pruned=${prunedVersions.join(",") || "none"}`
  );

  return {
    activeVersion: activeDek.version,
    migratedCount,
    reencryptedCount,
    alreadyCurrentCount,
    skippedShreddedCount,
    failedCount,
    prunedVersions,
  };
}
