import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { buildGraphShellTools, type AgentToolState } from "../src/ai/tools";
import type { KinbrainEnv } from "../src/env";

const testEnv: KinbrainEnv = env;
const TOOL_CTX = { toolCallId: "tc", messages: [], context: {} };

afterEach(async () => {
  await reset();
});

type Clarify = { ok: boolean; status?: string; ask?: Array<{ mention: string; options: string[]; ids: string[] }> };

async function setup(name: string, extra: { untrustedSource?: boolean } = {}) {
  const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(name));
  await stub.commitMutation({
    nodes: [
      { id: "person:robin", type: "Person", label: "Robin Hartley" },
      { id: "person:poppy", type: "Person", label: "Poppy Hartley" },
      { id: "person:nadia-rowan", type: "Person", label: "Nadia Rowan" },
      { id: "person:nadia-smith", type: "Person", label: "Nadia Smith" },
      { id: "person:tom-a", type: "Person", label: "Tom Archer" },
      { id: "person:tom-b", type: "Person", label: "Tom Baker" },
      { id: "org:st-marys", type: "Organization", label: "St Mary's" },
    ],
    edges: [{ source_id: "person:nadia-rowan", target_id: "org:st-marys", relation: "ENROLLED_AT" }],
  });
  const state: AgentToolState = { stagedProposals: [], committedLowStakes: [], toolCallsUsed: [], multimodalDocReads: 0 };
  const tools = buildGraphShellTools({
    familyId: name,
    stub,
    env: testEnv,
    messageId: "m-1",
    senderId: "u-1",
    senderName: "Robin",
    timestamp: "2037-12-06T09:00:00Z",
    approvalMode: "smart",
    state,
    ...extra,
  });
  const nodeCount = async () => (await stub.getGraphSnapshot()).nodes.length;
  return { stub, state, tools, nodeCount };
}

const nadia = { id: "person:nadia", type: "Person" as const, label: "Nadia", attributes: [] };

