export interface ValidatedSqlResult {
  ok: true;
  sql: string;
}

export interface RejectedSqlResult {
  ok: false;
  error: string;
}

export type SqlGuardResult = ValidatedSqlResult | RejectedSqlResult;

export const MAX_SQL_ROWS = 50;
export const MAX_SQL_LENGTH = 2000;

/**
 * Keywords that mutate state, alter schema, attach external databases, or
 * execute admin/transaction operations. Checked outside string literals.
 */
const FORBIDDEN_KEYWORD_PATTERN =
  /\b(insert|update|delete|drop|alter|create|replace|attach|detach|pragma|vacuum|reindex|begin|commit|rollback|savepoint|release|trigger|load_extension)\b/i;

/**
 * Strips single-quoted SQL string literals (replacing them with `''`) and
 * removes SQL comments (`-- ...` and `/* ... *\/`) so keyword scanning cannot
 * be tricked by comments or false-positive on values like `'update dentist'`.
 *
 * Quoted identifiers (`"..."`, `` `...` ``, `[...]`) are copied through as
 * they are, so a table named inside one is still seen by the checks, and a
 * `'` inside one cannot open a fake string literal that hides the rest of the
 * query from them. Returns null when a quote or block comment is never closed.
 */
function stripCommentsAndStrings(raw: string, literals: string[] = []): string | null {
  let out = "";
  let i = 0;
  const len = raw.length;
  while (i < len) {
    const ch = raw[i];
    const next = raw[i + 1];
    // Single-line comment
    if (ch === "-" && next === "-") {
      i += 2;
      while (i < len && raw[i] !== "\n") i++;
      out += " ";
      continue;
    }
    // Block comment
    if (ch === "/" && next === "*") {
      const close = raw.indexOf("*/", i + 2);
      if (close === -1) return null;
      i = close + 2;
      out += " ";
      continue;
    }
    // Single-quoted string literal (handles escaped '' inside)
    if (ch === "'") {
      const start = i;
      i++;
      let closed = false;
      while (i < len) {
        if (raw[i] === "'" && raw[i + 1] === "'") {
          i += 2;
          continue;
        }
        if (raw[i] === "'") {
          i++;
          closed = true;
          break;
        }
        i++;
      }
      if (!closed) return null;
      literals.push(raw.slice(start + 1, i - 1).replace(/''/g, "'"));
      out += "''";
      continue;
    }
    // Quoted identifier: "..." and `...` (doubled quote escapes), or [...]
    if (ch === '"' || ch === "`" || ch === "[") {
      const closer = ch === "[" ? "]" : ch;
      const begin = i;
      i++;
      let closed = false;
      while (i < len) {
        if (raw[i] === closer && closer !== "]" && raw[i + 1] === closer) {
          i += 2;
          continue;
        }
        if (raw[i] === closer) {
          i++;
          closed = true;
          break;
        }
        i++;
      }
      if (!closed) return null;
      out += raw.slice(begin, i);
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/**
 * Tables the agent never reads: bearer tokens, internal bookkeeping, eval
 * data, and full-text indexes (which would bypass the per-person shadowing).
 */
const BLOCKED_TABLES =
  "calendar_feed_tokens|mcp_tokens|rate_limit_hits|active_turns|eval_outbox|eval_turns|[a-z_]+_fts(_[a-z]+)?|sqlite_[a-z_]+|_cf_[a-z_]+";
const BLOCKED_TABLE_PATTERN = new RegExp(`(^|[^a-z0-9_])(${BLOCKED_TABLES})([^a-z0-9_]|$)`, "i");
const BLOCKED_TABLE_NAME = new RegExp(`^(${BLOCKED_TABLES})$`, "i");
const SCHEMA_NAME = /^(main|temp|temporary)$/i;

/** Escapes a value for use inside a LIKE pattern with ESCAPE '\'. */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function sqlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/**
 * SQL condition: the episode belongs to this person's own conversation
 * (their thread key, or one of its sub-threads).
 */
export function ownThreadSql(column: string, threadKey: string): string {
  return `(${column} = ${sqlString(threadKey)} OR ${column} LIKE ${sqlString(`${escapeLike(threadKey)}:thread:%`)} ESCAPE '\\')`;
}

/**
 * Validates that an ad-hoc SQL query from the agent is strictly single-statement,
 * read-only (`SELECT` or `WITH`), and row-capped (`LIMIT 50`).
 */
export function validateReadOnlySql(
  rawSql: string,
  maxRows = MAX_SQL_ROWS,
  /** Node ids this reader must not see: the graph tables are shadowed without them. */
  hiddenNodeIds: readonly string[] = [],
  /**
   * The reader's own conversation (sender id). When set, conversation tables
   * are shadowed so only that person's messages and episodes are visible.
   */
  ownThread?: string
): SqlGuardResult {
  const trimmed = rawSql.trim();
  if (!trimmed) {
    return { ok: false, error: "SQL query must not be empty." };
  }
  if (trimmed.length > MAX_SQL_LENGTH) {
    return {
      ok: false,
      error: `SQL query exceeds maximum length of ${MAX_SQL_LENGTH} characters.`,
    };
  }

  // Allow a single optional trailing semicolon, then check for stacked statements.
  const withoutTrailingSemi = trimmed.replace(/;\s*$/, "").trim();
  const literals: string[] = [];
  const stripped = stripCommentsAndStrings(withoutTrailingSemi, literals);
  if (stripped === null) {
    return { ok: false, error: "Unterminated quote or comment in SQL query." };
  }
  const sanitized = stripped.trim();

  if (!sanitized) {
    return { ok: false, error: "SQL query must not be empty." };
  }

  if (sanitized.includes(";")) {
    return {
      ok: false,
      error: "Multiple SQL statements (semicolons) are not allowed.",
    };
  }

  if (!/^(select|with)\b/i.test(sanitized)) {
    return {
      ok: false,
      error: "Only read-only SELECT or WITH queries are permitted.",
    };
  }

  const forbidden = FORBIDDEN_KEYWORD_PATTERN.exec(sanitized);
  if (forbidden) {
    return {
      ok: false,
      error: `Forbidden SQL keyword "${forbidden[1]?.toUpperCase()}" in read-only query.`,
    };
  }

  const blocked = BLOCKED_TABLE_PATTERN.exec(sanitized);
  if (blocked) {
    return { ok: false, error: `Table "${blocked[2]}" is not available.` };
  }
  // SQLite also accepts a single-quoted name where a table or schema name goes
  // (`FROM 'mcp_tokens'`, `FROM 'main'.nodes`), and the checks above never see
  // string contents. A string that is exactly such a name is refused outright.
  for (const literal of literals) {
    if (BLOCKED_TABLE_NAME.test(literal)) {
      return { ok: false, error: `Table "${literal}" is not available.` };
    }
    if (SCHEMA_NAME.test(literal)) {
      return { ok: false, error: "Schema-qualified table names are not allowed." };
    }
  }

  // Same-named CTEs shadow the real tables for the whole query, so a
  // schema-qualified name ("main.nodes") is the only way round them.
  const shadows: string[] = [];
  if (hiddenNodeIds.length > 0) {
    const list = hiddenNodeIds.map(sqlString).join(", ");
    shadows.push(
      `nodes AS (SELECT * FROM main.nodes WHERE id NOT IN (${list}))`,
      `edges AS (SELECT * FROM main.edges WHERE source_id NOT IN (${list}) AND target_id NOT IN (${list}))`,
      `calendar_links AS (SELECT * FROM main.calendar_links WHERE node_id NOT IN (${list}))`,
      `todo_links AS (SELECT * FROM main.todo_links WHERE node_id NOT IN (${list}))`
    );
  }
  if (ownThread !== undefined) {
    const own = ownThreadSql("thread_key", ownThread);
    shadows.push(
      `episodes AS (SELECT * FROM main.episodes WHERE ${own})`,
      `conversation_messages AS (SELECT * FROM main.conversation_messages WHERE sender_id = ${sqlString(ownThread)} OR episode_id IN (SELECT id FROM main.episodes WHERE ${own}))`
    );
  }
  if (shadows.length > 0 && /(^|[^a-z0-9_])(main|temp|temporary)([^a-z0-9_]|$)/i.test(sanitized)) {
    return { ok: false, error: "Schema-qualified table names are not allowed." };
  }
  const shadow = shadows.length > 0 ? `WITH ${shadows.join(", ")} ` : "";

  // Wrap in a bounded outer SELECT so even queries with no LIMIT or a huge LIMIT
  // (e.g. LIMIT 999999) are strictly capped at `maxRows`.
  const boundedSql = `${shadow}SELECT * FROM (${withoutTrailingSemi}) AS _kinbrain_q LIMIT ${maxRows}`;
  return { ok: true, sql: boundedSql };
}
