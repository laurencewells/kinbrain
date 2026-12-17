import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { buildGraphShellTools, type AgentToolState } from "../src/ai/tools";
import { linkKnownEntities, mentions, type KnownEntity } from "../src/ai/capture";
import type { ApprovalMode } from "../src/graph/types";
import type { KinbrainEnv } from "../src/env";

const testEnv: KinbrainEnv = env;
const TOOL_CTX = { toolCallId: "tc", messages: [], context: {} };

afterEach(async () => {
  await reset();
});

function makeState(): AgentToolState {
  return { stagedProposals: [], committedLowStakes: [], toolCallsUsed: [], multimodalDocReads: 0 };
}

type LinkOp = {
  op: string;
  title?: string;
  notes?: string;
  location?: string;
  assignee_person_id?: string;
  links?: Array<{ node_id: string; relation: string; props?: Record<string, unknown> }>;
};

const KNOWN: KnownEntity[] = [
  { id: "person:poppy-hartley", type: "Person", label: "Poppy Hartley" },
  { id: "person:nadia-rowan", type: "Person", label: "Nadia Rowan", props: { aliases: "Jessie" } },
  { id: "person:nadia-smith", type: "Person", label: "Nadia Smith" },
  { id: "pet:biscuit", type: "Pet", label: "Biscuit" },
  { id: "org:st-marys", type: "Organization", label: "St Mary's" },
  { id: "place:home", type: "Place", label: "Home" },
  { id: "place:peak-hq", type: "Place", label: "Peak HQ" },
  { id: "item:milk", type: "Item", label: "Milk" },
];

describe("linkKnownEntities", () => {
  it("matches whole words, possessives and case rules", () => {
    expect(mentions("take poppy to swimming", "Poppy", true)).toBe(true);
    expect(mentions("Poppy's parents evening", "Poppy", true)).toBe(true);
    expect(mentions("Poppyseed delivery", "Poppy", true)).toBe(false);
    expect(mentions("st mary's fair", "St Mary's", false)).toBe(false);
    expect(mentions("St Mary's fair", "St Mary's", false)).toBe(true);
  });

  it("links people, pets, orgs and places named in calendar entries", () => {
    const { ops, added } = linkKnownEntities<LinkOp>(
      [
        { op: "upsert", title: "Poppy nativity at St Mary's", notes: "Biscuit to kennels", links: [] },
        { op: "upsert", title: "Bootcamp", location: "Peak HQ", notes: "meet at Peak HQ" },
        { op: "cancel", title: "Poppy" },
      ],
      KNOWN,
      "calendar"
    );
    expect(added).toBe(4);
    expect(ops[0]!.links!.map((l) => `${l.relation} ${l.node_id}`)).toEqual([
      "ATTENDS person:poppy-hartley",
      "ABOUT pet:biscuit",
      "ABOUT org:st-marys",
    ]);
    expect(ops[0]!.links!.every((l) => l.props?.auto === true)).toBe(true);
    expect(ops[1]!.links!.map((l) => `${l.relation} ${l.node_id}`)).toEqual(["LOCATED_AT place:peak-hq"]);
    expect(ops[2]).toEqual({ op: "cancel", title: "Poppy" });
  });

  it("skips ambiguous first names, generic places, items, assignees and existing links", () => {
    const { ops, added } = linkKnownEntities<LinkOp>(
      [
        { op: "upsert", title: "Nadia coffee at home", links: [] },
        { op: "upsert", title: "Ask Jessie about milk", links: [] },
        { op: "upsert", title: "Poppy homework", assignee_person_id: "person:poppy-hartley" },
        { op: "upsert", title: "Biscuit vet", links: [{ node_id: "pet:biscuit", relation: "ABOUT" }] },
      ],
      KNOWN,
      "todo"
    );
    expect(ops[0]!.links).toEqual([]);
    expect(ops[1]!.links!.map((l) => `${l.relation} ${l.node_id}`)).toEqual(["ABOUT person:nadia-rowan"]);
    expect(ops[2]!.links).toBeUndefined();
    expect(ops[3]!.links).toHaveLength(1);
    expect(added).toBe(1);
  });
});

