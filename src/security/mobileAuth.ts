import { Hono } from "hono";
import { z } from "zod";
import { resolveAppName } from "../brand";
import { ResendEmailSender, type EmailSender } from "../email/resend";
import { ConsoleEmailSender } from "../email/console";
import { resolveSecret, type KinbrainEnv } from "../env";
import { timingSafeStringEqual } from "../utils/crypto";
import { getPortalUser, normalizePortalEmail } from "./routing";

export const MOBILE_TOKEN_PREFIX = "kinbrain_mob_";
export const MOBILE_OTP_PREFIX = "mobile_otp:";
export const MOBILE_OTP_RL_PREFIX = "mobile_otp_rl:";
export const MOBILE_SESSION_PREFIX = "mobile_session:";

export const OTP_TTL_MS = 10 * 60 * 1000;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_RATE_LIMIT_PER_HOUR = 5;
export const OTP_IP_RATE_LIMIT_PER_HOUR = 20;
export const SESSION_IDLE_TTL_MS = 14 * 24 * 60 * 60 * 1000;
export const SESSION_MAX_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;
const SESSION_EXTEND_THRESHOLD_MS = 12 * 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

const requestCodeSchema = z.object({
  email: z.string().trim().email().max(254),
});

const verifyCodeSchema = z.object({
  email: z.string().trim().email().max(254),
  code: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code"),
  deviceName: z.string().trim().max(80).optional(),
});

interface OtpKvRecord {
  id: string;
  email: string;
  codeHash: string;
  attempts: number;
  expiresAt: number;
  createdAt: number;
}

export interface MobileSessionRecord {
  email: string;
  familyId: string;
  role: "admin" | "member";
  deviceName?: string;
  createdAt: number;
  lastUsedAt: number;
  expiresAt: number;
}

export async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0")
  ).join("");
}

export function randomOtp6(): string {
  // Unbiased 6-digit numeric OTP in [000000, 999999]
  const limit = 1_000_000;
  const maxValid = Math.floor(0x1_0000_0000 / limit) * limit;
  const buf = new Uint32Array(1);
  while (true) {
    crypto.getRandomValues(buf);
    if (buf[0]! < maxValid) {
      return String(buf[0]! % limit).padStart(6, "0");
    }
  }
}

export function randomMobileBearerToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  const b64url = btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
  return `${MOBILE_TOKEN_PREFIX}${b64url}`;
}

export async function getAuthPepper(env: KinbrainEnv): Promise<string> {
  const explicit = (await resolveSecret(env.AUTH_PEPPER))?.trim();
  if (explicit) return explicit;
  const fallbackKey = (await resolveSecret(env.BYOK_ENCRYPTION_KEY))?.trim();
  if (fallbackKey) return fallbackKey;
  // No silent hard-coded fallback: a guessable pepper would weaken every
  // stored sign-in code and session hash.
  throw new Error("Set AUTH_PEPPER (or BYOK_ENCRYPTION_KEY) to enable app sign-in.");
}

export async function verifyMobileSessionToken(
  rawToken: string,
  env: KinbrainEnv,
  nowMs: number = Date.now()
): Promise<MobileSessionRecord | null> {
  if (!rawToken || !rawToken.startsWith(MOBILE_TOKEN_PREFIX) || rawToken.length < 32) {
    return null;
  }
  const pepper = await getAuthPepper(env);
  const tokenHash = await sha256Hex(`${rawToken}:${pepper}`);
  const kvKey = `${MOBILE_SESSION_PREFIX}${tokenHash}`;
  const raw = await env.USER_ROUTING.get(kvKey);
  if (!raw) return null;

  let record: MobileSessionRecord;
  try {
    record = JSON.parse(raw) as MobileSessionRecord;
  } catch {
    return null;
  }

  if (
    !record.email ||
    !record.familyId ||
    typeof record.expiresAt !== "number" ||
    typeof record.createdAt !== "number"
  ) {
    return null;
  }

  if (
    record.expiresAt <= nowMs ||
    record.createdAt <= nowMs - SESSION_MAX_LIFETIME_MS
  ) {
    await env.USER_ROUTING.delete(kvKey).catch(() => {});
    return null;
  }

  // Lazily extend sliding expiry if fewer than 12 days remain (avoid KV write on every read).
  if (record.expiresAt - nowMs < SESSION_EXTEND_THRESHOLD_MS) {
    const nextExpiry = Math.min(
      nowMs + SESSION_IDLE_TTL_MS,
      record.createdAt + SESSION_MAX_LIFETIME_MS
    );
    const updated: MobileSessionRecord = {
      ...record,
      lastUsedAt: nowMs,
      expiresAt: nextExpiry,
    };
    const ttlSeconds = Math.max(60, Math.ceil((nextExpiry - nowMs) / 1000));
    await env.USER_ROUTING.put(kvKey, JSON.stringify(updated), {
      expirationTtl: ttlSeconds,
    }).catch(() => {});
    return updated;
  }

  return record;
}

