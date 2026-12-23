import { resolveSecret, type KinbrainEnv } from "../env";

const CIPHER_PREFIX = "v1:";

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function deriveAesKey(masterSecret: string): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(masterSecret)
  );
  return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

/**
 * Resolves the Worker's master key-encryption key (KEK) for encrypting
 * per-household BYO API keys at rest in SQLite Durable Objects.
 */
export async function resolveByokMasterKey(
  env: KinbrainEnv
): Promise<string | undefined> {
  return (
    (await resolveSecret(env.BYOK_ENCRYPTION_KEY)) ??
    (await resolveSecret(env.ADMIN_API_TOKEN))
  );
}

/**
 * Encrypts a plaintext API key using AES-256-GCM with a random 12-byte IV.
 */
export async function encryptSecret(
  plaintext: string,
  masterSecret: string
): Promise<string> {
  const key = await deriveAesKey(masterSecret);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);

  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(plaintext)
  );
  return `${CIPHER_PREFIX}${toBase64(iv)}:${toBase64(new Uint8Array(encrypted))}`;
}

/**
 * Decrypts a ciphertext produced by `encryptSecret`.
 */
export async function decryptSecret(
  ciphertext: string,
  masterSecret: string
): Promise<string> {
  if (!ciphertext.startsWith(CIPHER_PREFIX)) {
    throw new Error("Unsupported ciphertext format.");
  }
  const rest = ciphertext.slice(CIPHER_PREFIX.length);
  const colon = rest.indexOf(":");
  if (colon === -1) {
    throw new Error("Malformed encrypted secret.");
  }
  const iv = fromBase64(rest.slice(0, colon));
  const data = fromBase64(rest.slice(colon + 1));

  const key = await deriveAesKey(masterSecret);
  const decrypted = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv },
    key,
    data
  );
  return new TextDecoder().decode(decrypted);
}

/**
 * Produces a non-sensitive display hint for an API key (e.g. `AIza…bYDw`).
 */
export function maskApiKey(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (trimmed.length <= 8) return "••••";
  return `${trimmed.slice(0, 4)}…${trimmed.slice(-4)}`;
}
