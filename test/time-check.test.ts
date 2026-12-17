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
      { id: "person:leo", type: "Person", label: "Leo Hartley" },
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
  extra: { archivedDocumentId?: string; messageId?: string; answeredUserText?: string } = {}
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

describe("time check against the user's words", () => {
  const event = (o: Record<string, unknown>) => ({
    summary: "Dentist",
    reason: "Appointment",
    operations: [{ op: "upsert", kind: "event", title: "Dentist", start_at: "2026-12-08T10:00:00Z", ...o }],
    nodes: [],
    edges: [],
  });
  type TimeRes = { ok: boolean; status?: string; ask?: Array<{ mention: string; question?: string }> };

  it("'Dentist for Poppy on Tuesday' asks what time and stages nothing", async () => {
    const stub = await seed("tc-ask");
    const { tools, state } = toolsFor(stub, "tc-ask", "Dentist for Poppy on Tuesday");
    const res = (await tools.propose_calendar_change.execute!(event({ id: "cal:dentist" }) as never, TOOL_CTX)) as TimeRes;
    expect(res.status).toBe("needs_clarification");
    expect(res.ask?.[0]?.question).toBe("What time is Dentist?");
    expect(state.stagedProposals).toHaveLength(0);
    expect(state.pendingAsk).toEqual({ questions: ["What time is Dentist?"], writesAt: 0 });
  });

  it("'Smith', answering Kinbrain's own 'which Nadia?', keeps the time from the message it asked about", async () => {
    const stub = await seed("tc-answered");
    const { tools, state } = toolsFor(stub, "tc-answered", "Smith", {
      answeredUserText: "Nadia is coming to Poppy's party on Saturday at 2",
    });
    const res = (await tools.propose_calendar_change.execute!(party("person:nadia-smith") as never, TOOL_CTX)) as TimeRes;
    expect(res.status).not.toBe("needs_clarification");
    expect(state.stagedProposals).toHaveLength(1);
  });

  it("a short reply with its own date doesn't borrow the earlier message's time", async () => {
    const stub = await seed("tc-answered-newdate");
    const { tools } = toolsFor(stub, "tc-answered-newdate", "haircut Friday", {
      answeredUserText: "Dentist for Poppy Tuesday at 3",
    });
    const res = (await tools.propose_calendar_change.execute!(event({ id: "cal:haircut", title: "Haircut", start_at: "2026-12-11T15:00:00Z" }) as never, TOOL_CTX)) as TimeRes;
    expect(res.ask?.map((a) => a.question)).toContain("What time is Haircut?");
  });

  it("an answered message with no time still asks", async () => {
    const stub = await seed("tc-answered-notime");
    const { tools } = toolsFor(stub, "tc-answered-notime", "Smith", {
      answeredUserText: "Nadia is coming to Poppy's party on Saturday",
    });
    const res = (await tools.propose_calendar_change.execute!(party("person:nadia-smith") as never, TOOL_CTX)) as TimeRes;
    expect(res.ask?.map((a) => a.question)).toContain("What time is Poppy's party?");
  });

  it("asked the time, sending it back all-day asks again", async () => {
    const stub = await seed("tc-dodge");
    const { tools, state } = toolsFor(stub, "tc-dodge", "Dentist for Poppy on Tuesday");
    await tools.propose_calendar_change.execute!(event({ id: "cal:dentist" }) as never, TOOL_CTX);
    const dodge = (await tools.propose_calendar_change.execute!(
      event({ id: "cal:dentist-allday", start_at: "2026-12-08", all_day: true }) as never,
      TOOL_CTX
    )) as TimeRes;
    expect(dodge.ask?.[0]?.question).toBe("What time is Dentist?");
    expect(state.stagedProposals).toHaveLength(0);
  });

  it("'Dentist for Poppy Tuesday at 3' goes ahead", async () => {
    const stub = await seed("tc-given");
    const { tools } = toolsFor(stub, "tc-given", "Dentist for Poppy Tuesday at 3");
    const res = (await tools.propose_calendar_change.execute!(event({ id: "cal:dentist", start_at: "2026-12-08T15:00:00Z" }) as never, TOOL_CTX)) as TimeRes;
    expect(res.ok).toBe(true);
  });

  it("moving an occurrence (skip it, add it the next day) keeps its time", async () => {
    const stub = await seed("tc-move");
    await stub.applyCalendarProposalOps([
      { op: "upsert", id: "cal:swim", kind: "routine", title: "Swimming", start_at: "2026-11-25T17:00:00Z", rrule: "FREQ=WEEKLY;BYDAY=WE" },
    ]);
    const { tools } = toolsFor(stub, "tc-move", "Swimming is on Thursday instead next week");
    const res = (await tools.propose_calendar_change.execute!(
      {
        summary: "Move swimming",
        reason: "Move",
        operations: [
          { op: "skip_instance", id: "cal:swim", recurrenceInstanceDate: "2026-12-16" },
          { op: "upsert", kind: "event", title: "Swimming", start_at: "2026-12-17T17:00:00Z", end_at: "2026-12-17T18:00:00Z" },
        ],
        nodes: [],
        edges: [],
      } as never,
      TOOL_CTX
    )) as TimeRes;
    expect(res.status).not.toBe("needs_clarification");
  });

  it("an all-day deadline goes ahead", async () => {
    const stub = await seed("tc-allday");
    const { tools } = toolsFor(stub, "tc-allday", "MOT due on Friday");
    const res = (await tools.propose_calendar_change.execute!(
      event({ id: "cal:mot", kind: "deadline", title: "MOT due", start_at: "2026-12-11", all_day: true }) as never,
      TOOL_CTX
    )) as TimeRes;
    expect(res.ok).toBe(true);
  });

  it("a reschedule goes ahead", async () => {
    const stub = await seed("tc-resched");
    await stub.applyCalendarProposalOps([
      { op: "upsert", id: "cal:swim", kind: "routine", title: "Swimming", start_at: "2026-11-25T17:00:00Z", rrule: "FREQ=WEEKLY;BYDAY=WE" },
    ]);
    const { tools } = toolsFor(stub, "tc-resched", "Swimming is on Thursday instead next week");
    const res = (await tools.propose_calendar_change.execute!(
      {
        summary: "Move swimming",
        reason: "Move",
        operations: [{ op: "reschedule", id: "cal:swim", recurrenceInstanceDate: "2026-12-09", start_at: "2026-12-10T17:00:00Z" }],
        nodes: [],
        edges: [],
      } as never,
      TOOL_CTX
    )) as TimeRes;
    expect(res.status).not.toBe("needs_clarification");
  });

  it("a document-sourced event goes ahead", async () => {
    const stub = await seed("tc-doc");
    const { tools } = toolsFor(stub, "tc-doc", "see attached", { archivedDocumentId: "doc:letter" });
    const res = (await tools.propose_calendar_change.execute!(event({ id: "cal:dentist" }) as never, TOOL_CTX)) as TimeRes;
    expect(res.ok).toBe(true);
  });

  it("'Football every Thursday' new routine asks", async () => {
    const stub = await seed("tc-routine");
    const { tools } = toolsFor(stub, "tc-routine", "Poppy has football every Thursday");
    const res = (await tools.propose_calendar_change.execute!(
      event({ kind: "routine", title: "Football", start_at: "2026-12-10T16:00:00Z", rrule: "FREQ=WEEKLY;BYDAY=TH" }) as never,
      TOOL_CTX
    )) as TimeRes;
    expect(res.status).toBe("needs_clarification");
  });

  it("an upsert to an existing entry with no time in the text goes ahead", async () => {
    const stub = await seed("tc-existing");
    await stub.applyCalendarProposalOps([{ op: "upsert", id: "cal:dentist", kind: "event", title: "Dentist", start_at: "2026-12-08T10:00:00Z" }]);
    const { tools } = toolsFor(stub, "tc-existing", "Add a note to the dentist: bring the form");
    const res = (await tools.propose_calendar_change.execute!(event({ id: "cal:dentist", notes: "bring the form" }) as never, TOOL_CTX)) as TimeRes;
    expect(res.ok).toBe(true);
  });

  it("changing the day of an entry still waiting for Confirm goes ahead", async () => {
    const stub = await seed("tc-staged");
    const first = toolsFor(stub, "tc-staged", "Dentist for Poppy Tuesday at 3");
    const staged = (await first.tools.propose_calendar_change.execute!(event({ id: "cal:dentist", start_at: "2026-12-08T15:00:00Z" }) as never, TOOL_CTX)) as TimeRes;
    expect(staged.ok).toBe(true);
    const second = toolsFor(stub, "tc-staged", "Actually make it Wednesday", { messageId: "m-2" });
    const res = (await second.tools.propose_calendar_change.execute!(event({ id: "cal:dentist", start_at: "2026-12-09T15:00:00Z" }) as never, TOOL_CTX)) as TimeRes;
    expect(res.status).not.toBe("needs_clarification");
  });

  it("an answered time question doesn't switch off the check for the next entry", async () => {
    const stub = await seed("tc-after-answer");
    await toolsFor(stub, "tc-after-answer", "Dentist for Poppy on Tuesday").tools.propose_calendar_change.execute!(event({ id: "cal:dentist" }) as never, TOOL_CTX);
    const answered = (await toolsFor(stub, "tc-after-answer", "3pm", { messageId: "m-2" }).tools.propose_calendar_change.execute!(
      event({ id: "cal:dentist", start_at: "2026-12-08T15:00:00Z" }) as never,
      TOOL_CTX
    )) as TimeRes;
    expect(answered.ok).toBe(true);
    const next = (await toolsFor(stub, "tc-after-answer", "Poppy has swimming on Thursday", { messageId: "m-3" }).tools.propose_calendar_change.execute!(
      event({ id: "cal:swim", title: "Swimming", start_at: "2026-12-10T17:00:00Z" }) as never,
      TOOL_CTX
    )) as TimeRes;
    expect(next.status).toBe("needs_clarification");
  });

  it("the answer '3pm' goes ahead", async () => {
    const stub = await seed("tc-answer");
    const { tools } = toolsFor(stub, "tc-answer", "3pm", { messageId: "m-2", answeredUserText: "Dentist for Poppy on Tuesday" });
    const res = (await tools.propose_calendar_change.execute!(event({ id: "cal:dentist", start_at: "2026-12-08T15:00:00Z" }) as never, TOOL_CTX)) as TimeRes;
    expect(res.ok).toBe(true);
  });
});

