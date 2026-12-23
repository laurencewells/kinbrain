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

type Res = {
  ok: boolean;
  status?: string;
  actionId?: string;
  error?: string;
  ask?: Array<{ mention: string; question?: string }>;
};

type Extra = {
  userText?: string;
  answeredUserText?: string;
  untrustedSource?: boolean;
  messageId?: string;
  senderName?: string;
  register?: boolean;
};

async function setup(name: string) {
  const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(name));
  await stub.commitMutation({
    nodes: [
      { id: "person:robin", type: "Person", label: "Robin Hartley" },
      { id: "person:poppy", type: "Person", label: "Poppy Hartley" },
    ],
    edges: [{ source_id: "person:robin", target_id: "person:poppy", relation: "PARENT_OF" }],
  });
  return stub;
}

function toolsFor(stub: Awaited<ReturnType<typeof setup>>, name: string, extra: Extra) {
  const state: AgentToolState = { stagedProposals: [], committedLowStakes: [], toolCallsUsed: [], multimodalDocReads: 0 };
  const { register: _r, messageId, senderName, ...rest } = extra;
  const tools = buildGraphShellTools({
    familyId: name,
    stub,
    env: testEnv,
    messageId: messageId ?? "m-1",
    senderId: "u-1",
    senderName: senderName ?? "Robin",
    timestamp: "2037-12-06T09:00:00Z",
    approvalMode: "smart",
    state,
    ...rest,
  });
  return { tools, state };
}

async function propose(
  stub: Awaited<ReturnType<typeof setup>>,
  name: string,
  extra: Extra,
  op: Record<string, unknown>
): Promise<Res> {
  const { tools } = toolsFor(stub, name, extra);
  const res = (await tools.propose_calendar_change.execute!(
    { summary: String(op.title), reason: "calendar", operations: [{ op: "upsert", kind: "event", ...op }] },
    TOOL_CTX
  )) as Res;
  if (res.ok && res.actionId) await stub.confirmStagedAction(res.actionId);
  return res;
}

const people = async (stub: Awaited<ReturnType<typeof setup>>, id: string) =>
  ((await stub.getCalendarEventById(id))?.links ?? [])
    .filter((l) => l.node_id.startsWith("person:"))
    .map((l) => `${l.relation} ${l.node_id}`)
    .sort();

async function registered(name: string) {
  const stub = await setup(name);
  await stub.registerRecipient({ channel: "telegram", recipientId: "u-1", name: "Robin", role: "admin", personId: "person:robin" });
  return stub;
}

