import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { KinbrainEnv } from "../src/env";
import { createApp } from "../src/index";
import { createOpsApp } from "../src/ops/index";
import { resolveFamilySession } from "../src/security/familySession";
import {
  getPortalUser,
  purgeFamilyKvEntries,
  putPortalUser,
  putRoutingMembership,
} from "../src/security/routing";
import { mobileSessionHeaders } from "./helpers/mobileSession";

const testEnv: KinbrainEnv = env;

function devFamilyHeaders(email: string) {
  return {
    Authorization: "Bearer test-verify-token",
    "X-Dev-Family-Email": email,
    "Content-Type": "application/json",
  };
}

const OPS_AUTH_HEADERS = {
  Authorization: "Bearer test-verify-token",
  "Content-Type": "application/json",
};

beforeEach(async () => {});

afterEach(async () => {
  await reset();
});

describe("Portal user bindings & resolveFamilySession", () => {
  it("maps verified email to strictly scoped familyId, rejects unmapped/revoked users, and purges portal:* on wipe", async () => {
    await putPortalUser(testEnv, {
      email: "Alice@Example.com",
      familyId: "fam-alpha",
      role: "admin",
      status: "active",
      label: "Alice",
    });

    const loaded = await getPortalUser(testEnv, "alice@example.com");
    expect(loaded?.familyId).toBe("fam-alpha");

    const okReq = new Request("https://kinbrain.example.com/app/", {
      headers: devFamilyHeaders("alice@example.com"),
    });
    const ok = await resolveFamilySession(okReq, testEnv);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.familyId).toBe("fam-alpha");
      expect(ok.email).toBe("alice@example.com");
    }

    // Unmapped email -> 403
    const unknownReq = new Request("https://kinbrain.example.com/app/", {
      headers: devFamilyHeaders("stranger@example.com"),
    });
    const unknown = await resolveFamilySession(unknownReq, testEnv);
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.status).toBe(403);

    // Revoked portal user -> 403
    await putPortalUser(testEnv, {
      email: "alice@example.com",
      familyId: "fam-alpha",
      role: "admin",
      status: "revoked",
    });
    const revoked = await resolveFamilySession(okReq, testEnv);
    expect(revoked.ok).toBe(false);
    if (!revoked.ok) expect(revoked.status).toBe(403);

    // purgeFamilyKvEntries deletes portal:* for that family
    const purged = await purgeFamilyKvEntries(testEnv, "fam-alpha");
    expect(purged).toBeGreaterThanOrEqual(1);
    expect(await getPortalUser(testEnv, "alice@example.com")).toBeNull();
  });
});

describe("Tunable Daily Briefing Preferences in KinbrainDO", () => {
  it("persists briefing schedule & section toggles and omits disabled sections from buildDailyBriefing", async () => {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("fam-briefing-prefs"));
    await stub.upsertCalendarEvent({
      id: "cal:school-play",
      kind: "event",
      title: "School Nativity Play",
      start_at: "2037-12-05T14:00:00Z",
    });
    await stub.upsertCalendarEvent({
      id: "cal:mot-due",
      kind: "deadline",
      title: "Car MOT Renewal",
      start_at: "2037-12-10",
      all_day: true,
    });
    await stub.applyTodoOps(
      [{ op: "upsert", id: "todo:buy-wrapping", title: "Buy wrapping paper", assignee_person_id: null }],
      { actorName: "Alice", actorPersonId: null, nowIso: "2037-12-04T08:00:00Z" }
    );

    // Default includes all sections
    const full = await stub.buildDailyBriefing("2037-12-04T08:00:00Z");
    expect(full).toContain("School Nativity Play");
    expect(full).toContain("Car MOT Renewal");
    expect(full).toContain("Buy wrapping paper");

    // Disable deadlines and TODOs, change time to 08:15
    const updated = await stub.updateBriefingSettings(
      {
        timezone: "Europe/London",
        briefingHour: 8,
        briefingMinute: 15,
        briefingPrefs: {
          enabled: true,
          includeCalendar: true,
          includeTodos: false,
          includeDeadlines: false,
          includeWarranties: false,
          includeOverdueTasks: false,
        },
      },
      "alice@example.com"
    );
    expect(updated.briefingHour).toBe(8);
    expect(updated.briefingMinute).toBe(15);
    expect(updated.briefingPrefs?.includeTodos).toBe(false);

    const filtered = await stub.buildDailyBriefing("2037-12-04T08:00:00Z");
    expect(filtered).toContain("School Nativity Play");
    expect(filtered).not.toContain("Car MOT Renewal");
    expect(filtered).not.toContain("Buy wrapping paper");
  });
});

