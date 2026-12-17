import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { buildGraphShellTools, type AgentToolState } from "../src/ai/tools";
import type { KinbrainEnv } from "../src/env";

const testEnv: KinbrainEnv = env;

function setup(familyId: string) {
  const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(familyId));
  const state: AgentToolState = {
    stagedProposals: [],
    committedLowStakes: [],
    toolCallsUsed: [],
    multimodalDocReads: 0,
  };
  const tools = buildGraphShellTools({
    familyId,
    stub,
    env: testEnv,
    messageId: "m-past",
    senderId: "u-1",
    senderName: "Robin",
    timestamp: "2026-12-04T10:00:00Z",
    approvalMode: "smart",
    state,
  });
  return { stub, state, tools };
}

const call = { toolCallId: "tc", messages: [], context: {} };

afterEach(async () => {
  await reset();
});

describe("propose_calendar_change past-date guard", () => {
  it("rejects a new event dated in a past year (year-less source misread)", async () => {
    const { tools, state } = setup("past-1");
    const res = (await tools.propose_calendar_change.execute!(
      {
        summary: "Add INSET day",
        reason: "Newsletter",
        operations: [{ op: "upsert", kind: "deadline", title: "INSET Day", start_at: "2026-01-05", all_day: true }],
      },
      call
    )) as { ok: boolean; error?: string };
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/in the past/i);
    expect(res.error).toContain("2026-12-04");
    expect(state.stagedProposals).toHaveLength(0);
  });

  it("rejects a new routine starting in the past", async () => {
    const { tools } = setup("past-2");
    const res = (await tools.propose_calendar_change.execute!(
      {
        summary: "Football training",
        reason: "Club letter",
        operations: [
          { op: "upsert", kind: "routine", title: "Football Training", start_at: "2025-01-09T16:00:00Z", rrule: "FREQ=WEEKLY;BYDAY=TH" },
        ],
      },
      call
    )) as { ok: boolean; error?: string };
    expect(res.ok).toBe(false);
  });

  it("allows today, yesterday (timezone slack) and future dates", async () => {
    const { tools } = setup("past-3");
    for (const start_at of ["2026-12-04T15:00:00Z", "2026-12-03", "2027-01-05"]) {
      const res = (await tools.propose_calendar_change.execute!(
        { summary: "x", reason: "y", operations: [{ op: "upsert", kind: "event", title: `E ${start_at}`, start_at }] },
        call
      )) as { ok?: boolean; error?: string };
      expect(res.error ?? "").not.toMatch(/in the past/i);
    }
  });

  it("has no escape hatch: an allow_past_dates flag from the model is ignored", async () => {
    const { tools } = setup("past-4");
    const res = (await tools.propose_calendar_change.execute!(
      {
        summary: "Swimming gala",
        reason: "Model tried to force a past year",
        allow_past_dates: true,
        operations: [{ op: "upsert", kind: "event", title: "Gala", start_at: "2026-07-15T19:00" }],
      } as never,
      call
    )) as { ok?: boolean; error?: string };
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/in the past/i);
  });

  it("does not block cancelling an old event", async () => {
    const { tools, stub } = setup("past-5");
    await stub.upsertCalendarEvent({
      id: "cal:old",
      kind: "event",
      title: "Old",
      start_at: "2025-06-01T10:00:00Z",
      timezone: "Europe/London",
    });
    const res = (await tools.propose_calendar_change.execute!(
      { summary: "Cancel old", reason: "cleanup", operations: [{ op: "cancel", id: "cal:old" }] },
      call
    )) as { ok?: boolean; error?: string };
    expect(res.error ?? "").not.toMatch(/in the past/i);
  });
});
