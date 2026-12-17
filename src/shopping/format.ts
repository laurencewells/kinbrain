import {
  SHOPPING_CATEGORIES,
  SHOPPING_CATEGORY_LABELS,
  type ShoppingCategory,
  type ShoppingItem,
} from "./types";

/**
 * Formats a single shopping item for briefings and list lines (`"Whole milk (2L)"` or `"Bananas"`).
 */
export function formatShoppingBriefingItem(
  item: Pick<ShoppingItem, "name" | "quantity">
): string {
  const name = item.name.trim();
  const quantity = item.quantity?.trim();
  return quantity ? `${name} (${quantity})` : name;
}

/**
 * Formats open shopping items grouped by supermarket-ordered category and sorted
 * alphabetically within each category.
 */
export function formatShoppingListMessage(
  open: ReadonlyArray<ShoppingItem>
): string {
  if (open.length === 0) {
    return "Shopping list is empty.";
  }

  const grouped = new Map<ShoppingCategory, ShoppingItem[]>();
  for (const item of open) {
    const bucket = grouped.get(item.category);
    if (bucket) {
      bucket.push(item);
    } else {
      grouped.set(item.category, [item]);
    }
  }

  const lines: string[] = [`🛒 **Shopping list** (${open.length})`];
  for (const category of SHOPPING_CATEGORIES) {
    const items = grouped.get(category);
    if (!items || items.length === 0) continue;

    const sorted = [...items].sort((a, b) =>
      a.name.localeCompare(b.name, "en", { sensitivity: "base" })
    );

    lines.push("");
    lines.push(`**${SHOPPING_CATEGORY_LABELS[category]}**`);
    for (const item of sorted) {
      const label = formatShoppingBriefingItem(item);
      const notes = item.notes?.trim() ? ` — ${item.notes.trim()}` : "";
      lines.push(`• ${label}${notes}`);
    }
  }

  return lines.join("\n");
}
