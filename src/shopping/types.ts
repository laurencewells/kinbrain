import { z } from "zod";

export const SHOPPING_CATEGORIES = [
  "produce",
  "bakery",
  "dairy",
  "meat_fish",
  "pantry",
  "frozen",
  "drinks",
  "household",
  "other",
] as const;

export type ShoppingCategory = (typeof SHOPPING_CATEGORIES)[number];

export const SHOPPING_CATEGORY_LABELS: Record<ShoppingCategory, string> = {
  produce: "Produce",
  bakery: "Bakery",
  dairy: "Dairy & Eggs",
  meat_fish: "Meat & Fish",
  pantry: "Pantry",
  frozen: "Frozen",
  drinks: "Drinks",
  household: "Household",
  other: "Other",
};

export const SHOPPING_STATUSES = ["open", "bought"] as const;
export type ShoppingStatus = (typeof SHOPPING_STATUSES)[number];

/**
 * Canonical shopping IDs (`shop:<slug>`) are capped at 44 ASCII characters so
 * Telegram `callback_data` payloads stay safely within Telegram's 64-byte UTF-8 ceiling.
 */
export const SHOPPING_ID_MAX_LEN = 44;

export interface ShoppingItem {
  id: string;
  name: string;
  normalized_name: string;
  quantity: string | null;
  category: ShoppingCategory;
  notes: string | null;
  status: ShoppingStatus;
  added_by: string | null;
  bought_at: string | null;
  bought_by: string | null;
  source_msg_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface ShoppingHistoryItem {
  normalized_name: string;
  display_name: string;
  category: ShoppingCategory;
  default_quantity: string | null;
  buy_count: number;
  last_bought_at: string;
}

export const ShoppingOpSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("add"),
    name: z.string().min(1),
    quantity: z.string().nullable().optional(),
    category: z.enum(SHOPPING_CATEGORIES).optional(),
    notes: z.string().nullable().optional(),
  }),
  z.object({
    op: z.literal("buy"),
    id: z.string().min(1).optional(),
    name: z.string().min(1).optional(),
  }),
  z.object({
    op: z.literal("unbuy"),
    id: z.string().min(1).optional(),
    name: z.string().min(1).optional(),
  }),
  z.object({
    op: z.literal("update"),
    id: z.string().min(1),
    name: z.string().min(1).optional(),
    quantity: z.string().nullable().optional(),
    category: z.enum(SHOPPING_CATEGORIES).optional(),
    notes: z.string().nullable().optional(),
  }),
  z.object({
    op: z.literal("remove"),
    id: z.string().min(1).optional(),
    name: z.string().min(1).optional(),
  }),
  z.object({
    op: z.literal("clear_bought"),
  }),
  z.object({
    op: z.literal("record_history"),
    name: z.string().min(1),
    category: z.enum(SHOPPING_CATEGORIES).optional(),
    quantity: z.string().nullable().optional(),
  }),
]);

export type ShoppingOp = z.infer<typeof ShoppingOpSchema>;

/**
 * Gemini-safe shopping operation schema (no `z.literal` / `const`, which Google
 * Gemini's function-calling & structured-output validators reject with HTTP 400).
 */
export const GeminiShoppingOpSchema = z.object({
  op: z.enum([
    "add",
    "buy",
    "unbuy",
    "update",
    "remove",
    "clear_bought",
    "record_history",
  ]),
  id: z
    .string()
    .optional()
    .describe("Existing shopping item ID (e.g. 'shop:whole-milk') for buy/unbuy/update/remove"),
  name: z
    .string()
    .optional()
    .describe("Item name (required for add/record_history; optional match target for buy/unbuy/remove; new name for update)"),
  quantity: z
    .string()
    .nullable()
    .optional()
    .describe("Optional quantity such as '2L', '6', or '500g'"),
  category: z
    .enum(SHOPPING_CATEGORIES)
    .optional()
    .describe("Supermarket aisle category"),
  notes: z
    .string()
    .nullable()
    .optional()
    .describe("Optional preference or note (e.g. 'organic')"),
});

export type GeminiShoppingOp = z.infer<typeof GeminiShoppingOpSchema>;

/**
 * Converts a flat Gemini-safe shopping op into the discriminated-union `ShoppingOp`.
 */