describe("whose event", () => {
  it("'I' links the sender", async () => {
    const stub = await registered("who-i");
    const res = await propose(stub, "who-i", { userText: "I'm in London tomorrow" }, {
      id: "cal:bristol", title: "London", start_at: "2037-12-07", all_day: true,
    });
    expect(res.status).not.toBe("needs_clarification");
    expect(await people(stub, "cal:bristol")).toEqual(["ATTENDS person:robin"]);
  });

  it("nobody named: asks just you or the whole family, saves nothing", async () => {
    const stub = await registered("who-ask");
    const res = await propose(stub, "who-ask", { userText: "Dentist Tuesday at 3pm" }, {
      id: "cal:dentist", title: "Dentist", start_at: "2037-12-08T15:00",
    });
    expect(res.status).toBe("needs_clarification");
    expect(res.ask?.map((a) => a.question)).toEqual(["Dentist: just you, or the whole family?"]);
    expect(await stub.getCalendarEventById("cal:dentist")).toBeNull();
  });

  it("reply 'just me' links the sender, no further question", async () => {
    const stub = await registered("who-reply-me");
    const op = { id: "cal:dentist", title: "Dentist", start_at: "2037-12-08T15:00" };
    await propose(stub, "who-reply-me", { userText: "Dentist Tuesday at 3pm" }, op);
    const res = await propose(stub, "who-reply-me", { userText: "just me", answeredUserText: "Dentist Tuesday at 3pm", messageId: "m-2" }, op);
    expect(res.status).not.toBe("needs_clarification");
    expect(await people(stub, "cal:dentist")).toEqual(["ATTENDS person:robin"]);
  });

  it("reply 'just you' (echoing the question) links the sender", async () => {
    const stub = await registered("who-reply-you");
    const op = { id: "cal:dentist", title: "Dentist", start_at: "2037-12-08T15:00" };
    await propose(stub, "who-reply-you", { userText: "Dentist Tuesday at 3pm" }, op);
    const res = await propose(stub, "who-reply-you", { userText: "just you", answeredUserText: "Dentist Tuesday at 3pm", messageId: "m-2" }, op);
    expect(res.status).not.toBe("needs_clarification");
    expect(await people(stub, "cal:dentist")).toEqual(["ATTENDS person:robin"]);
  });

  it("reply 'the whole family' saves it shared", async () => {
    const stub = await registered("who-reply-fam");
    const op = { id: "cal:dentist", title: "Dentist", start_at: "2037-12-08T15:00" };
    await propose(stub, "who-reply-fam", { userText: "Dentist Tuesday at 3pm" }, op);
    const res = await propose(stub, "who-reply-fam", { userText: "the whole family", answeredUserText: "Dentist Tuesday at 3pm", messageId: "m-2" }, op);
    expect(res.status).not.toBe("needs_clarification");
    expect(await stub.getCalendarEventById("cal:dentist")).not.toBeNull();
    expect(await people(stub, "cal:dentist")).toEqual([]);
  });

  it("an unclear reply is not asked again", async () => {
    const stub = await registered("who-reply-ok");
    const op = { id: "cal:dentist", title: "Dentist", start_at: "2037-12-08T15:00" };
    await propose(stub, "who-reply-ok", { userText: "Dentist Tuesday at 3pm" }, op);
    const res = await propose(stub, "who-reply-ok", { userText: "ok", answeredUserText: "Dentist Tuesday at 3pm", messageId: "m-2" }, op);
    expect(res.status).not.toBe("needs_clarification");
    expect(await stub.getCalendarEventById("cal:dentist")).not.toBeNull();
  });

  it("'whole family' is shared without asking", async () => {
    const stub = await registered("who-family");
    const res = await propose(stub, "who-family", { userText: "Whole family to the zoo Saturday" }, {
      id: "cal:zoo", title: "Zoo", start_at: "2037-12-12", all_day: true,
    });
    expect(res.status).not.toBe("needs_clarification");
    expect(await stub.getCalendarEventById("cal:zoo")).not.toBeNull();
    expect(await people(stub, "cal:zoo")).toEqual([]);
  });

  it("'I'm taking Poppy' links both", async () => {
    const stub = await registered("who-both");
    const res = await propose(stub, "who-both", { userText: "I'm taking Poppy to swimming Monday at 5pm" }, {
      id: "cal:swim", title: "Swimming", start_at: "2037-12-07T17:00", links: [{ node_id: "person:poppy", relation: "ATTENDS" }],
    });
    expect(res.status).not.toBe("needs_clarification");
    expect(await people(stub, "cal:swim")).toEqual(["ATTENDS person:poppy", "ATTENDS person:robin"]);
  });

  it("a name anywhere in the message links that person", async () => {
    const stub = await registered("who-name");
    const res = await propose(stub, "who-name", { userText: "Poppy has a party Saturday at 2pm" }, {
      id: "cal:party", title: "Party", start_at: "2037-12-12T14:00",
    });
    expect(res.status).not.toBe("needs_clarification");
    expect(await people(stub, "cal:party")).toEqual(["ATTENDS person:poppy"]);
  });

  it("deadlines never ask", async () => {
    const stub = await registered("who-deadline");
    const res = await propose(stub, "who-deadline", { userText: "car tax due 1 Jan" }, {
      id: "cal:tax", kind: "deadline", title: "Car tax due", start_at: "2038-01-01", all_day: true,
    });
    expect(res.status).not.toBe("needs_clarification");
    expect(await stub.getCalendarEventById("cal:tax")).not.toBeNull();
  });

  it("untrusted sources never ask", async () => {
    const stub = await registered("who-email");
    const res = await propose(stub, "who-email", { userText: "Dentist Tuesday at 3pm", untrustedSource: true }, {
      id: "cal:dentist", title: "Dentist", start_at: "2037-12-08T15:00",
    });
    expect(res.status).not.toBe("needs_clarification");
  });

  it("unknown sender saying 'I': saved as today, no link, no question", async () => {
    const stub = await setup("who-unknown");
    const res = await propose(stub, "who-unknown", { userText: "I'm in London tomorrow", senderName: "Guest" }, {
      id: "cal:bristol", title: "London", start_at: "2037-12-07", all_day: true,
    });
    expect(res.status).not.toBe("needs_clarification");
    expect(await stub.getCalendarEventById("cal:bristol")).not.toBeNull();
    expect(await people(stub, "cal:bristol")).toEqual([]);
  });
});

