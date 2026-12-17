import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import type { EmailSender, OtpEmailParams } from "../src/email/resend";
import type { KinbrainEnv } from "../src/env";
import { createApp } from "../src/index";
import { createOpsApp } from "../src/ops/index";
import { putPortalUser } from "../src/security/routing";

const testEnv: KinbrainEnv = env;
const OPS = "https://ops.kinbrain.example.com/ops/api";
const OPS_AUTH = { Authorization: "Bearer test-verify-token", "Content-Type": "application/json" };

afterEach(async () => {
  await reset();
});

function stubFor(familyId: string) {
  return testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(familyId));
}

class CaptureEmailSender implements EmailSender {
  lastCode = "";
  async sendOtp(params: OtpEmailParams): Promise<void> {
    this.lastCode = params.code;
  }
}

type StaffAccess = {
  entries: { actor: string; action: string; detail: string; atMs: number }[];
  supportGrant: { grantedBy: string; expiresAtMs: number } | null;
  hosted: boolean;
};

async function signIn(familyId: string, role: "admin" | "member", envOverrides: Partial<KinbrainEnv> = {}) {
  const email = `${role}-${familyId}@example.com`;
  await putPortalUser(testEnv, { email, familyId, role, status: "active" });
  const sender = new CaptureEmailSender();
  const app = createApp({ mobileEmailSender: sender, disableQueue: true });
  const e = { ...testEnv, ...envOverrides } as KinbrainEnv;
  const call = (method: string, path: string, body?: unknown, token?: string) =>
    app.fetch(
      new Request(`https://kinbrain.example.com${path}`, {
        method,
        headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      e
    );
  await call("POST", "/api/mobile/auth/request-code", { email });
  const { token } = (await (await call("POST", "/api/mobile/auth/verify-code", { email, code: sender.lastCode })).json()) as {
    token: string;
  };
  return {
    email,
    get: () => call("GET", "/api/mobile/security/staff-access", undefined, token),
    grant: (hours?: number) => call("POST", "/api/mobile/security/support-access", hours === undefined ? {} : { hours }, token),
    revoke: () => call("DELETE", "/api/mobile/security/support-access", undefined, token),
  };
}

describe("support grants (KinbrainDO)", () => {
  it("caps a grant at 72 hours and lets it expire", async () => {
    const stub = stubFor("family-grant");
    const now = Date.parse("2026-12-11T09:00:00Z");
    const grant = await stub.grantSupportAccess({ grantedBy: "a@example.com", hours: 500, nowMs: now });
    expect(grant.expiresAtMs - now).toBe(72 * 3_600_000);
    expect(await stub.getSupportGrant(now + 1)).not.toBeNull();
    expect(await stub.getSupportGrant(grant.expiresAtMs)).toBeNull();
    const short = await stub.grantSupportAccess({ grantedBy: "a@example.com", hours: 0.5, nowMs: now });
    expect(short.expiresAtMs - now).toBe(3_600_000);
  });
});

describe("staff access log and support access in the app", () => {
  it("shows ops changes to the household, and support needs the admin's grant", async () => {
    const familyId = "family-staff";
    const admin = await signIn(familyId, "admin");
    const ops = createOpsApp();

    // Staff giving themselves app access is the change a household most needs to see.
    await ops.fetch(
      new Request(`${OPS}/portal-users`, {
        method: "POST",
        headers: OPS_AUTH,
        body: JSON.stringify({ email: "staff@kinbrain.example.com", familyId }),
      }),
      testEnv
    );
    await ops.fetch(
      new Request(`${OPS}/households/${familyId}/guard`, {
        method: "POST",
        headers: OPS_AUTH,
        body: JSON.stringify({ paused: true }),
      }),
      testEnv
    );

    // No grant yet: the support view is refused and nothing is logged for it.
    const refused = await ops.fetch(new Request(`${OPS}/households/${familyId}/support`, { headers: OPS_AUTH }), testEnv);
    expect(refused.status).toBe(403);

    await stubFor(familyId).recordMessage({
      id: "m1",
      channel: "telegram",
      senderId: "1",
      senderName: "Sam",
      role: "user",
      text: "Dentist on Friday?",
      createdAt: "2026-12-11T08:00:00.000Z",
    });

    const granted = await admin.grant(24);
    expect(granted.status).toBe(200);

    const view = await ops.fetch(new Request(`${OPS}/households/${familyId}/support`, { headers: OPS_AUTH }), testEnv);
    expect(view.status).toBe(200);
    const viewed = (await view.json()) as { messages: { text: string }[] };
    expect(viewed.messages.map((m) => m.text)).toContain("Dentist on Friday?");

    const log = (await (await admin.get()).json()) as StaffAccess;
    expect(log.supportGrant?.grantedBy).toBe(admin.email);
    expect(log.entries.map((e) => e.action)).toEqual([
      "Viewed recent messages (support access)",
      "Allowed support access",
      "Changed AI limits",
      "Gave app access",
    ]);
    expect(log.entries[3]!.detail).toContain("staff@kinbrain.example.com");

    expect((await admin.revoke()).status).toBe(200);
    const after = await ops.fetch(new Request(`${OPS}/households/${familyId}/support`, { headers: OPS_AUTH }), testEnv);
    expect(after.status).toBe(403);
  });

  it("says whether this install is a hosted service (off unless HOSTED_SERVICE is \"true\")", async () => {
    const selfHosted = await signIn("family-self-hosted", "admin");
    expect(((await (await selfHosted.get()).json()) as StaffAccess).hosted).toBe(false);
    const hosted = await signIn("family-hosted", "admin", { HOSTED_SERVICE: "true" });
    expect(((await (await hosted.get()).json()) as StaffAccess).hosted).toBe(true);
  });

  it("lets any member read the log but only admins grant support", async () => {
    const member = await signIn("family-staff-member", "member");
    expect((await member.get()).status).toBe(200);
    expect((await member.grant(24)).status).toBe(403);
    expect((await member.revoke()).status).toBe(403);
  });
});

describe("legacy /admin and /debug routes", () => {
  const url = "https://kinbrain.example.com/admin/api/household/family-legacy/hygiene";
  const headers = { Authorization: "Bearer test-verify-token" };

  it("are not served unless LEGACY_ADMIN_ROUTES is true", async () => {
    const app = createApp({ disableQueue: true });
    const off = { ...testEnv, LEGACY_ADMIN_ROUTES: "false" } as KinbrainEnv;
    expect((await app.fetch(new Request(url, { headers }), off)).status).toBe(404);
    expect((await app.fetch(new Request("https://kinbrain.example.com/debug/graph", { headers }), off)).status).toBe(404);
  });

  it("log each call that names a household when they are on", async () => {
    const app = createApp({ disableQueue: true });
    const res = await app.fetch(new Request(url, { headers }), testEnv);
    expect(res.status).toBe(200);
    const entries = await stubFor("family-legacy").listStaffAccess();
    expect(entries[0]).toMatchObject({ actor: "admin tools", action: "GET /hygiene" });
  });

  it("does not re-populate staff_access_log after a legacy household wipe", async () => {
    const app = createApp({ disableQueue: true });
    const res = await app.fetch(
      new Request("https://kinbrain.example.com/admin/api/household/family-legacy-wipe/security/wipe-household", {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: "WIPE family-legacy-wipe" }),
      }),
      testEnv
    );
    expect(res.status).toBe(200);
    expect(await stubFor("family-legacy-wipe").listStaffAccess()).toEqual([]);
  });
});