describe("Family API (/api/mobile/*) strict tenant isolation, /app/ web app & no legacy /admin routes", () => {
  it("isolates Family A from Family B, supports People/Phone/Briefing/Calendar/Vault APIs, and removes cross-tenant /admin routes", async () => {
    await putPortalUser(testEnv, {
      email: "parent-a@example.com",
      familyId: "fam-a",
      role: "admin",
      status: "active",
      label: "Parent A",
    });
    await putPortalUser(testEnv, {
      email: "parent-b@example.com",
      familyId: "fam-b",
      role: "admin",
      status: "active",
      label: "Parent B",
    });
    await putRoutingMembership(testEnv, "telegram:90001", {
      familyId: "fam-a",
      role: "member",
      status: "active",
      label: "Child A",
    });
    await putRoutingMembership(testEnv, "telegram:90002", {
      familyId: "fam-b",
      role: "admin",
      status: "active",
      label: "Parent B TG",
    });

    const app = createApp();
    const parentA = await mobileSessionHeaders(testEnv, "parent-a@example.com");

    // 1. Legacy cross-tenant /admin/api/directory is GONE from kinbrain Worker!
    const legacyDir = await app.fetch(
      new Request("https://kinbrain.example.com/admin/api/directory", {
        headers: OPS_AUTH_HEADERS,
      }),
      testEnv
    );
    expect(legacyDir.status).toBe(404);

    // 2. GET / redirects straight to /app/ by default; PUBLIC_LANDING=true serves the public pages
    const privateRoot = await app.fetch(new Request("https://kinbrain.example.com/"), testEnv);
    expect(privateRoot.status).toBe(302);
    expect(privateRoot.headers.get("location")).toBe("/app/");

    const publicEnv: KinbrainEnv = { ...testEnv, PUBLIC_LANDING: "true" };
    const rootRes = await app.fetch(new Request("https://kinbrain.example.com/"), publicEnv);
    expect(rootRes.status).toBe(200);
    const rootHtml = await rootRes.text();
    expect(rootHtml).toContain("Kinbrain");
    expect(rootHtml).toContain('href="/app/"');

    const privacyRes = await app.fetch(new Request("https://kinbrain.example.com/privacy"), publicEnv);
    expect(privacyRes.status).toBe(200);
    expect(await privacyRes.text()).toContain("Privacy Policy");

    const termsRes = await app.fetch(new Request("https://kinbrain.example.com/terms"), publicEnv);
    expect(termsRes.status).toBe(200);
    expect(await termsRes.text()).toContain("Terms of Service");

    const portalRes = await app.fetch(new Request("https://kinbrain.example.com/app"), testEnv);
    expect(portalRes.status).toBe(301);
    expect(portalRes.headers.get("location")).toBe("/app/");

    // Family data is only reachable on /api/mobile/* with an app session; the
    // admin-token + dev-email header that the old portal API accepted is refused there.
    const devHeaderOnMobile = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/people", {
        headers: devFamilyHeaders("parent-a@example.com"),
      }),
      testEnv
    );
    expect(devHeaderOnMobile.status).toBe(401);

    // 3. Family A /api/mobile/people ONLY sees fam-a members, never fam-b
    const peopleRes = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/people", {
        headers: parentA,
      }),
      testEnv
    );
    expect(peopleRes.status).toBe(200);
    const peopleBody = (await peopleRes.json()) as {
      familyId: string;
      members: Array<{ key: string }>;
    };
    expect(peopleBody.familyId).toBe("fam-a");
    expect(peopleBody.members.map((m) => m.key)).toEqual(["telegram:90001"]);

    // 4. Family A CANNOT revoke Family B's member (403)
    const crossRevoke = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/members/status", {
        method: "POST",
        headers: parentA,
        body: JSON.stringify({ routingKey: "telegram:90002", status: "revoked" }),
      }),
      testEnv
    );
    expect(crossRevoke.status).toBe(403);

    // 5. Family A can mint a Telegram /join invite for fam-a
    const invRes = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/invites", {
        method: "POST",
        headers: parentA,
        body: JSON.stringify({ role: "member" }),
      }),
      testEnv
    );
    expect(invRes.status).toBe(200);
    const invJson = (await invRes.json()) as { ok: boolean; invite: { code: string; familyId: string } };
    expect(invJson.invite.familyId).toBe("fam-a");
    expect(invJson.invite.code).toMatch(/^JOIN-/);

    // 6. Family A can update daily briefing settings & preview briefing
    const briefRes = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/settings/briefing", {
        method: "POST",
        headers: parentA,
        body: JSON.stringify({
          timezone: "Europe/London",
          briefingHour: 7,
          briefingMinute: 45,
          briefingPrefs: {
            enabled: true,
            includeCalendar: true,
            includeTodos: true,
            includeDeadlines: false,
            includeWarranties: true,
            includeOverdueTasks: true,
          },
        }),
      }),
      testEnv
    );
    expect(briefRes.status).toBe(200);

    const previewRes = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/briefing/preview", {
        headers: parentA,
      }),
      testEnv
    );
    expect(previewRes.status).toBe(200);
    const previewJson = (await previewRes.json()) as { ok: boolean; preview: string };
    expect(previewJson.ok).toBe(true);
    expect(previewJson.preview).toMatch(/^Morning/);

    // 7. Unified Add Family Member (Person + email allowlist + Telegram /join invite)
    const addMemRes = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/members/add", {
        method: "POST",
        headers: parentA,
        body: JSON.stringify({
          name: "Nadia",
          role: "admin",
          email: "nadia@example.com",
          generateTelegramInvite: true,
        }),
      }),
      testEnv
    );
    expect(addMemRes.status).toBe(200);
    const addMemJson = (await addMemRes.json()) as {
      ok: boolean;
      personId: string;
      emailAllowlisted: boolean;
      invite: { code: string };
    };
    expect(addMemJson.ok).toBe(true);
    expect(addMemJson.personId).toBe("person:nadia");
    expect(addMemJson.emailAllowlisted).toBe(true);
    expect(addMemJson.invite.code).toMatch(/^JOIN-/);

    // 8. Delete active invite code
    const delInvRes = await app.fetch(
      new Request(`https://kinbrain.example.com/api/mobile/invites/${encodeURIComponent(addMemJson.invite.code)}`, {
        method: "DELETE",
        headers: parentA,
      }),
      testEnv
    );
    expect(delInvRes.status).toBe(200);

    // 9. Edit Telegram member name & link to Graph Person node
    const patchMemRes = await app.fetch(
      new Request(`https://kinbrain.example.com/api/mobile/members/${encodeURIComponent("telegram:90001")}`, {
        method: "PATCH",
        headers: parentA,
        body: JSON.stringify({
          label: "Nadia TG",
          role: "admin",
          personId: "person:nadia",
        }),
      }),
      testEnv
    );
    expect(patchMemRes.status).toBe(200);
    const patchMemJson = (await patchMemRes.json()) as {
      ok: boolean;
      record: { label: string; personId: string };
    };
    expect(patchMemJson.record.label).toBe("Nadia TG");
    expect(patchMemJson.record.personId).toBe("person:nadia");

    // 10. Edit Graph node label & notes
    const patchNodeRes = await app.fetch(
      new Request(`https://kinbrain.example.com/api/mobile/node/${encodeURIComponent("person:nadia")}`, {
        method: "PATCH",
        headers: parentA,
        body: JSON.stringify({ label: "Natalie", notes: "Loves coffee" }),
      }),
      testEnv
    );
    expect(patchNodeRes.status).toBe(200);
    const patchNodeJson = (await patchNodeRes.json()) as {
      ok: boolean;
      node: { label: string; props: { notes?: string } };
    };
    expect(patchNodeJson.node.label).toBe("Natalie");
    expect(patchNodeJson.node.props.notes).toBe("Loves coffee");

    // 11. Permanently delete a member (and block cross-family delete)
    const crossDel = await app.fetch(
      new Request(`https://kinbrain.example.com/api/mobile/members/${encodeURIComponent("telegram:90002")}`, {
        method: "DELETE",
        headers: parentA,
      }),
      testEnv
    );
    expect(crossDel.status).toBe(403);

    const ownDel = await app.fetch(
      new Request(`https://kinbrain.example.com/api/mobile/members/${encodeURIComponent("telegram:90001")}`, {
        method: "DELETE",
        headers: parentA,
      }),
      testEnv
    );
    expect(ownDel.status).toBe(200);
    expect(await testEnv.USER_ROUTING.get("telegram:90001")).toBeNull();
  });
});

