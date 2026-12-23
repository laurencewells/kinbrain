import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { emailRoutingKey } from "../src/email/ingest";
import type { KinbrainEnv } from "../src/env";
import { createOpsApp } from "../src/ops/index";
import { getPortalUser } from "../src/security/routing";

const testEnv: KinbrainEnv = env;
const OPS = "https://ops.kinbrain.example.com";
const AUTH = { Authorization: "Bearer test-verify-token", "Content-Type": "application/json" };

afterEach(async () => {
  await reset();
});

function ops(path: string, init: RequestInit = {}) {
  return createOpsApp().fetch(new Request(`${OPS}${path}`, init), testEnv);
}
const post = (path: string, body: unknown, headers: Record<string, string> = AUTH) =>
  ops(path, { method: "POST", headers, body: JSON.stringify(body) });
const del = (path: string, headers: Record<string, string> = AUTH) =>
  ops(path, { method: "DELETE", headers });

async function routeFamily(address: string): Promise<string | undefined> {
  const raw = await testEnv.USER_ROUTING.get(emailRoutingKey(address));
  return raw ? (JSON.parse(raw) as { familyId?: string }).familyId : undefined;
}

describe("Ops: grant and remove app logins", () => {
  it("needs operator auth", async () => {
    const res = await post("/ops/api/portal-users", { email: "a@example.com", familyId: "alpha" }, {
      "Content-Type": "application/json",
    });
    expect(res.status).toBe(401);
    expect(await getPortalUser(testEnv, "a@example.com")).toBeNull();

    const delRes = await del("/ops/api/portal-users/a%40example.com", {});
    expect(delRes.status).toBe(401);
  });

  it("rejects a missing email or family", async () => {
    expect((await post("/ops/api/portal-users", { email: "not-an-email", familyId: "alpha" })).status).toBe(400);
    expect((await post("/ops/api/portal-users", { email: "a@example.com" })).status).toBe(400);
  });

  it("grants a login to a household, and can turn it off and back on", async () => {
    const res = await post("/ops/api/portal-users", { email: "A@Example.com", familyId: "alpha", role: "member" });
    expect(res.status).toBe(200);
    const user = await getPortalUser(testEnv, "a@example.com");
    expect(user).toMatchObject({ email: "a@example.com", familyId: "alpha", role: "member", status: "active" });

    const off = await post("/ops/api/portal-users", { email: "a@example.com", familyId: "alpha", status: "revoked" });
    expect(off.status).toBe(200);
    expect((await getPortalUser(testEnv, "a@example.com"))?.status).toBe("revoked");

    const on = await post("/ops/api/portal-users", { email: "a@example.com", familyId: "alpha" });
    expect(on.status).toBe(200);
    expect((await getPortalUser(testEnv, "a@example.com"))?.status).toBe("active");
  });

  it("will not move a login that belongs to another household", async () => {
    await post("/ops/api/portal-users", { email: "tessa@example.com", familyId: "alpha" });

    const res = await post("/ops/api/portal-users", { email: "tessa@example.com", familyId: "bravo" });
    expect(res.status).toBe(409);
    expect((await getPortalUser(testEnv, "tessa@example.com"))?.familyId).toBe("alpha");
  });

  it("can move a login once it has been removed from its household", async () => {
    await post("/ops/api/portal-users", { email: "tessa@example.com", familyId: "alpha" });
    expect((await del("/ops/api/portal-users/tessa%40example.com")).status).toBe(200);

    const res = await post("/ops/api/portal-users", { email: "tessa@example.com", familyId: "bravo" });
    expect(res.status).toBe(200);
    expect((await getPortalUser(testEnv, "tessa@example.com"))?.familyId).toBe("bravo");
  });

  it("removes a login, and says so when there is nothing to remove", async () => {
    await post("/ops/api/portal-users", { email: "a@example.com", familyId: "alpha" });

    const res = await del("/ops/api/portal-users/a%40example.com");
    expect(res.status).toBe(200);
    expect(await getPortalUser(testEnv, "a@example.com")).toBeNull();

    expect((await del("/ops/api/portal-users/a%40example.com")).status).toBe(404);
  });
});