describe("more staff actions in the log", () => {
  it("logs ops removing app access and inbound addresses, and legacy /debug reads", async () => {
    const familyId = "family-staff-removals";
    const ops = createOpsApp();
    await putPortalUser(testEnv, { email: "gran@example.com", familyId, role: "member", status: "active" });
    await ops.fetch(
      new Request(`${OPS}/portal-users/${encodeURIComponent("gran@example.com")}`, { method: "DELETE", headers: OPS_AUTH }),
      testEnv
    );
    await ops.fetch(
      new Request(`${OPS}/email-routes`, {
        method: "POST",
        headers: OPS_AUTH,
        body: JSON.stringify({ address: "inbox-x@kinbrain.example.com", familyId }),
      }),
      testEnv
    );
    await ops.fetch(
      new Request(`${OPS}/email-routes/${encodeURIComponent("inbox-x@kinbrain.example.com")}`, {
        method: "DELETE",
        headers: OPS_AUTH,
      }),
      testEnv
    );
    const app = createApp({ disableQueue: true });
    const graph = await app.fetch(
      new Request(`https://kinbrain.example.com/debug/graph?familyId=${familyId}`, {
        headers: { Authorization: "Bearer test-verify-token" },
      }),
      testEnv
    );
    expect(graph.status).toBe(200);

    const actions = (await stubFor(familyId).listStaffAccess()).map((e) => `${e.actor}: ${e.action}`);
    expect(actions).toEqual([
      "admin tools: GET /debug/graph",
      "Support staff: Removed an inbound email address",
      "Support staff: Added an inbound email address",
      "Support staff: Removed app access",
    ]);
  });
});
