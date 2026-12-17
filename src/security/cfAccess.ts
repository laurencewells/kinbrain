import { resolveSecret, type KinbrainEnv } from "../env";
import { timingSafeStringEqual } from "../utils/crypto";

export type AdminAuthResult =
  | {
      ok: true;
      actor: string;
      authMethod: "cf-access" | "admin-token" | "legacy-verify-token";
    }
  | {
      ok: false;
      status: 401 | 403 | 503;
      error: string;
    };

interface JwkKey extends JsonWebKey {
  kid?: string;
  alg?: string;
}

interface JwksCacheEntry {
  keys: JwkKey[];
  expiresAt: number;
}

const jwksCache = new Map<string, JwksCacheEntry>();
const JWKS_TTL_MS = 5 * 60 * 1000;

function base64UrlToUint8Array(input: string): Uint8Array {
  const base64 = input.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function decodeJwtJson<T>(segment: string): T | null {
  try {
    const bytes = base64UrlToUint8Array(segment);
    return JSON.parse(new TextDecoder().decode(bytes)) as T;
  } catch {
    return null;
  }
}

async function fetchTeamJwks(teamDomain: string): Promise<JwkKey[]> {
  const normalized = teamDomain
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "");
  const cached = jwksCache.get(normalized);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.keys;
  }

  const res = await fetch(`https://${normalized}/cdn-cgi/access/certs`);
  if (!res.ok) {
    throw new Error(`Failed to fetch Cloudflare Access certs (${res.status})`);
  }
  const body = (await res.json()) as { keys?: JwkKey[] };
  const keys = body.keys ?? [];
  jwksCache.set(normalized, { keys, expiresAt: Date.now() + JWKS_TTL_MS });
  return keys;
}

/**
 * Verifies a Cloudflare Access Zero Trust JWT (`Cf-Access-Jwt-Assertion`)
 * using Web Crypto RSA/ECDSA verification against the team's JWKS endpoint.
 */
