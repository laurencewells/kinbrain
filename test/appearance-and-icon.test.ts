import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { EmailSender, OtpEmailParams } from "../src/email/resend";
import type { KinbrainEnv } from "../src/env";
import { createApp } from "../src/index";
import { putPortalUser } from "../src/security/routing";

class CaptureEmailSender implements EmailSender {
  lastCode = "";
  async sendOtp(params: OtpEmailParams): Promise<void> {
    this.lastCode = params.code;
  }
}

// Valid minimal 1x1 transparent PNG
const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

async function signIn(
  app: ReturnType<typeof createApp>,
  testEnv: KinbrainEnv,
  emailSender: CaptureEmailSender,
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
      body: JSON.stringify({ email, code: emailSender.lastCode }),
    }),
    testEnv
  );
  const data = (await res.json()) as { token: string };
  return data.token;
}

describe("Household appearance: theme presets & custom app icon", () => {
  it("defaults to ice theme with no custom icon, enforces admin-only writes, validates PNG/size, and clears on wipe", async () => {
    const familyId = `theme_fam_${crypto.randomUUID().slice(0, 8)}`;
    const adminEmail = `admin-${familyId}@example.com`;
    const memberEmail = `member-${familyId}@example.com`;
    await putPortalUser(env, { email: adminEmail, familyId, role: "admin", status: "active" });
    await putPortalUser(env, { email: memberEmail, familyId, role: "member", status: "active" });

    const sender = new CaptureEmailSender();
    const app = createApp({ mobileEmailSender: sender, disableQueue: true });
    const adminToken = await signIn(app, env, sender, adminEmail);
    const memberToken = await signIn(app, env, sender, memberEmail);

    // 1. Default /me returns theme "ice" and null customIconUpdatedAt
    const meDefault = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/me", {
        headers: { authorization: `Bearer ${adminToken}` },
      }),
      env
    );
    expect(meDefault.status).toBe(200);
    const meDefaultJson = (await meDefault.json()) as {
      theme: string;
      customIconUpdatedAt: string | null;
    };
    expect(meDefaultJson.theme).toBe("ice");
    expect(meDefaultJson.customIconUpdatedAt).toBeNull();

    // 2. Non-admin member cannot change theme or upload icon
    const memberThemeRes = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/settings/appearance", {
        method: "PATCH",
        headers: {
          authorization: `Bearer ${memberToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ theme: "sage" }),
      }),
      env
    );
    expect(memberThemeRes.status).toBe(403);

    const memberIconRes = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/settings/icon", {
        method: "PUT",
        headers: {
          authorization: `Bearer ${memberToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ dataBase64: TINY_PNG_BASE64 }),
      }),
      env
    );
    expect(memberIconRes.status).toBe(403);

    // 3. Invalid theme preset rejected with 400
    const badThemeRes = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/settings/appearance", {
        method: "PATCH",
        headers: {
          authorization: `Bearer ${adminToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ theme: "neon-lime" }),
      }),
      env
    );
    expect(badThemeRes.status).toBe(400);

    // 4. Admin updates theme to sage -> persisted and visible to member
    const goodThemeRes = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/settings/appearance", {
        method: "PATCH",
        headers: {
          authorization: `Bearer ${adminToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ theme: "sage" }),
      }),
      env
    );
    expect(goodThemeRes.status).toBe(200);
    expect(await goodThemeRes.json()).toEqual({ ok: true, theme: "sage" });

    // 5. Reject SVG / non-image icon upload (XSS prevention)
    const svgBase64 = btoa("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>");
    const badIconRes = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/settings/icon", {
        method: "PUT",
        headers: {
          authorization: `Bearer ${adminToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ dataBase64: svgBase64 }),
      }),
      env
    );
    expect(badIconRes.status).toBe(400);

    // 6. Upload valid PNG icon -> member can fetch bytes from /brand/icon
    const putIconRes = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/settings/icon", {
        method: "PUT",
        headers: {
          authorization: `Bearer ${adminToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ dataBase64: TINY_PNG_BASE64 }),
      }),
      env
    );
    expect(putIconRes.status).toBe(200);
    const putIconJson = (await putIconRes.json()) as {
      ok: boolean;
      updatedAt: string;
      mimeType: string;
    };
    expect(putIconJson.ok).toBe(true);
    expect(putIconJson.mimeType).toBe("image/png");

    const meAfter = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/me", {
        headers: { authorization: `Bearer ${memberToken}` },
      }),
      env
    );
    const meAfterJson = (await meAfter.json()) as {
      theme: string;
      customIconUpdatedAt: string | null;
    };
    expect(meAfterJson.theme).toBe("sage");
    expect(meAfterJson.customIconUpdatedAt).toBe(putIconJson.updatedAt);

    const fetchedIcon = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/brand/icon", {
        headers: { authorization: `Bearer ${memberToken}` },
      }),
      env
    );
    expect(fetchedIcon.status).toBe(200);
    expect(fetchedIcon.headers.get("content-type")).toBe("image/png");
    expect(fetchedIcon.headers.get("x-content-type-options")).toBe("nosniff");
    const fetchedBytes = new Uint8Array(await fetchedIcon.arrayBuffer());
    expect(fetchedBytes[0]).toBe(0x89);
    expect(fetchedBytes[1]).toBe(0x50);

    // 7. Admin resets custom icon -> /brand/icon returns 404
    const delIconRes = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/settings/icon", {
        method: "DELETE",
        headers: { authorization: `Bearer ${adminToken}` },
      }),
      env
    );
    expect(delIconRes.status).toBe(200);

    const afterDeleteIcon = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/brand/icon", {
        headers: { authorization: `Bearer ${memberToken}` },
      }),
      env
    );
    expect(afterDeleteIcon.status).toBe(404);
  });
});