describe("Tenant Ops Worker (kinbrain-ops — metadata-only platform console)", () => {
  it("provisions a new household, lists metadata-only overview, and executes operator wipe", async () => {
    const opsApp = createOpsApp();

    // Unauthenticated rejected
    const unauth = await opsApp.fetch(new Request("https://ops.kinbrain.example.com/ops/api/overview"), testEnv);
    expect(unauth.status).toBe(401);

    // Provision a brand-new second family in one call
    const provRes = await opsApp.fetch(
      new Request("https://ops.kinbrain.example.com/ops/api/households", {
        method: "POST",
        headers: OPS_AUTH_HEADERS,
        body: JSON.stringify({
          familyId: "smiths",
          adminEmail: "jane@smith.example",
          adminLabel: "Jane Smith",
          inboundEmail: "smiths@kinbrain.example.com",
        }),
      }),
      testEnv
    );
    expect(provRes.status).toBe(200);
    const provJson = (await provRes.json()) as {
      ok: boolean;
      familyId: string;
      invite: { code: string };
    };
    expect(provJson.ok).toBe(true);
    expect(provJson.familyId).toBe("smiths");
    expect(provJson.invite.code).toMatch(/^JOIN-/);

    // Overview lists metadata only
    const ovRes = await opsApp.fetch(
      new Request("https://ops.kinbrain.example.com/ops/api/overview", {
        headers: OPS_AUTH_HEADERS,
      }),
      testEnv
    );
    expect(ovRes.status).toBe(200);
    const ovJson = (await ovRes.json()) as {
      households: Array<{ familyId: string; portalUsers: Array<{ email: string }>; emailRoutes: string[] }>;
    };
    const smiths = ovJson.households.find((h) => h.familyId === "smiths");
    expect(smiths).toBeDefined();
    expect(smiths?.portalUsers.map((u) => u.email)).toContain("jane@smith.example");
    expect(smiths?.emailRoutes).toContain("smiths@kinbrain.example.com");

    // Emergency operator wipe clears smiths cleanly
    const wipeRes = await opsApp.fetch(
      new Request("https://ops.kinbrain.example.com/ops/api/households/smiths/wipe", {
        method: "POST",
        headers: OPS_AUTH_HEADERS,
        body: JSON.stringify({ confirm: "WIPE smiths" }),
      }),
      testEnv
    );
    expect(wipeRes.status).toBe(200);
    expect(await getPortalUser(testEnv, "jane@smith.example")).toBeNull();
  });
});