export async function verifyCloudflareAccessJwt(
  token: string,
  teamDomain: string,
  expectedAud: string,
  jwksOverride?: JwkKey[]
): Promise<{ valid: true; email: string } | { valid: false; error: string }> {
  const parts = token.split(".");
  if (parts.length !== 3) {
    return { valid: false, error: "Malformed Cloudflare Access JWT." };
  }
  const [headerSeg, payloadSeg, sigSeg] = parts as [string, string, string];
  const header = decodeJwtJson<{ alg?: string; kid?: string }>(headerSeg);
  const payload = decodeJwtJson<{
    aud?: string | string[];
    iss?: string;
    exp?: number;
    nbf?: number;
    email?: string;
    sub?: string;
  }>(payloadSeg);

  if (!header || !payload) {
    return { valid: false, error: "Invalid JWT header or payload." };
  }

  if (header.alg !== "RS256" && header.alg !== "ES256") {
    return { valid: false, error: "Unsupported Cloudflare Access JWT algorithm." };
  }

  const normalizedTeam = teamDomain
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "")
    .toLowerCase();
  if (typeof payload.iss === "string" && payload.iss.trim().length > 0) {
    const normalizedIss = payload.iss.trim().replace(/\/+$/, "").toLowerCase();
    if (normalizedIss !== `https://${normalizedTeam}`) {
      return { valid: false, error: "Cloudflare Access JWT issuer mismatch." };
    }
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp)) {
    return { valid: false, error: "Cloudflare Access JWT missing exp claim." };
  }
  if (payload.exp < nowSec) {
    return { valid: false, error: "Cloudflare Access JWT has expired." };
  }
  if (typeof payload.nbf === "number" && payload.nbf > nowSec + 30) {
    return { valid: false, error: "Cloudflare Access JWT is not yet valid." };
  }

  const audList = Array.isArray(payload.aud)
    ? payload.aud
    : typeof payload.aud === "string"
      ? [payload.aud]
      : [];
  if (!audList.includes(expectedAud)) {
    return { valid: false, error: "Cloudflare Access JWT audience mismatch." };
  }

  const keys = jwksOverride ?? (await fetchTeamJwks(teamDomain));
  const candidateKeys = header.kid
    ? keys.filter((k) => k.kid === header.kid)
    : keys;

  if (candidateKeys.length === 0) {
    return { valid: false, error: "No matching JWKS signing key found." };
  }

  const signedBytes = new TextEncoder().encode(`${headerSeg}.${payloadSeg}`);
  const signatureBytes = base64UrlToUint8Array(sigSeg);

  const importAlg =
    header.alg === "ES256"
      ? ({ name: "ECDSA", namedCurve: "P-256" } as const)
      : ({ name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" } as const);
  const verifyAlg =
    header.alg === "ES256"
      ? ({ name: "ECDSA", hash: "SHA-256" } as const)
      : ({ name: "RSASSA-PKCS1-v1_5" } as const);

  for (const jwk of candidateKeys) {
    try {
      const cryptoKey = await crypto.subtle.importKey(
        "jwk",
        jwk,
        importAlg,
        false,
        ["verify"]
      );
      const valid = await crypto.subtle.verify(
        verifyAlg,
        cryptoKey,
        signatureBytes,
        signedBytes
      );
      if (valid) {
        return {
          valid: true,
          email: payload.email || payload.sub || "cf-access-admin",
        };
      }
    } catch {
      // try next key
    }
  }

  return { valid: false, error: "Cloudflare Access JWT signature invalid." };
}

/**
 * Returns true when Cloudflare Access Zero Trust (`CF_ACCESS_TEAM_DOMAIN` + `CF_ACCESS_AUD`)
 * is configured on this Worker.
 */
export async function isCloudflareAccessConfigured(
  env: KinbrainEnv
): Promise<boolean> {
  const cfTeam = (await resolveSecret(env.CF_ACCESS_TEAM_DOMAIN))?.trim();
  const cfAud = (await resolveSecret(env.CF_ACCESS_AUD))?.trim();
  return Boolean(cfTeam && cfAud);
}

/**
 * Authenticates `/admin/*` and `/debug/graph*` requests:
 * 1. If `CF_ACCESS_TEAM_DOMAIN` + `CF_ACCESS_AUD` are configured, requires a valid
 *    `Cf-Access-Jwt-Assertion` (Cloudflare Access Zero Trust) and rejects static
 *    `ADMIN_API_TOKEN` unless `ALLOW_ADMIN_TOKEN_WITH_CF_ACCESS="true"` is explicitly set.
 * 2. When Cloudflare Access is not yet configured, accepts dedicated `ADMIN_API_TOKEN`
 *    (`Authorization: Bearer ...` or `X-Admin-Token`).
 */
export async function verifyAdminRequest(
  request: Request,
  env: KinbrainEnv
): Promise<AdminAuthResult> {
  const cfTeam = (await resolveSecret(env.CF_ACCESS_TEAM_DOMAIN))?.trim();
  const cfAud = (await resolveSecret(env.CF_ACCESS_AUD))?.trim();
  const cfConfigured = Boolean(cfTeam && cfAud);
  const cfJwt = request.headers.get("cf-access-jwt-assertion")?.trim();

  if (cfConfigured && cfJwt) {
    try {
      const checked = await verifyCloudflareAccessJwt(cfJwt, cfTeam!, cfAud!);
      if (checked.valid) {
        return { ok: true, actor: checked.email, authMethod: "cf-access" };
      }
      return { ok: false, status: 403, error: checked.error };
    } catch (error) {
      return {
        ok: false,
        status: 403,
        error: error instanceof Error ? error.message : "CF Access check failed",
      };
    }
  }

  const allowStaticWithAccess =
    env.ALLOW_ADMIN_TOKEN_WITH_CF_ACCESS === "true";

  if (cfConfigured && !allowStaticWithAccess) {
    return {
      ok: false,
      status: 401,
      error: "Cloudflare Access authentication required.",
    };
  }

  const authHeader = request.headers.get("authorization") ?? "";
  const providedBearer = authHeader.startsWith("Bearer ")
    ? authHeader.slice("Bearer ".length).trim()
    : request.headers.get("x-admin-token")?.trim() ?? "";

  const adminToken = (await resolveSecret(env.ADMIN_API_TOKEN))?.trim();
  if (adminToken) {
    if (
      providedBearer &&
      (await timingSafeStringEqual(providedBearer, adminToken))
    ) {
      return { ok: true, actor: "admin-token", authMethod: "admin-token" };
    }
    return { ok: false, status: 401, error: "Unauthorized" };
  }

  if (cfConfigured) {
    return {
      ok: false,
      status: 401,
      error: "Cloudflare Access authentication required.",
    };
  }

  // No ADMIN_API_TOKEN and no Cloudflare Access: admin is switched off.
  return {
    ok: false,
    status: 503,
    error: "Admin authentication is not configured. Set ADMIN_API_TOKEN.",
  };
}
