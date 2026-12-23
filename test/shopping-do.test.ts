import { reset, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";

afterEach(async () => {
  await reset();
});

describe("KinbrainDO Shopping Schema, CRUD/Batch/Undo, Staging, Migration & Briefing", () => {
  it("1. handles CRUD, normalized deduplication, bought transition, and reopening", async () => {
    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName("shop-crud-1"));

    const created = await stub.upsertShoppingItem({
      name: "Whole milk",
      quantity: "2L",
      actor: "Rob",
      nowIso: "2037-12-10T08:00:00Z",
    });
    expect(created.action).toBe("created");
    expect(created.item).toMatchObject({
      id: "shop:whole-milk",
      name: "Whole milk",
      normalized_name: "whole milk",
      quantity: "2L",
      category: "dairy",
      status: "open",
      added_by: "Rob",
      bought_at: null,
      bought_by: null,
    });

    const initialList = await stub.listShopping();
    expect(initialList.open).toHaveLength(1);
    expect(initialList.bought).toHaveLength(0);
    expect(initialList.history.some((h) => h.normalized_name === "whole milk")).toBe(true);
    const initialBuyCount =
      initialList.history.find((h) => h.normalized_name === "whole milk")?.buy_count ?? 0;

    // Deduplicate on normalized_name and update explicit fields without losing quantity
    const updated = await stub.upsertShoppingItem({
      name: "  whole   milk ",
      notes: "Organic if possible",
      actor: "Poppy",
      nowIso: "2037-12-10T08:30:00Z",
    });
    expect(updated.action).toBe("updated");
    expect(updated.item.id).toBe("shop:whole-milk");
    expect(updated.item.quantity).toBe("2L");
    expect(updated.item.notes).toBe("Organic if possible");
    expect((await stub.listShopping()).open).toHaveLength(1);

    // Tick off as bought -> sets bought_at/bought_by and increments shopping_history.buy_count
    const ticked = await stub.updateShoppingItem(
      "shop:whole-milk",
      { status: "bought" },
      "Poppy",
      "2037-12-10T09:00:00Z"
    );
    expect(ticked.ok).toBe(true);
    if (ticked.ok) {
      expect(ticked.item.status).toBe("bought");
      expect(ticked.item.bought_at).toBe("2037-12-10T09:00:00Z");
      expect(ticked.item.bought_by).toBe("Poppy");
    }

    const afterBuy = await stub.listShopping();
    expect(afterBuy.open).toHaveLength(0);
    expect(afterBuy.bought).toHaveLength(1);
    const boughtHist = afterBuy.history.find((h) => h.normalized_name === "whole milk");
    expect(boughtHist?.buy_count).toBe(initialBuyCount + 1);
    expect(boughtHist?.last_bought_at).toBe("2037-12-10T09:00:00Z");

    // Re-adding a bought item re-opens the exact same row
    const reopened = await stub.upsertShoppingItem({
      name: "Whole milk",
      actor: "Rob",
      nowIso: "2037-12-10T10:00:00Z",
    });
    expect(reopened.action).toBe("reopened");
    expect(reopened.item.id).toBe("shop:whole-milk");
    expect(reopened.item.status).toBe("open");
    expect(reopened.item.bought_at).toBeNull();
    expect(reopened.item.bought_by).toBeNull();

    // Delete item
    expect(await stub.deleteShoppingItem("shop:whole-milk")).toEqual({ deleted: true });
    expect(await stub.deleteShoppingItem("shop:whole-milk")).toEqual({ deleted: false });
  });

  it("2. remembers custom aisle overrides in shopping_history across clear_bought", async () => {
    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName("shop-aisle-mem"));

    const added = await stub.upsertShoppingItem({
      name: "Oat milk",
      quantity: "1L",
      nowIso: "2037-12-10T08:00:00Z",
    });
    expect(added.item.category).toBe("dairy");

    const overridden = await stub.updateShoppingItem(
      added.item.id,
      { category: "drinks", status: "bought" },
      "Rob",
      "2037-12-10T09:00:00Z"
    );
    expect(overridden.ok).toBe(true);

    const cleared = await stub.clearBoughtShoppingItems();
    expect(cleared).toEqual({ deletedCount: 1 });

    const afterClear = await stub.listShopping();
    expect(afterClear.open).toHaveLength(0);
    expect(afterClear.bought).toHaveLength(0);
    expect(
      afterClear.history.find((h) => h.normalized_name === "oat milk")
    ).toMatchObject({
      category: "drinks",
      default_quantity: "1L",
    });

    // Re-adding without explicit category or quantity inherits remembered aisle and preserves default_quantity
    const readded = await stub.upsertShoppingItem({
      name: "Oat milk",
      nowIso: "2037-12-10T12:00:00Z",
    });
    expect(readded.action).toBe("created");
    expect(readded.item.category).toBe("drinks");
    expect(
      (await stub.listShopping()).history.find((h) => h.normalized_name === "oat milk")
        ?.default_quantity
    ).toBe("1L");
  });

  it("3. returns a clean conflict error on rename collision without throwing SQLite UNIQUE error", async () => {
    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName("shop-conflict"));

    await stub.upsertShoppingItem({ name: "Milk" });
    await stub.upsertShoppingItem({ name: "Bread" });

    const conflict = await stub.updateShoppingItem("shop:bread", { name: "  milk! " });
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) {
      expect(conflict.code).toBe("conflict");
      expect(conflict.error).toMatch(/milk/i);
    }

    const notFound = await stub.updateShoppingItem("shop:missing", { name: "Eggs" });
    expect(notFound.ok).toBe(false);
    if (!notFound.ok) {
      expect(notFound.code).toBe("not_found");
    }

    // Batch update also records conflict cleanly without aborting remaining ops
    const batch = await stub.applyShoppingOps([
      { op: "update", id: "shop:bread", name: "Milk" },
      { op: "add", name: "Eggs", quantity: "6" },
    ]);
    expect(batch.conflicts).toHaveLength(1);
    expect(batch.added.map((i) => i.name)).toEqual(["Eggs"]);
  });

  it("4. runs batch ops (fuzzy buy, missing/empty notFound, record_history, clear_bought) and supports atomic undoMutation", async () => {
    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName("shop-batch-undo"));

    await stub.upsertShoppingItem({ name: "Whole milk", quantity: "2L", nowIso: "2037-12-09T10:00:00Z" });
    await stub.upsertShoppingItem({ name: "Butter", nowIso: "2037-12-09T10:00:00Z" });
    await stub.upsertShoppingItem({ name: "Steak", nowIso: "2037-12-09T10:00:00Z" });
    const oldEggs = await stub.upsertShoppingItem({ name: "Old eggs", nowIso: "2037-12-09T10:00:00Z" });
    await stub.updateShoppingItem(oldEggs.item.id, { status: "bought" }, "Rob", "2037-12-09T11:00:00Z");

    const commitRes = await stub.commitShoppingOpsWithUndo({
      summary: "Supermarket shop",
      actor: "Rob",
      nowIso: "2037-12-10T11:00:00Z",
      ops: [
        { op: "add", name: "Apples", quantity: "6" },
        { op: "buy", name: "milk" }, // unambiguous word-boundary match -> Whole milk
        { op: "buy", name: "tea" }, // must NOT substring-match "Steak"
        { op: "buy", name: "nonexistent" },
        { op: "buy" }, // empty buy op guard
        { op: "unbuy" }, // empty unbuy op guard
        { op: "remove" }, // empty remove op guard
        { op: "remove", name: "Butter" },
        { op: "record_history", name: "Sourdough loaf", category: "bakery", quantity: "1" },
        { op: "clear_bought" }, // clears both Old eggs and newly bought Whole milk
      ],
    });

    expect(commitRes.mutationId).toBeTruthy();
    expect(commitRes.added.map((i) => i.name)).toEqual(["Apples"]);
    expect(commitRes.bought.map((i) => i.id)).toEqual(["shop:whole-milk"]);
    expect(commitRes.removed).toEqual(["shop:butter"]);
    expect(commitRes.historyRecorded).toEqual(["Sourdough loaf"]);
    expect(commitRes.clearedCount).toBe(2);
    expect(commitRes.notFound).toContain("tea");
    expect(commitRes.notFound).toContain("nonexistent");
    expect(commitRes.notFound).toHaveLength(5);

    const midList = await stub.listShopping();
    expect(midList.open.map((i) => i.name).sort()).toEqual(["Apples", "Steak"]);
    expect(midList.bought).toHaveLength(0);
    expect(
      midList.history.find((h) => h.normalized_name === "sourdough loaf")
    ).toMatchObject({
      category: "bakery",
      default_quantity: "1",
      buy_count: 1,
    });

    // Undo restores exact prior state (deletes Apples, restores Whole milk & Butter as open, Old eggs as bought)
    const undoRes = await stub.undoMutation(commitRes.mutationId, "Rob");
    expect(undoRes.status).toBe("undone");

    const restored = await stub.listShopping();
    expect(restored.open.map((i) => i.id).sort()).toEqual([
      "shop:butter",
      "shop:steak",
      "shop:whole-milk",
    ]);
    expect(restored.bought.map((i) => i.id)).toEqual(["shop:old-eggs"]);

    // Ambiguous fuzzy buy must go to notFound and leave both open
    await stub.upsertShoppingItem({ name: "Oat milk" });
    const ambigRes = await stub.applyShoppingOps([{ op: "buy", name: "milk" }]);
    expect(ambigRes.bought).toHaveLength(0);
    expect(ambigRes.notFound).toEqual(["milk"]);

    // Unbuy test
    await stub.applyShoppingOps([{ op: "buy", id: "shop:steak" }]);
    const unbuyRes = await stub.applyShoppingOps([{ op: "unbuy", name: "Steak" }]);
    expect(unbuyRes.unbought.map((i) => i.id)).toEqual(["shop:steak"]);
    expect((await stub.listShopping()).open.some((i) => i.id === "shop:steak")).toBe(true);
  });

  it("5. commits staged shoppingProposals via confirmStagedAction", async () => {
    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName("shop-staged"));

    const staged = await stub.stageAction("Rob", {
      summary: "Add Coffee to shopping list",
      stakes: "high",
      reason: "Strict approval mode",
      senderName: "Rob",
      nodes: [],
      edges: [],
      shoppingProposals: [
        { op: "add", name: "Coffee", quantity: "1 bag", notes: "Whole beans" },
      ],
    });

    expect((await stub.listShopping()).open).toHaveLength(0);

    const confirmed = await stub.confirmStagedAction(staged.id);
    expect(confirmed.status).toBe("confirmed");

    const after = await stub.listShopping();
    expect(after.open).toHaveLength(1);
    expect(after.open[0]).toMatchObject({
      id: "shop:coffee",
      name: "Coffee",
      quantity: "1 bag",
      notes: "Whole beans",
      category: "drinks",
      status: "open",
    });
  });

  it("6. migrates legacy Item graph nodes to shopping_items and converts REQUIRES-linked kit Items to Asset idempotently", async () => {
    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName("shop-legacy-mig"));

    await stub.commitMutation({
      nodes: [
        {
          id: "item:milk",
          type: "Item",
          label: "Milk",
          props: { quantity: "2L", notes: "Semi-skimmed" },
        },
        {
          id: "item:old-bread",
          type: "Item",
          label: "Old bread",
          props: { status: "bought" },
        },
        {
          id: "item:archived-tea",
          type: "Item",
          label: "Tea",
          props: { archived: true },
        },
        {
          id: "item:pe-kit",
          type: "Item",
          label: "PE kit",
          props: {},
        },
        {
          id: "item:goggles",
          type: "Item",
          label: "Swimming goggles",
          props: {},
        },
        {
          id: "item:boots",
          type: "Item",
          label: "Football boots",
          props: {},
        },
        {
          id: "event:match",
          type: "Event",
          label: "Saturday Match",
          props: {},
        },
      ],
      edges: [
        {
          source_id: "event:match",
          target_id: "item:boots",
          relation: "REQUIRES",
          props: {},
        },
      ],
    });

    await stub.upsertCalendarEvent({
      id: "cal:pe-day",
      kind: "routine",
      title: "PE Day",
      start_at: "2037-12-10T09:00:00Z",
      links: [{ node_id: "item:pe-kit", relation: "REQUIRES" }],
    });

    await stub.applyTodoOps(
      [
        {
          op: "upsert",
          id: "todo:pack-swim-bag",
          title: "Pack swim bag",
          links: [{ node_id: "item:goggles", relation: "REQUIRES" }],
        },
      ],
      { actorName: "Rob" }
    );

    const mig1 = await stub.runLegacyShoppingMigrationForTest();
    expect(mig1.alreadyMigrated).toBe(false);
    expect(mig1.convertedToAsset).toBe(3);
    expect(mig1.migratedToShopping).toBe(1);
    expect(mig1.deletedItems).toBe(3);

    // 0 Item nodes remain in nodes
    const snapshot = await stub.getGraphSnapshot();
    expect(snapshot.nodes.filter((n) => n.type === "Item")).toHaveLength(0);

    // Kit items converted to Asset with IDs and links intact
    expect((await stub.getNodeById("item:pe-kit"))?.type).toBe("Asset");
    expect((await stub.getNodeById("item:goggles"))?.type).toBe("Asset");
    expect((await stub.getNodeById("item:boots"))?.type).toBe("Asset");

    const cal = await stub.getCalendarEventById("cal:pe-day");
    expect(cal?.links.find((l) => l.node_id === "item:pe-kit")?.node_label).toBe("PE kit");
    const todo = await stub.getTodoById("todo:pack-swim-bag");
    expect(todo?.links.find((l) => l.node_id === "item:goggles")?.node_label).toBe(
      "Swimming goggles"
    );
    expect(
      snapshot.edges.some(
        (e) =>
          e.source_id === "event:match" &&
          e.target_id === "item:boots" &&
          e.relation === "REQUIRES"
      )
    ).toBe(true);

    // Only open shopping Item migrated to shopping_items
    const shop = await stub.listShopping();
    expect(shop.open).toHaveLength(1);
    expect(shop.open[0]).toMatchObject({
      id: "shop:milk",
      name: "Milk",
      quantity: "2L",
      notes: "Semi-skimmed",
      category: "dairy",
      status: "open",
    });
    expect(shop.history.some((h) => h.normalized_name === "milk")).toBe(true);

    // Re-running migration is idempotent
    const mig2 = await stub.ensureLegacyShoppingMigrated();
    expect(mig2.alreadyMigrated).toBe(true);
    expect((await stub.listShopping()).open).toHaveLength(1);

    // Even if the KV flag is absent, re-running is SQL-idempotent
    await runInDurableObject(stub, async (_instance, state) => {
      await state.storage.delete("migrated_shopping_items_v1");
    });
    const mig3 = await stub.ensureLegacyShoppingMigrated();
    expect(mig3.alreadyMigrated).toBe(false);
    expect((await stub.listShopping()).open).toHaveLength(1);
  });

  it("7. renders formatted open shopping_items in morning briefing (supermarket order, excludes bought)", async () => {
    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName("shop-briefing"));

    await stub.upsertShoppingItem({ name: "Whole milk", quantity: "2L" });
    await stub.upsertShoppingItem({ name: "Apples" });
    const coffee = await stub.upsertShoppingItem({ name: "Coffee" });
    await stub.updateShoppingItem(coffee.item.id, { status: "bought" });

    const briefing = await stub.buildDailyBriefing(
      "2037-12-10T07:30:00Z",
      { name: "Robin" },
      { headsUp: "none" }
    );
    expect(briefing).toContain("Shopping: Apples, Whole milk (2L)");
    expect(briefing).not.toContain("Coffee");
  });

  it("8. clears shopping_items, shopping_history, and migrated_shopping_items_v1 in wipeHouseholdData", async () => {
    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName("shop-wipe"));

    await stub.upsertShoppingItem({ name: "Whole milk", quantity: "2L" });
    await stub.applyShoppingOps([
      { op: "record_history", name: "Sourdough loaf", category: "bakery", quantity: "1" },
    ]);

    const migFlagBefore = await runInDurableObject(stub, async (_instance, state) => {
      return state.storage.get<boolean>("migrated_shopping_items_v1");
    });
    expect(migFlagBefore).toBe(true);

    const wiped = await stub.wipeHouseholdData();
    expect(wiped.tablesCleared).toBeGreaterThanOrEqual(22);

    const afterWipe = await stub.listShopping();
    expect(afterWipe.open).toHaveLength(0);
    expect(afterWipe.bought).toHaveLength(0);
    expect(afterWipe.history).toHaveLength(0);

    const migFlagAfter = await runInDurableObject(stub, async (_instance, state) => {
      return state.storage.get<boolean>("migrated_shopping_items_v1");
    });
    expect(migFlagAfter).toBeUndefined();
  });

  it("9. applyConsolidation ignores retired type: 'Item' in durableFacts so no Item node is persisted", async () => {
    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName("shop-consolidation-no-item"));

    const res = await stub.applyConsolidation(
      {
        summary: "Discussed bike helmet and groceries.",
        topics: ["shopping", "kit"],
        updatedHouseholdProfile: "",
        durableFacts: [
          {
            id: "item:oat-milk",
            type: "Item",
            label: "Oat milk",
            attributes: [{ key: "quantity", value: "1L" }],
          },
          {
            id: "asset:bike-helmet",
            type: "Asset",
            label: "Leo's bike helmet",
            attributes: [{ key: "size", value: "S" }],
          },
        ],
        edges: [
          {
            source_id: "person:leo",
            target_id: "item:oat-milk",
            relation: "RELATED_TO",
            attributes: [],
          },
        ],
        missedCalendarItems: [],
        missedTodoItems: [],
      },
      { sourceId: "ep:test-1", nowIso: "2037-12-10T10:00:00Z" }
    );

    expect(res.factsSaved).toBe(1);
    const snap = await stub.getGraphSnapshot();
    expect(snap.nodes.filter((n) => n.type === "Item")).toHaveLength(0);
    expect(snap.nodes.some((n) => n.id === "asset:bike-helmet" && n.type === "Asset")).toBe(true);
    expect(snap.edges.some((e) => e.target_id === "item:oat-milk")).toBe(false);
    expect((await stub.listShopping()).open).toHaveLength(0);
  });

  it("10. buy matches exact singular/plural variant ('Eggs') before phrase-boundary match ('Egg noodles')", async () => {
    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName("shop-buy-variant-priority"));

    await stub.upsertShoppingItem({ name: "Eggs", nowIso: "2037-12-10T08:00:00Z" });
    await stub.upsertShoppingItem({ name: "Egg noodles", nowIso: "2037-12-10T08:05:00Z" });

    const res = await stub.applyShoppingOps(
      [{ op: "buy", name: "egg" }],
      { actor: "Rob", nowIso: "2037-12-10T09:00:00Z" }
    );

    expect(res.bought.map((i) => i.name)).toEqual(["Eggs"]);
    expect(res.notFound).toEqual([]);

    const after = await stub.listShopping();
    expect(after.bought.map((i) => i.name)).toEqual(["Eggs"]);
    expect(after.open.map((i) => i.name)).toEqual(["Egg noodles"]);
  });

  it("11. legacy migration preserves earlier quantity and notes when a colliding Item node omits them", async () => {
    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName("shop-legacy-collision"));

    await stub.commitMutation({
      nodes: [
        {
          id: "item:whole-milk-a",
          type: "Item",
          label: "Whole milk",
          props: { quantity: "2L", notes: "Organic", category: "dairy" },
        },
        {
          id: "item:whole-milk-b",
          type: "Item",
          label: "  whole   milk ",
          props: {},
        },
      ],
      edges: [],
    });

    const mig = await stub.runLegacyShoppingMigrationForTest();
    expect(mig.migratedToShopping).toBe(2);

    const shop = await stub.listShopping();
    expect(shop.open).toHaveLength(1);
    expect(shop.open[0]).toMatchObject({
      quantity: "2L",
      notes: "Organic",
      category: "dairy",
    });
  });
});