describe("Family API roles", () => {
  it("lets a member use the household but not administer it", async () => {
    await putPortalUser(testEnv, {
      email: "kid@example.com",
      familyId: "fam-roles",
      role: "member",
      status: "active",
      label: "Member",
    });
    const app = createApp();
    const kid = await mobileSessionHeaders(testEnv, "kid@example.com");
    const call = (method: string, path: string, body?: unknown) =>
      app.fetch(
        new Request(`https://kinbrain.example.com/api/mobile${path}`, {
          method,
          headers: kid,
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        }),
        testEnv
      );

    for (const [method, path, body] of [
      ["POST", "/members/add", { channel: "telegram", recipientId: "1", name: "X", role: "admin" }],
      ["PATCH", "/members/telegram%3A1", { role: "admin" }],
      ["POST", "/invites", { role: "admin" }],
      ["POST", "/ai-config", { provider: "google", apiKey: "x" }],
      ["POST", "/mcp/tokens", { label: "mine" }],
      ["GET", "/mcp/tokens", undefined],
      ["POST", "/security/wipe-household", {}],
      ["POST", "/settings/mode", { mode: "relaxed" }],
    ] as const) {
      const res = await call(method, path, body);
      expect(res.status, `${method} ${path}`).toBe(403);
    }

    expect((await call("GET", "/todos")).status).toBe(200);
    expect((await call("GET", "/calendar")).status).toBe(200);
  });
});
