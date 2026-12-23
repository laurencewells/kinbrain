#!/usr/bin/env node
/**
 * Live E2E smoke & security-vault test suite against the isolated `kinbrain-dev` Worker.
 *
 * Usage (PowerShell):
 *   $env:KINBRAIN_DEV_ADMIN_TOKEN = "<your-dev-admin-token>"
 *   npm run test:e2e:dev
 *
 * Optional:
 *   $env:KINBRAIN_DEV_URL = "https://kinbrain-dev.<your-subdomain>.workers.dev"
 */

import assert from "node:assert/strict";

const BASE_URL = (
  process.env.KINBRAIN_DEV_URL || "https://kinbrain-dev.<your-subdomain>.workers.dev"
).replace(/\/+$/, "");
const ADMIN_TOKEN = (process.env.KINBRAIN_DEV_ADMIN_TOKEN || "").trim();

if (!ADMIN_TOKEN) {
  console.error(
    "Missing KINBRAIN_DEV_ADMIN_TOKEN environment variable.\n" +
      'Set it in PowerShell: $env:KINBRAIN_DEV_ADMIN_TOKEN = "<your-dev-admin-token>"'
  );
  process.exit(1);
}

const familyId = `e2e-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const authHeaders = {
  Authorization: `Bearer ${ADMIN_TOKEN}`,
  "Content-Type": "application/json",
};

async function req(path, opts = {}) {
  const res = await fetch(`${BASE_URL}${path}`, opts);
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // non-JSON response
  }
  return { status: res.status, text, json };
}

let passed = 0;
async function step(name, fn) {
  process.stdout.write(`• ${name} ... `);
  await fn();
  passed++;
  console.log("OK");
}

let calFeedUrl = "";
let mcpToken = "";
let wipedCleanly = false;

console.log(`Running live E2E suite against ${BASE_URL} (family: ${familyId})\n`);

try {
  // Directory, member and invite admin now live on the ops Worker; this suite covers the main one.
  await step("1. Rejects unauthenticated /admin/api/household (401)", async () => {
    const res = await req(`/admin/api/household/${familyId}`);
    assert.equal(res.status, 401, `Expected 401, got ${res.status}`);
  });

  await step("2. Accepts authenticated /admin/api/household (200)", async () => {
    const res = await req(`/admin/api/household/${familyId}`, { headers: authHeaders });
    assert.equal(res.status, 200, `Expected 200, got ${res.status}: ${res.text}`);
    assert.equal(res.json?.familyId, familyId);
  });

  await step("3. Seeds throwaway family (calendar, TODO, .ics feed, MCP token)", async () => {
    const cal = await req(`/admin/api/household/${familyId}/calendar`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        kind: "event",
        title: "E2E Security Check",
        start_at: "2026-12-20T10:00:00Z",
        end_at: "2026-12-20T11:00:00Z",
      }),
    });
    assert.equal(cal.status, 201, cal.text);

    const todo = await req(`/admin/api/household/${familyId}/todos`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ title: "Verify E2E vault" }),
    });
    assert.equal(todo.status, 201, todo.text);

    const feed = await req(`/admin/api/household/${familyId}/calendar/feeds`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ label: "E2E Feed" }),
    });
    assert.equal(feed.status, 201, feed.text);
    calFeedUrl = feed.json.subscribeUrl;
    assert.ok(calFeedUrl.endsWith(".ics"));

    const mcp = await req(`/admin/api/household/${familyId}/mcp/tokens`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ label: "E2E MCP", scope: "read" }),
    });
    assert.equal(mcp.status, 200, mcp.text);
    mcpToken = mcp.json.token;
    assert.ok(mcpToken.startsWith("kinbrain_mcp_"));
  });

  await step("4. Verifies live .ics feed and MCP read endpoint work before wipe", async () => {
    const icsRes = await fetch(calFeedUrl);
    assert.equal(icsRes.status, 200);
    const icsBody = await icsRes.text();
    assert.ok(icsBody.includes("E2E Security Check"));

    const mcpRes = await req("/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${mcpToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    assert.equal(mcpRes.status, 200, mcpRes.text);
    // A read-only token lists the read tools and none of the write tools.
    const toolNames = (mcpRes.json?.result?.tools ?? []).map((t) => t.name);
    assert.ok(toolNames.includes("list_calendar"), `read tools missing: ${toolNames.join(", ")}`);
    const writeTools = ["commit_low_stakes", "propose_calendar_change", "propose_high_stakes", "manage_todos", "manage_shopping", "manage_reminders"];
    assert.deepEqual(toolNames.filter((n) => writeTools.includes(n)), [], "read-only token sees write tools");
  });

  await step("5. Provisions DEK v1, rotates to v2 with prune, and verifies zero key leakage", async () => {
    const mig = await req(`/admin/api/household/${familyId}/security/migrate-r2`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({}),
    });
    assert.equal(mig.status, 200, mig.text);
    assert.equal(mig.json?.activeVersion, 1);

    const rot = await req(`/admin/api/household/${familyId}/security/rotate-key`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ reencryptExisting: true, pruneRetired: true }),
    });
    assert.equal(rot.status, 200, rot.text);
    assert.equal(rot.json?.activeVersion, 2);
    assert.deepEqual(rot.json?.prunedVersions, [1]);

    const vault = await req(`/admin/api/household/${familyId}/security/vault`, {
      headers: authHeaders,
    });
    assert.equal(vault.status, 200, vault.text);
    assert.equal(vault.json?.activeVersion, 2);
    assert.ok(!vault.text.includes("wrappedKey"), "wrappedKey must never appear in vault API response");
    assert.ok(!vault.text.includes("rawKey"), "rawKey must never appear in vault API response");
  });

  await step("6. Enforces typed confirmation and executes R2 crypto-shredding", async () => {
    const bad = await req(`/admin/api/household/${familyId}/security/shred-files`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ confirm: "wrong" }),
    });
    assert.equal(bad.status, 400);

    const good = await req(`/admin/api/household/${familyId}/security/shred-files`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ confirm: `SHRED ${familyId}` }),
    });
    assert.equal(good.status, 200, good.text);
    assert.deepEqual(good.json?.destroyedKeyVersions, [2]);
    assert.equal(good.json?.vault?.activeVersion, 0);
    assert.equal(good.json?.vault?.shredCount, 1);
  });

  await step("7. Enforces typed confirmation and executes full household wipe", async () => {
    const bad = await req(`/admin/api/household/${familyId}/security/wipe-household`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ confirm: `SHRED ${familyId}` }),
    });
    assert.equal(bad.status, 400);

    const good = await req(`/admin/api/household/${familyId}/security/wipe-household`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ confirm: `WIPE ${familyId}` }),
    });
    assert.equal(good.status, 200, good.text);
    assert.ok(good.json?.tablesCleared >= 15);
    assert.ok(good.json?.deletedKvKeys >= 2, `deletedKvKeys=${good.json?.deletedKvKeys}`); // the .ics feed and MCP token
    wipedCleanly = true;
  });

  await step("8. Verifies post-wipe revocation (.ics 404, MCP 401, empty DO)", async () => {
    const icsAfter = await fetch(calFeedUrl);
    assert.equal(icsAfter.status, 404);

    const mcpAfter = await req("/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${mcpToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
    });
    assert.equal(mcpAfter.status, 401);

    const hhAfter = await req(`/admin/api/household/${familyId}`, {
      headers: authHeaders,
    });
    assert.equal(hhAfter.status, 200);
    assert.equal(hhAfter.json?.nodes?.length, 0);
  });

  console.log(`\n✅ All ${passed} live E2E checks passed on ${BASE_URL}!`);
} finally {
  if (!wipedCleanly) {
    console.log(`\nCleaning up throwaway family ${familyId}...`);
    await req(`/admin/api/household/${familyId}/security/wipe-household`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ confirm: `WIPE ${familyId}` }),
    }).catch(() => undefined);
  }
}
