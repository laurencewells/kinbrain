import { describe, expect, it } from "vitest";
import {
  SHOPPING_CATEGORIES,
  SHOPPING_CATEGORY_LABELS,
  SHOPPING_ID_MAX_LEN,
  ShoppingOpSchema,
  buildShoppingItemId,
  normalizeShoppingName,
} from "../src/shopping/types";
import { UK_GROCERY_LEXICON, inferShoppingCategory } from "../src/shopping/categories";
import { formatShoppingBriefingItem, formatShoppingListMessage } from "../src/shopping/format";

describe("shopping domain helpers", () => {
  it("normalizes case, whitespace, and punctuation consistently", () => {
    expect(normalizeShoppingName("  Whole   Milk! ")).toBe("whole milk");
    expect(normalizeShoppingName("Loo-Roll")).toBe("loo roll");
  });

  it("builds shop:<slug> IDs capped at 44 ASCII chars with collision suffix", () => {
    const id = buildShoppingItemId("Extra Virgin Cold Pressed Olive Oil 1 Litre Bottle");
    expect(id.startsWith("shop:")).toBe(true);
    expect(id.length).toBeLessThanOrEqual(SHOPPING_ID_MAX_LEN);
    const second = buildShoppingItemId("Milk", new Set(["shop:milk"]));
    expect(second).not.toBe("shop:milk");
    expect(second.length).toBeLessThanOrEqual(SHOPPING_ID_MAX_LEN);
  });

  it("classifies everyday UK groceries into the 9 supermarket aisles", () => {
    expect(SHOPPING_CATEGORIES).toEqual([
      "produce", "bakery", "dairy", "meat_fish", "pantry",
      "frozen", "drinks", "household", "other",
    ]);
    expect(UK_GROCERY_LEXICON.length).toBeGreaterThanOrEqual(240);
    expect(inferShoppingCategory("courgettes")).toBe("produce");
    expect(inferShoppingCategory("crumpets")).toBe("bakery");
    expect(inferShoppingCategory("semi-skimmed milk")).toBe("dairy");
    expect(inferShoppingCategory("chicken thighs")).toBe("meat_fish");
    expect(inferShoppingCategory("baked beans")).toBe("pantry");
    expect(inferShoppingCategory("frozen peas")).toBe("frozen");
    expect(inferShoppingCategory("oat milk")).toBe("dairy");
    expect(inferShoppingCategory("orange juice")).toBe("drinks");
    expect(inferShoppingCategory("washing-up liquid")).toBe("household");
    expect(inferShoppingCategory("loo roll")).toBe("household");
    expect(inferShoppingCategory("mystery widget")).toBe("other");
  });

  it("formats briefing entries and grouped /shop messages", () => {
    expect(formatShoppingBriefingItem({ name: "Whole milk", quantity: "2L" })).toBe("Whole milk (2L)");
    expect(formatShoppingBriefingItem({ name: "Bananas", quantity: null })).toBe("Bananas");
    expect(formatShoppingListMessage([])).toBe("Shopping list is empty.");
    const msg = formatShoppingListMessage([
      { id: "shop:milk", name: "Whole milk", normalized_name: "whole milk", quantity: "2L", category: "dairy", notes: null, status: "open", added_by: null, bought_at: null, bought_by: null, source_msg_id: null, created_at: "2037-12-10T08:00:00Z", updated_at: "2037-12-10T08:00:00Z" },
      { id: "shop:apples", name: "Apples", normalized_name: "apples", quantity: "6", category: "produce", notes: null, status: "open", added_by: null, bought_at: null, bought_by: null, source_msg_id: null, created_at: "2037-12-10T08:00:00Z", updated_at: "2037-12-10T08:00:00Z" },
    ]);
    expect(msg.indexOf("Produce")).toBeLessThan(msg.indexOf("Dairy & Eggs"));
    expect(msg).toContain("Apples (6)");
    expect(msg).toContain("Whole milk (2L)");
  });
});

