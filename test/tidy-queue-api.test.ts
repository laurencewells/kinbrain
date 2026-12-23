import { env, reset } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import type { KinbrainEnv } from "../src/env";
import { createApp } from "../src/index";
import type { TidyPayload } from "../src/graph/tidyQueue";
import { putPortalUser } from "../src/security/routing";
import { signInMobile } from "./helpers/mobileSession";

const testEnv = env as unknown as KinbrainEnv;
const FAMILY = "family-tidy-api";
const NOW = new Date().toISOString();

afterEach(async () => {
  await reset();
});

async function setup(pairs = 1) {
  await putPortalUser(testEnv, { email: "admin@kinbrain.test", familyId: FAMILY, role: "admin", status: "active" });
  await putPortalUser(testEnv, { email: "member@kinbrain.test", familyId: FAMILY, role: "member", status: "active" });
  const admin = await signInMobile(testEnv, "admin@kinbrain.test");
  const member = await signInMobile(testEnv, "member@kinbrain.test");
  const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(FAMILY));
  const items: TidyPayload[] = [];
  const nodes: Array<{ id: string; type: "Person"; label: string }> = [];
  for (let i = 0; i < pairs; i++) {
    nodes.push({ id: `person:a${i}`, type: "Person", label: `Mike${i}` });
    nodes.push({ id: `person:b${i}`, type: "Person", label: `Michael Thornton${i}` });
    items.push({
      kind: "merge_person",
      duplicateId: `person:a${i}`,
      duplicateLabel: `Mike${i}`,
      canonicalId: `person:b${i}`,
      canonicalLabel: `Michael Thornton${i}`,
      nodeType: "Person",
    });
  }
  await stub.commitMutation({ nodes, edges: [] });
  await stub.enqueueTidyItems(items, NOW);
  const app = createApp({ disableQueue: true });
  const call = (token: string | null, method: string, path: string, body?: unknown) =>
    app.fetch(
      new Request(`https://kinbrain.example.com/api/mobile${path}`, {
        method,
        headers: {
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          "content-type": "application/json",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      testEnv
    );
  return { admin, member, call };
}

type Cards = { cards: Array<{ id: string }> };

describe("/api/mobile/tidy", () => {
  it("rejects unauthenticated calls", async () => {
    const { call } = await setup();
    expect((await call(null, "GET", "/tidy/summary")).status).toBe(401);
    expect((await call(null, "GET", "/tidy/cards")).status).toBe(401);
    expect((await call(null, "POST", "/tidy/cards/x/answer", { answer: "no" })).status).toBe(401);
  });

  it("lets a member and an admin read the summary and cards", async () => {
    const { admin, member, call } = await setup();
    for (const t of [admin, member]) {
      const s = await call(t, "GET", "/tidy/summary");
      expect(s.status).toBe(200);
      expect(await s.json()).toEqual({ waiting: 1 });
      const c = await call(t, "GET", "/tidy/cards");
      expect(c.status).toBe(200);
      expect(((await c.json()) as Cards).cards).toHaveLength(1);
    }
  });

  it("lets both roles answer", async () => {
    const { admin, member, call } = await setup(2);
    const { cards } = (await (await call(member, "GET", "/tidy/cards")).json()) as Cards;
    const r1 = await call(member, "POST", `/tidy/cards/${cards[0]!.id}/answer`, { answer: "yes" });
    expect(r1.status).toBe(200);
    expect(await r1.json()).toMatchObject({ ok: true, applied: expect.any(String) });
    const r2 = await call(admin, "POST", `/tidy/cards/${cards[1]!.id}/answer`, { answer: "no" });
    expect(r2.status).toBe(200);
  });

  it("rejects bad answers and values with 400, unknown cards with 404", async () => {
    const { member, call } = await setup();
    const { cards } = (await (await call(member, "GET", "/tidy/cards")).json()) as Cards;
    const path = `/tidy/cards/${cards[0]!.id}/answer`;
    expect((await call(member, "POST", path, { answer: "maybe" })).status).toBe(400);
    expect((await call(member, "POST", path, {})).status).toBe(400);
    expect((await call(member, "POST", path, { answer: "yes", value: 5 })).status).toBe(400);
    expect((await call(member, "POST", "/tidy/cards/nope/answer", { answer: "yes" })).status).toBe(404);
  });

  it("gives one 200 and one 409 for two parallel answers", async () => {
    const { admin, member, call } = await setup();
    const { cards } = (await (await call(member, "GET", "/tidy/cards")).json()) as Cards;
    const path = `/tidy/cards/${cards[0]!.id}/answer`;
    const rs = await Promise.all([
      call(member, "POST", path, { answer: "yes" }),
      call(admin, "POST", path, { answer: "yes" }),
    ]);
    expect(rs.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it("a 409 never shows a raw id or email for who answered", async () => {
    const { admin, member, call } = await setup();
    const { cards } = (await (await call(member, "GET", "/tidy/cards")).json()) as Cards;
    const path = `/tidy/cards/${cards[0]!.id}/answer`;
    expect((await call(member, "POST", path, { answer: "no" })).status).toBe(200);
    const again = await call(admin, "POST", path, { answer: "yes" });
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({});
  });

  it("a 409 names who answered when they are a known person", async () => {
    const { admin, call } = await setup();
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(FAMILY));
    await stub.commitMutation({ nodes: [{ id: "person:robin", type: "Person", label: "Robin" }], edges: [] });
    await putPortalUser(testEnv, { email: "robin@kinbrain.test", familyId: FAMILY, role: "member", status: "active", personId: "person:robin" });
    const robin = await signInMobile(testEnv, "robin@kinbrain.test");
    const { cards } = (await (await call(robin, "GET", "/tidy/cards")).json()) as Cards;
    const path = `/tidy/cards/${cards[0]!.id}/answer`;
    expect((await call(robin, "POST", path, { answer: "no" })).status).toBe(200);
    const again = await call(admin, "POST", path, { answer: "yes" });
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ alreadyAnsweredBy: "Robin" });
  });

  it("another household cannot answer this household's card", async () => {
    const { member, call } = await setup();
    const { cards } = (await (await call(member, "GET", "/tidy/cards")).json()) as Cards;
    await putPortalUser(testEnv, { email: "other@kinbrain.test", familyId: "family-tidy-other", role: "admin", status: "active" });
    const other = await signInMobile(testEnv, "other@kinbrain.test");
    const res = await call(other, "POST", `/tidy/cards/${cards[0]!.id}/answer`, { answer: "yes" });
    expect(res.status).toBe(404);
    // Still waiting in its own household.
    expect(await (await call(member, "GET", "/tidy/summary")).json()).toEqual({ waiting: 1 });
  });

  it("clamps limit to 10", async () => {
    const { member, call } = await setup(12);
    const big = (await (await call(member, "GET", "/tidy/cards?limit=50")).json()) as Cards;
    expect(big.cards.length).toBeLessThanOrEqual(10);
    const one = (await (await call(member, "GET", "/tidy/cards?limit=0")).json()) as Cards;
    expect(one.cards).toHaveLength(1);
  });
});
