import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { buildGraphShellTools, type AgentToolState } from "../src/ai/tools";
import type { KinbrainEnv } from "../src/env";

// These chats are made up, based on reported problems where the answer existed but wasn't given.
const testEnv: KinbrainEnv = env;
const TOOL_CTX = { toolCallId: "tc", messages: [], context: {} };

afterEach(async () => {
  await reset();
});

function setup(name: string, userText: string) {
  const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(name));
  const state: AgentToolState = { stagedProposals: [], committedLowStakes: [], toolCallsUsed: [], multimodalDocReads: 0 };
  const tools = buildGraphShellTools({
    familyId: name, stub, env: testEnv, messageId: "m-1", senderId: "u-1", senderName: "Robin",
    timestamp: "2037-12-10T08:00:00Z", approvalMode: "smart", state, userText,
  });
  return { stub, tools };
}

describe("a question whose answer is inside a stored document", () => {
  it.each(["are we covered for kayaking?", "are we covered for kayaking", "does the policy include kayaking"])("%s: told to open it", async (text) => {
    const { stub, tools } = setup("mr-doc", text);
    await stub.commitMutation({ nodes: [{ id: "doc:travel-policy", type: "Document", label: "travel insurance policy" }], edges: [] });
    const res = (await tools.search_brain.execute!({ query: "travel insurance" } as never, TOOL_CTX)) as { documents_note?: string };
    expect(res.documents_note).toContain("read_document");
  });
});

describe("another member's plan still waiting for Confirm", () => {
  it("shows in list_calendar and in /today", async () => {
    const { stub, tools } = setup("mr-pending", "what's on today");
    await stub.stageAction("Leo", {
      summary: "Add weekly Thursday chess club for Leo",
      stakes: "high",
      reason: "Leo asked",
      nodes: [],
      edges: [],
      calendarProposals: [{ op: "upsert", kind: "routine", title: "Leo's chess club", start_at: "2037-12-10T17:00:00.000Z", rrule: "FREQ=WEEKLY;BYDAY=TH" }],
    } as never);
    const cal = (await tools.list_calendar.execute!({ from: "2037-12-10T00:00:00Z", to: "2037-12-10T23:59:59Z" } as never, TOOL_CTX)) as { awaiting_confirm?: Array<{ title: string }> };
    expect(cal.awaiting_confirm?.map((p) => p.title)).toEqual(["Leo's chess club"]);
    expect(await stub.buildDailyBriefing("2037-12-10T08:00:00Z", { name: "Robin" }, { headsUp: "none" })).toContain("chess");
  });
});
