import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { answeredUserText } from "../src/ai/agent";
import { buildGraphShellTools, type AgentToolState } from "../src/ai/tools";
import type { KinbrainEnv } from "../src/env";

// These chats are made up, based on reported problems, one agent turn per message: once a time is given, never ask for it again.
const testEnv: KinbrainEnv = env;
const TOOL_CTX = { toolCallId: "tc", messages: [], context: {} };
type Res = { ok: boolean; status?: string; ask?: Array<{ question?: string }> };

afterEach(async () => {
  await reset();
});

async function chat(name: string, event: { title: string; start_at: string }, texts: string[]) {
  const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(name));
  await stub.commitMutation({ nodes: [{ id: "person:robin", type: "Person", label: "Robin Hartley" }], edges: [] });
  await stub.registerRecipient({ channel: "telegram", recipientId: "u-1", name: "Robin", role: "admin", personId: "person:robin" });
  const history: Array<{ id: string; role: "user" | "assistant"; text: string; created_at: string; sender_id: string }> = [];
  const replies: string[] = [];
  for (const [i, text] of texts.entries()) {
    const timestamp = `2037-12-06T09:0${i}:00Z`;
    const answered = answeredUserText(history, { id: `m-${i}`, text, senderId: "u-1", timestamp });
    const state: AgentToolState = { stagedProposals: [], committedLowStakes: [], toolCallsUsed: [], multimodalDocReads: 0 };
    const tools = buildGraphShellTools({
      familyId: name,
      stub,
      env: testEnv,
      messageId: `m-${i}`,
      senderId: "u-1",
      senderName: "Robin",
      timestamp,
      approvalMode: "smart",
      state,
      userText: text,
      ...(answered !== undefined ? { answeredUserText: answered } : {}),
    });
    const res = (await tools.propose_calendar_change.execute!(
      { summary: event.title, reason: "Asked", operations: [{ op: "upsert", kind: "event", ...event }], nodes: [], edges: [] } as never,
      TOOL_CTX
    )) as Res;
    const reply = res.ask?.map((a) => a.question).join(" ") ?? (res.ok ? "saved" : JSON.stringify(res));
    replies.push(reply);
    history.push({ id: `m-${i}`, role: "user", text, created_at: timestamp, sender_id: "u-1" });
    history.push({ id: `a-${i}`, role: "assistant", text: reply, created_at: timestamp, sender_id: "kinbrain" });
  }
  return replies;
}

const YOGA = { title: "Yoga", start_at: "2037-12-08T19:45:00Z" };
describe("a time already given is not asked for again", () => {
  it.each([
    ["'Tuesday 1945', then 'just me'", ["book yoga on Tuesday", "Tuesday 1945", "just me"]],
    ["'1945', then 'just me'", ["book yoga on Tuesday", "1945", "just me"]],
  ])("%s", async (name, texts) => {
    const replies = await chat(`mr-${name.length}`, YOGA, texts);
    expect(replies[0]).toContain("What time is Yoga?");
    expect(replies.slice(1).join(" ")).not.toContain("What time");
    expect(replies.at(-1)).toBe("saved");
  });
  it("a longer message with the time in it, then 'just me'", async () => {
    const replies = await chat("mr-long", YOGA, ["please book yoga for Tuesday 1945", "just me"]);
    expect(replies.join(" ")).not.toContain("What time");
  });
  it("'0815' after only 'in the morning'", async () => {
    const replies = await chat("mr-3", { title: "Piano tuner", start_at: "2037-12-17T08:15:00Z" }, ["the piano tuner visits on the 17th in the morning", "0815"]);
    expect(replies[0]).toContain("What time is Piano tuner?");
    expect(replies[1]).not.toContain("What time");
  });
});
