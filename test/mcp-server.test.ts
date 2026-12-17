import { env } from "cloudflare:test";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { telegramRoutingKey } from "../src/adapters/telegram";
import type {
  InteractiveButton,
  MessagingAdapter,
} from "../src/adapters/types";
import type { KinbrainEnv } from "../src/env";
import { createApp } from "../src/index";
import { processIncomingMessages } from "../src/interceptor";
import {
  hashMcpToken,
  mintMcpToken,
  resolveMcpToken,
  revokeMcpTokenByHashOrPrefix,
} from "../src/mcp/tokens";
import { listRoutingDirectory } from "../src/security/routing";

describe("MCP Server Scoped Bearer Tokens (SHA-256 hashed)", () => {
  it("mints kinbrain_mcp_ tokens storing only SHA-256 hashes, excludes mcp: from routing directory, and revokes cleanly", async () => {
    const familyId = "family-mcp-tokens";
    const testEnv = env as KinbrainEnv;

    const minted = await mintMcpToken(testEnv, {
      familyId,
      label: "Robin Antigravity",
      scope: "read-write",
      createdBy: "Robin",
    });

    expect(minted.token.startsWith("kinbrain_mcp_")).toBe(true);
    expect(minted.record.familyId).toBe(familyId);
    expect(minted.record.scope).toBe("read-write");
    expect(minted.record.revoked).toBe(false);

    // Raw token must NEVER be stored in KV or DO!
    const expectedHash = await hashMcpToken(minted.token);
    expect(minted.record.tokenHash).toBe(expectedHash);
    const kvRaw = await testEnv.USER_ROUTING.get(`mcp:${expectedHash}`);
    expect(kvRaw).not.toBeNull();
    expect(kvRaw).not.toContain(minted.token);

    // Must NOT leak into /admin/api/directory memberships
    const directory = await listRoutingDirectory(testEnv);
    expect(
      directory.memberships.some((m) => m.key.startsWith("mcp:"))
    ).toBe(false);

    // Valid token resolves cleanly; bogus token fails
    const resolved = await resolveMcpToken(testEnv, minted.token);
    expect(resolved?.familyId).toBe(familyId);
    expect(resolved?.scope).toBe("read-write");
    expect(await resolveMcpToken(testEnv, "kinbrain_mcp_invalid_token_xyz")).toBeNull();

    // Listed in KinbrainDO without plaintext token
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(familyId));
    const listed = await stub.listMcpTokens();
    expect(listed).toHaveLength(1);
    expect(listed[0]!.tokenPrefix).toBe(minted.record.tokenPrefix);
    expect(JSON.stringify(listed)).not.toContain(minted.token);

    // Revoke by prefix -> immediately stops resolving
    const rev = await revokeMcpTokenByHashOrPrefix(
      testEnv,
      familyId,
      minted.record.tokenPrefix,
      "Robin"
    );
    expect(rev.revoked).toBe(true);
    expect(await resolveMcpToken(testEnv, minted.token)).toBeNull();
  });

  it("serves Streamable HTTP MCP JSON-RPC 2.0 at POST /mcp with strict scope enforcement, tenant isolation, and Telegram Confirm/Ignore staging", async () => {
    // The seeded events are dated 2026-12-10/14 and past dates are refused;
    // pin the clock before them so the test does not age out.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-03T08:00:00Z") });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const familyA = "family-mcp-a";
    const familyB = "family-mcp-b";
    const testEnv = env as KinbrainEnv;

    const stubA = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(familyA));
    const stubB = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(familyB));

    await stubA.commitMutation({
      nodes: [
        { id: "person:leo", type: "Person", label: "Leo", props: { school: "St Marys" } },
      ],
      edges: [],
    });
    await stubA.upsertCalendarEvent({
      id: "cal:leo-swim-2026-12-10",
      kind: "event",
      title: "Leo Swimming",
      start_at: "2026-12-10T16:00:00Z",
      end_at: "2026-12-10T17:00:00Z",
      all_day: false,
    });
    await stubA.registerRecipient(
      { channel: "telegram", recipientId: "9501", name: "Dad", role: "admin" },
      "Europe/London"
    );
    await stubA.registerRecipient(
      { channel: "telegram", recipientId: "9502", name: "Leo", role: "child" },
      "Europe/London"
    );

    // Seed secret data in Family B to confirm zero cross-tenant leakage
    await stubB.commitMutation({
      nodes: [
        { id: "person:secret-b", type: "Person", label: "Secret Neighbour", props: {} },
      ],
      edges: [],
    });

    const readToken = await mintMcpToken(testEnv, {
      familyId: familyA,
      label: "Read-only Cursor",
      scope: "read",
      createdBy: "Dad",
    });
    const rwToken = await mintMcpToken(testEnv, {
      familyId: familyA,
      label: "Antigravity RW",
      scope: "read-write",
      createdBy: "Dad",
    });

    const sentButtons: Array<{
      to: string;
      body: string;
      buttons: InteractiveButton[];
    }> = [];
    const tgAdapter: MessagingAdapter = {
      channel: "telegram",
      async verifySignature() {
        return true;
      },
      parseIncoming() {
        return [];
      },
      async sendText() {},
      async sendInteractiveButtons(to, body, buttons) {
        sentButtons.push({ to, body, buttons });
      },
    };

    const app = createApp({ telegramAdapter: tgAdapter });

    const mcpPost = (token: string | null, body: unknown) =>
      app.fetch(
        new Request("https://kinbrain.test/mcp", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify(body),
        }),
        testEnv
      );

    // 1. Missing/bad token -> 401
    expect((await mcpPost(null, { jsonrpc: "2.0", id: 1, method: "initialize" })).status).toBe(401);
    expect(
      (await mcpPost("kinbrain_mcp_bogus_token_1234567890", { jsonrpc: "2.0", id: 1, method: "initialize" }))
        .status
    ).toBe(401);

    // 2. Initialize + notification + ping
    const initRes = await mcpPost(readToken.token, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1.0" } },
    });
    expect(initRes.status).toBe(200);
    const initJson = (await initRes.json()) as {
      result: { serverInfo: { name: string }; capabilities: { tools: unknown } };
    };
    expect(initJson.result.serverInfo.name).toBe("kinbrain");
    expect(initJson.result.capabilities.tools).toBeDefined();

    const notifRes = await mcpPost(readToken.token, {
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });
    expect(notifRes.status).toBe(202);

    // 3. Read-only token: tools/list excludes write tools; read tools work & isolate Family A
    const listReadRes = await mcpPost(readToken.token, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
    });
    const listReadJson = (await listReadRes.json()) as {
      result: { tools: Array<{ name: string }> };
    };
    const readToolNames = listReadJson.result.tools.map((t) => t.name);
    expect(readToolNames).toContain("search_brain");
    expect(readToolNames).toContain("list_calendar");
    expect(readToolNames).not.toContain("commit_low_stakes");
    expect(readToolNames).not.toContain("propose_calendar_change");

    const searchRes = await mcpPost(readToken.token, {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "search_brain", arguments: { query: "Leo" } },
    });
    const searchJson = (await searchRes.json()) as {
      result: { content: Array<{ text: string }> };
    };
    expect(searchJson.result.content[0]!.text).toContain("Leo");
    expect(searchJson.result.content[0]!.text).not.toContain("Secret Neighbour");

    // Attempting a write tool with read-only token returns JSON-RPC error -32003
    const deniedWriteRes = await mcpPost(readToken.token, {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "commit_low_stakes",
        arguments: {
          summary: "Save Gran's tea preference",
          nodes: [{ id: "person:gran", type: "Person", label: "Gran" }],
        },
      },
    });
    const deniedWriteJson = (await deniedWriteRes.json()) as {
      error?: { code: number; message: string };
    };
    expect(deniedWriteJson.error?.code).toBe(-32003);

    // 4. Read-write token: commit_low_stakes commits Person bio note, rejects Event, and propose_calendar_change stages to Telegram!
    const lowRes = await mcpPost(rwToken.token, {
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: {
        name: "commit_low_stakes",
        arguments: {
          summary: "Save Gran's tea preference",
          nodes: [{ id: "person:gran", type: "Person", label: "Gran" }],
        },
      },
    });
    const lowJson = (await lowRes.json()) as {
      result: { content: Array<{ text: string }>; isError?: boolean };
    };
    expect(lowJson.result.isError).not.toBe(true);
    expect(lowJson.result.content[0]!.text).toContain('"nodesUpserted": 1');

    // Duplicate event check via MCP propose_calendar_change skips identical duplicate!
    const dupCalRes = await mcpPost(rwToken.token, {
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: {
        name: "propose_calendar_change",
        arguments: {
          summary: "Add Leo Swimming",
          reason: "From MCP client",
          operations: [
            {
              op: "upsert",
              kind: "event",
              title: "Swimming",
              start_at: "2026-12-10T16:00:00Z",
            },
          ],
        },
      },
    });
    const dupCalJson = (await dupCalRes.json()) as {
      result: { content: Array<{ text: string }> };
    };
    expect(dupCalJson.result.content[0]!.text).toContain("already_exists");

    // New calendar event via MCP stages Confirm/Ignore card & notifies adult Dad (9501), NOT child Leo (9502)
    const newCalRes = await mcpPost(rwToken.token, {
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: {
        name: "propose_calendar_change",
        arguments: {
          summary: "Dentist on 14 Dec at 10:00",
          reason: "Requested from Antigravity",
          operations: [
            {
              op: "upsert",
              kind: "event",
              title: "Family Dentist",
              start_at: "2026-12-14T10:00:00Z",
              end_at: "2026-12-14T11:00:00Z",
              all_day: false,
            },
          ],
        },
      },
    });
    const newCalJson = (await newCalRes.json()) as {
      result: { content: Array<{ text: string }> };
    };
    expect(newCalJson.result.content[0]!.text).toContain("pending_confirmation");
    expect(sentButtons.some((b) => b.to === "9501")).toBe(true);
    expect(sentButtons.some((b) => b.to === "9502")).toBe(false);
    expect(sentButtons[0]!.body).toContain("Dentist");
  });

  it("read_document finds the document by the documentId it advertises (and docId)", async () => {
    const familyId = "family-mcp-readdoc";
    const testEnv = env as KinbrainEnv;
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(familyId));
    await stub.commitMutation({
      nodes: [{ id: "doc:school-letter", type: "Document", label: "School letter", props: {} }],
      edges: [],
    });
    const { token } = await mintMcpToken(testEnv, { familyId, label: "r", scope: "read", createdBy: "t" });
    const app = createApp({});
    const call = async (args: Record<string, unknown>) => {
      const res = await app.fetch(
        new Request("https://kinbrain.test/mcp", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read_document", arguments: args } }),
        }),
        testEnv
      );
      const json = (await res.json()) as { result: { content: Array<{ text: string }> } };
      return json.result.content[0]!.text;
    };
    // The node exists but has no stored file, so a found node reports the missing r2_key.
    for (const args of [{ documentId: "doc:school-letter" }, { docId: "doc:school-letter" }]) {
      const text = await call(args);
      expect(text).not.toContain("not found");
      expect(text).toContain("has no r2_key");
    }
  });

  it("supports DM-only admin /mcp slash commands (0 AI tokens) and /admin/api/household/:id/mcp/tokens endpoints", async () => {
    const familyId = "family-mcp-admin";
    const testEnv = {
      ...env,
      ADMIN_API_TOKEN: "mcp-admin-secret",
    } as KinbrainEnv;

    await testEnv.USER_ROUTING.put(
      telegramRoutingKey(8601),
      JSON.stringify({ familyId, role: "admin", status: "active" })
    );
    await testEnv.USER_ROUTING.put(
      telegramRoutingKey(8602),
      JSON.stringify({ familyId, role: "member", status: "active" })
    );

    const app = createApp();
    const authHeaders = {
      Authorization: "Bearer mcp-admin-secret",
      "Content-Type": "application/json",
    };

    // 1. Admin API mint, list, revoke
    const mintRes = await app.fetch(
      new Request(
        `https://kinbrain.test/admin/api/household/${familyId}/mcp/tokens`,
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ label: "Cursor IDE", scope: "read" }),
        }
      ),
      testEnv
    );
    expect(mintRes.status).toBe(200);
    const mintBody = (await mintRes.json()) as {
      ok: boolean;
      token: string;
      record: { tokenHash: string; tokenPrefix: string; scope: string };
      endpointUrl: string;
    };
    expect(mintBody.ok).toBe(true);
    expect(mintBody.token.startsWith("kinbrain_mcp_")).toBe(true);
    expect(mintBody.endpointUrl).toBe("https://kinbrain.test/mcp");

    const listRes = await app.fetch(
      new Request(
        `https://kinbrain.test/admin/api/household/${familyId}/mcp/tokens`,
        { headers: { Authorization: "Bearer mcp-admin-secret" } }
      ),
      testEnv
    );
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      tokens: Array<{ tokenPrefix: string }>;
    };
    expect(listBody.tokens).toHaveLength(1);
    expect(JSON.stringify(listBody)).not.toContain(mintBody.token);

    const delRes = await app.fetch(
      new Request(
        `https://kinbrain.test/admin/api/household/${familyId}/mcp/tokens`,
        {
          method: "DELETE",
          headers: authHeaders,
          body: JSON.stringify({ tokenHash: mintBody.record.tokenHash }),
        }
      ),
      testEnv
    );
    expect(delRes.status).toBe(200);
    expect(await resolveMcpToken(testEnv, mintBody.token)).toBeNull();

    // 2. Telegram /mcp: non-admin rejected, group-chat mint blocked, DM mint + list + revoke work!
    const sentTexts: Array<{ to: string; body: string }> = [];
    const adapter: MessagingAdapter = {
      channel: "telegram",
      async verifySignature() {
        return true;
      },
      parseIncoming() {
        return [];
      },
      async sendText(to, body) {
        sentTexts.push({ to, body });
      },
      async sendInteractiveButtons() {},
    };

    // 2. Telegram /mcp commands are disabled in chat (managed via /admin only)
    await processIncomingMessages(
      [
        {
          channel: "telegram",
          messageId: "mcp-1",
          senderId: "8602",
          routingKey: telegramRoutingKey(8602),
          senderName: "Member",
          timestamp: "2026-12-03T12:00:00.000Z",
          text: "/mcp mint read Laptop",
        },
      ],
      testEnv,
      { adapter }
    );
    expect(sentTexts[0]?.body.toLowerCase()).toContain("disabled in chat");

    await processIncomingMessages(
      [
        {
          channel: "telegram",
          messageId: "mcp-3",
          senderId: "8601",
          routingKey: telegramRoutingKey(8601),
          senderName: "Admin",
          timestamp: "2026-12-03T12:02:00.000Z",
          text: "/mcp mint read-write Antigravity",
        },
      ],
      testEnv,
      { adapter }
    );
    expect(sentTexts[1]?.body.toLowerCase()).toContain("disabled in chat");
    expect(sentTexts[1]?.body).not.toContain("kinbrain_mcp_");
  });
});

describe("MCP token minting is all-or-nothing", () => {
  it("leaves no KV token record when the DO save fails (e.g. rows_written cap)", async () => {
    const testEnv = env as KinbrainEnv;
    const familyId = "family-mcp-mint-fail";
    const kvPuts: string[] = [];
    const failingEnv = {
      ...testEnv,
      USER_ROUTING: {
        ...testEnv.USER_ROUTING,
        get: testEnv.USER_ROUTING.get.bind(testEnv.USER_ROUTING),
        put: async (key: string, value: string) => {
          kvPuts.push(key);
          return testEnv.USER_ROUTING.put(key, value);
        },
      },
      KINBRAIN_DO: {
        idFromName: (n: string) => testEnv.KINBRAIN_DO.idFromName(n),
        get: () => ({
          saveMcpToken: async () => {
            throw new Error("Exceeded allowed rows written in Durable Objects free tier.");
          },
        }),
      },
    } as unknown as KinbrainEnv;

    await expect(
      mintMcpToken(failingEnv, { familyId, label: "x", scope: "read", createdBy: "t" })
    ).rejects.toThrow(/rows written/);
    expect(kvPuts.filter((k) => k.startsWith("mcp:"))).toEqual([]);
  });
});