describe("Ops: bind and unbind inbound email addresses", () => {
  it("needs operator auth", async () => {
    const res = await post("/ops/api/email-routes", { address: "alpha-k4m9@example.com", familyId: "alpha" }, {
      "Content-Type": "application/json",
    });
    expect(res.status).toBe(401);
    expect(await routeFamily("alpha-k4m9@example.com")).toBeUndefined();

    expect((await del("/ops/api/email-routes/alpha-k4m9%40example.com", {})).status).toBe(401);
  });

  it("rejects a missing address or family", async () => {
    expect((await post("/ops/api/email-routes", { address: "nope", familyId: "alpha" })).status).toBe(400);
    expect((await post("/ops/api/email-routes", { address: "alpha-k4m9@example.com" })).status).toBe(400);
  });

  it("binds an address to a household, and re-binding to the same household is fine", async () => {
    expect((await post("/ops/api/email-routes", { address: "Alpha-K4M9@example.com", familyId: "alpha" })).status).toBe(200);
    expect(await routeFamily("alpha-k4m9@example.com")).toBe("alpha");

    expect((await post("/ops/api/email-routes", { address: "alpha-k4m9@example.com", familyId: "alpha" })).status).toBe(200);
    expect(await routeFamily("alpha-k4m9@example.com")).toBe("alpha");
  });

  it("will not move an address that belongs to another household", async () => {
    await post("/ops/api/email-routes", { address: "alpha-k4m9@example.com", familyId: "alpha" });

    const res = await post("/ops/api/email-routes", { address: "alpha-k4m9@example.com", familyId: "bravo" });
    expect(res.status).toBe(409);
    expect(await routeFamily("alpha-k4m9@example.com")).toBe("alpha");
  });

  it("unbinds an address so mail to it no longer reaches the household", async () => {
    await post("/ops/api/email-routes", { address: "alpha-k4m9@example.com", familyId: "alpha" });

    const res = await del("/ops/api/email-routes/alpha-k4m9%40example.com");
    expect(res.status).toBe(200);
    expect(await routeFamily("alpha-k4m9@example.com")).toBeUndefined();

    // Once free, it can be bound to another household.
    expect((await post("/ops/api/email-routes", { address: "alpha-k4m9@example.com", familyId: "bravo" })).status).toBe(200);
    expect(await routeFamily("alpha-k4m9@example.com")).toBe("bravo");
  });
});

describe("Ops: provisioning a household", () => {
  it("will not take an admin email that already signs in to another household", async () => {
    await post("/ops/api/portal-users", { email: "tessa@example.com", familyId: "alpha" });

    const res = await post("/ops/api/households", { familyId: "bravo", adminEmail: "tessa@example.com" });
    expect(res.status).toBe(409);
    expect((await getPortalUser(testEnv, "tessa@example.com"))?.familyId).toBe("alpha");
  });

  it("leaves nothing behind when the inbound address is refused", async () => {
    await post("/ops/api/email-routes", { address: "taken@example.com", familyId: "alpha" });

    const taken = await post("/ops/api/households", {
      familyId: "bravo",
      adminEmail: "robin@example.com",
      inboundEmail: "taken@example.com",
    });
    expect(taken.status).toBe(409);
    expect(await getPortalUser(testEnv, "robin@example.com")).toBeNull();

    const invalid = await post("/ops/api/households", {
      familyId: "bravo",
      adminEmail: "robin@example.com",
      inboundEmail: "not an address",
    });
    expect(invalid.status).toBe(400);
    expect(await getPortalUser(testEnv, "robin@example.com")).toBeNull();
  });
});