describe("asking which one", () => {
  it("remember asks about Nadia and saves nothing", async () => {
    const { stub, state, tools, nodeCount } = await setup("ask-remember");
    const before = await nodeCount();
    const res = (await tools.remember.execute!(
      {
        summary: "Nadia looks after Rex the dog",
        nodes: [nadia, { id: "pet:rex", type: "Pet", label: "Rex", attributes: [] }],
        edges: [{ source_id: "person:nadia", target_id: "pet:rex", relation: "CARES_FOR", attributes: [] }],
      },
      TOOL_CTX
    )) as Clarify;
    expect(res.status).toBe("needs_clarification");
    expect(res.ask?.[0]?.options).toEqual(["Nadia Rowan (St Mary's)", "Nadia Smith"]);
    expect(res.ask?.[0]?.ids).toEqual(["person:nadia-rowan", "person:nadia-smith"]);
    expect(await stub.getNodeById("pet:rex")).toBeNull();
    expect(await nodeCount()).toBe(before);
    expect(state.committedLowStakes).toHaveLength(0);
    expect(state.stagedProposals).toHaveLength(0);
  });

  it("propose_calendar_change holds the event while Nadia is unclear", async () => {
    const { stub, state, tools, nodeCount } = await setup("ask-calendar");
    const before = await nodeCount();
    const res = (await tools.propose_calendar_change.execute!(
      {
        summary: "Nadia at Poppy's party",
        reason: "Party",
        operations: [
          {
            op: "upsert",
            id: "cal:party",
            kind: "event",
            title: "Poppy's party",
            start_at: "2037-12-12T14:00:00Z",
            links: [{ node_id: "person:nadia", relation: "ATTENDS" }],
          },
        ],
        nodes: [nadia],
        edges: [],
      },
      TOOL_CTX
    )) as Clarify;
    expect(res.status).toBe("needs_clarification");
    expect(await stub.getCalendarEventById("cal:party")).toBeNull();
    expect(await stub.listPendingStagedActions(10)).toHaveLength(0);
    expect(state.stagedProposals).toHaveLength(0);
    expect(await nodeCount()).toBe(before);
  });

  it("manage_todos asks about two mentions at once", async () => {
    const { stub, tools } = await setup("ask-todos");
    const res = (await tools.manage_todos.execute!(
      {
        summary: "Thank-you cards",
        reason: "Explicit",
        origin: "explicit",
        operations: [{ op: "upsert", title: "Thank-you cards for Nadia and Tom" }],
        nodes: [nadia, { id: "person:tom", type: "Person", label: "Tom", attributes: [] }],
        edges: [],
      },
      TOOL_CTX
    )) as Clarify;
    expect(res.status).toBe("needs_clarification");
    expect(res.ask?.map((a) => a.mention)).toEqual(["Nadia", "Tom"]);
    expect(await stub.listTodos()).toHaveLength(0);
  });

  it("retry with the chosen id saves", async () => {
    const { state, tools } = await setup("ask-retry");
    const res = (await tools.propose_calendar_change.execute!(
      {
        summary: "Nadia at Poppy's party",
        reason: "Party",
        operations: [
          {
            op: "upsert",
            id: "cal:party",
            kind: "event",
            title: "Poppy's party",
            start_at: "2037-12-12T14:00:00Z",
            links: [{ node_id: "person:nadia-smith", relation: "ATTENDS" }],
          },
        ],
        nodes: [],
        edges: [],
      },
      TOOL_CTX
    )) as Clarify;
    expect(res.ok).toBe(true);
    expect(state.stagedProposals).toHaveLength(1);
  });

  it("distinct_from, answering Kinbrain's earlier question, creates a new Nadia", async () => {
    const { stub, tools } = await setup("ask-distinct");
    await stub.rememberOpenQuestions(
      "u-1",
      [{ mention: "Nadia", ids: ["person:nadia-rowan", "person:nadia-smith"], kind: "person", messageId: "m-0", titles: [] }],
      "2037-12-06T08:59:00Z"
    );
    const res = (await tools.remember.execute!(
      {
        summary: "Nadia the new neighbour",
        nodes: [{ ...nadia, attributes: [{ key: "distinct_from", value: "person:nadia-rowan,person:nadia-smith" }] }],
        edges: [],
      },
      TOOL_CTX
    )) as Clarify;
    expect(res.ok).toBe(true);
    expect((await stub.getNodeById("person:nadia"))?.label).toBe("Nadia");
  });

  it("untrusted source drops the unclear mention and keeps the rest", async () => {
    const { stub, tools } = await setup("ask-untrusted", { untrustedSource: true });
    const res = (await tools.remember.execute!(
      {
        summary: "PTA newsletter",
        nodes: [nadia, { id: "org:pta", type: "Organization", label: "St Mary's PTA", attributes: [] }],
        edges: [{ source_id: "person:nadia", target_id: "org:pta", relation: "RELATED_TO", attributes: [] }],
      },
      TOOL_CTX
    )) as Clarify;
    expect(res.ok).toBe(true);
    expect((await stub.getNodeById("org:pta"))?.label).toBe("St Mary's PTA");
    expect(await stub.getNodeById("person:nadia")).toBeNull();
    const snap = await stub.getGraphSnapshot();
    expect(snap.edges.filter((e) => e.target_id === "org:pta")).toHaveLength(0);
  });

  it("untrusted to-do assigned to an unclear person still saves, unassigned", async () => {
    const { tools } = await setup("ask-untrusted-assignee", { untrustedSource: true });
    const res = (await tools.manage_todos.execute!(
      {
        summary: "Cake for the fair",
        reason: "Email",
        origin: "suggested",
        operations: [{ op: "upsert", title: "Bring a cake to the fair", assignee_person_id: "person:nadia" }],
        nodes: [nadia],
        edges: [],
      },
      TOOL_CTX
    )) as { ok: boolean; error?: string };
    expect(res.error).toBeUndefined();
    expect(res.ok).toBe(true);
  });

  describe("people named only by title and surname", () => {
    const appointment = (extra: { links?: Array<{ node_id: string; relation: string }>; nodes?: unknown[] } = {}) => ({
      summary: "Leo's appointment with Dr Patel",
      reason: "Appointment",
      operations: [
        {
          op: "upsert",
          id: "cal:dr-patel",
          kind: "event",
          title: "Leo's appointment with Dr Patel",
          start_at: "2037-12-08T10:00:00Z",
          links: extra.links ?? [],
        },
      ],
      nodes: extra.nodes ?? [],
      edges: [],
    });

    async function withPatel(name: string) {
      const ctx = await setup(name);
      await ctx.stub.commitMutation({ nodes: [{ id: "person:priya-patel", type: "Person", label: "Priya Patel" }], edges: [] });
      return ctx;
    }

    it("asks whether Dr Patel is the Patel Kinbrain knows, and holds the entry", async () => {
      const { stub, state, tools } = await withPatel("titled-ask");
      const res = (await tools.propose_calendar_change.execute!(appointment() as never, TOOL_CTX)) as Clarify;
      expect(res.status).toBe("needs_clarification");
      expect(res.ask).toEqual([{ mention: "Dr Patel", options: ["Priya Patel"], ids: ["person:priya-patel"] }]);
      expect(state.stagedProposals).toHaveLength(0);
      expect(await stub.listPendingStagedActions(10)).toHaveLength(0);
    });

    it("goes ahead once the entry links the person", async () => {
      const { tools } = await withPatel("titled-linked");
      const res = (await tools.propose_calendar_change.execute!(
        appointment({ links: [{ node_id: "person:priya-patel", relation: "ABOUT" }] }) as never,
        TOOL_CTX
      )) as Clarify;
      expect(res.ok).toBe(true);
    });

    it("goes ahead with a new Dr Patel the user said is someone else", async () => {
      const { stub, tools } = await withPatel("titled-new");
      await stub.rememberOpenQuestions(
        "u-1",
        [{ mention: "Dr Patel", ids: ["person:priya-patel"], kind: "person", messageId: "m-0", titles: [] }],
        "2037-12-06T08:59:00Z"
      );
      const res = (await tools.propose_calendar_change.execute!(
        appointment({
          nodes: [{ id: "person:dr-patel", type: "Person", label: "Dr Patel", attributes: [{ key: "distinct_from", value: "person:priya-patel" }] }],
          links: [{ node_id: "person:dr-patel", relation: "ABOUT" }],
        }) as never,
        TOOL_CTX
      )) as Clarify;
      expect(res.ok).toBe(true);
      expect((await stub.getNodeById("person:dr-patel"))?.label).toBe("Dr Patel");
    });

    it("says nothing when no known person has that surname", async () => {
      const { tools } = await setup("titled-unknown");
      const res = (await tools.propose_calendar_change.execute!(appointment() as never, TOOL_CTX)) as Clarify;
      expect(res.ok).toBe(true);
    });

    it("asks from a to-do title too", async () => {
      const { stub, tools } = await withPatel("titled-todo");
      const res = (await tools.manage_todos.execute!(
        { summary: "Call Dr Patel", reason: "Explicit", origin: "explicit", operations: [{ op: "upsert", title: "Call Dr Patel about Leo" }] },
        TOOL_CTX
      )) as Clarify;
      expect(res.status).toBe("needs_clarification");
      expect(await stub.listTodos()).toHaveLength(0);
    });
  });
});
