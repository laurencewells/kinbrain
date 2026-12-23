import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";

/** Chat messages that were answered got their Done and Snooze buttons back when the chat reloaded. */
afterEach(async () => {
  await reset();
});

const SAM = "mobile:viv@example.com";
const ALEX = "mobile:alex@example.com";
const DUE = "2037-12-21T09:00:00.000Z";
const LATER = "2037-12-21T09:05:00.000Z";

async function setup(name: string, rrule: string | null = null) {
  const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName(name));
  for (const [recipientId, who] of [[SAM, "Viv"], [ALEX, "Alex"]] as const) {
    await stub.registerRecipient({ channel: "app", recipientId, name: who, role: "admin" }, "Europe/London");
  }
  for (const title of ["Bottles out", "Bottles out back"]) {
    const res = await stub.createReminder({ title, fire_at: DUE, rrule, recipient_person_id: "household", nowIso: "2037-12-20T09:00:00Z" });
    expect(res.ok).toBe(true);
  }
  await stub.fireDueReminders(Date.parse(DUE));
  const statuses = async (who = SAM) =>
    (await stub.listThreadMessages("app", who)).messages
      .filter((m) => m.id.startsWith("reminder:rem:bottles-out:"))
      .map((m) => [m.reminder_status ?? null, m.reminder_snoozed_until ?? null]);
  return { stub, statuses };
}

describe("a reminder message remembers its answer", () => {
  it("Done, for everyone who got it, and not for a similarly named reminder", async () => {
    const { stub, statuses } = await setup("status-done");
    expect(await statuses()).toEqual([[null, null]]);
    await stub.completeReminder("rem:bottles-out", { nowIso: LATER });
    expect(await statuses()).toEqual([["done", null]]);
    expect(await statuses(ALEX)).toEqual([["done", null]]);
    const other = (await stub.listThreadMessages("app", SAM)).messages.find((m) => m.id.startsWith("reminder:rem:bottles-out-back:"));
    expect(other).toBeDefined();
    expect(other!.reminder_status).toBeUndefined();
  });

  it("Snoozed stays on the old message; the new one has its buttons", async () => {
    const { stub, statuses } = await setup("status-snooze");
    await stub.snoozeReminder("rem:bottles-out", { minutes: 60, nowIso: LATER });
    const until = "2037-12-21T10:05:00.000Z";
    expect(await statuses()).toEqual([["snoozed", until]]);
    await stub.fireDueReminders(Date.parse(until));
    expect(await statuses()).toEqual([["snoozed", until], [null, null]]);
    await stub.completeReminder("rem:bottles-out", { nowIso: "2037-12-21T10:06:00.000Z" });
    expect(await statuses()).toEqual([["snoozed", until], ["done", null]]);
  });

  it("done while snoozed says Done", async () => {
    const { stub, statuses } = await setup("status-snooze-done");
    await stub.snoozeReminder("rem:bottles-out", { minutes: 60, nowIso: LATER });
    await stub.completeReminder("rem:bottles-out", { nowIso: "2037-12-21T09:10:00.000Z" });
    expect(await statuses()).toEqual([["done", null]]);
  });

  it("works for a repeating reminder", async () => {
    const { stub, statuses } = await setup("status-repeat", "FREQ=DAILY");
    await stub.completeReminder("rem:bottles-out", { nowIso: LATER });
    expect(await statuses()).toEqual([["done", null]]);
    await stub.fireDueReminders(Date.parse("2037-12-22T09:00:00.000Z"));
    expect(await statuses()).toEqual([["done", null], [null, null]]);
  });

  it("Undo brings the buttons back", async () => {
    const { stub, statuses } = await setup("status-undo");
    const res = await stub.commitReminderOpsWithUndo({ ops: [{ op: "done", id: "rem:bottles-out" }], summary: "Done", nowIso: LATER });
    expect(await statuses()).toEqual([["done", null]]);
    await stub.undoMutation(res.mutationId, "Viv");
    expect(await statuses()).toEqual([[null, null]]);
  });
});
