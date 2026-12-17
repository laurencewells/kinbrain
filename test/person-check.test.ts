import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { buildGraphShellTools, type AgentToolState } from "../src/ai/tools";
import type { KinbrainEnv } from "../src/env";

const testEnv: KinbrainEnv = env;
const TOOL_CTX = { toolCallId: "tc", messages: [], context: {} };
const NOW = "2026-12-06T09:00:00Z";

afterEach(async () => {
  await reset();
});

type Res = { ok: boolean; status?: string; ask?: Array<{ mention: string; options: string[]; ids: string[] }> };

async function seed(name: string) {
  const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(name));
  await stub.commitMutation({
    nodes: [
      { id: "person:robin", type: "Person", label: "Robin Hartley" },
      { id: "person:poppy", type: "Person", label: "Poppy Hartley" },
      { id: "person:nadia-rowan", type: "Person", label: "Nadia Rowan" },
      { id: "person:nadia-smith", type: "Person", label: "Nadia Smith" },
      { id: "person:priya-patel", type: "Person", label: "Priya Patel" },
      { id: "org:st-marys", type: "Organization", label: "St Mary's" },
      { id: "pet:rex", type: "Pet", label: "Rex" },
    ],
    edges: [{ source_id: "person:nadia-rowan", target_id: "org:st-marys", relation: "ENROLLED_AT" }],
  });
  await stub.registerRecipient({ channel: "telegram", recipientId: "u-1", name: "Robin", role: "admin", personId: "person:robin" });
  return stub;
}

function toolsFor(
  stub: Awaited<ReturnType<typeof seed>>,
  name: string,
  userText: string | undefined,
  extra: { archivedDocumentId?: string; messageId?: string } = {}
) {
  const state: AgentToolState = { stagedProposals: [], committedLowStakes: [], toolCallsUsed: [], multimodalDocReads: 0 };
  const tools = buildGraphShellTools({
    familyId: name,
    stub,
    env: testEnv,
    messageId: extra.messageId ?? "m-1",
    senderId: "u-1",
    senderName: "Robin",
    timestamp: NOW,
    approvalMode: "smart",
    state,
    userText,
    ...extra,
  });
  return { tools, state };
}

const party = (personId: string) => ({
  summary: "Party",
  reason: "Party",
  operations: [
    {
      op: "upsert",
      id: "cal:party",
      kind: "event",
      title: "Poppy's party",
      start_at: "2026-12-12T14:00:00Z",
      links: [{ node_id: personId, relation: "ATTENDS" }],
    },
  ],
  nodes: [],
  edges: [],
});

