const encoder = new TextEncoder();

/**
 * Constant-time string comparison using SHA-256 digests + Web Crypto timingSafeEqual.
 * Hashing first prevents leaking length differences via timing.
 */
export async function timingSafeStringEqual(a: string, b: string): Promise<boolean> {
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);
  return crypto.subtle.timingSafeEqual(hashA, hashB);
}

/**
 * Computes hex-encoded HMAC-SHA256 using Web Crypto.
 */
export async function computeHmacSha256Hex(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signatureBuffer = await crypto.subtle.sign("HMAC", key, encoder.encode(payload));
  const bytes = new Uint8Array(signatureBuffer);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Verifies Meta's `x-hub-signature-256: sha256=<hex>` header in constant time.
 */
export async function verifyHubSignature256(
  secret: string,
  rawBody: string,
  signatureHeader: string | null
): Promise<boolean> {
  if (!secret || !signatureHeader || !signatureHeader.startsWith("sha256=")) {
    return false;
  }
  const expectedHex = await computeHmacSha256Hex(secret, rawBody);
  const expectedHeader = `sha256=${expectedHex}`;
  return timingSafeStringEqual(signatureHeader.toLowerCase(), expectedHeader.toLowerCase());
}
