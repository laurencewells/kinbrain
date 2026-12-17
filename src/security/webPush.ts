import { resolveSecret, type KinbrainEnv } from "../env";

export interface WebPushSubscription {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface WebPushPayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
}

export interface WebPushSendResult {
  status: "delivered" | "gone" | "failed";
  httpStatus?: number;
  error?: string;
}

export interface VapidConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

const MAX_PLAINTEXT_BYTES = 3900;
const RECORD_SIZE = 4096;
const PUSH_FETCH_TIMEOUT_MS = 10_000;

export function base64UrlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]!);
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function base64UrlDecode(input: string): Uint8Array | null {
  const cleaned = input.trim();
  if (!cleaned || !/^[A-Za-z0-9_-]+={0,2}$/.test(cleaned)) {
    return null;
  }
  const normalized = cleaned.replace(/-/g, "+").replace(/_/g, "/");
  const pad = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
  try {
    const bin = atob(normalized + pad);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/**
 * Strict allowlist of standard browser Web Push services (RFC 8030).
 * Prevents SSRF to internal or arbitrary third-party hosts.
 */
export function isAllowedPushEndpoint(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password) return false;
  if (parsed.port && parsed.port !== "443") return false;

  const host = parsed.hostname.toLowerCase();
  if (!host || host.includes("..")) return false;
  if (host === "fcm.googleapis.com") return true;
  if (host.endsWith(".push.services.mozilla.com") && host.length > ".push.services.mozilla.com".length) {
    return true;
  }
  if (host.endsWith(".push.apple.com") && host.length > ".push.apple.com".length) {
    return true;
  }
  if (host.endsWith(".notify.windows.com") && host.length > ".notify.windows.com".length) {
    return true;
  }
  return false;
}

export function validatePushSubscriptionInput(
  sub: Partial<WebPushSubscription> | null | undefined
): { ok: true; subscription: WebPushSubscription } | { ok: false; error: string } {
  if (!sub || typeof sub !== "object") {
    return { ok: false, error: "Subscription payload is required." };
  }
  const endpoint = typeof sub.endpoint === "string" ? sub.endpoint.trim() : "";
  if (!isAllowedPushEndpoint(endpoint)) {
    return {
      ok: false,
      error: "Push endpoint must be an HTTPS URL on a supported browser push service.",
    };
  }
  const p256dh = typeof sub.p256dh === "string" ? sub.p256dh.trim() : "";
  const p256dhBytes = base64UrlDecode(p256dh);
  if (!p256dhBytes || p256dhBytes.byteLength !== 65 || p256dhBytes[0] !== 0x04) {
    return { ok: false, error: "Invalid p256dh key (expected 65-byte uncompressed P-256 key)." };
  }
  const auth = typeof sub.auth === "string" ? sub.auth.trim() : "";
  const authBytes = base64UrlDecode(auth);
  if (!authBytes || authBytes.byteLength !== 16) {
    return { ok: false, error: "Invalid auth secret (expected 16-byte base64url secret)." };
  }
  return {
    ok: true,
    subscription: {
      endpoint,
      p256dh: base64UrlEncode(p256dhBytes),
      auth: base64UrlEncode(authBytes),
    },
  };
}

function normalizeVapidSubject(env: KinbrainEnv): string {
  const explicit = env.VAPID_SUBJECT?.trim();
  if (explicit && (explicit.startsWith("mailto:") || explicit.startsWith("https://"))) {
    return explicit;
  }
  const base = env.PUBLIC_BASE_URL?.trim();
  if (base && base.startsWith("https://")) {
    try {
      return new URL(base).origin;
    } catch {
      // fall through
    }
  }
  return "https://kinbrain.example.com";
}

export async function resolveVapidConfig(env: KinbrainEnv): Promise<VapidConfig | null> {
  const pubRaw = env.VAPID_PUBLIC_KEY?.trim();
  const privRaw = (await resolveSecret(env.VAPID_PRIVATE_KEY))?.trim();
  if (!pubRaw || !privRaw) return null;

  const pubBytes = base64UrlDecode(pubRaw);
  const privBytes = base64UrlDecode(privRaw);
  if (!pubBytes || pubBytes.byteLength !== 65 || pubBytes[0] !== 0x04) {
    return null;
  }
  if (!privBytes || privBytes.byteLength !== 32) {
    return null;
  }
  return {
    publicKey: base64UrlEncode(pubBytes),
    privateKey: base64UrlEncode(privBytes),
    subject: normalizeVapidSubject(env),
  };
}

export async function isWebPushConfigured(env: KinbrainEnv): Promise<boolean> {
  return (await resolveVapidConfig(env)) !== null;
}

/**
 * Builds an RFC 8292 VAPID Authorization header (`vapid t=<jwt>, k=<publicKey>`).
 */
export async function buildVapidAuthHeader(params: {
  endpoint: string;
  subject: string;
  publicKey: string;
  privateKey: string;
  nowSec?: number;
}): Promise<string> {
  const pubBytes = base64UrlDecode(params.publicKey);
  const privBytes = base64UrlDecode(params.privateKey);
  if (!pubBytes || pubBytes.byteLength !== 65 || pubBytes[0] !== 0x04) {
    throw new Error("Invalid VAPID public key");
  }
  if (!privBytes || privBytes.byteLength !== 32) {
    throw new Error("Invalid VAPID private key");
  }

  const x = base64UrlEncode(pubBytes.subarray(1, 33));
  const y = base64UrlEncode(pubBytes.subarray(33, 65));
  const d = base64UrlEncode(privBytes);

  const signingKey = await crypto.subtle.importKey(
    "jwk",
    { kty: "EC", crv: "P-256", x, y, d },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"]
  );

  const aud = new URL(params.endpoint).origin;
  const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);
  const exp = nowSec + 12 * 3600;

  const enc = new TextEncoder();
  const headerB64 = base64UrlEncode(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const payloadB64 = base64UrlEncode(
    enc.encode(JSON.stringify({ aud, exp, sub: params.subject }))
  );
  const signingInput = `${headerB64}.${payloadB64}`;

  const sigBuf = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    signingKey,
    enc.encode(signingInput)
  );
  const sigB64 = base64UrlEncode(new Uint8Array(sigBuf));
  const jwt = `${signingInput}.${sigB64}`;

  return `vapid t=${jwt}, k=${base64UrlEncode(pubBytes)}`;
}

