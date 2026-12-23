import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { EmailSender, OtpEmailParams } from "../src/email/resend";
import type { KinbrainEnv } from "../src/env";
import { createApp } from "../src/index";
import { getPortalUser, putPortalUser } from "../src/security/routing";

class CaptureEmailSender implements EmailSender {
  lastCode = "";
  sentEmails: string[] = [];
  async sendOtp(params: OtpEmailParams): Promise<void> {
    this.lastCode = params.code;
    this.sentEmails.push(params.to);
  }
}

async function signIn(
  app: ReturnType<typeof createApp>,
  testEnv: KinbrainEnv,
  sender: CaptureEmailSender,
  email: string
): Promise<string> {
  await app.fetch(
    new Request("https://kinbrain.example.com/api/mobile/auth/request-code", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email }),
    }),
    testEnv
  );
  const res = await app.fetch(
    new Request("https://kinbrain.example.com/api/mobile/auth/verify-code", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, code: sender.lastCode }),
    }),
    testEnv
  );
  return ((await res.json()) as { token: string }).token;
}

describe("Household-scoped in-app portal sign-in management", () => {
  it("grants app sign-in via /members/add and /portal-users, enforces tenant isolation and self-lockout protection, and deletes cleanly", async () => {
    const famA = `signin_a_${crypto.randomUUID().slice(0, 8)}`;
    const famB = `signin_b_${crypto.randomUUID().slice(0, 8)}`;
    const adminA = `admin-${famA}@example.com`;
    const adminB = `admin-${famB}@example.com`;
    await putPortalUser(env, { email: adminA, familyId: famA, role: "admin", status: "active" });
    await putPortalUser(env, { email: adminB, familyId: famB, role: "admin", status: "active" });

    const sender = new CaptureEmailSender();
    const app = createApp({ mobileEmailSender: sender, disableQueue: true });
    const tokenA = await signIn(app, env, sender, adminA);
    const tokenB = await signIn(app, env, sender, adminB);

    // 1. /members/add with email automatically grants app sign-in so member can request OTP
    const tillyEmail = `tilly-${famA}@example.com`;
    const addRes = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/members/add", {
        method: "POST",
        headers: {
          authorization: `Bearer ${tokenA}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ name: "Tilly", email: tillyEmail, role: "member" }),
      }),
      env
    );
    expect(addRes.status).toBe(200);
    const addBody = (await addRes.json()) as { appSignInGranted: boolean; personId: string };
    expect(addBody.appSignInGranted).toBe(true);
    const tillyPortal = await getPortalUser(env, tillyEmail);
    expect(tillyPortal?.familyId).toBe(famA);
    expect(tillyPortal?.personId).toBe("person:tilly");

    // Tilly can now request an OTP and actually receive it
    const beforeCount = sender.sentEmails.length;
    const otpRes = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/auth/request-code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: tillyEmail }),
      }),
      env
    );
    expect(otpRes.status).toBe(200);
    expect(sender.sentEmails.length).toBe(beforeCount + 1);

    // 2. Admin B cannot overwrite or delete Family A's portal user (tenant isolation)
    const hijackRes = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/portal-users", {
        method: "POST",
        headers: {
          authorization: `Bearer ${tokenB}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ email: tillyEmail, role: "member" }),
      }),
      env
    );
    expect(hijackRes.status).toBe(409);

    const crossDelRes = await app.fetch(
      new Request(
        `https://kinbrain.example.com/api/mobile/portal-users/${encodeURIComponent(tillyEmail)}`,
        {
          method: "DELETE",
          headers: { authorization: `Bearer ${tokenB}` },
        }
      ),
      env
    );
    expect(crossDelRes.status).toBe(403);

    // 3. Admin A cannot delete their own sign-in
    const selfDel = await app.fetch(
      new Request(
        `https://kinbrain.example.com/api/mobile/portal-users/${encodeURIComponent(adminA)}`,
        {
          method: "DELETE",
          headers: { authorization: `Bearer ${tokenA}` },
        }
      ),
      env
    );
    expect(selfDel.status).toBe(400);

    // 4. Admin A can add another sign-in directly via POST /portal-users and remove Tilly cleanly
    const beccaEmail = `becca-${famA}@example.com`;
    const upsertRes = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/portal-users", {
        method: "POST",
        headers: {
          authorization: `Bearer ${tokenA}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          email: beccaEmail,
          label: "Becca",
          role: "member",
          personId: "person:becca",
        }),
      }),
      env
    );
    expect(upsertRes.status).toBe(200);
    expect((await getPortalUser(env, beccaEmail))?.familyId).toBe(famA);

    const delTilly = await app.fetch(
      new Request(
        `https://kinbrain.example.com/api/mobile/portal-users/${encodeURIComponent(tillyEmail)}`,
        {
          method: "DELETE",
          headers: { authorization: `Bearer ${tokenA}` },
        }
      ),
      env
    );
    expect(delTilly.status).toBe(200);
    expect(await getPortalUser(env, tillyEmail)).toBeNull();
  });

  it("auto-bootstraps the founder's Person node and email allowlist on first /api/mobile/me after setup", async () => {
    const fam = `setup_boot_${crypto.randomUUID().slice(0, 8)}`;
    const founderEmail = `tessa-${fam}@example.test`;
    const sender = new CaptureEmailSender();
    const app = createApp({ mobileEmailSender: sender, disableQueue: true });

    await putPortalUser(env, {
      email: founderEmail,
      familyId: fam,
      role: "admin",
      status: "active",
      label: "Tessa",
      personId: "person:tessa",
    });

    const token = await signIn(app, env, sender, founderEmail);

    // First /me should create person:tessa, register app recipient with label "Tessa",
    // and seed founderEmail onto the empty email_allowlist.
    const meRes = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/me", {
        headers: { authorization: `Bearer ${token}` },
      }),
      env
    );
    expect(meRes.status).toBe(200);

    const assignableRes = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/members/assignable", {
        headers: { authorization: `Bearer ${token}` },
      }),
      env
    );
    expect(assignableRes.status).toBe(200);
    const assignable = (await assignableRes.json()) as {
      me: string | null;
      members: Array<{ personId: string; label: string }>;
    };
    expect(assignable.me).toBe("person:tessa");
    expect(assignable.members).toEqual([
      { personId: "person:tessa", label: "Tessa" },
    ]);

    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName(fam));
    const allowlist = await stub.listEmailAllowlist();
    expect(allowlist.some((e) => e.pattern === founderEmail)).toBe(true);
    const config = await stub.getHouseholdConfig();
    const appRecip = config.recipients.find(
      (r) => r.channel === "app" && r.recipientId === `mobile:${founderEmail}`
    );
    expect(appRecip?.name).toBe("Tessa");
    expect(appRecip?.personId).toBe("person:tessa");
  });
});