describe("person check against the user's words", () => {
  it("calendar linking Priya for 'Dr Patel' asks", async () => {
    const stub = await seed("pc-patel");
    const { tools, state } = toolsFor(stub, "pc-patel", "Dr Patel wants to see Poppy on Saturday at 2");
    const res = (await tools.propose_calendar_change.execute!(party("person:priya-patel") as never, TOOL_CTX)) as Res;
    expect(res.status).toBe("needs_clarification");
    expect(res.ask?.[0]).toMatchObject({ mention: "Dr Patel", ids: ["person:priya-patel"] });
    expect(state.stagedProposals).toHaveLength(0);
  });

  it("linking Nadia Rowan for 'Nadia' with two Jesses asks", async () => {
    const stub = await seed("pc-nadia");
    const { tools } = toolsFor(stub, "pc-nadia", "Nadia is coming to Poppy's party on Saturday at 2");
    const res = (await tools.propose_calendar_change.execute!(party("person:nadia-rowan") as never, TOOL_CTX)) as Res;
    expect(res.status).toBe("needs_clarification");
    expect(res.ask?.[0]?.ids.sort()).toEqual(["person:nadia-rowan", "person:nadia-smith"]);
  });

  it("'Nadia ... St Mary's carol concert' linking Nadia Rowan goes ahead: the school she's at settles it", async () => {
    const stub = await seed("pc-nadia-context");
    const { tools } = toolsFor(stub, "pc-nadia-context", "Nadia has the St Mary's carol concert on Thursday at 6");
    const concert = {
      summary: "Carol concert",
      reason: "Concert",
      operations: [
        {
          op: "upsert",
          id: "cal:concert",
          kind: "event",
          title: "St Mary's carol concert",
          start_at: "2026-12-10T18:00:00Z",
          links: [{ node_id: "person:nadia-rowan", relation: "ATTENDS" }],
        },
      ],
      nodes: [],
      edges: [],
    };
    const res = (await tools.propose_calendar_change.execute!(concert as never, TOOL_CTX)) as Res;
    expect(res.status).not.toBe("needs_clarification");
  });

  it("a link to a coach nobody created saves the coach, named as the user wrote it", async () => {
    const stub = await seed("pc-link-stub");
    const { tools } = toolsFor(stub, "pc-link-stub", "Poppy's starting swimming on Tuesdays at 5pm, her coach is Dan Price");
    const swim = {
      summary: "Swimming",
      reason: "Swimming",
      operations: [
        {
          op: "upsert",
          kind: "routine",
          title: "Poppy's swimming",
          start_at: "2026-12-08T17:00:00Z",
          rrule: "FREQ=WEEKLY;BYDAY=TU",
          links: [
            { node_id: "person:poppy", relation: "ATTENDS" },
            { node_id: "person:dan-price", relation: "ASSIGNED_TO" },
          ],
        },
      ],
      nodes: [],
      edges: [],
    };
    const res = (await tools.propose_calendar_change.execute!(swim as never, TOOL_CTX)) as Res;
    expect(res.ok).toBe(true);
    expect(await stub.getNodeById("person:dan-price")).toMatchObject({ type: "Person", label: "Dan Price" });
  });

  it("booking the party with no Nadia at all still asks which Nadia", async () => {
    const stub = await seed("pc-left-out");
    const { tools, state } = toolsFor(stub, "pc-left-out", "Nadia is coming to Poppy's party on Saturday at 2");
    const res = (await tools.propose_calendar_change.execute!(party("person:poppy") as never, TOOL_CTX)) as Res;
    expect(res.status).toBe("needs_clarification");
    expect(res.ask?.[0]?.ids.sort()).toEqual(["person:nadia-rowan", "person:nadia-smith"]);
    expect(state.stagedProposals).toHaveLength(0);
  });

  it("leaving out a name the context settles goes ahead", async () => {
    const stub = await seed("pc-left-out-context");
    const { tools } = toolsFor(stub, "pc-left-out-context", "Nadia has the St Mary's carol concert on Thursday at 6");
    const res = (await tools.propose_calendar_change.execute!(
      {
        summary: "Concert",
        reason: "Concert",
        operations: [{ op: "upsert", id: "cal:concert", kind: "event", title: "St Mary's carol concert", start_at: "2026-12-10T18:00:00Z" }],
        nodes: [],
        edges: [],
      } as never,
      TOOL_CTX
    )) as Res;
    expect(res.status).not.toBe("needs_clarification");
  });

  it("'Nadia Smith' linking Nadia Smith goes ahead", async () => {
    const stub = await seed("pc-nadia-smith");
    const { tools } = toolsFor(stub, "pc-nadia-smith", "Nadia Smith is coming to Poppy's party on Saturday at 2");
    const res = (await tools.propose_calendar_change.execute!(party("person:nadia-smith") as never, TOOL_CTX)) as Res;
    expect(res.ok).toBe(true);
  });

  it("'Poppy' linking Poppy goes ahead", async () => {
    const stub = await seed("pc-poppy");
    const { tools } = toolsFor(stub, "pc-poppy", "Poppy has a party on Saturday at 2");
    const res = (await tools.propose_calendar_change.execute!(party("person:poppy") as never, TOOL_CTX)) as Res;
    expect(res.ok).toBe(true);
  });

  it("'my daughter' linking Poppy goes ahead", async () => {
    const stub = await seed("pc-daughter");
    const { tools } = toolsFor(stub, "pc-daughter", "my daughter has a party on Saturday at 2");
    const res = (await tools.propose_calendar_change.execute!(party("person:poppy") as never, TOOL_CTX)) as Res;
    expect(res.ok).toBe(true);
  });

  it("remember edge to Nadia Rowan for 'Nadia' asks", async () => {
    const stub = await seed("pc-remember");
    const { tools } = toolsFor(stub, "pc-remember", "Nadia looks after Rex");
    const res = (await tools.remember.execute!(
      {
        summary: "Nadia looks after Rex",
        nodes: [],
        edges: [{ source_id: "person:nadia-rowan", target_id: "pet:rex", relation: "CARES_FOR", attributes: [] }],
      },
      TOOL_CTX
    )) as Res;
    expect(res.status).toBe("needs_clarification");
  });

  it("manage_todos assignee Nadia Rowan for 'Nadia' asks", async () => {
    const stub = await seed("pc-todo");
    const { tools } = toolsFor(stub, "pc-todo", "Nadia to buy the cake");
    const res = (await tools.manage_todos.execute!(
      {
        summary: "Cake",
        reason: "Explicit",
        origin: "explicit",
        operations: [{ op: "upsert", title: "Buy the cake", assignee_person_id: "person:nadia-rowan" }],
      },
      TOOL_CTX
    )) as Res;
    expect(res.status).toBe("needs_clarification");
    expect(await stub.listTodos()).toHaveLength(0);
  });

  it("a short answer to an open question goes ahead and closes it", async () => {
    const stub = await seed("pc-answer");
    const first = toolsFor(stub, "pc-answer", "Nadia is coming to Poppy's party on Saturday at 2");
    const asked = (await first.tools.propose_calendar_change.execute!(party("person:nadia-rowan") as never, TOOL_CTX)) as Res;
    expect(asked.status).toBe("needs_clarification");
    const second = toolsFor(stub, "pc-answer", "Smith", { messageId: "m-2" });
    const res = (await second.tools.propose_calendar_change.execute!(party("person:nadia-smith") as never, TOOL_CTX)) as Res;
    expect(res.ok).toBe(true);
    expect(await stub.openQuestions("u-1", NOW)).toHaveLength(0);
  });

  it("an unrelated write after the question keeps it open", async () => {
    const stub = await seed("pc-keep-open");
    const first = toolsFor(stub, "pc-keep-open", "Nadia is coming to Poppy's party on Saturday at 2");
    await first.tools.propose_calendar_change.execute!(party("person:nadia-rowan") as never, TOOL_CTX);
    await first.tools.remember.execute!(
      { summary: "Rex is a dog", nodes: [{ id: "pet:rex", type: "Pet", label: "Rex", attributes: [{ key: "kind", value: "dog" }] }], edges: [] },
      TOOL_CTX
    );
    expect(await stub.openQuestions("u-1", NOW)).toHaveLength(1);
  });

  it("retrying in the same turn is not an answer", async () => {
    const stub = await seed("pc-retry");
    const { tools } = toolsFor(stub, "pc-retry", "Nadia is coming to Poppy's party on Saturday at 2");
    await tools.propose_calendar_change.execute!(party("person:nadia-rowan") as never, TOOL_CTX);
    const again = (await tools.propose_calendar_change.execute!(party("person:nadia-rowan") as never, { ...TOOL_CTX, toolCallId: "tc-2" })) as Res;
    expect(again.status).toBe("needs_clarification");
  });

  it("an unanswered question doesn't let a later 'Nadia' through", async () => {
    const stub = await seed("pc-unanswered");
    await toolsFor(stub, "pc-unanswered", "Nadia is coming to Poppy's party on Saturday at 2").tools.propose_calendar_change.execute!(
      party("person:nadia-rowan") as never,
      TOOL_CTX
    );
    const later = toolsFor(stub, "pc-unanswered", "Nadia wants to come on Saturday at 2 after all", { messageId: "m-2" });
    const res = (await later.tools.propose_calendar_change.execute!(party("person:nadia-rowan") as never, TOOL_CTX)) as Res;
    expect(res.status).toBe("needs_clarification");
  });

  it("re-sending a person already linked on the stored entry goes ahead", async () => {
    const stub = await seed("pc-resend");
    await stub.applyCalendarProposalOps([
      { op: "upsert", id: "cal:party", kind: "event", title: "Poppy's party", start_at: "2026-12-12T14:00:00Z", links: [{ node_id: "person:nadia-rowan", relation: "ATTENDS" }] },
    ] as never);
    const { tools } = toolsFor(stub, "pc-resend", "Add a note to the party: Nadia is bringing the cake");
    const res = (await tools.propose_calendar_change.execute!(party("person:nadia-rowan") as never, TOOL_CTX)) as Res;
    expect(res.ok).toBe(true);
  });

  it("a household member who shares a first name goes ahead", async () => {
    const stub = await seed("pc-household");
    await stub.commitMutation({
      nodes: [
        { id: "person:sam-hartley", type: "Person", label: "Sam Hartley" },
        { id: "person:sam-smith", type: "Person", label: "Sam Smith" },
      ],
      edges: [{ source_id: "person:robin", target_id: "person:sam-hartley", relation: "PARTNER_OF" }],
    });
    const { tools } = toolsFor(stub, "pc-household", "Sam is coming to the party on Saturday at 2");
    const res = (await tools.propose_calendar_change.execute!(party("person:sam-hartley") as never, TOOL_CTX)) as Res;
    expect(res.ok).toBe(true);
  });

  it("'Smith' with no open question asks", async () => {
    const stub = await seed("pc-smith");
    const { tools } = toolsFor(stub, "pc-smith", "Smith is coming on Saturday at 2");
    const res = (await tools.propose_calendar_change.execute!(party("person:nadia-smith") as never, TOOL_CTX)) as Res;
    expect(res.status).toBe("needs_clarification");
  });

  it("no user text (document) skips the check", async () => {
    const stub = await seed("pc-doc");
    const { tools } = toolsFor(stub, "pc-doc", "Nadia is coming", { archivedDocumentId: "doc:letter" });
    const res = (await tools.propose_calendar_change.execute!(party("person:nadia-rowan") as never, TOOL_CTX)) as Res;
    expect(res.ok).toBe(true);
  });

  it("the sender's own name goes ahead", async () => {
    const stub = await seed("pc-sender");
    await stub.commitMutation({ nodes: [{ id: "person:robin-b", type: "Person", label: "Robin Brown" }], edges: [] });
    const { tools } = toolsFor(stub, "pc-sender", "Robin and Poppy at the party on Saturday at 2");
    const res = (await tools.propose_calendar_change.execute!(party("person:robin") as never, TOOL_CTX)) as Res;
    expect(res.ok).toBe(true);
  });
});

