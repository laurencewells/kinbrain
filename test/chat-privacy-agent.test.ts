import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { validateReadOnlySql } from "../src/utils/sqlGuard";

describe("agent reads keep members' chats private", () => {
  it("blocks token, internal and full-text tables", () => {
    for (const table of [
      "calendar_feed_tokens",
      "mcp_tokens",
      "messages_fts",
      "nodes_fts",
      "sqlite_master",
      "_cf_KV",
      "eval_outbox",
    ]) {
      expect(validateReadOnlySql(`SELECT * FROM ${table}`).ok, table).toBe(false);
    }
    expect(validateReadOnlySql("SELECT * FROM nodes").ok).toBe(true);
    // Schema-qualified names would bypass the shadowing.
    expect(validateReadOnlySql("SELECT * FROM main.conversation_messages", 50, [], "telegram:1").ok).toBe(false);
  });

  it("SQL, search and episode listing only see the asker's own conversations", async () => {
    const familyId = `privacy_${crypto.randomUUID().slice(0, 8)}`;
    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName(familyId));
    const now = new Date().toISOString();

    for (const [senderId, name, text] of [
      ["telegram:alice", "Alice", "alice pineapple secret"],
      ["telegram:bob", "Bob", "bob pineapple secret"],
    ] as const) {
      const { episode } = await stub.resolveEpisode({ channel: "telegram", senderId, timestampIso: now });
      await stub.recordMessage({
        id: `m-${senderId}`,
        channel: "telegram",
        senderId,
        senderName: name,
        role: "user",
        text,
        createdAt: now,
        episodeId: episode.id,
      });
      await stub.recordMessage({
        id: `r-${senderId}`,
        channel: "telegram",
        senderId: "kinbrain",
        senderName: "Kinbrain",
        role: "assistant",
        text: `reply to ${name} pineapple`,
        createdAt: now,
        episodeId: episode.id,
      });
    }

    const sql = await stub.runReadOnlySql(
      "SELECT text FROM conversation_messages ORDER BY text",
      [],
      "telegram:alice"
    );
    expect(sql.ok && sql.rows!.map((r) => r.text)).toEqual(["alice pineapple secret", "reply to Alice pineapple"]);

    const viaEpisodes = await stub.runReadOnlySql("SELECT thread_key FROM episodes", [], "telegram:alice");
    expect(viaEpisodes.ok && viaEpisodes.rows!.map((r) => r.thread_key)).toEqual(["telegram:alice"]);

    const hits = await stub.searchBrain({ query: "pineapple", scopes: ["message"], ownThread: "telegram:alice" });
    expect(hits.map((h) => h.snippet).sort()).toEqual(["alice pineapple secret", "reply to Alice pineapple"]);

    const episodes = await stub.listEpisodes(10, "telegram:alice");
    expect(episodes.map((e) => e.thread_key)).toEqual(["telegram:alice"]);

    // Household-wide callers (no asker) still see everything.
    expect((await stub.listEpisodes(10)).length).toBe(2);
  });
});

describe("security headers", () => {
  it("are set on every response", async () => {
    const { createApp } = await import("../src/index");
    const res = await createApp({ disableQueue: true }).fetch(new Request("https://kinbrain.example.com/health"), env);
    expect(res.headers.get("X-Frame-Options")).toBe("DENY");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
  });
});

describe("favicon", () => {
  it("is on the public pages", async () => {
    const { createApp } = await import("../src/index");
    const res = await createApp({ disableQueue: true }).fetch(
      new Request("https://kinbrain.example.com/privacy"),
      { ...env, PUBLIC_LANDING: "true" }
    );
    const html = await res.text();
    expect(html).toContain('rel="icon"');
    expect(html).not.toContain("${FAVICON_LINK}");
    expect(html).toContain("privacy@kinbrain.example.com");
  });
});
