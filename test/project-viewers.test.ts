import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { KinbrainEnv } from "../src/env";
import { createApp } from "../src/index";
import { mintMcpToken } from "../src/mcp/tokens";
import { getPortalUser, putPortalUser, putRoutingMembership } from "../src/security/routing";
import { mobileSessionHeaders } from "./helpers/mobileSession";

/** Personal projects outside chat: portal/mobile /graph, briefing preview, and MCP. */
const testEnv: KinbrainEnv = env;
const FAMILY = "fam-viewers";

beforeEach(async () => {});

afterEach(async () => {
  await reset();
});

async function seed() {
  const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(FAMILY));
  await stub.commitMutation({
    nodes: [
      { id: "person:robin", type: "Person", label: "Robin Hartley" },
      { id: "person:nadia", type: "Person", label: "Nadia Rowan" },
    ],
    edges: [],
  });
  await stub.seedProject({ label: "Kinbrain app", scope: "personal", ownerPersonId: "person:robin", nextStep: "Record the demo video" });
  await stub.seedProject({ label: "Loft insulation", scope: "household" });
  await putPortalUser(testEnv, { email: "robin@example.com", familyId: FAMILY, role: "admin", personId: "person:robin" });
  await putPortalUser(testEnv, { email: "nadia@example.com", familyId: FAMILY, role: "member" });
}

// One app session per email per test (KV, and so every session, is reset after each test).
const sessions = new Map<string, Promise<Record<string, string>>>();
afterEach(() => sessions.clear());

const portal = async (email: string, path: string, init: RequestInit = {}) => {
  if (!sessions.has(email)) sessions.set(email, mobileSessionHeaders(testEnv, email));
  return createApp().fetch(
    new Request(`https://kinbrain.example.com/api/mobile${path}`, {
      ...init,
      headers: await sessions.get(email)!,
    }),
    testEnv
  );
};

describe("personal projects outside chat", () => {
  it("/graph shows a personal project to its linked owner only", async () => {
    await seed();
    const mine = JSON.stringify(await (await portal("robin@example.com", "/graph")).json());
    expect(mine).toContain("Kinbrain app");
    const nadia = JSON.stringify(await (await portal("nadia@example.com", "/graph")).json());
    expect(nadia).toContain("Loft insulation");
    expect(nadia).not.toContain("Kinbrain app");
    expect(nadia).not.toContain("demo video");
    expect(nadia).not.toContain("project:kinbrain-app");
  });

  it("giving a member an email and a person links the portal user with that email", async () => {
    await seed();
    await putRoutingMembership(testEnv, "telegram:777", { familyId: FAMILY, role: "member", status: "active", label: "Nadia" });
    const res = await portal("robin@example.com", "/members/telegram%3A777", {
      method: "PATCH",
      body: JSON.stringify({ email: "nadia@example.com", personId: "person:nadia" }),
    });
    expect(res.status).toBe(200);
    expect((await getPortalUser(testEnv, "nadia@example.com"))?.personId).toBe("person:nadia");
    // Still not Robin's project.
    expect(JSON.stringify(await (await portal("nadia@example.com", "/graph")).json())).not.toContain("Kinbrain app");
  });

  it("an MCP token sees its minter's personal projects, and nobody else's", async () => {
    await seed();
    const app = createApp();
    const call = async (token: string, name: string, args: unknown) => {
      const res = await app.fetch(
        new Request("https://kinbrain.test/mcp", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
        }),
        testEnv
      );
      return JSON.stringify(await res.json());
    };
    // Older token: no personId, resolved through the portal user who minted it.
    const robin = await mintMcpToken(testEnv, { familyId: FAMILY, label: "Claude", scope: "read", createdBy: "robin@example.com" });
    const nadia = await mintMcpToken(testEnv, { familyId: FAMILY, label: "Nadia", scope: "read", createdBy: "nadia@example.com" });

    expect(await call(robin.token, "list_nodes", { type: "Project" })).toContain("Kinbrain app");
    expect(await call(nadia.token, "list_nodes", { type: "Project" })).not.toContain("Kinbrain app");
    // Naming Robin doesn't open his projects to someone else's token.
    const briefing = await call(nadia.token, "get_daily_briefing", { personName: "Robin" });
    expect(briefing).toContain("Loft insulation");
    expect(briefing).not.toContain("Kinbrain app");
    expect(await call(robin.token, "get_daily_briefing", {})).toContain("Kinbrain app");
  });
});