describe("read-loop nudge", () => {
  it("after three reads with nothing saved, a statement gets told to add it; a question doesn't", async () => {
    const stub = await seed("pc-nudge");
    const said = toolsFor(stub, "pc-nudge", "Nadia is coming to Poppy's party on Saturday at 2").tools;
    const r = async (t: typeof said) => (await t.search_brain.execute!({ query: "party" }, TOOL_CTX)) as { note?: string };
    expect((await r(said)).note).toBeUndefined();
    expect((await r(said)).note).toBeUndefined();
    expect((await r(said)).note).toContain("it's new: add it now");
    const asked = toolsFor(stub, "pc-nudge", "When is Poppy's party?").tools;
    await r(asked);
    await r(asked);
    expect((await r(asked)).note).toBeUndefined();
  });
});

describe("regression-round fixes", () => {
  const concert = (personId: string) => ({
    summary: "Concert",
    reason: "Concert",
    operations: [
      { op: "upsert", id: "cal:concert", kind: "event", title: "St Mary's carol concert", start_at: "2026-12-10T18:00:00Z", links: [{ node_id: personId, relation: "ATTENDS" }] },
    ],
    nodes: [],
    edges: [],
  });

  it("picking Nadia Smith for the St Mary's concert is corrected once, then asked", async () => {
    const stub = await seed("rg-wrong-pick");
    const { tools, state } = toolsFor(stub, "rg-wrong-pick", "Nadia has the St Mary's carol concert on Thursday at 6");
    const first = (await tools.propose_calendar_change.execute!(concert("person:nadia-smith") as never, TOOL_CTX)) as Res & { error?: string };
    expect(first.ok).toBe(false);
    expect(first.error).toContain("person:nadia-rowan");
    expect(state.stagedProposals).toHaveLength(0);
    const again = (await tools.propose_calendar_change.execute!(concert("person:nadia-smith") as never, TOOL_CTX)) as Res;
    expect(again.status).toBe("needs_clarification");
    const fixed = (await toolsFor(stub, "rg-wrong-pick", "Nadia has the St Mary's carol concert on Thursday at 6").tools.propose_calendar_change.execute!(
      concert("person:nadia-rowan") as never,
      TOOL_CTX
    )) as Res;
    expect(fixed.ok).toBe(true);
  });

  it("a 'someone new' the model decided itself is ignored: Dr Patel is still asked about", async () => {
    const stub = await seed("rg-distinct");
    const { tools } = toolsFor(stub, "rg-distinct", "Dr Patel wants to see Poppy on Saturday at 2");
    const res = (await tools.propose_calendar_change.execute!(
      {
        ...party("person:dr-patel"),
        nodes: [{ id: "person:dr-patel", type: "Person", label: "Dr Patel", attributes: [{ key: "distinct_from", value: "person:priya-patel" }] }],
      } as never,
      TOOL_CTX
    )) as Res;
    expect(res.status).toBe("needs_clarification");
    expect(await stub.getNodeById("person:dr-patel")).toBeNull();
  });
});


describe("weekend range check", () => {
  it("'next weekend' looked up as this weekend gets the right dates, once", async () => {
    const stub = await seed("wk-next");
    const ts = "2026-12-07T12:00:00Z";
    const state: AgentToolState = { stagedProposals: [], committedLowStakes: [], toolCallsUsed: [], multimodalDocReads: 0 };
    const tools = buildGraphShellTools({
      familyId: "wk-next", stub, env: testEnv, messageId: "m-1", senderId: "u-1", senderName: "Matthew",
      timestamp: ts, state, userText: "What have we got on next weekend?",
    });
    const look = async (from: string, to: string) =>
      (await tools.list_calendar.execute!({ from, to }, TOOL_CTX)) as { note?: string };
    expect((await look("2026-12-19", "2026-12-20T23:59:59")).note).toBeUndefined();
    expect((await look("2026-12-12", "2026-12-13T23:59:59")).note).toContain("Sat 2026-12-19 to Sun 2026-12-20");
    expect((await look("2026-12-12", "2026-12-13T23:59:59")).note).toBeUndefined();
  });
});
