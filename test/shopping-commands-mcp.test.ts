import {
  createExecutionContext,
  reset,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TELEGRAM_BOT_COMMANDS, TelegramAdapter, telegramRoutingKey } from "../src/adapters/telegram";
import type { InteractiveButton } from "../src/adapters/types";
import type { KinbrainAgent } from "../src/ai/agent";
import type { KinbrainEnv } from "../src/env";
import { createApp } from "../src/index";
import { mintMcpToken } from "../src/mcp/tokens";
import { putRoutingMembership } from "../src/security/routing";

const testEnv: KinbrainEnv = env;
const SECRET = "test-telegram-secret";

class RecordingTelegramAdapter extends TelegramAdapter {
  readonly sentTexts: Array<{ recipientId: string; body: string }> = [];
  readonly sentButtons: Array<{
    recipientId: string;
    body: string;
    buttons: InteractiveButton[];
  }> = [];

  override async sendText(recipientId: string, body: string): Promise<void> {
    this.sentTexts.push({ recipientId, body });
  }
  override async sendInteractiveButtons(
    recipientId: string,
    body: string,
    buttons: InteractiveButton[]
  ): Promise<void> {
    this.sentButtons.push({ recipientId, body, buttons });
  }
  override async acknowledgeCallback(): Promise<void> {}
  override async sendTyping(): Promise<void> {}
}

function postTg(payload: unknown) {
  return new Request("https://kinbrain.test/webhook/telegram", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-telegram-bot-api-secret-token": SECRET,
    },
    body: JSON.stringify(payload),
  });
}

async function seedHousehold(familyId: string) {
  await putRoutingMembership(testEnv, telegramRoutingKey(8101), {
    familyId,
    role: "admin",
    status: "active",
    label: "Rob",
  });
  const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(familyId));
  await stub.registerRecipient(
    {
      channel: "telegram",
      recipientId: "8101",
      name: "Rob",
      role: "admin",
      personId: "person:rob",
    },
    "Europe/London"
  );
  return stub;
}

async function sendTextMsg(
  app: ReturnType<typeof createApp>,
  text: string,
  msgId: number
) {
  const ctx = createExecutionContext();
  const res = await app.fetch(
    postTg({
      message: {
        message_id: msgId,
        from: { id: 8101, first_name: "Rob" },
        chat: { id: 8101 },
        date: 1796284800 + msgId,
        text,
      },
    }),
    testEnv,
    ctx
  );
  expect(res.status).toBe(200);
  await waitOnExecutionContext(ctx);
}

beforeEach(async () => {});

afterEach(async () => {
  await reset();
});

