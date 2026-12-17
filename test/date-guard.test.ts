import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import {
  bareWeekdayMentions,
  instanceMoveDate,
  localYmd,
  namesExplicitDay,
  weekdayMismatch,
  wrongWeekFor,
} from "../src/ai/dateGuard";
import { buildGraphShellTools, type AgentToolState } from "../src/ai/tools";
import type { KinbrainEnv } from "../src/env";

const testEnv: KinbrainEnv = env;
const TZ = "Europe/London";
// Saturday 5 December 2026, 10:00 London.
const NOW = "2026-12-05T10:00:00Z";
const TOOL_CTX = { toolCallId: "tc", messages: [], context: {} };

afterEach(async () => {
  await reset();
});

describe("date guard helpers", () => {
  it("reads bare weekdays against the household clock", () => {
    expect(bareWeekdayMentions("Dentist for Poppy on Friday at 4pm", NOW, TZ).map((m) => m.date)).toEqual(["2026-12-11"]);
    expect(bareWeekdayMentions("Swimming moved to this Tuesday", NOW, TZ).map((m) => m.date)).toEqual(["2026-12-08"]);
  });

  it("leaves vague or explicit ones to the model", () => {
    expect(bareWeekdayMentions("Recital next Friday at 4pm", NOW, TZ)).toEqual([]);
    expect(bareWeekdayMentions("Football every Friday", NOW, TZ)).toEqual([]);
    expect(bareWeekdayMentions("Friday 18th at 4pm", NOW, TZ)).toEqual([]);
    // Said on a Saturday: today or next week? Not ours to decide.
    expect(bareWeekdayMentions("Football tournament Saturday at 10", NOW, TZ)).toEqual([]);
  });

  it("spots the right weekday in the wrong week", () => {
    const mentions = bareWeekdayMentions("Dentist for Poppy on Friday at 4pm", NOW, TZ);
    expect(wrongWeekFor("2026-12-18", mentions)?.date).toBe("2026-12-11");
    expect(wrongWeekFor("2026-12-11", mentions)).toBeNull();
    expect(wrongWeekFor("2026-12-17", mentions)).toBeNull();
  });

  it("keeps a moved occurrence in its own week", () => {
    expect(instanceMoveDate("2026-12-16", "2026-12-10")).toBe("2026-12-17");
    expect(instanceMoveDate("2026-12-16", "2026-12-17")).toBeNull();
    expect(namesExplicitDay("move the 16th to Thursday 24th", NOW, TZ)).toBe(true);
    expect(namesExplicitDay("Swimming is on Thursday instead next week", NOW, TZ)).toBe(false);
  });

  it("catches a date on a weekday the user never named", () => {
    const night = "2026-12-05T22:00:00Z"; // Saturday night
    expect(weekdayMismatch("2026-12-06", "Leo has a haircut on Saturday at 10am", night, TZ)).toEqual({
      named: ["Saturday"],
      options: ["Saturday 2026-12-05", "Saturday 2026-12-12"],
    });
    expect(weekdayMismatch("2026-12-12", "Leo has a haircut on Saturday at 10am", night, TZ)).toBeNull();
    expect(weekdayMismatch("2026-12-06", "Haircut tomorrow at 10", night, TZ)).toBeNull();
    expect(weekdayMismatch("2026-12-10", "Move swimming from Wednesday to Thursday", NOW, TZ)).toBeNull();
    expect(weekdayMismatch("2026-12-19", "Party Friday 18th", NOW, TZ)).toBeNull();
  });

  it("finds the local date of UTC and local strings", () => {
    expect(localYmd("2026-12-11T23:30:00Z", "Pacific/Auckland")).toBe("2026-12-12");
    expect(localYmd("2026-12-11T16:00", TZ)).toBe("2026-12-11");
    expect(localYmd("2026-12-11", TZ)).toBe("2026-12-11");
  });
});

describe("date guard in the tools", () => {
  function tools(name: string, userText: string, state: AgentToolState) {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(name));
    return {
      stub,
      tools: buildGraphShellTools({
        familyId: name,
        stub,
        env: testEnv,
        messageId: "m-1",
        senderId: "u-1",
        senderName: "Robin",
        timestamp: NOW,
        approvalMode: "smart",
        userText,
        state,
      }),
    };
  }
  const makeState = (): AgentToolState => ({ stagedProposals: [], committedLowStakes: [], toolCallsUsed: [], multimodalDocReads: 0 });

  it("objects once to a wrong-week calendar date, then lets the model insist", async () => {
    const state = makeState();
    const { tools: t } = tools("dg-cal", "Dentist for Poppy on Friday at 4pm", state);
    const call = (start: string) =>
      t.propose_calendar_change.execute!(
        { summary: "Add dentist", reason: "Asked", operations: [{ op: "upsert", kind: "event", title: "Poppy dentist", start_at: start, links: [{ node_id: "person:poppy", relation: "ATTENDS" }] }] },
        TOOL_CTX
      ) as Promise<{ ok: boolean; error?: string }>;

    const wrong = await call("2026-12-18T16:00");
    expect(wrong.ok).toBe(false);
    expect(wrong.error).toContain("2026-12-11");
    expect((await call("2026-12-18T16:00")).ok).toBe(true);
  });

  it("accepts the right date first time", async () => {
    const state = makeState();
    const { tools: t } = tools("dg-cal-ok", "Dentist for Poppy on Friday at 4pm", state);
    const res = (await t.propose_calendar_change.execute!(
      { summary: "Add dentist", reason: "Asked", operations: [{ op: "upsert", kind: "event", title: "Poppy dentist", start_at: "2026-12-11T16:00", links: [{ node_id: "person:poppy", relation: "ATTENDS" }] }] },
      TOOL_CTX
    )) as { ok: boolean };
    expect(res.ok).toBe(true);
  });

  it("checks TODO due dates the same way", async () => {
    const state = makeState();
    const { tools: t } = tools("dg-todo", "Remind me to post the form by Wednesday", state);
    const res = (await t.manage_todos.execute!(
      {
        summary: "Add TODO",
        reason: "Asked",
        origin: "explicit",
        operations: [{ op: "upsert", title: "Post the form", due_date: "2026-12-16" }],
      },
      TOOL_CTX
    )) as { ok: boolean; error?: string };
    expect(res.ok).toBe(false);
    expect(res.error).toContain("2026-12-09");
  });
});
