import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/index";
import type { EmailSender, OtpEmailParams } from "../src/email/resend";
import { putPortalUser } from "../src/security/routing";

class RecordingEmailSender implements EmailSender {
  sent: OtpEmailParams[] = [];
  async sendOtp(params: OtpEmailParams): Promise<void> {
    this.sent.push(params);
  }
}

describe("Mobile OTP auth & session revocation", () => {
  it("enforces invite-only OTP login, single-tenant mobile API access, logout, and live revocation", async () => {
    const familyId = `mob_fam_${crypto.randomUUID().slice(0, 8)}`;
    const email = `${familyId}@example.com`;
    await putPortalUser(env, { email, familyId, role: "admin", status: "active" });

    const emailSender = new RecordingEmailSender();
    const app = createApp({ mobileEmailSender: emailSender, disableQueue: true });
    const testEnv = { ...env };

    // 1. Unknown email gets silent 200 { ok: true } with ZERO emails sent (anti-enumeration)
    const unknownRes = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/auth/request-code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "stranger@example.com" }),
      }),
      testEnv
    );
    expect(unknownRes.status).toBe(200);
    expect(emailSender.sent).toHaveLength(0);

    // 2. Provisioned user receives a 6-digit OTP email
    const reqRes = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/auth/request-code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email }),
      }),
      testEnv
    );
    expect(reqRes.status).toBe(200);
    expect(emailSender.sent).toHaveLength(1);
    const otpCode = emailSender.sent[0]!.code;
    expect(otpCode).toMatch(/^\d{6}$/);

    // 3. Wrong code is rejected
    const badRes = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/auth/verify-code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email,
          code: otpCode === "000000" ? "111111" : "000000",
        }),
      }),
      testEnv
    );
    expect(badRes.status).toBe(401);

    // 4. Correct code mints a kinbrain_mob_ bearer token
    const verifyRes = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/auth/verify-code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, code: otpCode, deviceName: "Pixel 9" }),
      }),
      testEnv
    );
    expect(verifyRes.status).toBe(200);
    const verified = (await verifyRes.json()) as {
      token: string;
      user: { email: string; familyId: string; role: string };
    };
    expect(verified.token.startsWith("kinbrain_mob_")).toBe(true);
    expect(verified.user).toEqual({ email, familyId, role: "admin" });

    // 5. Replaying the same OTP fails
    const replayRes = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/auth/verify-code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, code: otpCode }),
      }),
      testEnv
    );
    expect(replayRes.status).toBe(401);

    // 6. Bearer token accesses shared single-tenant family API via /api/mobile/*
    const meRes = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/me", {
        headers: { authorization: `Bearer ${verified.token}` },
      }),
      testEnv
    );
    expect(meRes.status).toBe(200);
    const meJson = (await meRes.json()) as {
      familyId: string;
      email: string;
      authMethod: string;
    };
    expect(meJson.familyId).toBe(familyId);
    expect(meJson.email).toBe(email);
    expect(meJson.authMethod).toBe("mobile-bearer");

    // 7. Static admin token is rejected on /api/mobile/*
    const adminBypassRes = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/me", {
        headers: {
          authorization: `Bearer ${env.ADMIN_API_TOKEN ?? "secret"}`,
          "x-dev-family-email": email,
        },
      }),
      testEnv
    );
    expect(adminBypassRes.status).toBe(401);

    // 8. Live revocation immediately blocks the active mobile session
    await putPortalUser(env, { email, familyId, role: "admin", status: "revoked" });
    const revokedRes = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/me", {
        headers: { authorization: `Bearer ${verified.token}` },
      }),
      testEnv
    );
    expect(revokedRes.status).toBe(403);

    // Restore user and test logout deletes the session
    await putPortalUser(env, { email, familyId, role: "admin", status: "active" });
    const logoutRes = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/auth/logout", {
        method: "POST",
        headers: { authorization: `Bearer ${verified.token}` },
      }),
      testEnv
    );
    expect(logoutRes.status).toBe(200);

    const afterLogoutRes = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/me", {
        headers: { authorization: `Bearer ${verified.token}` },
      }),
      testEnv
    );
    expect(afterLogoutRes.status).toBe(401);
  });
});
