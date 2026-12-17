import { describe, expect, it } from "vitest";
import { MAX_SQL_ROWS, validateReadOnlySql } from "../src/utils/sqlGuard";

describe("validateReadOnlySql", () => {
  it("accepts valid SELECT and WITH CTE queries and wraps with LIMIT cap", () => {
    const res1 = validateReadOnlySql("SELECT id, label FROM nodes WHERE type = 'Person'");
    expect(res1.ok).toBe(true);
    if (res1.ok) {
      expect(res1.sql).toContain(`LIMIT ${MAX_SQL_ROWS}`);
    }

    const res2 = validateReadOnlySql(
      "WITH docs AS (SELECT * FROM nodes WHERE type = 'Document') SELECT id, json_extract(props, '$.r2_key') FROM docs;"
    );
    expect(res2.ok).toBe(true);
  });

  it("allows forbidden words inside quoted string literals", () => {
    const res = validateReadOnlySql(
      "SELECT id FROM nodes WHERE label LIKE '%update dentist%' OR label = 'drop off kids'"
    );
    expect(res.ok).toBe(true);
  });

  it("rejects empty queries, stacked statements, and write/admin statements", () => {
    expect(validateReadOnlySql("   ").ok).toBe(false);
    expect(validateReadOnlySql("SELECT 1; DROP TABLE nodes").ok).toBe(false);
    expect(validateReadOnlySql("INSERT INTO nodes VALUES ('x','Item','x','{}',NULL,'2026-01-01')").ok).toBe(false);
    expect(validateReadOnlySql("UPDATE nodes SET label = 'hacked'").ok).toBe(false);
    expect(validateReadOnlySql("DELETE FROM nodes").ok).toBe(false);
    expect(validateReadOnlySql("PRAGMA table_info(nodes)").ok).toBe(false);
    expect(validateReadOnlySql("ATTACH DATABASE ':memory:' AS x").ok).toBe(false);
    expect(validateReadOnlySql("/* comment */ DELETE FROM edges").ok).toBe(false);
    expect(
      validateReadOnlySql("WITH x AS (SELECT 1) DELETE FROM nodes").ok
    ).toBe(false);
  });
});

describe("validateReadOnlySql: quoted identifiers cannot hide tables", () => {
  const hidden = ["project:secret"];
  const own = "u-1";
  const bypasses = [
    `SELECT 1 AS "'", * FROM mcp_tokens /* ' */`,
    `SELECT 1 AS "'", * FROM calendar_feed_tokens /* ' */`,
    `SELECT 1 AS "'", * FROM main.nodes /* ' */`,
    `SELECT 1 AS "'", * FROM main.conversation_messages /* ' */`,
    "SELECT 1 AS `'`, * FROM main.episodes /* ' */",
    `SELECT 1 AS ['], * FROM main.nodes /* ' */`,
    `SELECT * FROM "mcp_tokens"`,
    `SELECT * FROM [calendar_feed_tokens]`,
    "SELECT * FROM `main`.nodes",
    `SELECT * FROM "main"."conversation_messages"`,
    // SQLite also reads a single-quoted name as a table name.
    `SELECT * FROM 'mcp_tokens'`,
    `SELECT * FROM 'calendar_feed_tokens'`,
    `SELECT * FROM 'messages_fts'`,
    `SELECT * FROM 'MESSAGES_FTS'`,
    `SELECT text FROM 'main'.conversation_messages`,
    `SELECT text FROM 'main'.'conversation_messages'`,
    `SELECT * FROM 'temp'.nodes`,
    `SELECT * FROM nodes JOIN 'sqlite_master' s ON 1`,
  ];
  for (const sql of bypasses) {
    it(`rejects ${sql}`, () => {
      expect(validateReadOnlySql(sql, undefined, hidden, own).ok).toBe(false);
    });
  }

  it("rejects unterminated quotes and comments", () => {
    expect(validateReadOnlySql(`SELECT 'abc FROM nodes`).ok).toBe(false);
    expect(validateReadOnlySql(`SELECT "abc FROM nodes`).ok).toBe(false);
    expect(validateReadOnlySql("SELECT `abc FROM nodes").ok).toBe(false);
    expect(validateReadOnlySql(`SELECT [abc FROM nodes`).ok).toBe(false);
    expect(validateReadOnlySql(`SELECT 1 FROM nodes /* open`).ok).toBe(false);
  });

  it("still accepts strings that only contain a table or schema name", () => {
    for (const sql of [
      `SELECT id FROM nodes WHERE label = 'Main Street'`,
      `SELECT id FROM nodes WHERE label LIKE '%mcp_tokens%'`,
      `SELECT id FROM nodes WHERE type = 'Person'`,
    ]) {
      expect(validateReadOnlySql(sql, undefined, hidden, own).ok).toBe(true);
    }
  });

  it("still accepts ordinary quoted identifiers and strings", () => {
    const res = validateReadOnlySql(
      `SELECT n."label" AS "Name", [type], \`id\` FROM nodes n WHERE n.label = 'O''Brien "Jr"'`,
      undefined,
      hidden,
      own
    );
    expect(res.ok).toBe(true);
  });
});
