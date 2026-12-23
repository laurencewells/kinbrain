import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { localDateTimeToUtcIso } from "../src/calendar/recurrence";
import { reuseExistingNodes } from "../src/ai/nodeReuse";
import { buildGraphShellTools, type AgentToolState } from "../src/ai/tools";
import type { KinbrainEnv } from "../src/env";

const testEnv: KinbrainEnv = env;
const call = { toolCallId: "tc", messages: [], context: {} };

function setup(familyId: string) {
  const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(familyId));
  const state: AgentToolState = { stagedProposals: [], committedLowStakes: [], toolCallsUsed: [], multimodalDocReads: 0 };
  const tools = buildGraphShellTools({
    familyId,
    stub,
    env: testEnv,
    messageId: "m-r3",
    senderId: "u-1",
    senderName: "Robin",
    timestamp: "2037-12-04T10:00:00Z",
    approvalMode: "smart",
    state,
  });
  return { stub, state, tools };
}

type Staged = { payload: { calendarProposals?: Array<{ start_at: string; end_at?: string }>; nodes?: Array<{ id: string }>; edges?: Array<{ source_id: string; target_id: string; relation: string }> } };

afterEach(async () => {
  await reset();
});

describe("localDateTimeToUtcIso", () => {
  it("applies BST in summer and GMT in winter", () => {
    expect(localDateTimeToUtcIso("2038-07-15T19:00", "Europe/London")).toBe("2038-07-15T18:00:00.000Z");
    expect(localDateTimeToUtcIso("2037-12-08T15:30", "Europe/London")).toBe("2037-12-08T15:30:00.000Z");
  });
  it("leaves Z/offset timestamps and dates alone", () => {
    expect(localDateTimeToUtcIso("2038-07-15T19:00:00Z", "Europe/London")).toBeNull();
    expect(localDateTimeToUtcIso("2038-07-15T19:00:00+01:00", "Europe/London")).toBeNull();
    expect(localDateTimeToUtcIso("2038-07-15", "Europe/London")).toBeNull();
  });
});

describe("propose_calendar_change local times", () => {
  it("converts local wall-clock start/end to UTC using the household timezone", async () => {
    const { tools, state } = setup("r3-local");
    const res = (await tools.propose_calendar_change.execute!(
      {
        summary: "Gala",
        reason: "r",
        operations: [{ op: "upsert", kind: "event", title: "Swimming gala", start_at: "2038-07-15T19:00", end_at: "2038-07-15T20:30" }],
      },
      call
    )) as { ok?: boolean };
    expect(res.ok).toBe(true);
    const op = (state.stagedProposals[0]!.staged as unknown as Staged).payload.calendarProposals![0]!;
    expect(op.start_at).toBe("2038-07-15T18:00:00.000Z");
    expect(op.end_at).toBe("2038-07-15T19:30:00.000Z");
  });
});

describe("same-turn duplicate proposals", () => {
  it("does not stage an identical calendar proposal twice in one turn", async () => {
    const { tools, state } = setup("r3-dup");
    const args = {
      summary: "Nativity",
      reason: "newsletter",
      operations: [{ op: "upsert" as const, kind: "event" as const, title: "Nativity Play", start_at: "2037-12-11T14:00" }],
    };
    const first = (await tools.propose_calendar_change.execute!(args, call)) as { ok?: boolean };
    const second = (await tools.propose_calendar_change.execute!(
      { ...args, operations: [{ ...args.operations[0]!, title: "Nativity play!" }] },
      call
    )) as { ok?: boolean; status?: string };
    expect(first.ok).toBe(true);
    expect(second.status).toBe("already_proposed");
    expect(state.stagedProposals).toHaveLength(1);
  });

  it("still allows a retry after a rejected (past-date) attempt", async () => {
    const { tools, state } = setup("r3-retry");
    const bad = (await tools.propose_calendar_change.execute!(
      { summary: "INSET", reason: "r", operations: [{ op: "upsert", kind: "deadline", title: "INSET Day", start_at: "2037-01-05", all_day: true }] },
      call
    )) as { ok?: boolean };
    const good = (await tools.propose_calendar_change.execute!(
      { summary: "INSET", reason: "r", operations: [{ op: "upsert", kind: "deadline", title: "INSET Day", start_at: "2038-01-05", all_day: true }] },
      call
    )) as { ok?: boolean };
    expect(bad.ok).toBe(false);
    expect(good.ok).toBe(true);
    expect(state.stagedProposals).toHaveLength(1);
  });
});