/**
 * Encrypts a Web Push payload according to RFC 8291 (`aes128gcm`) + RFC 8188.
 */
export async function encryptWebPushPayload(params: {
  payload: WebPushPayload | string;
  p256dh: string;
  auth: string;
}): Promise<Uint8Array> {
  const uaPublicBytes = base64UrlDecode(params.p256dh);
  const authSecretBytes = base64UrlDecode(params.auth);
  if (!uaPublicBytes || uaPublicBytes.byteLength !== 65 || uaPublicBytes[0] !== 0x04) {
    throw new Error("Invalid subscriber p256dh key");
  }
  if (!authSecretBytes || authSecretBytes.byteLength !== 16) {
    throw new Error("Invalid subscriber auth secret");
  }

  const enc = new TextEncoder();
  const rawString =
    typeof params.payload === "string" ? params.payload : JSON.stringify(params.payload);
  const plaintext = enc.encode(rawString);
  if (plaintext.byteLength > MAX_PLAINTEXT_BYTES) {
    throw new Error(`Push payload exceeds ${MAX_PLAINTEXT_BYTES} bytes`);
  }

  // 1. Ephemeral application server ECDH P-256 keypair
  const asKeyPair = (await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"]
  )) as CryptoKeyPair;
  const asPublicBytes = new Uint8Array(
    (await crypto.subtle.exportKey("raw", asKeyPair.publicKey)) as ArrayBuffer
  );

  // 2. ECDH shared secret with subscriber UA public key
  const uaPublicKey = await crypto.subtle.importKey(
    "raw",
    toArrayBuffer(uaPublicBytes),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    []
  );
  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "ECDH", public: uaPublicKey } as unknown as SubtleCryptoDeriveKeyAlgorithm,
      asKeyPair.privateKey,
      256
    )
  );

  // 3. RFC 8291 §3.3: IKM = HKDF-SHA-256(salt=auth_secret, ikm=ecdh_secret, info="WebPush: info\0" || ua_pub || as_pub, L=32)
  const keyInfo = concatBytes(
    enc.encode("WebPush: info\0"),
    uaPublicBytes,
    asPublicBytes
  );
  const ecdhHkdfKey = await crypto.subtle.importKey(
    "raw",
    toArrayBuffer(ecdhSecret),
    "HKDF",
    false,
    ["deriveBits"]
  );
  const ikm = new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: toArrayBuffer(authSecretBytes),
        info: toArrayBuffer(keyInfo),
      },
      ecdhHkdfKey,
      256
    )
  );

  // 4. RFC 8291 §3.4 / RFC 8188: derive 16-byte CEK and 12-byte nonce from salt + IKM
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const ikmHkdfKey = await crypto.subtle.importKey(
    "raw",
    toArrayBuffer(ikm),
    "HKDF",
    false,
    ["deriveBits"]
  );
  const cekBytes = new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: toArrayBuffer(salt),
        info: toArrayBuffer(enc.encode("Content-Encoding: aes128gcm\0")),
      },
      ikmHkdfKey,
      128
    )
  );
  const nonceBytes = new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: toArrayBuffer(salt),
        info: toArrayBuffer(enc.encode("Content-Encoding: nonce\0")),
      },
      ikmHkdfKey,
      96
    )
  );

  // 5. AES-128-GCM encrypt (plaintext || 0x02 final-record delimiter)
  const padded = concatBytes(plaintext, new Uint8Array([0x02]));
  const cekKey = await crypto.subtle.importKey(
    "raw",
    toArrayBuffer(cekBytes),
    { name: "AES-GCM" },
    false,
    ["encrypt"]
  );
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: toArrayBuffer(nonceBytes) },
      cekKey,
      toArrayBuffer(padded)
    )
  );

  // 6. RFC 8188 header: salt(16) || rs(4, BE 4096) || idlen(1, 65) || as_pub(65) || ciphertext
  const headerPrefix = new Uint8Array(21);
  headerPrefix.set(salt, 0);
  const rsView = new DataView(headerPrefix.buffer);
  rsView.setUint32(16, RECORD_SIZE, false);
  headerPrefix[20] = asPublicBytes.byteLength;

  return concatBytes(headerPrefix, asPublicBytes, ciphertext);
}