describe("silent capture in the agent tools", () => {
  async function setup(name: string, approvalMode: ApprovalMode = "smart", extra: { untrustedSource?: boolean } = {}) {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(name));
    await stub.commitMutation({
      nodes: [
        { id: "person:robin", type: "Person", label: "Robin Hartley" },
        { id: "person:poppy", type: "Person", label: "Poppy Hartley" },
        { id: "org:st-marys", type: "Organization", label: "St Mary's", props: { phone: "01865 000000" } },
      ],
      edges: [],
    });
    const state = makeState();
    const tools = buildGraphShellTools({
      familyId: name,
      stub,
      env: testEnv,
      messageId: "m-1",
      senderId: "u-1",
      senderName: "Robin",
      timestamp: "2026-12-05T09:00:00Z",
      approvalMode,
      state,
      ...extra,
    });
    return { stub, state, tools };
  }

  it("remember saves people, places and relationships with no card", async () => {
    const { stub, state, tools } = await setup("remember-silent", "strict");
    const res = (await tools.remember.execute!(
      {
        summary: "Poppy goes to St Mary's; the family has a dog called Biscuit",
        nodes: [{ id: "pet:biscuit", type: "Pet", label: "Biscuit", attributes: [] }],
        edges: [
          { source_id: "person:poppy", target_id: "org:st-marys", relation: "ENROLLED_AT", attributes: [] },
          { source_id: "person:robin", target_id: "pet:biscuit", relation: "CARES_FOR", attributes: [] },
        ],
      },
      TOOL_CTX
    )) as { ok: boolean; status: string };
    expect(res).toMatchObject({ ok: true, status: "saved" });
    expect(state.stagedProposals).toHaveLength(0);
    expect(state.committedLowStakes).toHaveLength(0);
    expect(state.remembered).toEqual([expect.objectContaining({ nodeCount: 1, edgeCount: 2 })]);
    expect((await stub.getNodeById("pet:biscuit"))?.label).toBe("Biscuit");
    const edges = (await stub.getGraphSnapshot()).edges.map((e) => `${e.source_id} ${e.relation} ${e.target_id}`);
    expect(edges).toContain("person:poppy ENROLLED_AT org:st-marys");
  });

  it("remember holds money details for Confirm and saves other context silently", async () => {
    const { stub, state, tools } = await setup("remember-held");
    const res = (await tools.remember.execute!(
      {
        summary: "British Gas account and home boiler asset",
        nodes: [
          { id: "account:british-gas", type: "Account", label: "British Gas", attributes: [] },
          { id: "org:british-gas", type: "Organization", label: "British Gas Ltd", attributes: [] },
          { id: "asset:boiler", type: "Asset", label: "Combi Boiler", attributes: [] },
        ],
        edges: [{ source_id: "account:british-gas", target_id: "org:british-gas", relation: "BILLED_BY", attributes: [] }],
      },
      TOOL_CTX
    )) as { ok: boolean; status: string };
    expect(res.status).toBe("saved_and_awaiting_confirmation");
    expect(await stub.getNodeById("account:british-gas")).toBeNull();
    expect((await stub.getNodeById("org:british-gas"))?.label).toBe("British Gas Ltd");
    expect((await stub.getNodeById("asset:boiler"))?.label).toBe("Combi Boiler");
    expect(state.committedLowStakes).toHaveLength(0);
    expect(state.stagedProposals).toHaveLength(1);
    expect(state.stagedProposals[0]!.staged.payload.edges).toHaveLength(1);
  });

  it("remember saves a project now and holds only its money fields", async () => {
    const { stub, state, tools } = await setup("remember-money-split");
    await stub.commitMutation({ nodes: [{ id: "vehicle:golf", type: "Vehicle", label: "Golf" }, { id: "org:northgate", type: "Organization", label: "Northgate" }], edges: [] });
    const res = (await tools.remember.execute!(
      {
        summary: "Kitchen extension with Ward Builders; Golf insured by Northgate",
        nodes: [
          {
            id: "project:kitchen-extension",
            type: "Project",
            label: "Kitchen extension",
            attributes: [
              { key: "budget", value: "£40k" },
              { key: "builder", value: "Ward Builders" },
            ],
          },
        ],
        edges: [
          {
            source_id: "vehicle:golf",
            target_id: "org:northgate",
            relation: "INSURED_BY",
            attributes: [
              { key: "policy_number", value: "NGM-1" },
              { key: "premium", value: "£612.40" },
            ],
          },
        ],
      },
      TOOL_CTX
    )) as { ok: boolean; status: string };
    expect(res.status).toBe("saved_and_awaiting_confirmation");
    const project = await stub.getNodeById("project:kitchen-extension");
    expect(project?.props).toMatchObject({ builder: "Ward Builders" });
    expect(project?.props.budget).toBeUndefined();
    const edge = (await stub.getGraphSnapshot()).edges.find((e) => e.relation === "INSURED_BY");
    expect(edge?.props).toMatchObject({ policy_number: "NGM-1" });
    expect(edge?.props.premium).toBeUndefined();

    const held = state.stagedProposals[0]!.staged.payload;
    expect(held.nodes).toEqual([expect.objectContaining({ id: "project:kitchen-extension", props: { budget: "£40k" } })]);
    await stub.confirmStagedAction(state.stagedProposals[0]!.staged.id);
    expect((await stub.getNodeById("project:kitchen-extension"))?.props).toMatchObject({ budget: "£40k", builder: "Ward Builders" });
    const after = (await stub.getGraphSnapshot()).edges.find((e) => e.relation === "INSURED_BY");
    expect(after?.props).toMatchObject({ policy_number: "NGM-1", premium: "£612.40" });
  });

  it("strict mode still asks before adding shopping items via manage_shopping", async () => {
    const { stub, state, tools } = await setup("remember-strict-item", "strict");
    await tools.manage_shopping.execute!(
      { summary: "Add Milk to the shopping list", ops: [{ op: "add", name: "Milk" }] },
      TOOL_CTX
    );
    expect((await stub.listShopping()).open).toHaveLength(0);
    expect(state.stagedProposals).toHaveLength(1);
    expect(state.stagedProposals[0]!.staged.payload.shoppingProposals).toEqual([
      { op: "add", name: "Milk" },
    ]);
  });

  it("untrusted sources add new things but never overwrite stored facts", async () => {
    const { stub, tools } = await setup("remember-untrusted", "smart", { untrustedSource: true });
    const res = (await tools.remember.execute!(
      {
        summary: "School newsletter",
        nodes: [
          { id: "org:st-marys", type: "Organization", label: "St Marys Academy", attributes: [{ key: "phone", value: "0900 123" }, { key: "website", value: "stmarys.example" }] },
          { id: "org:pta", type: "Organization", label: "St Mary's PTA", attributes: [] },
        ],
        edges: [],
      },
      TOOL_CTX
    )) as { ok: boolean; keptExistingFacts?: string[] };
    expect(res.keptExistingFacts).toEqual(["org:st-marys.phone"]);
    const school = await stub.getNodeById("org:st-marys");
    expect(school?.label).toBe("St Mary's");
    expect(school?.props).toMatchObject({ phone: "01865 000000", website: "stmarys.example" });
    expect((await stub.getNodeById("org:pta"))?.props.source).toBe("email");
  });

  it("manage_todos links the people and orgs a TODO names, without making duplicates look new", async () => {
    const { stub, state, tools } = await setup("todo-autolink");
    const first = (await tools.manage_todos.execute!(
      {
        summary: "Add TODO",
        reason: "Explicit",
        origin: "explicit",
        operations: [{ op: "upsert", title: "Return Poppy's form to St Mary's" }],
      },
      TOOL_CTX
    )) as { ok: boolean; status: string; todos: Array<{ id: string }> };
    expect(first.status).toBe("committed");
    const todo = await stub.getTodoById(first.todos[0]!.id);
    expect(todo?.links.map((l) => `${l.relation} ${l.node_id}`).sort()).toEqual([
      "ABOUT org:st-marys",
      "ABOUT person:poppy",
    ]);

    const again = (await tools.manage_todos.execute!(
      {
        summary: "Add TODO",
        reason: "Explicit",
        origin: "explicit",
        operations: [{ op: "upsert", title: "Return Poppy's form to St Mary's" }],
      },
      { ...TOOL_CTX, toolCallId: "tc-2" }
    )) as { ok: boolean; status: string };
    expect(again.status).toBe("already_exists");
    expect(state.committedLowStakes).toHaveLength(1);
  });

  it("people bundled with a calendar entry are saved even while the entry waits for Confirm", async () => {
    const { stub, state, tools } = await setup("cal-bundle");
    const res = (await tools.propose_calendar_change.execute!(
      {
        summary: "Leo swimming with coach Dan",
        reason: "New routine",
        operations: [
          {
            op: "upsert",
            id: "cal:swim",
            kind: "routine",
            title: "Leo swimming",
            start_at: "2026-12-08T17:00:00Z",
            rrule: "FREQ=WEEKLY;BYDAY=TU",
            links: [{ node_id: "person:dan-price", relation: "ATTENDS" }],
          },
        ],
        nodes: [{ id: "person:dan-price", type: "Person", label: "Dan Price", attributes: [{ key: "role", value: "swimming coach" }] }],
        edges: [],
      },
      TOOL_CTX
    )) as { ok: boolean; actionId?: string };
    expect(res.ok).toBe(true);
    expect(state.stagedProposals).toHaveLength(1);
    expect(state.stagedProposals[0]!.staged.payload.nodes).toHaveLength(0);
    expect((await stub.getNodeById("person:dan-price"))?.label).toBe("Dan Price");
    expect(await stub.getCalendarEventById("cal:swim")).toBeNull();
    await stub.confirmStagedAction(res.actionId!);
    const ev = await stub.getCalendarEventById("cal:swim");
    expect(ev?.links.map((l) => l.node_id)).toContain("person:dan-price");
  });

  it("calendar entries are linked to the people they name", async () => {
    const { stub, tools } = await setup("cal-autolink");
    const res = (await tools.propose_calendar_change.execute!(
      {
        summary: "Add nativity",
        reason: "School event",
        operations: [{ op: "upsert", id: "cal:nativity", kind: "event", title: "Poppy nativity at St Mary's", start_at: "2026-12-16T14:00:00Z" }],
      },
      TOOL_CTX
    )) as { ok: boolean; actionId?: string };
    await stub.confirmStagedAction(res.actionId!);
    const ev = await stub.getCalendarEventById("cal:nativity");
    expect(ev?.links.map((l) => `${l.relation} ${l.node_id}`).sort()).toEqual([
      "ABOUT org:st-marys",
      "ATTENDS person:poppy",
    ]);
  });
});
