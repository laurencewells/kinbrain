import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { buildGraphShellTools, type AgentToolState } from "../src/ai/tools";
import { isOnShoppingList } from "../src/graph/hygiene";
import type { KinbrainEnv } from "../src/env";
import type { NodeProps } from "../src/graph/types";

const testEnv: KinbrainEnv = env;
const TOOL_CTX = { toolCallId: "tc", messages: [], context: {} };

afterEach(async () => {
  await reset();
});

async function setup(name: string) {
  const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(name));
  await stub.upsertShoppingItem({ name: "Milk", nowIso: "2037-12-06T08:00:00Z" });
  await stub.upsertShoppingItem({ name: "Bread", nowIso: "2037-12-06T08:05:00Z" });
  const state: AgentToolState = { stagedProposals: [], committedLowStakes: [], toolCallsUsed: [], multimodalDocReads: 0 };
  const tools = buildGraphShellTools({
    familyId: name,
    stub,
    env: testEnv,
    messageId: "m-1",
    senderId: "u-1",
    senderName: "Robin",
    timestamp: "2037-12-06T09:00:00Z",
    approvalMode: "smart",
    state,
  });
  return { stub, state, tools };
}

describe("isOnShoppingList", () => {
  it("drops bought and archived items", () => {
    const item = (props: NodeProps) => ({ id: "item:x", type: "Item" as const, label: "X", props, source_msg_id: null, updated_at: "" });
    expect(isOnShoppingList(item({}))).toBe(true);
    expect(isOnShoppingList(item({ status: "needed" }))).toBe(true);
    expect(isOnShoppingList(item({ status: "bought" }))).toBe(false);
    expect(isOnShoppingList(item({ archived: true }))).toBe(false);
  });
});

describe("ticking off the shopping list", () => {
  it("bought items leave the briefing and the list the agent reads", async () => {
    const { stub, state, tools } = await setup("shop-bought");
    const res = (await tools.manage_shopping.execute!(
      { ops: [{ op: "buy", name: "Milk" }] },
      TOOL_CTX
    )) as {
      ok: boolean;
      bought: Array<{ name: string }>;
      remainingOpen: string[];
    };
    expect(res.ok).toBe(true);
    expect(res.bought.map((i) => i.name)).toEqual(["Milk"]);
    expect(res.remainingOpen).toEqual(["Bread"]);
    expect(state.committedLowStakes).toHaveLength(1);

    const listed = (await tools.list_shopping.execute!({ status: "open" }, TOOL_CTX)) as {
      open: Array<{ id: string }>;
    };
    expect(listed.open.map((n) => n.id)).toEqual(["shop:bread"]);

    const briefing = await stub.buildDailyBriefing("2037-12-06T07:30:00Z", { name: "Robin" }, { headsUp: "none" });
    expect(briefing).toContain("Shopping: Bread");
    expect(briefing).not.toContain("Milk");
  });

  it("undo puts a bought item back on the list", async () => {
    const { stub, state, tools } = await setup("shop-undo");
    await tools.manage_shopping.execute!({ ops: [{ op: "buy", name: "Milk" }] }, TOOL_CTX);
    await stub.undoMutation(state.committedLowStakes[0]!.mutationId!);
    const open = (await stub.listShopping({ status: "open" })).open;
    expect(open.some((i) => i.id === "shop:milk")).toBe(true);
  });

  it("reports items not on the open list in notFound", async () => {
    const { tools } = await setup("shop-unknown");
    const res = (await tools.manage_shopping.execute!(
      { ops: [{ op: "buy", name: "Eggs" }] },
      TOOL_CTX
    )) as { ok: boolean; notFound: string[] };
    expect(res.ok).toBe(true);
    expect(res.notFound).toEqual(["Eggs"]);
  });

  it("adding a bought item again puts it back on the list", async () => {
    const { stub, tools } = await setup("shop-readd");
    await tools.manage_shopping.execute!({ ops: [{ op: "buy", name: "Milk" }] }, TOOL_CTX);
    await tools.manage_shopping.execute!(
      { ops: [{ op: "add", name: "Milk" }] },
      TOOL_CTX
    );
    const open = (await stub.listShopping({ status: "open" })).open;
    expect(open.some((i) => i.id === "shop:milk")).toBe(true);
    const briefing = await stub.buildDailyBriefing("2037-12-06T07:30:00Z", { name: "Robin" }, { headsUp: "none" });
    expect(briefing).toMatch(/Shopping: .*Milk/);
  });
});
