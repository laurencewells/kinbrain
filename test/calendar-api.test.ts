import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { KinbrainEnv } from "../src/env";
import { createApp } from "../src/index";

const testEnv: KinbrainEnv = env;
const AUTH_HEADER = { Authorization: "Bearer test-verify-token" };

beforeEach(async () => {});

afterEach(async () => {
  await reset();
});

describe("Flutter-ready Calendar JSON API & Admin Console Calendar Panel", () => {
  it("enforces admin authentication on calendar endpoints", async () => {
    const app = createApp();
    const res = await app.fetch(
      new Request("https://kinbrain.test/admin/api/household/calfam/calendar"),
      testEnv
    );
    expect(res.status).toBe(401);
  });

  it("supports full CRUD + range expansion with hydrated links on /admin/api/household/:familyId/calendar", async () => {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("calfam"));
    await stub.commitMutation({
      nodes: [
        { id: "person:leo", type: "Person", label: "Leo" },
        { id: "item:boots", type: "Item", label: "Football Boots" },
      ],
      edges: [],
    });

    const app = createApp();

    // POST create routine + links
    const createRes = await app.fetch(
      new Request("https://kinbrain.test/admin/api/household/calfam/calendar", {
        method: "POST",
        headers: { ...AUTH_HEADER, "Content-Type": "application/json" },
        body: JSON.stringify({
          id: "cal:football",
          kind: "routine",
          title: "Football Practice",
          start_at: "2026-12-03T17:00:00Z",
          end_at: "2026-12-03T18:00:00Z",
          timezone: "Europe/London",
          rrule: "FREQ=WEEKLY;BYDAY=TH",
          location: "West Park",
          links: [
            { node_id: "person:leo", relation: "ATTENDS" },
            { node_id: "item:boots", relation: "REQUIRES" },
          ],
        }),
      }),
      testEnv
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      ok: boolean;
      event: { id: string; sequence: number };
    };
    expect(created.ok).toBe(true);
    expect(created.event.id).toBe("cal:football");
    expect(created.event.sequence).toBe(0);

    // GET expanded occurrences with hydrated links
    const listRes = await app.fetch(
      new Request(
        "https://kinbrain.test/admin/api/household/calfam/calendar?from=2026-12-01&to=2026-12-20",
        { headers: AUTH_HEADER }
      ),
      testEnv
    );
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as {
      familyId: string;
      timezone: string;
      occurrences: Array<{
        event_id: string;
        links: Array<{ node_id: string; node_label?: string }>;
      }>;
      items: Array<{ id: string }>;
    };
    expect(listed.familyId).toBe("calfam");
    expect(listed.timezone).toBeTruthy();
    expect(listed.occurrences).toHaveLength(3);
    expect(listed.occurrences[0]?.links.some((l) => l.node_label === "Football Boots")).toBe(true);
    expect(listed.items).toHaveLength(1);

    // PATCH update/reschedule increments sequence
    const patchRes = await app.fetch(
      new Request(
        "https://kinbrain.test/admin/api/household/calfam/calendar/" +
          encodeURIComponent("cal:football"),
        {
          method: "PATCH",
          headers: { ...AUTH_HEADER, "Content-Type": "application/json" },
          body: JSON.stringify({
            title: "Football Training",
            location: "East Pitch",
          }),
        }
      ),
      testEnv
    );
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as {
      ok: boolean;
      event: { title: string; location: string | null; sequence: number };
    };
    expect(patched.ok).toBe(true);
    expect(patched.event.title).toBe("Football Training");
    expect(patched.event.location).toBe("East Pitch");
    expect(patched.event.sequence).toBe(1);

    // DELETE removes event
    const delRes = await app.fetch(
      new Request(
        "https://kinbrain.test/admin/api/household/calfam/calendar/" +
          encodeURIComponent("cal:football"),
        { method: "DELETE", headers: AUTH_HEADER }
      ),
      testEnv
    );
    expect(delRes.status).toBe(200);
    const deleted = (await delRes.json()) as { ok: boolean; deleted: boolean };
    expect(deleted.deleted).toBe(true);
  });

  it("mints, lists, serves, and revokes .ics feed tokens via /calendar/feeds", async () => {
    const app = createApp();

    // Mint feed token
    const mintRes = await app.fetch(
      new Request("https://kinbrain.test/admin/api/household/calfam/calendar/feeds", {
        method: "POST",
        headers: { ...AUTH_HEADER, "Content-Type": "application/json" },
        body: JSON.stringify({
          label: "All Family",
          kinds: ["event", "routine"],
        }),
      }),
      testEnv
    );
    expect(mintRes.status).toBe(201);
    const minted = (await mintRes.json()) as {
      ok: boolean;
      feed: { token: string; label: string };
      subscribeUrl: string;
    };
    expect(minted.ok).toBe(true);
    expect(minted.subscribeUrl).toContain(`/calendar/${minted.feed.token}.ics`);

    // List active feeds
    const listFeedsRes = await app.fetch(
      new Request("https://kinbrain.test/admin/api/household/calfam/calendar/feeds", {
        headers: AUTH_HEADER,
      }),
      testEnv
    );
    expect(listFeedsRes.status).toBe(200);
    const listedFeeds = (await listFeedsRes.json()) as {
      feeds: Array<{ token: string; subscribeUrl: string }>;
    };
    expect(listedFeeds.feeds.some((f) => f.token === minted.feed.token)).toBe(true);

    // Subscribe URL returns 200 text/calendar
    const icsRes = await app.fetch(new Request(minted.subscribeUrl), testEnv);
    expect(icsRes.status).toBe(200);
    expect(icsRes.headers.get("content-type")).toContain("text/calendar");

    // Revoke feed token
    const revokeRes = await app.fetch(
      new Request("https://kinbrain.test/admin/api/household/calfam/calendar/feeds", {
        method: "DELETE",
        headers: { ...AUTH_HEADER, "Content-Type": "application/json" },
        body: JSON.stringify({ token: minted.feed.token }),
      }),
      testEnv
    );
    expect(revokeRes.status).toBe(200);

    // Subsequent GET on revoked URL returns 404
    const afterRevoke = await app.fetch(new Request(minted.subscribeUrl), testEnv);
    expect(afterRevoke.status).toBe(404);

  });
});
