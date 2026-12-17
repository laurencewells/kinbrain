import { resolveSecret, type KinbrainEnv } from "../env";
import { timingSafeStringEqual } from "../utils/crypto";
import {
  isCloudflareAccessConfigured,
  verifyCloudflareAccessJwt,
} from "./cfAccess";
import {
  MOBILE_TOKEN_PREFIX,
  verifyMobileSessionToken,
} from "./mobileAuth";
import { getPortalUser, normalizePortalEmail } from "./routing";

export type FamilySessionResult =
  | {
      ok: true;
      email: string;
      familyId: string;
      role: "admin" | "member";
      /** Optional display name stored on the `portal:<email>` record. */
      label?: string;
      /** The household Person this user is, when an admin has linked one. */
      personId: string | null;
      authMethod: "cf-access" | "mobile-bearer" | "dev-header";
    }
  | {
      ok: false;
      status: 401 | 403 | 503;
      error: string;
    };

/**
 * Resolves a strictly single-tenant Family session from the verified caller identity:
 * - On `/api/mobile/*`: requires an opaque `Authorization: Bearer kinbrain_mob_...` session
 *   token verified against `USER_ROUTING` KV (never accepts CF Access or static admin tokens).
 * - Elsewhere (the `/app/*` web build, when Cloudflare Access is configured): requires
 *   `Cf-Access-Jwt-Assertion`, or `ADMIN_API_TOKEN` + `X-Dev-Family-Email` ONLY when
 *   Cloudflare Access is not configured (local dev / tests).
 *
 * `familyId` is ALWAYS derived server-side from `portal:<email>` in `USER_ROUTING` KV
 * (re-checked live on every request so revoking a user kills active mobile sessions
 * immediately) and NEVER trusted from client URLs or request bodies.
 */
export async function resolveFamilySession(
  request: Request,
  env: KinbrainEnv,
  nowMs: number = Date.now()
): Promise<FamilySessionResult> {
  const pathname = new URL(request.url).pathname;
  const isMobileRoute = pathname.startsWith("/api/mobile/");

  let verifiedEmail: string | null = null;
  let authMethod: "cf-access" | "mobile-bearer" | "dev-header" = "cf-access";

  if (isMobileRoute) {
    const authHeader = request.headers.get("authorization") ?? "";
    const rawToken = authHeader.startsWith("Bearer ")
      ? authHeader.slice("Bearer ".length).trim()
      : "";
    if (!rawToken || !rawToken.startsWith(MOBILE_TOKEN_PREFIX)) {
      return {
        ok: false,
        status: 401,
        error: "Sign in required.",
      };
    }
    const mobileSession = await verifyMobileSessionToken(rawToken, env, nowMs);
    if (!mobileSession) {
      return {
        ok: false,
        status: 401,
        error: "Session expired or invalid. Please sign in again.",
      };
    }
    verifiedEmail = normalizePortalEmail(mobileSession.email);
    authMethod = "mobile-bearer";
  } else {
    const cfConfigured = await isCloudflareAccessConfigured(env);

    if (cfConfigured) {
      const cfTeam = (await resolveSecret(env.CF_ACCESS_TEAM_DOMAIN))!.trim();
      const cfAud = (await resolveSecret(env.CF_ACCESS_AUD))!.trim();
      const cfJwt = request.headers.get("cf-access-jwt-assertion")?.trim();
      if (!cfJwt) {
        return {
          ok: false,
          status: 401,
          error: "Cloudflare Access login required.",
        };
      }
      try {
        const checked = await verifyCloudflareAccessJwt(cfJwt, cfTeam, cfAud);
        if (!checked.valid) {
          return { ok: false, status: 403, error: checked.error };
        }
        verifiedEmail = normalizePortalEmail(checked.email);
        authMethod = "cf-access";
      } catch (error) {
        return {
          ok: false,
          status: 403,
          error: error instanceof Error ? error.message : "CF Access check failed",
        };
      }
    } else {
      // Local dev / Vitest fallback ONLY when CF Access is not configured.
      const authHeader = request.headers.get("authorization") ?? "";
      const providedBearer = authHeader.startsWith("Bearer ")
        ? authHeader.slice("Bearer ".length).trim()
        : request.headers.get("x-admin-token")?.trim() ?? "";
      const adminToken = (await resolveSecret(env.ADMIN_API_TOKEN))?.trim();
      if (
        !adminToken ||
        !providedBearer ||
        !(await timingSafeStringEqual(providedBearer, adminToken))
      ) {
        return { ok: false, status: 401, error: "Unauthorized" };
      }
      const devEmail = request.headers.get("x-dev-family-email")?.trim();
      if (!devEmail) {
        return {
          ok: false,
          status: 401,
          error: "Missing X-Dev-Family-Email header for local dev family session.",
        };
      }
      verifiedEmail = normalizePortalEmail(devEmail);
      authMethod = "dev-header";
    }
  }

  if (!verifiedEmail) {
    return { ok: false, status: 403, error: "Verified email missing from session." };
  }

  const portalUser = await getPortalUser(env, verifiedEmail);
  if (!portalUser) {
    return {
      ok: false,
      status: 403,
      error: `No household is assigned to "${verifiedEmail}". Ask whoever runs this service to provision your account.`,
    };
  }
  if (portalUser.status === "revoked") {
    return {
      ok: false,
      status: 403,
      error: "Your Family Portal access has been revoked.",
    };
  }

  return {
    ok: true,
    email: portalUser.email,
    familyId: portalUser.familyId,
    role: portalUser.role,
    ...(portalUser.label ? { label: portalUser.label } : {}),
    personId: portalUser.personId ?? null,
    authMethod,
  };
}
