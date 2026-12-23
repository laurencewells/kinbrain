import { env, reset } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import type { KinbrainEnv } from "../src/env";
import { createApp } from "../src/index";
import { mintMcpToken } from "../src/mcp/tokens";

const testEnv = env as unknown as KinbrainEnv;

afterEach(async () => {
  await reset();
});

describe("MCP list_mistake_reports", () => {
  it("lists the household's own reports to a read token, and nothing from another household", async () => {
    const a = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("mcp-mistakes-a"));
    const b = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("mcp-mistakes-b"));
    await a.createMistakeReport({ reporterId: "telegram:1", reporterName: "Viv", source: "chat", comment: "wrong day for swimming" });
    await b.createMistakeReport({ reporterId: "telegram:2", reporterName: "Neighbour", source: "chat", comment: "secret neighbour report" });
    const { token } = await mintMcpToken(testEnv, { familyId: "mcp-mistakes-a", label: "review", scope: "read", createdBy: "Viv" });
    const app = createApp();
    const post = (body: unknown) =>
      app.fetch(
        new Request("https://kinbrain.test/mcp", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify(body),
        }),
        testEnv
      );

    const list = (await (await post({ jsonrpc: "2.0", id: 1, method: "tools/list" })).json()) as {
      result: { tools: Array<{ name: string }> };
    };
    expect(list.result.tools.map((t) => t.name)).toContain("list_mistake_reports");

    const called = (await (
      await post({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "list_mistake_reports", arguments: { status: "open" } } })
    ).json()) as { result: { content: Array<{ text: string }> } };
    const text = called.result.content[0]!.text;
    expect(text).toContain("wrong day for swimming");
    expect(text).not.toContain("secret neighbour report");
  });
});
