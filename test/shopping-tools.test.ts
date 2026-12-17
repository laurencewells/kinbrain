import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { agentSystemPrompt } from "../src/ai/agent";
const AGENT_SYSTEM_PROMPT = agentSystemPrompt();
import { buildKinbrainTools, buildGraphShellTools, type AgentToolState } from "../src/ai/tools";
import type { KinbrainEnv } from "../src/env";
import type { ApprovalMode } from "../src/graph/types";
import type { ShoppingItem } from "../src/shopping/types";
import { imageVisionSkill } from "../src/skills/multimodalMedia";

const testEnv: KinbrainEnv = env;
const TOOL_CTX = { toolCallId: "tc", messages: [], context: {} };

afterEach(async () => {
  await reset();
});

function makeState(): AgentToolState {
  return {
    stagedProposals: [],
    committedLowStakes: [],
    toolCallsUsed: [],
    multimodalDocReads: 0,
  };
}

function makeTools(
  familyId: string,
  options: {
    approvalMode?: ApprovalMode;
    untrustedSource?: boolean;
    forceTodoSuggested?: boolean;
    senderName?: string;
    messageId?: string;
    timestamp?: string;
    state?: AgentToolState;
  } = {}
) {
  const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(familyId));
  const state = options.state ?? makeState();
  const tools = buildGraphShellTools({
    familyId,
    stub,
    env: testEnv,
    messageId: options.messageId ?? "msg-1",
    senderId: "u-robin",
    senderName: options.senderName ?? "Robin",
    timestamp: options.timestamp ?? "2026-12-10T10:00:00Z",
    approvalMode: options.approvalMode ?? "smart",
    ...(options.untrustedSource !== undefined
      ? { untrustedSource: options.untrustedSource }
      : {}),
    ...(options.forceTodoSuggested !== undefined
      ? { forceTodoSuggested: options.forceTodoSuggested }
      : {}),
    state,
  });
  return { stub, state, tools };
}