describe("a routine needs the user to have said it repeats", () => {
  const swim = (o: Record<string, unknown> = {}) => ({
    summary: "Swimming",
    reason: "Swimming",
    operations: [
      { op: "upsert", kind: "routine", title: "Leo's swimming", start_at: "2026-12-07T17:00:00Z", rrule: "FREQ=WEEKLY;BYDAY=MO", ...o },
    ],
    nodes: [],
    edges: [],
  });

  it("'swimming Monday at 5pm' as a weekly routine is sent back once", async () => {
    const stub = await seed("rp-once");
    const { tools, state } = toolsFor(stub, "rp-once", "Book Leo in for swimming Monday at 5pm");
    const first = (await tools.propose_calendar_change.execute!(swim() as never, TOOL_CTX)) as { ok: boolean; error?: string };
    expect(first.ok).toBe(false);
    expect(first.error).toContain("didn't say");
    expect(state.stagedProposals).toHaveLength(0);
    const insisted = (await tools.propose_calendar_change.execute!(swim() as never, TOOL_CTX)) as { ok: boolean };
    expect(insisted.ok).toBe(true);
  });

  it("'every Monday at 5pm' goes ahead", async () => {
    const stub = await seed("rp-every");
    const { tools } = toolsFor(stub, "rp-every", "Leo does swimming every Monday at 5pm");
    const res = (await tools.propose_calendar_change.execute!(swim() as never, TOOL_CTX)) as { ok: boolean };
    expect(res.ok).toBe(true);
  });
});

describe("a corrected re-send in the same turn", () => {
  it("replaces the earlier card for that entry", async () => {
    const stub = await seed("dup-turn");
    await stub.applyCalendarProposalOps([
      { op: "upsert", id: "cal:haircut", kind: "event", title: "Haircut", start_at: "2026-12-12T10:00:00Z", end_at: "2026-12-12T11:00:00Z" },
    ]);
    const { tools, state } = toolsFor(stub, "dup-turn", "Actually the haircut is at 11, not 10");
    const move = (start: string) => ({
      summary: "Move haircut",
      reason: "Move",
      operations: [{ op: "reschedule", id: "cal:haircut", start_at: start, end_at: start.replace("T11", "T12") }],
      nodes: [],
      edges: [],
    });
    await tools.propose_calendar_change.execute!(move("2026-12-11T11:00:00Z") as never, TOOL_CTX);
    await tools.propose_calendar_change.execute!(move("2026-12-12T11:00:00Z") as never, TOOL_CTX);
    expect(state.stagedProposals).toHaveLength(1);
    const pending = await stub.listPendingStagedActions(10);
    expect(pending).toHaveLength(1);
    expect(JSON.stringify(pending[0]!.payload.calendarProposals)).toContain("2026-12-12T11:00");
  });
});