describe("shopping domain edge cases and schemas", () => {
  it("exposes labels and lexicon coverage for all 9 categories without duplicates", () => {
    for (const category of SHOPPING_CATEGORIES) {
      expect(SHOPPING_CATEGORY_LABELS[category]).toBeTruthy();
      expect(UK_GROCERY_LEXICON.some((entry) => entry.category === category)).toBe(true);
    }
    const normalizedEntries = UK_GROCERY_LEXICON.map((entry) =>
      normalizeShoppingName(entry.name)
    );
    expect(new Set(normalizedEntries).size).toBe(normalizedEntries.length);
    expect(UK_GROCERY_LEXICON.length).toBeGreaterThanOrEqual(250);
    expect(UK_GROCERY_LEXICON.length).toBeLessThanOrEqual(300);
  });

  it("handles accents, apostrophes, empty IDs, and long-slug collisions", () => {
    expect(normalizeShoppingName("Crème fraîche")).toBe("creme fraiche");
    expect(normalizeShoppingName("Goat's Cheese")).toBe("goats cheese");
    expect(buildShoppingItemId("   !!!   ")).toBe("shop:item");

    const baseName = "Extra Virgin Cold Pressed Olive Oil 1 Litre Bottle";
    const first = buildShoppingItemId(baseName);
    const second = buildShoppingItemId(baseName, new Set([first]));
    const third = buildShoppingItemId(baseName, new Set([first, second]));
    expect(second).not.toBe(first);
    expect(third).not.toBe(second);
    expect(first.length).toBeLessThanOrEqual(SHOPPING_ID_MAX_LEN);
    expect(second.length).toBeLessThanOrEqual(SHOPPING_ID_MAX_LEN);
    expect(third.length).toBeLessThanOrEqual(SHOPPING_ID_MAX_LEN);
  });

  it("matches longest word-boundary phrases and singular/plural variants", () => {
    expect(inferShoppingCategory("organic semi-skimmed milk")).toBe("dairy");
    expect(inferShoppingCategory("fresh squeezed orange juice")).toBe("drinks");
    expect(inferShoppingCategory("crunchy peanut butter")).toBe("pantry");
    expect(inferShoppingCategory("free range chicken thighs")).toBe("meat_fish");
    expect(inferShoppingCategory("single courgette")).toBe("produce");
    expect(inferShoppingCategory("   ")).toBe("other");
  });

  it("validates all ShoppingOp variants with ShoppingOpSchema", () => {
    const validOps = [
      { op: "add", name: "Milk", quantity: "2L", category: "dairy", notes: "Semi-skimmed" },
      { op: "buy", id: "shop:milk" },
      { op: "unbuy", name: "Milk" },
      { op: "update", id: "shop:milk", quantity: "4 pints" },
      { op: "remove", id: "shop:milk" },
      { op: "clear_bought" },
      { op: "record_history", name: "Milk", category: "dairy", quantity: "2L" },
    ];
    for (const op of validOps) {
      expect(ShoppingOpSchema.safeParse(op).success).toBe(true);
    }
    expect(ShoppingOpSchema.safeParse({ op: "add", name: "" }).success).toBe(false);
    expect(ShoppingOpSchema.safeParse({ op: "update" }).success).toBe(false);
    expect(ShoppingOpSchema.safeParse({ op: "unknown" }).success).toBe(false);
  });

  it("sorts items alphabetically within categories and trims empty quantities", () => {
    expect(formatShoppingBriefingItem({ name: "Bananas", quantity: "   " })).toBe("Bananas");
    const msg = formatShoppingListMessage([
      { id: "shop:courgettes", name: "Courgettes", normalized_name: "courgettes", quantity: null, category: "produce", notes: "organic", status: "open", added_by: null, bought_at: null, bought_by: null, source_msg_id: null, created_at: "2037-12-10T08:00:00Z", updated_at: "2037-12-10T08:00:00Z" },
      { id: "shop:apples", name: "Apples", normalized_name: "apples", quantity: "6", category: "produce", notes: null, status: "open", added_by: null, bought_at: null, bought_by: null, source_msg_id: null, created_at: "2037-12-10T08:00:00Z", updated_at: "2037-12-10T08:00:00Z" },
    ]);
    expect(msg.indexOf("Apples (6)")).toBeLessThan(msg.indexOf("Courgettes — organic"));
  });
});
