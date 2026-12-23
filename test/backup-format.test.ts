import { reset, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import {
  EXCLUDED_TABLES,
  INCLUDED_TABLES,
  SETTINGS_ALLOW_LIST,
  SETTINGS_DENY_LIST,
  ZIP_NAME_PATTERN,
  decodeCell,
  encodeCell,
  isAllowedSetting,
  isDeniedSetting,
  redactSetting,
} from "../src/backup/format";

afterEach(async () => {
  await reset();
});

describe("backup format", () => {
  it("round-trips every cell type", () => {
    for (const v of ["a", "", 0, -1.5, 2 ** 53 - 1, null]) expect(decodeCell(encodeCell(v))).toEqual(v);
    const blob = new Uint8Array([0, 255, 7]).buffer;
    expect(encodeCell(blob)).toEqual({ $base64: "AP8H" });
    expect(new Uint8Array(decodeCell({ $base64: "AP8H" }) as ArrayBuffer)).toEqual(new Uint8Array([0, 255, 7]));
  });

  it("rejects non-cell JSON", () => {
    for (const bad of [true, [1], { x: 1 }, { $base64: 3 }, undefined]) {
      expect(() => decodeCell(bad)).toThrow(TypeError);
    }
  });

  it("lists the 29 included tables with no overlap with the excluded ones", () => {
    expect(INCLUDED_TABLES).toHaveLength(29);
    expect(INCLUDED_TABLES.filter((t) => EXCLUDED_TABLES.includes(t))).toEqual([]);
  });

  it("every DO table and storage key is classified", async () => {
    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName("backup-format-classify"));
    const now = "2037-12-21T08:00:00Z";
    // Seed through the app's own RPCs so the real storage keys appear.
    await stub.setApprovalMode("relaxed", "Rob");
    await stub.setHouseholdTheme("ocean" as never, "Rob").catch(() => undefined);
    await stub.setGuardSettings({ paused: false });
    await stub.setCustomIcon({ mimeType: "image/png", dataBase64: "AAAA" }, "Rob");
    await stub.setAiConfig({ provider: "anthropic", model: "claude-sonnet-5-5", apiKey: "sk-test-1234567890", updatedBy: "Rob" });
    await stub.updateBriefingSettings({ briefingHour: 8, timezone: "Europe/London" });
    await stub.clearChatView("telegram", "rob", now);
    await stub.markAllowanceWarned("2037-12-21");
    await stub.grantSupportAccess({ grantedBy: "Rob", hours: 1 });
    await stub.getOrCreateActiveDek("Rob");
    await stub.recordBriefingRejections([{ text: "x", by: "Rob", reason: "dup" }], now);
    await stub.rememberOpenQuestions("rob", [{ mention: "Viv", ids: ["a"], kind: "person" }], now);
    await stub.checkAndRecordPushTestCooldown("rob");
    await stub.scheduleNextBriefing();
    await stub.scheduleNextTidyQueue();
    await stub.evalInit("eval-backup-format").catch(() => undefined);

    const { tables, keys } = await runInDurableObject(stub, async (_i, state) => {
      const rows = state.storage.sql
        .exec(
          "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE '%_fts%' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_bk\\_%' ESCAPE '\\'"
        )
        .toArray() as { name: string }[];
      const kv = await state.storage.list();
      return { tables: rows.map((r) => r.name), keys: [...kv.keys()] };
    });

    expect(tables.length).toBeGreaterThan(25);
    const unclassifiedTables = tables.filter(
      (t) => INCLUDED_TABLES.includes(t) === EXCLUDED_TABLES.includes(t)
    );
    expect(unclassifiedTables).toEqual([]);
    // Reverse direction: no phantom table in the included list.
    expect(INCLUDED_TABLES.filter((t) => !tables.includes(t))).toEqual([]);

    // Seeding must really have produced the keys we care about.
    for (const k of ["household_config", "guard_settings", "custom_icon", "household_ai_config", "chatClearedAt:telegram:rob", "r2_keyring", "support_grant"]) {
      expect(keys).toContain(k);
    }
    const unclassifiedKeys = keys.filter((k) => isAllowedSetting(k) === isDeniedSetting(k));
    expect(unclassifiedKeys).toEqual([]);
  });

  it("allow-list and deny-list never both match, and unknown keys match neither", () => {
    for (const k of SETTINGS_ALLOW_LIST) expect(isDeniedSetting(k.replace(/\*$/, "x"))).toBe(false);
    expect(isAllowedSetting("brand_new_key")).toBe(false);
    expect(isDeniedSetting("brand_new_key")).toBe(false);
    expect(SETTINGS_DENY_LIST.length).toBeGreaterThan(0);
  });

  it("redacts the AI key but keeps provider and model", () => {
    const out = redactSetting("household_ai_config", {
      provider: "anthropic",
      model: "m",
      encryptedApiKey: "x",
      keyHint: "sk-…",
      baseUrl: "https://u:p@example.com",
      encryptedHeaders: "h",
      headerNames: ["X-Key"],
      updatedBy: "Rob",
    }) as Record<string, unknown>;
    expect(out).toEqual({ provider: "anthropic", model: "m" });
    expect(redactSetting("guard_settings", { paused: true })).toEqual({ paused: true });
  });

  it("zip names outside the layout are rejected", () => {
    for (const ok of ["manifest.json", "tables/nodes.jsonl", "documents/d_1/report.pdf", "documents/index.jsonl"]) {
      expect(ZIP_NAME_PATTERN.test(ok)).toBe(true);
    }
    for (const bad of ["../x", "documents/a/../../x", "tables/Nodes.jsonl", "documents/a/b/c"]) {
      expect(ZIP_NAME_PATTERN.test(bad)).toBe(false);
    }
  });
});
