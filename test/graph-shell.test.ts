import {
  reset,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildGraphShellTools, type AgentToolState } from "../src/ai/tools";
import type { KinbrainEnv } from "../src/env";

const testEnv: KinbrainEnv = env;

function makeState(): AgentToolState {
  return {
    stagedProposals: [],
    committedLowStakes: [],
    toolCallsUsed: [],
    multimodalDocReads: 0,
  };
}

beforeEach(async () => {});

afterEach(async () => {
  await reset();
});

describe("Graph Shell tools (FTS5 search, neighbors, read-only SQL, R2 read, write guardrails)", () => {
  it("searches nodes, episodes, and messages via FTS5 + substring fallback and traverses graph neighbors", async () => {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("family-shell"));

    await stub.commitMutation({
      nodes: [
        {
          id: "doc:cs-0001",
          type: "Document",
          label: "Acme Chimney Sweeps Visit Notes",
          props: {
            r2_key: "family-shell/2037-11-04/sweep.txt",
            mime_type: "text/plain",
            filename: "sweep.txt",
            kind: "document",
            reference: "CS-0001",
          },
        },
        {
          id: "org:acme-chimney-sweeps",
          type: "Organization",
          label: "Acme Chimney Sweeps Ltd",
          props: { phone: "07700 900123", email: "martin@example.com" },
        },
        {
          id: "person:martin-webb",
          type: "Person",
          label: "Martin Webb",
          props: { role: "Chimney Sweep" },
        },
        {
          id: "event:chimney-sweep-2037-11-04",
          type: "Event",
          label: "Chimney Sweep Visit",
          props: {
            date: "2037-11-04",
            location: "12 Orchard Lane, Millbrook",
          },
        },
      ],
      edges: [
        {
          source_id: "doc:cs-0001",
          target_id: "event:chimney-sweep-2037-11-04",
          relation: "PROVES",
          props: {},
        },
        {
          source_id: "person:martin-webb",
          target_id: "event:chimney-sweep-2037-11-04",
          relation: "ATTENDS",
          props: {},
        },
        {
          source_id: "person:martin-webb",
          target_id: "org:acme-chimney-sweeps",
          relation: "ASSIGNED_TO",
          props: {},
        },
      ],
    });

    await testEnv.MEDIA_BUCKET.put(
      "family-shell/2037-11-04/sweep.txt",
      "Chimney swept. No blockages found in the flue.",
      { httpMetadata: { contentType: "text/plain" } }
    );

    const state = makeState();
    const tools = buildGraphShellTools({
      familyId: "family-shell",
      stub,
      env: testEnv,
      messageId: "m-1",
      senderId: "5550001",
      senderName: "Robin",
      timestamp: "2037-11-04T23:50:00Z",
      state,
    });

    // 1. search_brain via FTS5 (including natural-language multi-word queries)
    const searchRes = (await tools.search_brain.execute!(
      { query: "Which day does Martin visit", scopes: ["node"] },
      { toolCallId: "tc-1", messages: [], context: {} }
    )) as { count: number; hits: Array<{ id: string }> };
    expect(searchRes.count).toBeGreaterThan(0);
    expect(searchRes.hits.map((h) => h.id)).toContain("person:martin-webb");

    // 2. get_neighbors traversal
    const neighbors = (await tools.get_neighbors.execute!(
      { nodeId: "person:martin-webb", depth: 1 },
      { toolCallId: "tc-2", messages: [], context: {} }
    )) as { nodes: Array<{ id: string }>; edges: Array<{ relation: string }> };
    expect(neighbors.nodes.map((n) => n.id)).toContain("org:acme-chimney-sweeps");
    expect(neighbors.nodes.map((n) => n.id)).toContain("event:chimney-sweep-2037-11-04");

    // 3. query_sql read-only shell succeeds on SELECT and blocks writes
    const sqlOk = (await tools.query_sql.execute!(
      {
        sql: "SELECT id, json_extract(props, '$.email') AS email FROM nodes WHERE type = 'Organization'",
      },
      { toolCallId: "tc-3", messages: [], context: {} }
    )) as { ok: boolean; rows?: Array<Record<string, unknown>> };
    expect(sqlOk.ok).toBe(true);
    expect(sqlOk.rows?.[0]?.email).toBe("martin@example.com");

    const sqlBlocked = (await tools.query_sql.execute!(
      { sql: "DELETE FROM nodes" },
      { toolCallId: "tc-4", messages: [], context: {} }
    )) as { ok: boolean; error?: string };
    expect(sqlBlocked.ok).toBe(false);
    expect(sqlBlocked.error).toContain("Only read-only SELECT or WITH");

    // 4. read_document re-opens archived text file from private R2 bucket
    const docRead = (await tools.read_document.execute!(
      { docId: "doc:cs-0001" },
      { toolCallId: "tc-5", messages: [], context: {} }
    )) as { ok: boolean; content?: string };
    expect(docRead.ok).toBe(true);
    expect(docRead.content).toContain("No blockages found in the flue");
  });

  it("enforces deterministic low-stakes vs high-stakes write guardrails in tools", async () => {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("family-guard"));
    const state = makeState();
    const tools = buildGraphShellTools({
      familyId: "family-guard",
      stub,
      env: testEnv,
      messageId: "m-2",
      senderId: "5550001",
      senderName: "Robin",
      timestamp: "2037-11-04T23:50:00Z",
      state,
    });

    // Attempting to auto-commit an Event via commit_low_stakes MUST fail!
    const rejected = (await tools.commit_low_stakes.execute!(
      {
        summary: "Added dentist appointment",
        nodes: [
          {
            id: "event:dentist-2037-11-12",
            type: "Event",
            label: "Dentist",
            attributes: [{ key: "start_time", value: "2037-11-12T15:00:00Z" }],
          },
        ],
        edges: [],
      },
      { toolCallId: "tc-bad", messages: [], context: {} }
    )) as { ok: boolean; error?: string };
    expect(rejected.ok).toBe(false);
    expect(rejected.error).toContain("propose_calendar_change");

    // Retired Item nodes are rejected by commit_low_stakes (directed to manage_shopping)
    const rejectedItem = (await tools.commit_low_stakes.execute!(
      {
        summary: "Add Oat Milk",
        nodes: [
          {
            id: "item:oat-milk",
            type: "Item",
            label: "Oat Milk",
            attributes: [],
          },
        ],
        edges: [],
      },
      { toolCallId: "tc-item-bad", messages: [], context: {} }
    )) as { ok: boolean; error?: string };
    expect(rejectedItem.ok).toBe(false);
    expect(rejectedItem.error).toContain("manage_shopping");

    // Low-stakes bio note via commit_low_stakes succeeds!
    const lowOk = (await tools.commit_low_stakes.execute!(
      {
        summary: "Saved Gran's tea preference.",
        nodes: [
          {
            id: "person:gran",
            type: "Person",
            label: "Gran",
            attributes: [{ key: "prefers", value: "Earl Grey" }],
          },
        ],
        edges: [],
      },
      { toolCallId: "tc-low", messages: [], context: {} }
    )) as { ok: boolean; nodesUpserted?: number };
    expect(lowOk.ok).toBe(true);
    expect(lowOk.nodesUpserted).toBe(1);
    expect(state.committedLowStakes).toHaveLength(1);

    // Event via propose_high_stakes stages cleanly without mutating nodes yet!
    const staged = (await tools.propose_high_stakes.execute!(
      {
        summary: "Add Dentist appointment on Dec 10 at 3pm?",
        reason: "Calendar event requires confirmation",
        nodes: [
          {
            id: "event:dentist-2037-11-12",
            type: "Event",
            label: "Dentist",
            attributes: [{ key: "start_time", value: "2037-11-12T15:00:00Z" }],
          },
        ],
        edges: [],
      },
      { toolCallId: "tc-high", messages: [], context: {} }
    )) as { ok: boolean; status?: string };
    expect(staged.ok).toBe(true);
    expect(staged.status).toBe("pending_confirmation");
    expect(state.stagedProposals).toHaveLength(1);

    const snapshot = await stub.getGraphSnapshot();
    expect(snapshot.nodes.map((n) => n.id)).toEqual(["person:gran"]);
    expect(snapshot.staged_actions).toHaveLength(1);
    expect(snapshot.staged_actions[0]?.status).toBe("pending");
  });

  it("merges duplicate nodes into canonical IDs, repoints edges, and deletes stray nodes cleanly", async () => {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("family-hygiene"));

    await stub.commitMutation({
      nodes: [
        {
          id: "org:acme-chimney-sweeps",
          type: "Organization",
          label: "Acme Chimney Sweeps Ltd",
          props: { phone: "07700 900123" },
        },
        {
          id: "organization:acme-chimney-sweeps",
          type: "Organization",
          label: "Acme Chimney Sweeps Ltd",
          props: { website: "example-club.org.uk" },
        },
        {
          id: "person:martin-webb",
          type: "Person",
          label: "Martin Webb",
          props: {},
        },
        {
          id: "document:stray-dup",
          type: "Document",
          label: "Stray Duplicate",
          props: {},
        },
      ],
      edges: [
        {
          source_id: "person:martin-webb",
          target_id: "organization:acme-chimney-sweeps",
          relation: "SERVICED_BY",
          props: {},
        },
        {
          source_id: "document:stray-dup",
          target_id: "person:martin-webb",
          relation: "MENTIONS",
          props: {},
        },
      ],
    });

    const merged = await stub.mergeNodes(
      "organization:acme-chimney-sweeps",
      "org:acme-chimney-sweeps"
    );
    expect(merged).toEqual({ merged: true, repointedEdges: 1 });

    const deleted = await stub.deleteNode("document:stray-dup");
    expect(deleted).toEqual({ deleted: true });

    const snapshot = await stub.getGraphSnapshot();
    expect(snapshot.nodes.map((n) => n.id).sort()).toEqual([
      "org:acme-chimney-sweeps",
      "person:martin-webb",
    ]);
    const org = snapshot.nodes.find((n) => n.id === "org:acme-chimney-sweeps");
    expect(org?.props).toEqual({
      phone: "07700 900123",
      website: "example-club.org.uk",
    });
    expect(snapshot.edges).toEqual([
      {
        source_id: "person:martin-webb",
        target_id: "org:acme-chimney-sweeps",
        relation: "SERVICED_BY",
        props: {},
      },
    ]);
  });

  it("supports family & scheduling ontology (Vehicle, Routine, WORKS_AT, SIBLING_OF, OWNS, INSTANCE_OF) and surfaces routines & renewals in daily briefing", async () => {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("family-ontology"));
    const state = makeState();
    const tools = buildGraphShellTools({
      familyId: "family-ontology",
      stub,
      env: testEnv,
      messageId: "m-ont",
      senderId: "5550001",
      senderName: "Robin",
      timestamp: "2037-11-05T07:00:00Z",
      state,
    });

    // Routine and Vehicle must be rejected by commit_low_stakes.
    const badVehicle = (await tools.commit_low_stakes.execute!(
      {
        summary: "Saved family car",
        nodes: [
          {
            id: "car:vw-golf",
            type: "Vehicle",
            label: "VW Golf",
            attributes: [{ key: "mot_due", value: "2037-11-12" }],
          },
        ],
        edges: [],
      },
      { toolCallId: "tc-veh", messages: [], context: {} }
    )) as { ok: boolean };
    expect(badVehicle.ok).toBe(false);

    // Stage via propose_high_stakes with alias prefixes (`car:` -> `vehicle:`, `schedule:` -> `routine:`).
    const staged = (await tools.propose_high_stakes.execute!(
      {
        summary: "Save VW Golf MOT and Thursday Football routine?",
        reason: "Vehicle renewal and recurring family schedule",
        nodes: [
          {
            id: "person:robin",
            type: "Person",
            label: "Robin",
            attributes: [],
          },
          {
            id: "car:vw-golf",
            type: "Vehicle",
            label: "VW Golf",
            attributes: [{ key: "mot_due", value: "2037-11-12" }],
          },
          {
            id: "schedule:thursday-football",
            type: "Routine",
            label: "Thursday Football Practice",
            attributes: [
              { key: "day_of_week", value: "Thursday" },
              { key: "time", value: "16:30" },
            ],
          },
        ],
        edges: [
          {
            source_id: "person:robin",
            target_id: "car:vw-golf",
            relation: "OWNS",
            attributes: [],
          },
        ],
      },
      { toolCallId: "tc-stage-ont", messages: [], context: {} }
    )) as { ok: boolean; actionId?: string };
    expect(staged.ok).toBe(true);

    // Confirm staged action and verify canonical prefixes were normalized
    // (stray Routine node routed cleanly into calendar_events as cal:thursday-football).
    await stub.confirmStagedAction(staged.actionId!);
    const snapshot = await stub.getGraphSnapshot();
    expect(snapshot.nodes.map((n) => n.id)).toContain("vehicle:vw-golf");
    expect(
      snapshot.calendar_events?.map((c) => c.id)
    ).toContain("cal:thursday-football");
    expect(snapshot.edges).toContainEqual({
      source_id: "person:robin",
      target_id: "vehicle:vw-golf",
      relation: "OWNS",
      props: {},
    });

    // Add recurring RRULE on the routine and a Calendar deadline linked ABOUT the vehicle
    await stub.upsertCalendarEvent({
      id: "cal:thursday-football",
      kind: "routine",
      title: "Thursday Football Practice",
      start_at: "2037-11-05T16:30:00Z",
      rrule: "FREQ=WEEKLY;BYDAY=TH",
    });
    await stub.upsertCalendarEvent({
      id: "cal:vw-golf-mot",
      kind: "deadline",
      title: "MOT Due",
      start_at: "2037-11-12",
      all_day: true,
      links: [{ node_id: "vehicle:vw-golf", relation: "ABOUT" }],
    });

    // 2037-11-05 is a Thursday — briefing should surface BOTH the Thursday Routine AND the 14-day MOT renewal!
    const briefing = await stub.buildDailyBriefing("2037-11-05T07:30:00Z");
    expect(briefing).toContain("Thursday Football Practice");
    expect(briefing).toContain("VW Golf: MOT Due (Thu 12 Nov)");
  });
});