export function geminiOpToShoppingOp(
  raw: GeminiShoppingOp
): { ok: true; op: ShoppingOp } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object") {
    return { ok: false, error: "Unsupported shopping operation: invalid object" };
  }

  const trimmedId = raw.id?.trim();
  const trimmedName = raw.name?.trim();
  let op: ShoppingOp;

  switch (raw.op) {
    case "add": {
      if (!trimmedName) {
        return { ok: false, error: "add operation requires a non-empty name" };
      }
      op = {
        op: "add",
        name: trimmedName,
        ...(raw.quantity !== undefined ? { quantity: raw.quantity } : {}),
        ...(raw.category !== undefined ? { category: raw.category } : {}),
        ...(raw.notes !== undefined ? { notes: raw.notes } : {}),
      };
      break;
    }
    case "buy":
    case "unbuy":
    case "remove": {
      if (!trimmedId && !trimmedName) {
        return { ok: false, error: `${raw.op} operation requires id or name` };
      }
      op = {
        op: raw.op,
        ...(trimmedId ? { id: trimmedId } : {}),
        ...(trimmedName ? { name: trimmedName } : {}),
      };
      break;
    }
    case "update": {
      if (!trimmedId) {
        return { ok: false, error: "update operation requires id" };
      }
      op = {
        op: "update",
        id: trimmedId,
        ...(trimmedName ? { name: trimmedName } : {}),
        ...(raw.quantity !== undefined ? { quantity: raw.quantity } : {}),
        ...(raw.category !== undefined ? { category: raw.category } : {}),
        ...(raw.notes !== undefined ? { notes: raw.notes } : {}),
      };
      break;
    }
    case "clear_bought": {
      op = { op: "clear_bought" };
      break;
    }
    case "record_history": {
      if (!trimmedName) {
        return {
          ok: false,
          error: "record_history operation requires a non-empty name",
        };
      }
      op = {
        op: "record_history",
        name: trimmedName,
        ...(raw.category !== undefined ? { category: raw.category } : {}),
        ...(raw.quantity !== undefined ? { quantity: raw.quantity } : {}),
      };
      break;
    }
    default:
      return {
        ok: false,
        error: `Unsupported shopping operation: ${String((raw as { op?: unknown }).op)}`,
      };
  }

  const parsed = ShoppingOpSchema.safeParse(op);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues.map((i) => i.message).join("; "),
    };
  }
  return { ok: true, op: parsed.data };
}

export interface ShoppingUndoSnapshot {
  previousItems?: ShoppingItem[];
  addedItemIds?: string[];
}

export interface ShoppingBatchResult {
  added: ShoppingItem[];
  updated: ShoppingItem[];
  reopened: ShoppingItem[];
  bought: ShoppingItem[];
  unbought: ShoppingItem[];
  removed: string[];
  clearedCount: number;
  historyRecorded: string[];
  notFound: string[];
  conflicts: string[];
  undoSnapshot: ShoppingUndoSnapshot;
}

/**
 * Normalizes a shopping item name for deduplication and lexicon/history matching:
 * strips accents, removes apostrophes, folds case, and collapses non-alphanumeric
 * runs (punctuation, hyphens, whitespace) into single spaces.
 */
export function normalizeShoppingName(raw: string): string {
  return raw
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const SHOPPING_PREFIX = "shop:";
const MAX_SHOPPING_SLUG_LEN = SHOPPING_ID_MAX_LEN - SHOPPING_PREFIX.length;

function slugifyShoppingName(name: string, maxLen = MAX_SHOPPING_SLUG_LEN): string {
  const normalized = normalizeShoppingName(name);
  const slug = normalized
    .replace(/\s+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLen)
    .replace(/-+$/g, "");
  return slug || "item";
}

/**
 * Builds a canonical `shop:<slug>` ID capped at `SHOPPING_ID_MAX_LEN` (44 ASCII chars),
 * appending a numeric suffix when colliding with `existingIds`.
 */
export function buildShoppingItemId(
  name: string,
  existingIds?: ReadonlySet<string>
): string {
  const baseSlug = slugifyShoppingName(name);
  const baseId = `${SHOPPING_PREFIX}${baseSlug}`;
  if (!existingIds || !existingIds.has(baseId)) {
    return baseId;
  }

  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const maxPrefixSlugLen = MAX_SHOPPING_SLUG_LEN - suffix.length;
    const prefixSlug =
      baseSlug.slice(0, maxPrefixSlugLen).replace(/-+$/g, "") || "item";
    const candidate = `${SHOPPING_PREFIX}${prefixSlug}${suffix}`;
    if (!existingIds.has(candidate)) {
      return candidate;
    }
  }
}