describe("whose event: review fixes", () => {
  it("a request frame ('Can I add Poppy's...') doesn't make the sender attend", async () => {
    const stub = await registered("who-frame");
    const res = await propose(stub, "who-frame", { userText: "Can I add Poppy's dentist Tuesday at 3pm?" }, {
      id: "cal:pd", title: "Poppy's dentist", start_at: "2037-12-08T15:00",
    });
    expect(res.status).not.toBe("needs_clarification");
    expect(await people(stub, "cal:pd")).toEqual(["ATTENDS person:poppy"]);
  });

  it("'my son Leo' links Leo, not the sender", async () => {
    const stub = await registered("who-myson");
    await stub.commitMutation({
      nodes: [{ id: "person:leo", type: "Person", label: "Leo Hartley" }],
      edges: [{ source_id: "person:robin", target_id: "person:leo", relation: "PARENT_OF" }],
    });
    const res = await propose(stub, "who-myson", { userText: "My son Leo has football Saturday at 10" }, {
      id: "cal:fb", title: "Football", start_at: "2037-12-12T10:00",
    });
    expect(res.status).not.toBe("needs_clarification");
    expect(await people(stub, "cal:fb")).toEqual(["ATTENDS person:leo"]);
  });

  it("a member called Will is not linked by 'I will'", async () => {
    const stub = await registered("who-will");
    await stub.commitMutation({
      nodes: [{ id: "person:will", type: "Person", label: "Will Hartley" }],
      edges: [{ source_id: "person:robin", target_id: "person:will", relation: "PARENT_OF" }],
    });
    await propose(stub, "who-will", { userText: "I will be in London tomorrow" }, {
      id: "cal:bristol", title: "London", start_at: "2037-12-07", all_day: true,
    });
    expect(await people(stub, "cal:bristol")).toEqual(["ATTENDS person:robin"]);
  });

  it("a member called May is not linked by 'in May'", async () => {
    const stub = await registered("who-may");
    await stub.commitMutation({
      nodes: [{ id: "person:may", type: "Person", label: "May Hartley" }],
      edges: [{ source_id: "person:robin", target_id: "person:may", relation: "PARENT_OF" }],
    });
    const res = await propose(stub, "who-may", { userText: "I've got the swimming gala on 10 May" }, {
      id: "cal:gala", title: "Swimming gala", start_at: "2038-05-10", all_day: true,
    });
    expect(res.status).not.toBe("needs_clarification");
    expect(await people(stub, "cal:gala")).toEqual(["ATTENDS person:robin"]);
  });

  it("a shared surname alone links nobody", async () => {
    const stub = await registered("who-surname");
    const res = await propose(stub, "who-surname", { userText: "I'm at the Hartley Arms quiz Friday at 8pm" }, {
      id: "cal:quiz", title: "Quiz", start_at: "2037-12-11T20:00",
    });
    expect(res.status).not.toBe("needs_clarification");
    expect(await people(stub, "cal:quiz")).toEqual(["ATTENDS person:robin"]);
  });

  it("'Family dinner' is shared without asking", async () => {
    const stub = await registered("who-famdinner");
    const res = await propose(stub, "who-famdinner", { userText: "Family dinner Sunday at 6pm" }, {
      id: "cal:fd", title: "Family dinner", start_at: "2037-12-13T18:00",
    });
    expect(res.status).not.toBe("needs_clarification");
    expect(await people(stub, "cal:fd")).toEqual([]);
  });
});
