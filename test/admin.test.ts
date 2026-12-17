import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { KinbrainEnv } from "../src/env";
import { createApp } from "../src/index";
import { createOpsApp } from "../src/ops/index";
import { mobileSessionHeaders } from "./helpers/mobileSession";

const testEnv: KinbrainEnv = env;
const AUTH_HEADER = { Authorization: "Bearer test-verify-token" };

beforeEach(async () => {});

afterEach(async () => {
  await reset();
});

describe("Tenant Ops Console & Family Portal API", () => {
  it("serves Ops HTML on kinbrain-ops, enforces auth on /ops/api/*, and scopes /api/mobile/* to the provisioned family", async () => {
    const opsApp = createOpsApp();
    const familyApp = createApp();

    const opsHtml = await opsApp.fetch(new Request("https://ops.kinbrain.example.com/"), testEnv);
    expect(opsHtml.status).toBe(200);
    expect(await opsHtml.text()).toContain("Host Console");

    const unauth = await opsApp.fetch(
      new Request("https://ops.kinbrain.example.com/ops/api/overview"),
      testEnv
    );
    expect(unauth.status).toBe(401);

    // Provision household + portal admin via Ops API
    const provRes = await opsApp.fetch(
      new Request("https://ops.kinbrain.example.com/ops/api/households", {
        method: "POST",
        headers: { ...AUTH_HEADER, "Content-Type": "application/json" },
        body: JSON.stringify({
          familyId: "hartley-admin",
          adminEmail: "robin@example.com",
          adminLabel: "Robin",
        }),
      }),
      testEnv
    );
    expect(provRes.status).toBe(200);
    const provJson = (await provRes.json()) as { ok: boolean; invite: { code: string } };
    expect(provJson.invite.code).toMatch(/^JOIN-/);

    // Add a Telegram member via Ops API
    const addRes = await opsApp.fetch(
      new Request("https://ops.kinbrain.example.com/ops/api/members", {
        method: "POST",
        headers: { ...AUTH_HEADER, "Content-Type": "application/json" },
        body: JSON.stringify({
          routingKey: "telegram:8888",
          familyId: "hartley-admin",
          role: "admin",
          status: "active",
          label: "Robin",
        }),
      }),
      testEnv
    );
    expect(addRes.status).toBe(200);

    // Overview lists member + active invite (metadata only)
    const dirRes = await opsApp.fetch(
      new Request("https://ops.kinbrain.example.com/ops/api/overview", { headers: AUTH_HEADER }),
      testEnv
    );
    expect(dirRes.status).toBe(200);
    const dirJson = (await dirRes.json()) as {
      memberships: Array<{ key: string }>;
      activeInvites: Array<{ code: string }>;
    };
    expect(dirJson.memberships.map((m) => m.key)).toContain("telegram:8888");
    expect(dirJson.activeInvites.map((i) => i.code)).toContain(provJson.invite.code);

    // Family admin (signed in to the app) updates mode & living profile via strictly scoped /api/mobile/*
    const famHeaders = await mobileSessionHeaders(testEnv, "robin@example.com");
    const modeRes = await familyApp.fetch(
      new Request("https://kinbrain.example.com/api/mobile/settings/mode", {
        method: "POST",
        headers: famHeaders,
        body: JSON.stringify({ mode: "relaxed" }),
      }),
      testEnv
    );
    expect(modeRes.status).toBe(200);

    const profRes = await familyApp.fetch(
      new Request("https://kinbrain.example.com/api/mobile/profile", {
        method: "POST",
        headers: famHeaders,
        body: JSON.stringify({
          key: "household",
          content: "Hartley household at 12 Orchard Lane.",
        }),
      }),
      testEnv
    );
    expect(profRes.status).toBe(200);

    const hhRes = await familyApp.fetch(
      new Request("https://kinbrain.example.com/api/mobile/graph", {
        headers: famHeaders,
      }),
      testEnv
    );
    expect(hhRes.status).toBe(200);
    const hhJson = (await hhRes.json()) as {
      approval_mode: string;
      profiles: Array<{ key: string; content: string }>;
      audit_log: Array<{ action: string }>;
    };
    expect(hhJson.approval_mode).toBe("relaxed");
    expect(hhJson.profiles[0]?.content).toContain("12 Orchard Lane");
    expect(hhJson.audit_log.length).toBeGreaterThanOrEqual(2);
  });
});
