import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { buildGraphShellTools, type AgentToolState } from "../src/ai/tools";
import type { KinbrainEnv } from "../src/env";

// Moving a to-do onto the calendar must never leave it in neither place.
const testEnv: KinbrainEnv = env;
const CTX = { toolCallId: "tc", messages: [], context: {} };
type Res = { ok: boolean; status?: string; error?: string; actionId?: string; ask?: Array<{ question?: string }> };

afterEach(async () => {
  await reset();
});

async function setup(name: string, userText: string, title = "ferry check-in opens") {
  const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(name));
  await stub.applyTodoOps([{ op: "upsert", id: "todo:move", title, due_date: "2037-12-21" }], { actorName: "Robin" });
  const state: AgentToolState = { stagedProposals: [], committedLowStakes: [], toolCallsUsed: [], multimodalDocReads: 0 };
  const tools = buildGraphShellTools({
    familyId: name, stub, env: testEnv, messageId: "m-1", senderId: "u-1", senderName: "Robin",
    timestamp: "2037-12-07T09:00:00Z", approvalMode: "smart", state, userText,
  });
  const book = (o: Record<string, unknown> = {}) =>
    tools.propose_calendar_change.execute!(
      { summary: "Add it", reason: "Asked", operations: [{ op: "upsert", kind: "event", title, start_at: "2037-12-21", all_day: true, ...o }], nodes: [], edges: [] } as never,
      CTX
    ) as Promise<Res>;
  const cancel = () =>
    tools.manage_todos.execute!(
      { summary: "Cancel the to-do", reason: "Moved", origin: "explicit", operations: [{ op: "cancel", id: "todo:move" }] } as never,
      CTX
    ) as Promise<Res>;
  const status = async () => (await stub.getTodoById("todo:move"))?.status;
  return { stub, state, book, cancel, status };
}
const MOVE = "can you put the ferry check-in on the calendar for the whole family";

describe("moving a to-do onto the calendar", () => {
  it("closes the to-do on Confirm, not before", async () => {
    const t = await setup("tm-confirm", MOVE);
    const booked = await t.book();
    expect((await t.cancel()).status).toBe("pending_confirmation");
    expect(await t.status()).toBe("open");
    expect(t.state.stagedProposals).toHaveLength(1);
    expect(t.state.stagedProposals[0]!.summary).toContain("off the to-do list");
    await t.stub.confirmStagedAction(booked.actionId!);
    expect(await t.status()).toBe("cancelled");
    expect(await t.stub.listCalendarEvents()).toHaveLength(1);
  });

  it("keeps the to-do when the card is ignored", async () => {
    const t = await setup("tm-ignore", MOVE);
    const booked = await t.book();
    await t.cancel();
    await t.stub.ignoreStagedAction(booked.actionId!);
    expect(await t.status()).toBe("open");
  });

  it.each([["calendar first", true], ["to-do first", false]])("works when both are sent together, %s", async (_n, calendarFirst) => {
    const t = await setup(`tm-parallel-${calendarFirst}`, MOVE);
    const [a, b] = calendarFirst ? [t.book(), t.cancel()] : [t.cancel(), t.book()];
    await Promise.all([a, b]);
    expect(await t.status()).toBe("open");
    await t.stub.confirmStagedAction(t.state.stagedProposals[0]!.staged.id);
    expect(await t.status()).toBe("cancelled");
  });

  it("refuses to cancel while the calendar entry is still waiting for an answer", async () => {
    const t = await setup("tm-asked", "put the piano tuner visit on the calendar", "piano tuner visit");
    expect((await t.book({ start_at: "2037-12-22T10:00:00Z", all_day: false })).status).toBe("needs_clarification");
    const res = await t.cancel();
    expect(res.ok).toBe(false);
    expect(await t.status()).toBe("open");
  });

  it("holds a cancel sent before any calendar entry, once", async () => {
    const t = await setup("tm-early", MOVE);
    expect((await t.cancel()).ok).toBe(false);
    expect(await t.status()).toBe("open");
    expect((await t.cancel()).ok).toBe(true);
  });

  it("a corrected card still closes the to-do", async () => {
    const t = await setup("tm-resend", MOVE);
    await t.book();
    await t.cancel();
    await t.book({ notes: "terminal 2" });
    expect(t.state.stagedProposals).toHaveLength(1);
    await t.stub.confirmStagedAction(t.state.stagedProposals[0]!.staged.id);
    expect(await t.status()).toBe("cancelled");
  });

  it("leaves a to-do that was finished in the meantime as done", async () => {
    const t = await setup("tm-done", MOVE);
    const booked = await t.book();
    await t.cancel();
    await t.stub.applyTodoOps([{ op: "complete", id: "todo:move" }], { actorName: "Robin" });
    await t.stub.confirmStagedAction(booked.actionId!);
    expect(await t.status()).toBe("done");
  });

  it("an ordinary cancel still happens straight away", async () => {
    const t = await setup("tm-plain", "forget the ferry check-in");
    expect((await t.cancel()).status).toBe("committed");
    expect(await t.status()).toBe("cancelled");
  });

  it("a different to-do cancelled alongside a new event is cancelled straight away", async () => {
    const t = await setup("tm-other", "yoga on the 22nd for everyone, all day, and drop the ferry to-do");
    await t.book({ title: "Yoga", start_at: "2037-12-22" });
    expect((await t.cancel()).status).toBe("committed");
  });
});

describe("the to-do has a date but no time", () => {
  it("books it all-day instead of asking for a time", async () => {
    const t = await setup("tm-allday", MOVE);
    const res = await t.book({ start_at: "2037-12-21T09:00:00Z", end_at: "2037-12-21T10:00:00Z", all_day: false });
    expect(res.ask).toBeUndefined();
    expect(t.state.stagedProposals[0]!.staged.payload.calendarProposals![0]).toMatchObject({ start_at: "2037-12-21", all_day: true });
  });
  it("still asks when it's booked for another day", async () => {
    const t = await setup("tm-otherday", MOVE);
    const res = await t.book({ start_at: "2037-12-22T09:00:00Z", all_day: false });
    expect(res.ask?.[0]?.question).toContain("What time");
  });
  it("keeps a time the user gave", async () => {
    const t = await setup("tm-timed", `${MOVE} at 3pm`);
    await t.book({ start_at: "2037-12-21T15:00:00Z", all_day: false });
    expect(t.state.stagedProposals[0]!.staged.payload.calendarProposals![0]).toMatchObject({ start_at: "2037-12-21T15:00:00Z" });
  });
});
