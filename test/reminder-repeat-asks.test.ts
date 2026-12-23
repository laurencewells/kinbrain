import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { buildGraphShellTools, type AgentToolState } from "../src/ai/tools";
import type { KinbrainEnv } from "../src/env";
import type { ReminderOp } from "../src/reminders/types";

/** Asking for the same reminder with a new date used to leave the old one behind as well. */
const testEnv: KinbrainEnv = env;
const NOW = "2037-12-20T19:00:00Z";
const TOOL_CTX = { toolCallId: "tc", messages: [], context: {} };

afterEach(async () => {
  await reset();
});

const stubFor = (name: string) => testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(name));
type Stub = ReturnType<typeof stubFor>;

const add = (local_date: string, extra: Partial<Extract<ReminderOp, { op: "add" }>> = {}): ReminderOp => ({
  op: "add",
  title: "Cancel judo membership",
  local_date,
  local_time: "09:00",
  ...extra,
});
const ask = (stub: Stub, ops: ReminderOp[], sourceMsgId: string, actorPersonId = "person:viv") =>
  stub.commitReminderOpsWithUndo({ ops, summary: "Reminder", actorName: "Viv", actorPersonId, sourceMsgId, nowIso: NOW });
const times = async (stub: Stub) => (await stub.listReminders()).map((r) => r.fire_at);

describe("asking again for a reminder that is already set", () => {
  it("moves it to the new date, and Undo moves it back", async () => {
    const stub = stubFor("rem-move");
    await ask(stub, [add("2038-03-14", { notes: "Number is on the card" })], "m1");
    const res = await ask(stub, [add("2038-03-07")], "m2");
    expect(res.added).toHaveLength(0);
    expect(res.moved.map((r) => r.fire_at)).toEqual(["2038-03-14T09:00:00.000Z"]);
    const [only, ...rest] = await stub.listReminders();
    expect(rest).toHaveLength(0);
    expect(only).toMatchObject({ id: "rem:cancel-judo-membership", fire_at: "2038-03-07T09:00:00.000Z", notes: "Number is on the card" });

    await stub.undoMutation(res.mutationId, "Viv");
    expect(await times(stub)).toEqual(["2038-03-14T09:00:00.000Z"]);
  });

  it("changes the time of a repeating reminder", async () => {
    const stub = stubFor("rem-move-weekly");
    const weekly = { rrule: "FREQ=WEEKLY;BYDAY=WE" };
    await ask(stub, [add("2037-12-23", weekly)], "m1");
    await ask(stub, [add("2037-12-23", { ...weekly, local_time: "07:45" })], "m2");
    expect(await times(stub)).toEqual(["2037-12-23T07:45:00.000Z"]);
  });
});

describe("separate reminders stay separate", () => {
  const cases: Array<[string, (stub: Stub) => Promise<unknown>]> = [
    ["when the user wants both", (s) => ask(s, [add("2038-03-07", { separate: true })], "m2")],
    ["when both were asked for in one message", (s) => ask(s, [add("2038-03-07")], "m1")],
    ["for different people", (s) => ask(s, [add("2038-03-07")], "m2", "person:alex")],
    ["when one repeats and one does not", (s) => ask(s, [add("2038-03-07", { rrule: "FREQ=YEARLY" })], "m2")],
    ["with a different title", (s) => ask(s, [add("2038-03-07", { title: "Cancel judo locker" })], "m2")],
    ["when added from the app's New reminder form", (s) =>
      s.createReminder({ title: "Cancel judo membership", local_date: "2038-03-07", local_time: "09:00", actorPersonId: "person:viv", nowIso: NOW })],
  ];
  for (const [i, [name, second]] of cases.entries()) {
    it(name, async () => {
      const stub = stubFor(`rem-separate-${i}`);
      await ask(stub, [add("2038-03-14")], "m1");
      await second(stub);
      expect(await stub.listReminders()).toHaveLength(2);
    });
  }

  it("twice a day in one request, even when one is already set", async () => {
    const stub = stubFor("rem-twice");
    await ask(stub, [add("2038-03-14")], "m1");
    await ask(stub, [add("2038-03-07"), add("2038-03-07", { local_time: "20:00" })], "m2");
    expect(await times(stub)).toEqual(["2038-03-07T09:00:00.000Z", "2038-03-07T20:00:00.000Z"]);
  });

  it("when the first one has already gone off", async () => {
    const stub = stubFor("rem-fired");
    await ask(stub, [add("2037-12-21")], "m1");
    await stub.fireDueReminders(Date.parse("2037-12-21T09:00:00Z"));
    await stub.commitReminderOpsWithUndo({ ops: [add("2038-03-07")], summary: "r", actorPersonId: "person:viv", sourceMsgId: "m2", nowIso: "2037-12-22T09:00:00Z" });
    expect((await stub.listReminders()).map((r) => r.status)).toEqual(["fired", "scheduled"]);
  });
});

it("the assistant is told a reminder was moved, and can add a separate one", async () => {
  const stub = stubFor("rem-tool");
  const toolsFor = (messageId: string) => {
    const state: AgentToolState = { stagedProposals: [], committedLowStakes: [], toolCallsUsed: [], multimodalDocReads: 0 };
    return buildGraphShellTools({
      familyId: "rem-tool", stub, env: testEnv, messageId, senderId: "u-1", senderName: "Viv", timestamp: NOW, approvalMode: "smart", state,
    });
  };
  const op = (local_date: string, separate?: boolean) => ({
    op: "add" as const, title: "Cancel judo membership", local_date, local_time: "09:00", ...(separate ? { separate } : {}),
  });
  type Out = { added: unknown[]; moved?: Array<{ id: string; from: string }>; note?: string };
  await toolsFor("m1").manage_reminders.execute!({ ops: [op("2038-03-14")] }, TOOL_CTX);
  const moved = (await toolsFor("m2").manage_reminders.execute!({ ops: [op("2038-03-07")] }, TOOL_CTX)) as unknown as Out;
  expect(moved.added).toHaveLength(0);
  expect(moved.moved?.[0]?.id).toBe("rem:cancel-judo-membership");
  expect(moved.moved?.[0]?.from).toContain("14");
  expect(moved.note).toContain("separate");
  const both = (await toolsFor("m3").manage_reminders.execute!({ ops: [op("2038-03-14", true)] }, TOOL_CTX)) as unknown as Out;
  expect(both.added).toHaveLength(1);
  expect(both.moved).toBeUndefined();
});
