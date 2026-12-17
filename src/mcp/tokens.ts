import type { KinbrainEnv } from "../env";

export type McpTokenScope = "read" | "read-write";

export interface McpTokenRecord {
  /** SHA-256 hex digest of the raw Bearer token (raw token is never stored). */
  tokenHash: string;
  /** Short visible prefix (e.g. `kinbrain_mcp_a1b2c3d4`) for listing/revocation. */
  tokenPrefix: string;
  familyId: string;
  label: string;
  scope: McpTokenScope;
  createdBy: string;
  /** The Person who minted it: MCP reads see their personal projects, nobody else's. */
  personId?: string;
  createdAt: string;
  revoked: boolean;
  revokedAt?: string | null;
}

const MCP_KV_PREFIX = "mcp:";
const TOKEN_PREFIX = "kinbrain_mcp_";

function generateRawMcpToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const b of bytes) {
    binary += String.fromCharCode(b);
  }
  const b64 = btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
  return `${TOKEN_PREFIX}${b64}`;
}

/**
 * Computes lowercase SHA-256 hex digest using Web Crypto.
 */
export async function hashMcpToken(rawToken: string): Promise<string> {
  const data = new TextEncoder().encode(rawToken.trim());
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Mints a revocable, per-household scoped Bearer token for the MCP endpoint.
 * Stores ONLY the SHA-256 hash in KV (`mcp:<hash>`) and in `KinbrainDO` SQLite;
 * the raw token is returned once and never persisted in plaintext.
 */
export async function mintMcpToken(
  env: KinbrainEnv,
  input: {
    familyId: string;
    label: string;
    scope: McpTokenScope;
    createdBy: string;
    personId?: string;
  }
): Promise<{ token: string; record: McpTokenRecord }> {
  const token = generateRawMcpToken();
  const tokenHash = await hashMcpToken(token);
  const record: McpTokenRecord = {
    tokenHash,
    tokenPrefix: token.slice(0, 19),
    familyId: input.familyId.trim(),
    label: input.label.trim().slice(0, 80) || "MCP Client",
    scope: input.scope === "read-write" ? "read-write" : "read",
    createdBy: input.createdBy,
    ...(input.personId ? { personId: input.personId } : {}),
    createdAt: new Date().toISOString(),
    revoked: false,
    revokedAt: null,
  };

  // DO first: the DO list is what /admin shows and revokes from. If this
  // fails (e.g. the DO rows_written cap) no usable-but-invisible KV token is
  // left behind. KV is the auth lookup, so it is written last.
  const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName(record.familyId));
  await stub.saveMcpToken(record);

  await env.USER_ROUTING.put(
    `${MCP_KV_PREFIX}${tokenHash}`,
    JSON.stringify(record)
  );

  return { token, record };
}

/**
 * Resolves an incoming `Authorization: Bearer kinbrain_mcp_...` token by hashing
 * it with SHA-256 and checking `USER_ROUTING` KV (`mcp:<hash>`).
 */
export async function resolveMcpToken(
  env: KinbrainEnv,
  rawToken: string
): Promise<McpTokenRecord | null> {
  const clean = rawToken.trim();
  if (!clean.startsWith(TOKEN_PREFIX) || clean.length < 24) {
    return null;
  }

  const tokenHash = await hashMcpToken(clean);
  const raw = await env.USER_ROUTING.get(`${MCP_KV_PREFIX}${tokenHash}`);
  if (!raw) return null;

  try {
    const parsed = JSON.parse(raw) as McpTokenRecord;
    if (!parsed || !parsed.familyId || parsed.revoked) return null;
    if (parsed.tokenHash !== tokenHash) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Revokes a household MCP token by its full `tokenHash` OR visible `tokenPrefix`.
 */
export async function revokeMcpTokenByHashOrPrefix(
  env: KinbrainEnv,
  familyId: string,
  hashOrPrefix: string,
  actor: string
): Promise<{ revoked: boolean; record?: McpTokenRecord }> {
  const target = hashOrPrefix.trim();
  if (!target) return { revoked: false };

  const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName(familyId));
  const tokens = await stub.listMcpTokens(true);
  const matched = tokens.find(
    (t) =>
      !t.revoked &&
      (t.tokenHash === target ||
        t.tokenPrefix === target ||
        t.tokenPrefix.startsWith(target))
  );
  if (!matched) {
    return { revoked: false };
  }

  await env.USER_ROUTING.delete(`${MCP_KV_PREFIX}${matched.tokenHash}`);
  await stub.revokeMcpToken(matched.tokenHash, actor);
  return {
    revoked: true,
    record: { ...matched, revoked: true, revokedAt: new Date().toISOString() },
  };
}

/**
 * Revokes all active MCP tokens for a household.
 */
export async function revokeAllMcpTokens(
  env: KinbrainEnv,
  familyId: string,
  actor: string
): Promise<number> {
  const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName(familyId));
  const tokens = await stub.listMcpTokens(false);
  for (const t of tokens) {
    await env.USER_ROUTING.delete(`${MCP_KV_PREFIX}${t.tokenHash}`);
  }
  return stub.revokeAllMcpTokens(actor);
}