/**
 * Sends a single encrypted Web Push notification to a browser push endpoint.
 */
export async function sendWebPush(params: {
  subscription: WebPushSubscription;
  payload: WebPushPayload;
  env: KinbrainEnv;
  ttlSec?: number;
  urgency?: "very-low" | "low" | "normal" | "high";
  fetchFn?: typeof fetch;
}): Promise<WebPushSendResult> {
  const vapid = await resolveVapidConfig(params.env);
  if (!vapid) {
    return { status: "failed", error: "VAPID keys are not configured." };
  }
  const validated = validatePushSubscriptionInput(params.subscription);
  if (!validated.ok) {
    return { status: "failed", error: validated.error };
  }

  try {
    const [authHeader, body] = await Promise.all([
      buildVapidAuthHeader({
        endpoint: validated.subscription.endpoint,
        subject: vapid.subject,
        publicKey: vapid.publicKey,
        privateKey: vapid.privateKey,
      }),
      encryptWebPushPayload({
        payload: params.payload,
        p256dh: validated.subscription.p256dh,
        auth: validated.subscription.auth,
      }),
    ]);

    const fetchImpl = params.fetchFn ?? fetch;
    const ttl = Math.max(0, Math.floor(params.ttlSec ?? 86_400));
    const response = await fetchImpl(validated.subscription.endpoint, {
      method: "POST",
      headers: {
        Authorization: authHeader,
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        "Content-Length": String(body.byteLength),
        TTL: String(ttl),
        Urgency: params.urgency ?? "normal",
      },
      body: toArrayBuffer(body),
      signal: AbortSignal.timeout(PUSH_FETCH_TIMEOUT_MS),
    });

    if (response.status >= 200 && response.status < 300) {
      return { status: "delivered", httpStatus: response.status };
    }
    if (response.status === 404 || response.status === 410) {
      return {
        status: "gone",
        httpStatus: response.status,
        error: `Push subscription expired (HTTP ${response.status})`,
      };
    }
    const text = await response.text().catch(() => "");
    return {
      status: "failed",
      httpStatus: response.status,
      error: `Push service returned HTTP ${response.status}${text ? `: ${text.slice(0, 160)}` : ""}`,
    };
  } catch (error) {
    return {
      status: "failed",
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
