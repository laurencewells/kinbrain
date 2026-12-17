import { createExecutionContext, reset, runInDurableObject, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import {
  calendarFeedTokenId,
  mintCalendarFeedToken,
  revokeCalendarFeedToken,
} from "../src/calendar/feeds";
import type { KinbrainEnv } from "../src/env";
import { createApp } from "../src/index";

const testEnv: KinbrainEnv = env;

afterEach(async () => {
  await reset();
});

function stubFor(familyId: string) {
  return testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(familyId));
}

async function feedRows(familyId: string) {
  return runInDurableObject(stubFor(familyId), async (_i, state) =>
    state.storage.sql
      .exec<{ token: string; token_enc: string | null; label: string }>(
        "SELECT token, token_enc, label FROM calendar_feed_tokens"
      )
      .toArray()
  );
}

async function fetchFeed(token: string) {
  const app = createApp({ disableQueue: true });
  const ctx = createExecutionContext();
  const res = await app.fetch(new Request(`https://example.test/calendar/${token}.ics`), testEnv, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

describe("calendar feed tokens at rest", () => {
  it("never stores the token itself as a KV key, KV value or database column", async () => {
    const feed = await mintCalendarFeedToken(testEnv, { familyId: "feedfam", label: "Family", createdBy: "t" });
    const id = await calendarFeedTokenId(feed.token);

    expect(await testEnv.USER_ROUTING.get(`calfeed:${feed.token}`)).toBeNull();
    const kv = await testEnv.USER_ROUTING.get(`calfeed:${id}`);
    expect(kv).not.toBeNull();
    expect(kv).not.toContain(feed.token);

    const rows = await feedRows("feedfam");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.token).toBe(id);
    expect(rows[0]!.token_enc).toBeTruthy();
    expect(JSON.stringify(rows)).not.toContain(feed.token);

    // The link still works, and the app can still show it again.
    expect((await fetchFeed(feed.token)).status).toBe(200);
    const listed = await stubFor("feedfam").listCalendarFeedTokens(false);
    expect(listed.map((f) => f.token)).toEqual([feed.token]);

    expect(await revokeCalendarFeedToken(testEnv, feed.token, "feedfam")).toBe(true);
    expect(await testEnv.USER_ROUTING.get(`calfeed:${id}`)).toBeNull();
    expect((await fetchFeed(feed.token)).status).toBe(404);
    expect(await stubFor("feedfam").listCalendarFeedTokens(false)).toHaveLength(0);
  });
});