describe("entity reuse", () => {
  it("maps a new same-named Organization onto the existing node and re-points edges", async () => {
    const { stub } = setup("r3-reuse");
    await stub.commitMutation({
      nodes: [
        { id: "org:st-marys", type: "Organization", label: "St Mary's Primary School" },
        { id: "person:poppy", type: "Person", label: "Poppy" },
      ],
      edges: [],
    });
    const out = await reuseExistingNodes(
      stub,
      [
        { id: "org:st-marys-primary", type: "Organization", label: "St Mary's Primary School", props: { phone: "1" } },
        { id: "person:priya-patel", type: "Person", label: "Mrs Priya Patel", props: {} },
      ],
      [
        { source_id: "person:poppy", target_id: "org:st-marys-primary", relation: "ENROLLED_AT" },
        { source_id: "person:priya-patel", target_id: "org:st-marys-primary", relation: "WORKS_AT" },
      ]
    );
    expect(out.nodes.map((n) => n.id).sort()).toEqual(["org:st-marys", "person:priya-patel"]);
    expect(out.nodes.find((n) => n.id === "org:st-marys")!.props).toMatchObject({ phone: "1" });
    expect(out.edges.map((e) => e.target_id)).toEqual(["org:st-marys", "org:st-marys"]);
  });

  it("matches a vehicle by registration even with a different label", async () => {
    const { stub } = setup("r3-reg");
    await stub.commitMutation({
      nodes: [{ id: "vehicle:golf", type: "Vehicle", label: "Blue VW Golf", props: { registration: "AB19 XYZ" } }],
      edges: [],
    });
    const out = await reuseExistingNodes(
      stub,
      [{ id: "vehicle:vw-golf-ab19xyz", type: "Vehicle", label: "Volkswagen Golf", props: { registration: "ab19xyz" } }],
      []
    );
    expect(out.nodes[0]!.id).toBe("vehicle:golf");
    expect(out.remap.get("vehicle:vw-golf-ab19xyz")).toBe("vehicle:golf");
  });

  it("propose_high_stakes reuses an existing school instead of staging a duplicate", async () => {
    const { stub, tools, state } = setup("r3-hs");
    await stub.commitMutation({
      nodes: [
        { id: "org:st-marys", type: "Organization", label: "St Mary's Primary School" },
        { id: "person:poppy", type: "Person", label: "Poppy" },
      ],
      edges: [],
    });
    await tools.propose_high_stakes.execute!(
      {
        summary: "School",
        reason: "welcome letter",
        nodes: [{ id: "org:st-marys-primary-school", type: "Organization", label: "St Mary's Primary School", attributes: [] }],
        edges: [{ source_id: "person:poppy", target_id: "org:st-marys-primary-school", relation: "ENROLLED_AT", attributes: [] }],
      } as never,
      call
    );
    const payload = (state.stagedProposals[0]!.staged as unknown as Staged).payload;
    expect(payload.nodes!.map((n) => n.id)).toEqual(["org:st-marys"]);
    expect(payload.edges![0]!.target_id).toBe("org:st-marys");
  });
});

describe("todo dedupe across personal/shared scope", () => {
  it("treats an identical shared vs personal TODO as the same, but not two people's chores", async () => {
    const { stub } = setup("r3-todo");
    await stub.commitMutation({
      nodes: [
        { id: "person:robin", type: "Person", label: "Robin" },
        { id: "person:poppy", type: "Person", label: "Poppy" },
      ],
      edges: [],
    });
    await stub.applyTodoOps(
      [{ op: "upsert", title: "Call the plumber about the boiler", assignee_person_id: "person:robin" }],
      { actorName: "Robin" }
    );
    const shared = await stub.findDuplicateTodo({ title: "Call the plumber about the boiler", assignee_person_id: null });
    expect(shared?.todo.title).toBe("Call the plumber about the boiler");
    const poppy = await stub.findDuplicateTodo({ title: "Call the plumber about the boiler", assignee_person_id: "person:poppy" });
    expect(poppy).toBeNull();
  });
});