describe("Task 4: Zero-token /shop command, Telegram menu & MCP shopping tools", () => {
  it("handles /shop, /shop add, /shop bought, /shop done, /shop clear zero-token and updates /help + TELEGRAM_BOT_COMMANDS", async () => {
    await seedHousehold("family-shop-cmd");

    let agentCalls = 0;
    const stubAgent: KinbrainAgent = {
      async run() {
        agentCalls++;
        return {
          replyText: "LLM should not be called for /shop",
          stagedProposals: [],
          committedLowStakes: [],
          toolCallsUsed: [],
        };
      },
    };
    const adapter = new RecordingTelegramAdapter();
    const app = createApp({ telegramAdapter: adapter, agent: stubAgent });

    // 1. /shop on empty list
    await sendTextMsg(app, "/shop", 1);
    expect(adapter.sentTexts.at(-1)?.body).toBe("Shopping list is empty.");

    // 2. /shop add Whole milk, Apples -> zero-token add, grouped by aisle in /shop
    await sendTextMsg(app, "/shop add Whole milk, Apples", 2);
    const addReply = adapter.sentTexts.at(-1)?.body ?? "";
    expect(addReply).toContain("Whole milk");
    expect(addReply).toContain("Apples");

    await sendTextMsg(app, "/shop", 3);
    const listReply = adapter.sentTexts.at(-1)?.body ?? "";
    expect(listReply).toContain("**Produce**");
    expect(listReply).toContain("• Apples");
    expect(listReply).toContain("**Dairy & Eggs**");
    expect(listReply).toContain("• Whole milk");
    expect(listReply.indexOf("Produce")).toBeLessThan(listReply.indexOf("Dairy & Eggs"));

    // 3. /shop bought milk & /shop done apples & /shop bought nonexistent
    await sendTextMsg(app, "/shop bought milk", 4);
    expect(adapter.sentTexts.at(-1)?.body).toContain("Whole milk");

    await sendTextMsg(app, "/shop done apples", 5);
    expect(adapter.sentTexts.at(-1)?.body).toContain("Apples");

    await sendTextMsg(app, "/shop bought dragonfruit", 6);
    expect(adapter.sentTexts.at(-1)?.body.toLowerCase()).toContain("dragonfruit");

    await sendTextMsg(app, "/shop", 7);
    expect(adapter.sentTexts.at(-1)?.body).toBe("Shopping list is empty.");

    // 4. /shop clear clears bought items and reports count; second clear says nothing to clear
    await sendTextMsg(app, "/shop clear", 8);
    expect(adapter.sentTexts.at(-1)?.body).toContain("2");

    await sendTextMsg(app, "/shop clear", 9);
    expect(adapter.sentTexts.at(-1)?.body.toLowerCase()).toContain("nothing");

    // 5. /help mentions /shop, and TELEGRAM_BOT_COMMANDS includes shop
    await sendTextMsg(app, "/help", 10);
    expect(adapter.sentTexts.at(-1)?.body).toContain("/shop");

    expect(agentCalls).toBe(0);
    expect(TELEGRAM_BOT_COMMANDS).toContainEqual({
      command: "shop",
      description: "View & update the household shopping list",
    });
  });

  it("exposes list_shopping to read MCP tokens, manage_shopping to read-write MCP tokens, removes shopping Item from commit_low_stakes, and records audit logs", async () => {
    const familyA = "family-shop-mcp-a";
    const familyB = "family-shop-mcp-b";
    const stubA = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(familyA));
    const stubB = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(familyB));

    await stubB.upsertShoppingItem({
      name: "Secret Neighbour Truffles",
      nowIso: "2026-12-10T09:00:00Z",
    });

    const readToken = await mintMcpToken(testEnv, {
      familyId: familyA,
      label: "Cursor Read",
      scope: "read",
      createdBy: "Rob",
    });
    const rwToken = await mintMcpToken(testEnv, {
      familyId: familyA,
      label: "Antigravity RW",
      scope: "read-write",
      createdBy: "Rob",
    });

    const app = createApp();
    const mcpPost = (token: string, body: unknown) =>
      app.fetch(
        new Request("https://kinbrain.test/mcp", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(body),
        }),
        testEnv
      );

    // 1. read token: lists list_shopping, excludes manage_shopping, commit_low_stakes omits 'shopping Item'
    const readListRes = await mcpPost(readToken.token, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
    });
    expect(readListRes.status).toBe(200);
    const readListJson = (await readListRes.json()) as {
      result: { tools: Array<{ name: string; description: string }> };
    };
    const readNames = readListJson.result.tools.map((t) => t.name);
    expect(readNames).toContain("list_shopping");
    expect(readNames).not.toContain("manage_shopping");

    // Calling manage_shopping with read-only token must fail with -32003
    const deniedRes = await mcpPost(readToken.token, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "manage_shopping",
        arguments: {
          ops: [{ op: "add", name: "Oat milk" }],
        },
      },
    });
    const deniedJson = (await deniedRes.json()) as {
      error?: { code: number; message: string };
    };
    expect(deniedJson.error?.code).toBe(-32003);

    // 2. read-write token: lists manage_shopping and commit_low_stakes omits 'shopping Item'
    const rwListRes = await mcpPost(rwToken.token, {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/list",
    });
    const rwListJson = (await rwListRes.json()) as {
      result: { tools: Array<{ name: string; description: string }> };
    };
    const rwNames = rwListJson.result.tools.map((t) => t.name);
    expect(rwNames).toContain("list_shopping");
    expect(rwNames).toContain("manage_shopping");

    const commitDesc = rwListJson.result.tools.find((t) => t.name === "commit_low_stakes")?.description ?? "";
    expect(commitDesc).not.toContain("shopping Item");

    // 3. manage_shopping adds items and returns batch result + remainingOpen
    const addCallRes = await mcpPost(rwToken.token, {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "manage_shopping",
        arguments: {
          ops: [
            { op: "add", name: "Whole milk", quantity: "2L" },
            { op: "add", name: "Apples" },
          ],
        },
      },
    });
    const addCallJson = (await addCallRes.json()) as {
      result: { content: Array<{ text: string }>; isError?: boolean };
    };
    expect(addCallJson.result.isError).not.toBe(true);
    const addPayload = JSON.parse(addCallJson.result.content[0]!.text) as {
      ok: boolean;
      added: Array<{ name: string }>;
      remainingOpen: string[];
    };
    expect(addPayload.ok).toBe(true);
    expect(addPayload.added.map((i) => i.name)).toEqual(["Whole milk", "Apples"]);
    expect(addPayload.remainingOpen).toEqual(["Apples", "Whole milk"]);

    // 4. list_shopping with read token returns Family A items only
    const listCallRes = await mcpPost(readToken.token, {
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: {
        name: "list_shopping",
        arguments: { status: "open" },
      },
    });
    const listCallJson = (await listCallRes.json()) as {
      result: { content: Array<{ text: string }>; isError?: boolean };
    };
    expect(listCallJson.result.isError).not.toBe(true);
    const listPayload = JSON.parse(listCallJson.result.content[0]!.text) as {
      open: Array<{ name: string }>;
      bought: Array<{ name: string }>;
    };
    expect(listPayload.open.map((i) => i.name)).toEqual(["Apples", "Whole milk"]);
    expect(listCallJson.result.content[0]!.text).not.toContain("Secret Neighbour Truffles");

    // 5. manage_shopping buy + verify audit_log recorded
    const buyCallRes = await mcpPost(rwToken.token, {
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: {
        name: "manage_shopping",
        arguments: {
          ops: [{ op: "buy", name: "milk" }],
        },
      },
    });
    const buyPayload = JSON.parse(
      ((await buyCallRes.json()) as { result: { content: Array<{ text: string }> } }).result.content[0]!.text
    ) as {
      bought: Array<{ name: string }>;
      remainingOpen: string[];
    };
    expect(buyPayload.bought.map((i) => i.name)).toEqual(["Whole milk"]);
    expect(buyPayload.remainingOpen).toEqual(["Apples"]);

    // Audit log check via query_sql
    const auditRes = await mcpPost(readToken.token, {
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: {
        name: "query_sql",
        arguments: {
          sql: "SELECT actor, action FROM audit_log WHERE action = 'mcp_manage_shopping' ORDER BY created_at DESC",
        },
      },
    });
    const auditText = ((await auditRes.json()) as { result: { content: Array<{ text: string }> } }).result.content[0]!.text;
    expect(auditText).toContain("mcp_manage_shopping");
    expect(auditText).toContain("mcp:Antigravity RW");

    // 6. propose_high_stakes defaults omitted node type to Asset (not Item) and rejects explicit Item
    const omittedTypeRes = await mcpPost(rwToken.token, {
      jsonrpc: "2.0",
      id: 8,
      method: "tools/call",
      params: {
        name: "propose_high_stakes",
        arguments: {
          summary: "Save bike helmet asset",
          reason: "Durable household kit",
          nodes: [{ id: "asset:bike-helmet", label: "Bike helmet" }],
        },
      },
    });
    const omittedTypeJson = (await omittedTypeRes.json()) as {
      result: { content: Array<{ text: string }>; isError?: boolean };
    };
    expect(omittedTypeJson.result.isError).not.toBe(true);
    const omittedPayload = JSON.parse(omittedTypeJson.result.content[0]!.text) as {
      ok: boolean;
      actionId: string;
    };
    expect(omittedPayload.ok).toBe(true);
    const pending = await stubA.listPendingStagedActions();
    const stagedAsset = pending.find((s) => s.id === omittedPayload.actionId);
    expect(stagedAsset?.payload.nodes[0]?.type).toBe("Asset");

    const explicitItemRes = await mcpPost(rwToken.token, {
      jsonrpc: "2.0",
      id: 9,
      method: "tools/call",
      params: {
        name: "commit_low_stakes",
        arguments: {
          summary: "Retired item node",
          nodes: [{ id: "item:milk", type: "Item", label: "Milk" }],
        },
      },
    });
    const explicitItemJson = (await explicitItemRes.json()) as {
      result: { content: Array<{ text: string }>; isError?: boolean };
    };
    expect(explicitItemJson.result.isError).toBe(true);
    expect(explicitItemJson.result.content[0]!.text).toContain("manage_shopping");
  });
});
