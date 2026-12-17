import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildGraphShellTools, type AgentToolState } from "../src/ai/tools";
import type { KinbrainEnv } from "../src/env";
import { hiddenNodesFor, redactHiddenNodes } from "../src/graph/projects";
import { validateReadOnlySql } from "../src/utils/sqlGuard";

const testEnv: KinbrainEnv = env;
const call = { toolCallId: "tc", messages: [], context: {} };

beforeEach(async () => {});

afterEach(async () => {
  await reset();
});

describe("redactHiddenNodes (pure)", () => {
  const hidden = hiddenNodesFor(
    [{ id: "project:kinbrain", label: "Kinbrain", props: { scope: "personal", owner_person_id: "person:robin" } }],
    "person:nadia"
  );

  it("drops hidden nodes, edges and links but keeps the objects that link to them", () => {
    const out = redactHiddenNodes(
      {
        nodes: [{ id: "project:kinbrain" }, { id: "person:robin" }],
        edges: [{ source_id: "person:robin", target_id: "project:kinbrain" }],
        events: [{ id: "cal:1", links: [{ node_id: "project:kinbrain" }, { node_id: "person:nadia" }] }],
      },
      hidden,
      "person:nadia"
    );
    expect(out.nodes).toEqual([{ id: "person:robin" }]);
    expect(out.edges).toEqual([]);
    expect(out.events).toEqual([{ id: "cal:1", links: [{ node_id: "person:nadia" }] }]);
  });

  it("drops a node whose own props mark it someone else's, even when not listed", () => {
    const out = redactHiddenNodes(
      [{ id: "project:other", props: '{"scope":"personal","owner_person_id":"person:robin"}' }],
      hidden,
      "person:nadia"
    );
    expect(out).toEqual([]);
  });

  it("loose mode catches SQL rows with only the label or an id inside a payload", () => {
    const rows = [{ label: "kinbrain" }, { payload: '{"nodes":[{"id":"project:kinbrain"}]}' }, { label: "Loft" }];
    expect(redactHiddenNodes(rows, hidden, "person:nadia", { loose: true })).toEqual([{ label: "Loft" }]);
    expect(redactHiddenNodes(rows, hidden, "person:nadia")).toHaveLength(3);
  });
});

describe("validateReadOnlySql with hidden nodes", () => {
  it("shadows the graph tables and refuses schema-qualified names", () => {
    const ok = validateReadOnlySql("SELECT * FROM nodes", 50, ["project:it's"]);
    expect(ok.ok && ok.sql).toContain("WITH nodes AS (SELECT * FROM main.nodes WHERE id NOT IN ('project:it''s'))");
    expect(validateReadOnlySql("SELECT * FROM main.nodes", 50, ["project:x"]).ok).toBe(false);
    expect(validateReadOnlySql('SELECT * FROM "main"."nodes"', 50, ["project:x"]).ok).toBe(false);
    expect(validateReadOnlySql("SELECT * FROM main.nodes").ok).toBe(true);
  });
});

describe("chat read tools never show another member's personal project", () => {
  async function seed(familyId: string) {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(familyId));
    await stub.commitMutation({
      nodes: [
        { id: "person:robin", type: "Person", label: "Robin Hartley" },
        { id: "person:nadia", type: "Person", label: "Nadia Rowan" },
      ],
      edges: [{ source_id: "person:robin", target_id: "person:nadia", relation: "PARTNER_OF" }],
    });
    await stub.seedProject({
      label: "Kinbrain",
      scope: "personal",
      ownerPersonId: "person:robin",
      nextStep: "Wire gentle questions",
      repo: "example/kinbrain",
    });
    await stub.seedProject({ label: "Loft Insulation", scope: "household", nextStep: "Compare quotes" });
    return stub;
  }

  function toolsFor(familyId: string, senderName: string) {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(familyId));
    const state: AgentToolState = { stagedProposals: [], committedLowStakes: [], toolCallsUsed: [], multimodalDocReads: 0 };
    return buildGraphShellTools({
      familyId,
      stub,
      env: testEnv,
      messageId: "m-1",
      senderId: `sender-${senderName}`,
      senderName,
      timestamp: "2026-12-07T09:00:00Z",
      state,
    });
  }

  it("hides it from Nadia in search_brain, list_nodes, get_neighbors and query_sql", async () => {
    await seed("hidden-nadia");
    const tools = toolsFor("hidden-nadia", "Nadia");

    const search = (await tools.search_brain.execute!({ query: "Kinbrain" }, call)) as { hits: Array<{ id: string }> };
    expect(search.hits.map((h) => h.id)).not.toContain("project:kinbrain");

    const listed = (await tools.list_nodes.execute!({ type: "Project" }, call)) as { nodes: Array<{ id: string }> };
    expect(listed.nodes.map((n) => n.id)).toEqual(["project:loft-insulation"]);

    const direct = (await tools.get_neighbors.execute!({ nodeId: "project:kinbrain" }, call)) as { nodes: unknown[]; center: unknown };
    expect(direct).toEqual({ center: null, nodes: [], edges: [] });

    const around = (await tools.get_neighbors.execute!({ nodeId: "person:robin" }, call)) as {
      nodes: Array<{ id: string }>;
      edges: Array<{ target_id: string }>;
    };
    expect(around.nodes.map((n) => n.id)).toContain("person:nadia");
    expect(around.nodes.map((n) => n.id)).not.toContain("project:kinbrain");
    expect(around.edges.map((e) => e.target_id)).not.toContain("project:kinbrain");

    const sql = async (q: string) =>
      (await tools.query_sql.execute!({ sql: q }, call)) as { ok: boolean; rows?: Array<Record<string, unknown>> };
    const all = JSON.stringify((await sql("SELECT * FROM nodes")).rows);
    expect(all).toContain("Loft Insulation");
    expect(all).not.toContain("Wire gentle questions");
    expect((await sql("SELECT json_extract(props, '$.next_step') AS s FROM nodes WHERE type = 'Project'")).rows).toEqual([
      { s: "Compare quotes" },
    ]);
    expect((await sql("SELECT target_id FROM edges WHERE relation = 'OWNS'")).rows).toEqual([]);
    expect(JSON.stringify((await sql("SELECT * FROM mutation_log")).rows)).not.toContain("project:kinbrain");
    expect((await sql("SELECT * FROM main.nodes")).ok).toBe(false);
  });

  it("still shows it to its owner", async () => {
    await seed("hidden-owner");
    const tools = toolsFor("hidden-owner", "Robin");
    const listed = (await tools.list_nodes.execute!({ type: "Project" }, call)) as { nodes: Array<{ id: string }> };
    expect(listed.nodes.map((n) => n.id).sort()).toEqual(["project:kinbrain", "project:loft-insulation"]);
    const sql = (await tools.query_sql.execute!({ sql: "SELECT id FROM nodes WHERE id = 'project:loft-insulation'" }, call)) as { ok: boolean };
    expect(sql.ok).toBe(true);
    expect((sql as unknown as { rows: unknown[] }).rows).toHaveLength(1);
  });
});