export interface MobileAuthOptions {
  emailSender?: EmailSender;
  now?: () => number;
}

/**
 * Registers invite-only branded Email OTP auth routes (`POST /request-code`,
 * `POST /verify-code`, `POST /logout`) for the Kinbrain Flutter mobile app.
 */
export function createMobileAuthRoutes(
  options?: MobileAuthOptions
): Hono<{ Bindings: KinbrainEnv }> {
  const app = new Hono<{ Bindings: KinbrainEnv }>();
  const nowFn = options?.now ?? Date.now;
  const ipRequests = new Map<string, number[]>();

  function checkIpRateLimit(ip: string | undefined, nowMs: number): boolean {
    if (!ip) return true;
    const cutoff = nowMs - HOUR_MS;
    if (ipRequests.size > 500) {
      for (const [key, times] of ipRequests) {
        const fresh = times.filter((t) => t > cutoff);
        if (fresh.length === 0) ipRequests.delete(key);
        else ipRequests.set(key, fresh);
      }
    }
    const recent = (ipRequests.get(ip) ?? []).filter((t) => t > cutoff);
    if (recent.length >= OTP_IP_RATE_LIMIT_PER_HOUR) {
      ipRequests.set(ip, recent);
      return false;
    }
    recent.push(nowMs);
    ipRequests.set(ip, recent);
    return true;
  }

  app.post("/request-code", async (c) => {
    const rawBody = await c.req.json().catch(() => null);
    const parsed = requestCodeSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: "Enter a valid email address." }, 400);
    }

    const email = normalizePortalEmail(parsed.data.email);
    const now = nowFn();

    const clientIp = c.req.header("CF-Connecting-IP")?.trim();
    if (!checkIpRateLimit(clientIp, now)) {
      return c.json(
        { error: "Too many sign-in codes requested. Try again later." },
        429
      );
    }

    const emailHash = await sha256Hex(email);
    const rlKey = `${MOBILE_OTP_RL_PREFIX}${emailHash}`;
    const rawRl = await c.env.USER_ROUTING.get(rlKey);
    let timestamps: number[] = [];
    if (rawRl) {
      try {
        timestamps = (JSON.parse(rawRl) as number[]).filter(
          (t) => typeof t === "number" && t > now - HOUR_MS
        );
      } catch {
        timestamps = [];
      }
    }
    if (timestamps.length >= OTP_RATE_LIMIT_PER_HOUR) {
      return c.json(
        { error: "Too many sign-in codes requested. Try again later." },
        429
      );
    }

    // Strictly invite-only: only emails provisioned in `portal:<email>` receive a code.
    // Return 200 { ok: true } silently for unknown or revoked emails to prevent enumeration.
    const portalUser = await getPortalUser(c.env, email);
    if (!portalUser || portalUser.status === "revoked") {
      return c.json({ ok: true });
    }

    const pepper = await getAuthPepper(c.env);
    const id = crypto.randomUUID();
    const code = randomOtp6();
    const codeHash = await sha256Hex(`${email}:${code}:${pepper}`);

    const otpKey = `${MOBILE_OTP_PREFIX}${emailHash}`;
    const record: OtpKvRecord = {
      id,
      email,
      codeHash,
      attempts: 0,
      expiresAt: now + OTP_TTL_MS,
      createdAt: now,
    };

    await c.env.USER_ROUTING.put(otpKey, JSON.stringify(record), {
      expirationTtl: Math.ceil(OTP_TTL_MS / 1000) + 60,
    });

    const apiKey = (await resolveSecret(c.env.RESEND_API_KEY))?.trim() ?? "";
    const appName = resolveAppName(c.env);
    const sender: EmailSender =
      options?.emailSender ??
      (c.env.SIGNIN_CODE_DELIVERY?.trim() === "console"
        ? new ConsoleEmailSender()
        : new ResendEmailSender(
        apiKey,
        c.env.RESEND_FROM ?? `${appName} <login@${new URL(c.env.PUBLIC_BASE_URL || c.req.url).hostname}>`,
        undefined,
        c.env.RESEND_REPLY_TO,
        appName
      ));

    try {
      await sender.sendOtp({
        id,
        to: email,
        code,
        expiresMinutes: 10,
      });
    } catch (error) {
      await c.env.USER_ROUTING.delete(otpKey).catch(() => {});
      console.error(
        JSON.stringify({
          message: "mobile otp send failed",
          error: error instanceof Error ? error.message : String(error),
        })
      );
      return c.json(
        { error: "Could not send sign-in code right now. Try again shortly." },
        503
      );
    }

    timestamps.push(now);
    await c.env.USER_ROUTING.put(rlKey, JSON.stringify(timestamps), {
      expirationTtl: 3600,
    });

    return c.json({ ok: true });
  });

  app.post("/verify-code", async (c) => {
    const rawBody = await c.req.json().catch(() => null);
    const parsed = verifyCodeSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid sign-in code." },
        400
      );
    }

    const email = normalizePortalEmail(parsed.data.email);
    const code = parsed.data.code;
    const deviceName = parsed.data.deviceName?.trim() || undefined;
    const now = nowFn();

    const emailHash = await sha256Hex(email);
    const otpKey = `${MOBILE_OTP_PREFIX}${emailHash}`;
    const rawOtp = await c.env.USER_ROUTING.get(otpKey);
    if (!rawOtp) {
      return c.json({ error: "Code expired or invalid. Request a new code." }, 401);
    }

    let otp: OtpKvRecord;
    try {
      otp = JSON.parse(rawOtp) as OtpKvRecord;
    } catch {
      await c.env.USER_ROUTING.delete(otpKey).catch(() => {});
      return c.json({ error: "Code expired or invalid. Request a new code." }, 401);
    }

    if (otp.expiresAt <= now || otp.attempts >= OTP_MAX_ATTEMPTS) {
      await c.env.USER_ROUTING.delete(otpKey).catch(() => {});
      return c.json({ error: "Code expired or invalid. Request a new code." }, 401);
    }

    const pepper = await getAuthPepper(c.env);
    const candidateHash = await sha256Hex(`${email}:${code}:${pepper}`);
    const matches = await timingSafeStringEqual(candidateHash, otp.codeHash);

    if (!matches) {
      const nextAttempts = otp.attempts + 1;
      if (nextAttempts >= OTP_MAX_ATTEMPTS) {
        await c.env.USER_ROUTING.delete(otpKey).catch(() => {});
        return c.json(
          { error: "Too many wrong tries. Request a new code." },
          401
        );
      }
      const remainingSeconds = Math.max(
        60,
        Math.ceil((otp.expiresAt - now) / 1000)
      );
      await c.env.USER_ROUTING.put(
        otpKey,
        JSON.stringify({ ...otp, attempts: nextAttempts }),
        { expirationTtl: remainingSeconds }
      );
      return c.json({ error: "Incorrect code. Check the email and try again." }, 401);
    }

    // Consume the OTP immediately so it cannot be replayed.
    await c.env.USER_ROUTING.delete(otpKey).catch(() => {});

    // Re-check portal assignment so revoked accounts cannot complete sign-in.
    const portalUser = await getPortalUser(c.env, email);
    if (!portalUser || portalUser.status === "revoked") {
      return c.json(
        { error: "No active household is assigned to this email." },
        403
      );
    }

    const rawToken = randomMobileBearerToken();
    const tokenHash = await sha256Hex(`${rawToken}:${pepper}`);
    const sessionRecord: MobileSessionRecord = {
      email: portalUser.email,
      familyId: portalUser.familyId,
      role: portalUser.role,
      ...(deviceName ? { deviceName } : {}),
      createdAt: now,
      lastUsedAt: now,
      expiresAt: now + SESSION_IDLE_TTL_MS,
    };

    await c.env.USER_ROUTING.put(
      `${MOBILE_SESSION_PREFIX}${tokenHash}`,
      JSON.stringify(sessionRecord),
      { expirationTtl: Math.ceil(SESSION_MAX_LIFETIME_MS / 1000) }
    );

    return c.json({
      token: rawToken,
      user: {
        email: portalUser.email,
        familyId: portalUser.familyId,
        role: portalUser.role,
      },
    });
  });

  app.post("/logout", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { endpoint?: string } | null;
    const pushEndpoint = typeof body?.endpoint === "string" ? body.endpoint.trim() : "";
    const authHeader = c.req.header("authorization") ?? "";
    const rawToken = authHeader.startsWith("Bearer ")
      ? authHeader.slice("Bearer ".length).trim()
      : "";
    if (rawToken.startsWith(MOBILE_TOKEN_PREFIX)) {
      const pepper = await getAuthPepper(c.env);
      const tokenHash = await sha256Hex(`${rawToken}:${pepper}`);
      const sessionKey = `${MOBILE_SESSION_PREFIX}${tokenHash}`;
      if (pushEndpoint && c.env.KINBRAIN_DO) {
        try {
          const raw = await c.env.USER_ROUTING.get(sessionKey);
          if (raw) {
            const parsed = JSON.parse(raw) as Partial<MobileSessionRecord>;
            if (parsed.email && parsed.familyId) {
              const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(parsed.familyId));
              await stub.deletePushSubscription({
                recipientId: `mobile:${parsed.email}`,
                endpoint: pushEndpoint,
              });
            }
          }
        } catch {
          // Best-effort push cleanup; always proceed with token revocation.
        }
      }
      await c.env.USER_ROUTING.delete(sessionKey).catch(() => {});
    }
    return c.json({ ok: true });
  });

  return app;
}