describe("Shopping agent tools (list_shopping, manage_shopping) & Graph Item retirement", () => {
  it("1. manage_shopping in smart mode auto-commits add + buy + record_history, pushes mutationId onto state.committedLowStakes, supports Undo, and returns remainingOpen", async () => {
    const { stub, state, tools } = makeTools("shop-tools-smart", {
      approvalMode: "smart",
    });

    await stub.upsertShoppingItem({ name: "Bread", nowIso: "2026-12-10T08:00:00Z" });
    await stub.upsertShoppingItem({ name: "Apples", nowIso: "2026-12-10T08:05:00Z" });

    const res = (await tools.manage_shopping.execute!(
      {
        ops: [
          { op: "add", name: "Whole milk", quantity: "2L" },
          { op: "buy", name: "bread" },
          { op: "record_history", name: "Bananas", category: "produce" },
        ],
        summary: "Added Whole milk and ticked off Bread",
      },
      TOOL_CTX
    )) as {
      ok: boolean;
      staged: boolean;
      summary: string;
      added: ShoppingItem[];
      bought: ShoppingItem[];
      historyRecorded: string[];
      notFound: string[];
      remainingOpen: string[];
    };

    expect(res.ok).toBe(true);
    expect(res.staged).toBe(false);
    expect(res.added.map((i) => i.name)).toEqual(["Whole milk"]);
    expect(res.bought.map((i) => i.name)).toEqual(["Bread"]);
    expect(res.historyRecorded).toEqual(["Bananas"]);
    expect(res.notFound).toEqual([]);
    expect(res.remainingOpen.sort()).toEqual(["Apples", "Whole milk"]);

    expect(state.stagedProposals).toHaveLength(0);
    expect(state.committedLowStakes).toHaveLength(1);
    const mutationId = state.committedLowStakes[0]!.mutationId;
    expect(mutationId).toBeTruthy();

    const hist = await stub.listShopping();
    expect(hist.open.map((i) => i.name).sort()).toEqual(["Apples", "Whole milk"]);
    expect(hist.bought.map((i) => i.name)).toEqual(["Bread"]);
    expect(hist.history.some((h) => h.normalized_name === "bananas")).toBe(true);

    // 1-tap Undo reverts shopping_items cleanly
    const undone = await stub.undoMutation(mutationId!, "Robin");
    expect(undone.status).toBe("undone");
    const afterUndo = await stub.listShopping();
    expect(afterUndo.open.map((i) => i.name).sort()).toEqual(["Apples", "Bread"]);
    expect(afterUndo.bought).toHaveLength(0);
  });

  it("2. manage_shopping in strict mode stages a StagedAction with shoppingProposals without mutating shopping_items", async () => {
    const { stub, state, tools } = makeTools("shop-tools-strict", {
      approvalMode: "strict",
    });

    await stub.upsertShoppingItem({ name: "Oranges" });

    const res = (await tools.manage_shopping.execute!(
      {
        ops: [
          { op: "add", name: "Coffee", quantity: "1 bag" },
          { op: "buy", name: "Oranges" },
        ],
        summary: "Add Coffee and tick off Oranges",
      },
      TOOL_CTX
    )) as {
      ok: boolean;
      staged: boolean;
      stagedActionId: string;
      summary: string;
      remainingOpen: string[];
    };

    expect(res.ok).toBe(true);
    expect(res.staged).toBe(true);
    expect(res.stagedActionId).toBeTruthy();
    expect(res.remainingOpen).toEqual(["Oranges"]);

    expect(state.committedLowStakes).toHaveLength(0);
    expect(state.stagedProposals).toHaveLength(1);
    expect(state.stagedProposals[0]!.staged.id).toBe(res.stagedActionId);
    expect(state.stagedProposals[0]!.staged.payload.shoppingProposals).toEqual([
      { op: "add", name: "Coffee", quantity: "1 bag" },
      { op: "buy", name: "Oranges" },
    ]);

    // shopping_items was not mutated yet
    const beforeConfirm = await stub.listShopping();
    expect(beforeConfirm.open.map((i) => i.name)).toEqual(["Oranges"]);
    expect(beforeConfirm.bought).toHaveLength(0);

    // Confirming the staged action applies the shoppingProposals
    await stub.confirmStagedAction(res.stagedActionId);
    const afterConfirm = await stub.listShopping();
    expect(afterConfirm.open.map((i) => i.name)).toEqual(["Coffee"]);
    expect(afterConfirm.bought.map((i) => i.name)).toEqual(["Oranges"]);
  });

  it("3. untrusted email gate (untrustedSource / forceTodoSuggested) stages Confirm/Ignore in BOTH smart and relaxed modes without mutating shopping_items", async () => {
    const cases: Array<{
      id: string;
      approvalMode: ApprovalMode;
      untrustedSource?: boolean;
      forceTodoSuggested?: boolean;
    }> = [
      { id: "shop-untrusted-smart-1", approvalMode: "smart", untrustedSource: true },
      { id: "shop-untrusted-relaxed-1", approvalMode: "relaxed", untrustedSource: true },
      { id: "shop-untrusted-smart-2", approvalMode: "smart", forceTodoSuggested: true },
      { id: "shop-untrusted-relaxed-2", approvalMode: "relaxed", forceTodoSuggested: true },
    ];

    for (const tc of cases) {
      const { stub, state, tools } = makeTools(tc.id, {
        approvalMode: tc.approvalMode,
        untrustedSource: tc.untrustedSource,
        forceTodoSuggested: tc.forceTodoSuggested,
      });

      const res = (await tools.manage_shopping.execute!(
        {
          ops: [{ op: "add", name: "Luxury Hamper" }],
          summary: "Add Luxury Hamper",
        },
        TOOL_CTX
      )) as {
        ok: boolean;
        staged: boolean;
        stagedActionId?: string;
        remainingOpen: string[];
      };

      expect(res.ok).toBe(true);
      expect(res.staged).toBe(true);
      expect(res.stagedActionId).toBeTruthy();
      expect(res.remainingOpen).toEqual([]);
      expect(state.committedLowStakes).toHaveLength(0);
      expect(state.stagedProposals).toHaveLength(1);
      expect(state.stagedProposals[0]!.staged.payload.shoppingProposals).toEqual([
        { op: "add", name: "Luxury Hamper" },
      ]);
      expect((await stub.listShopping()).open).toHaveLength(0);
      expect(await stub.listPendingStagedActions()).toHaveLength(1);
    }
  });

  it("4. partial receipt batch ticks off confident matches, leaves unmatched open items in remainingOpen, records extra items only in shopping_history, and reports notFound", async () => {
    const { stub, state, tools } = makeTools("shop-receipt-partial", {
      approvalMode: "smart",
    });

    await stub.upsertShoppingItem({ name: "Milk", nowIso: "2026-12-10T08:00:00Z" });
    await stub.upsertShoppingItem({ name: "Oranges", nowIso: "2026-12-10T08:05:00Z" });

    const res = (await tools.manage_shopping.execute!(
      {
        ops: [
          { op: "buy", name: "milk" },
          { op: "buy", name: "nonexistent" },
          { op: "record_history", name: "Sourdough loaf", category: "bakery" },
        ],
      },
      TOOL_CTX
    )) as {
      ok: boolean;
      staged: boolean;
      bought: ShoppingItem[];
      historyRecorded: string[];
      notFound: string[];
      remainingOpen: string[];
    };

    expect(res.ok).toBe(true);
    expect(res.staged).toBe(false);
    expect(res.bought.map((i) => i.name)).toEqual(["Milk"]);
    expect(res.remainingOpen).toEqual(["Oranges"]);
    expect(res.historyRecorded).toEqual(["Sourdough loaf"]);
    expect(res.notFound).toEqual(["nonexistent"]);
    expect(state.committedLowStakes).toHaveLength(1);

    const after = await stub.listShopping();
    expect(after.open.map((i) => i.name)).toEqual(["Oranges"]);
    expect(after.bought.map((i) => i.name)).toEqual(["Milk"]);
    expect(
      after.history.find((h) => h.normalized_name === "sourdough loaf")
    ).toMatchObject({
      display_name: "Sourdough loaf",
      category: "bakery",
    });
  });

  it("5. pure record_history batch does not push onto committedLowStakes when shopping_items was not mutated", async () => {
    const { stub, state, tools } = makeTools("shop-pure-history", {
      approvalMode: "smart",
    });

    await stub.upsertShoppingItem({ name: "Apples" });

    const res = (await tools.manage_shopping.execute!(
      {
        ops: [{ op: "record_history", name: "Cheddar cheese", category: "dairy" }],
      },
      TOOL_CTX
    )) as {
      ok: boolean;
      staged: boolean;
      historyRecorded: string[];
      remainingOpen: string[];
    };

    expect(res.ok).toBe(true);
    expect(res.staged).toBe(false);
    expect(res.historyRecorded).toEqual(["Cheddar cheese"]);
    expect(res.remainingOpen).toEqual(["Apples"]);
    expect(state.committedLowStakes).toHaveLength(0);

    const list = await stub.listShopping();
    expect(list.open.map((i) => i.name)).toEqual(["Apples"]);
    expect(list.history.some((h) => h.normalized_name === "cheddar cheese")).toBe(true);
  });

  it("6. remember, commit_low_stakes, propose_high_stakes, manage_todos, and propose_calendar_change reject type: 'Item' cleanly without creating graph nodes", async () => {
    const { stub, state, tools } = makeTools("shop-reject-item", {
      approvalMode: "smart",
    });

    const remRes = (await tools.remember.execute!(
      {
        summary: "Add Milk to shopping list",
        nodes: [{ id: "item:milk", type: "Item", label: "Milk", attributes: [] }],
        edges: [],
      },
      TOOL_CTX
    )) as { ok: boolean; error?: string };
    expect(remRes.ok).toBe(false);
    expect(remRes.error).toContain("manage_shopping");
    expect(remRes.error).toContain("Asset");

    const lowRes = (await tools.commit_low_stakes.execute!(
      {
        summary: "Add Milk",
        nodes: [{ id: "item:milk", type: "Item", label: "Milk", attributes: [] }],
        edges: [],
      },
      TOOL_CTX
    )) as { ok: boolean; error?: string };
    expect(lowRes.ok).toBe(false);
    expect(lowRes.error).toContain("manage_shopping");

    const highRes = (await tools.propose_high_stakes.execute!(
      {
        summary: "Add Goggles",
        reason: "Kit item",
        nodes: [{ id: "item:goggles", type: "Item", label: "Goggles", attributes: [] }],
        edges: [],
      },
      TOOL_CTX
    )) as { ok: boolean; error?: string };
    expect(highRes.ok).toBe(false);
    expect(highRes.error).toContain("Asset");

    const todoRes = (await tools.manage_todos.execute!(
      {
        summary: "Pack goggles",
        reason: "Explicit",
        origin: "explicit",
        operations: [{ op: "upsert", title: "Pack goggles" }],
        nodes: [{ id: "item:goggles", type: "Item", label: "Goggles", attributes: [] }],
      },
      TOOL_CTX
    )) as { ok: boolean; error?: string };
    expect(todoRes.ok).toBe(false);
    expect(todoRes.error).toContain("Asset");

    const calRes = (await tools.propose_calendar_change.execute!(
      {
        summary: "Swim lesson",
        reason: "Schedule",
        operations: [
          {
            op: "upsert",
            kind: "event",
            title: "Swim lesson",
            start_at: "2026-12-15T17:00",
          },
        ],
        nodes: [{ id: "item:goggles", type: "Item", label: "Goggles", attributes: [] }],
      },
      TOOL_CTX
    )) as { ok: boolean; error?: string };
    expect(calRes.ok).toBe(false);
    expect(calRes.error).toContain("Asset");

    const snap = await stub.getGraphSnapshot();
    expect(snap.nodes.filter((n) => n.type === "Item")).toHaveLength(0);
    expect(state.committedLowStakes).toHaveLength(0);
    expect(state.stagedProposals).toHaveLength(0);
  });

  it("7. list_shopping returns open/bought/all items cleanly with zero Item graph nodes, and tool schemas are Gemini-safe", async () => {
    const { stub, tools } = makeTools("shop-list-read", { approvalMode: "smart" });

    await tools.manage_shopping.execute!(
      {
        ops: [
          { op: "add", name: "Milk", quantity: "2L" },
          { op: "add", name: "Apples", quantity: "6" },
          { op: "buy", name: "Apples" },
        ],
      },
      TOOL_CTX
    );

    const openOnly = (await tools.list_shopping.execute!({}, TOOL_CTX)) as {
      count: number;
      open: ShoppingItem[];
      bought: ShoppingItem[];
    };
    expect(openOnly.count).toBe(1);
    expect(openOnly.open.map((i) => i.name)).toEqual(["Milk"]);
    expect(openOnly.bought).toEqual([]);

    const boughtOnly = (await tools.list_shopping.execute!(
      { status: "bought" },
      TOOL_CTX
    )) as { count: number; open: ShoppingItem[]; bought: ShoppingItem[] };
    expect(boughtOnly.count).toBe(1);
    expect(boughtOnly.open).toEqual([]);
    expect(boughtOnly.bought.map((i) => i.name)).toEqual(["Apples"]);

    const allItems = (await tools.list_shopping.execute!(
      { status: "all" },
      TOOL_CTX
    )) as { count: number; open: ShoppingItem[]; bought: ShoppingItem[] };
    expect(allItems.count).toBe(2);
    expect(allItems.open.map((i) => i.name)).toEqual(["Milk"]);
    expect(allItems.bought.map((i) => i.name)).toEqual(["Apples"]);

    // Zero Item nodes in the Knowledge Graph
    const snap = await stub.getGraphSnapshot();
    expect(snap.nodes.filter((n) => n.type === "Item")).toHaveLength(0);
    expect("shopping_list" in tools).toBe(false);

    // Invalid ops fail cleanly before mutating or staging
    const badOp = (await tools.manage_shopping.execute!(
      { ops: [{ op: "buy" }] },
      TOOL_CTX
    )) as { ok: boolean; error?: string };
    expect(badOp.ok).toBe(false);
    expect(badOp.error).toBeTruthy();

    // Gemini-safe Zod schemas (no propertyNames or const)
    const listSchemaJson = JSON.stringify(
      z.toJSONSchema(tools.list_shopping.inputSchema as z.ZodType)
    );
    const manageSchemaJson = JSON.stringify(
      z.toJSONSchema(tools.manage_shopping.inputSchema as z.ZodType)
    );
    expect(listSchemaJson).not.toContain('"propertyNames"');
    expect(listSchemaJson).not.toContain('"const"');
    expect(manageSchemaJson).not.toContain('"propertyNames"');
    expect(manageSchemaJson).not.toContain('"const"');
  });

  it("8. agent system prompt and imageVisionSkill document Asset via REQUIRES, list_shopping/manage_shopping, and receipt reconciliation rules", async () => {
    expect(buildKinbrainTools).toBe(buildGraphShellTools);
    expect(AGENT_SYSTEM_PROMPT).toContain("list_shopping");
    expect(AGENT_SYSTEM_PROMPT).toContain("manage_shopping");
    expect(AGENT_SYSTEM_PROMPT).toContain("Asset");
    expect(AGENT_SYSTEM_PROMPT).toContain("REQUIRES");
    expect(AGENT_SYSTEM_PROMPT).toContain("record_history");
    expect(AGENT_SYSTEM_PROMPT).toContain("remainingOpen");
    expect(AGENT_SYSTEM_PROMPT).not.toContain("shopping_list");
    expect(AGENT_SYSTEM_PROMPT).not.toContain("type Item");

    const parsed = await imageVisionSkill.parse({
      r2Key: "fam/receipt.jpg",
      data: new ArrayBuffer(16),
      mimeType: "image/jpeg",
      filename: "receipt.jpg",
      kind: "image",
      messageId: "msg-rcpt",
      senderName: "Robin",
      timestamp: "2026-12-10T10:00:00Z",
    });
    expect(parsed.extractionHints).toContain("list_shopping");
    expect(parsed.extractionHints).toContain("manage_shopping");
    expect(parsed.extractionHints).toContain("record_history");
  });

  it("9. staging buy/remove by id resolves actual item name (or prettifies slug) and never leaks raw 'shop:' IDs", async () => {
    const { stub, state, tools } = makeTools("shop-staged-id-label", {
      approvalMode: "strict",
    });

    await stub.upsertShoppingItem({ name: "Semi-skimmed milk" });

    const res = (await tools.manage_shopping.execute!(
      {
        ops: [{ op: "buy", id: "shop:semi-skimmed-milk" }],
      },
      TOOL_CTX
    )) as {
      ok: boolean;
      staged: boolean;
      summary: string;
    };

    expect(res.ok).toBe(true);
    expect(res.staged).toBe(true);
    expect(res.summary).toContain("Semi-skimmed milk");
    expect(res.summary).not.toContain("shop:");
    expect(state.stagedProposals[0]!.staged.payload.summary).toContain("Semi-skimmed milk");
    expect(state.stagedProposals[0]!.staged.payload.summary).not.toContain("shop:");

    // Missing id falls back to prettified slug without 'shop:'
    const fallbackRes = (await tools.manage_shopping.execute!(
      {
        ops: [{ op: "remove", id: "shop:oat-milk" }],
      },
      TOOL_CTX
    )) as {
      ok: boolean;
      staged: boolean;
      summary: string;
    };
    expect(fallbackRes.ok).toBe(true);
    expect(fallbackRes.staged).toBe(true);
    expect(fallbackRes.summary).toContain("Oat milk");
    expect(fallbackRes.summary).not.toContain("shop:");
  });
});
