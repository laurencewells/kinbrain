import { reset, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { KinbrainEnv } from "../src/env";
import type { MemoryConsolidationResult } from "../src/ai/memory";
import type { GardenerOutput } from "../src/graph/gardener";
import { processIncomingMessages } from "../src/interceptor";
import { telegramRoutingKey } from "../src/adapters/telegram";
import type { MessagingAdapter, InteractiveButton } from "../src/adapters/types";
import { buildMergeTodoPayload, describeTidyQueueForChat, type TidyPayload } from "../src/graph/tidyQueue";

const testEnv: KinbrainEnv = env;

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

function stubFor(name: string) {
  return testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(name));
}

type QueueRow = { kind: string; status: string; payload: TidyPayload };

async function queueRows(stub: ReturnType<typeof stubFor>): Promise<QueueRow[]> {
  return runInDurableObject(stub, async (_inst, state) =>
    state.storage.sql
      .exec<{ kind: string; status: string; payload: string }>("SELECT kind, status, payload FROM tidy_queue")
      .toArray()
      .map((r) => ({ kind: r.kind, status: r.status, payload: JSON.parse(r.payload) as TidyPayload }))
  );
}

async function stagedCount(stub: ReturnType<typeof stubFor>): Promise<number> {
  return runInDurableObject(stub, async (_inst, state) =>
    state.storage.sql.exec<{ c: number }>("SELECT COUNT(*) AS c FROM staged_actions").one().c
  );
}

/** Any model call fails fast: the gardener is best effort and never blocks the run. */
function failModelCalls() {
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("{}", { status: 400 }));
}

async function seedHygieneFindings(stub: ReturnType<typeof stubFor>) {
  await stub.commitMutation({
    nodes: [
      { id: "person:dave", type: "Person", label: "Dave" },
      { id: "person:dave-the-plumber", type: "Person", label: "Dave the Plumber" },
      { id: "person:rob", type: "Person", label: "Rob" },
    ],
    edges: [],
  });
  await stub.upsertCalendarEvent({
    id: "cal:dentist-allday-2037-12-15",
    kind: "event",
    title: "Dentist",
    start_at: "2037-12-15",
    all_day: true,
  });
  await stub.upsertCalendarEvent({
    id: "cal:dentist-appointment-2037-12-15",
    kind: "event",
    title: "Dentist Appointment",
    start_at: "2037-12-15T14:00:00Z",
    end_at: "2037-12-15T14:45:00Z",
    all_day: false,
  });
  await stub.applyTodoOps(
    [
      { op: "upsert", id: "todo:take-bottles-out", title: "Take bottles out", assignee_person_id: "person:rob" },
      { op: "upsert", id: "todo:take-the-bottles-out", title: "Take the bottles out", assignee_person_id: "person:rob" },
    ],
    { actorName: "Rob", nowIso: "2037-12-01T09:00:00.000Z" }
  );
}

describe("tidy queue: nightly fill", () => {
  it("queue mode enqueues hygiene findings instead of staging cards", async () => {
    const stub = stubFor("fill-hygiene");
    await seedHygieneFindings(stub);
    const before = await stagedCount(stub);

    const result = await stub.tidyUp({ nowIso: "2037-12-03T09:00:00.000Z", mode: "queue", gardener: false });

    expect(result.stagedActions).toEqual([]);
    expect(await stagedCount(stub)).toBe(before);
    const rows = await queueRows(stub);
    expect(rows.map((r) => r.kind).sort()).toEqual(["merge_event", "merge_person", "merge_todo"]);
    expect((await stub.tidySummary("2037-12-03T09:00:00.000Z")).waiting).toBe(3);

    const person = rows.find((r) => r.kind === "merge_person")!.payload;
    expect(person).toMatchObject({ kind: "merge_person", nodeType: "Person" });
    const todo = rows.find((r) => r.kind === "merge_todo")!.payload;
    expect(todo).toMatchObject({ kind: "merge_todo", conflict: null });

    // A second run adds nothing new.
    await stub.tidyUp({ nowIso: "2037-12-03T10:00:00.000Z", mode: "queue", gardener: false });
    expect(await queueRows(stub)).toHaveLength(3);
  });

  it("people merges carry a hint naming who each one is", async () => {
    const stub = stubFor("fill-hints");
    await seedHygieneFindings(stub);
    await stub.commitMutation({
      nodes: [{ id: "org:pipes-ltd", type: "Organization", label: "Pipes Ltd" }],
      edges: [{ source_id: "person:dave-the-plumber", target_id: "org:pipes-ltd", relation: "WORKS_AT" }],
    });
    await stub.tidyUp({ nowIso: "2037-12-03T09:00:00.000Z", mode: "queue", gardener: false });
    const p = (await queueRows(stub)).find((r) => r.kind === "merge_person")!.payload as Extract<
      TidyPayload,
      { kind: "merge_person" | "merge_other" }
    >;
    const hintOf = (id: string) => (p.duplicateId === id ? p.duplicateHint : p.canonicalHint);
    expect(hintOf("person:dave-the-plumber")).toBe("Pipes Ltd");
    expect(hintOf("person:dave")).toBeUndefined();
  });

  it("merge_todo conflict only when both sides name a different assignee or due date", () => {
    const base = { title: "Book MOT", assignee_label: null };
    const differentPeople = buildMergeTodoPayload(
      { ...base, id: "todo:a", assignee_person_id: "person:mum", assignee_label: "Mum", due_date: "2037-12-12" },
      { ...base, id: "todo:b", assignee_person_id: "person:dad", assignee_label: "Dad", due_date: "2037-12-12" }
    );
    expect(differentPeople.conflict).toEqual({
      first: { assignee: "Mum", due: "2037-12-12" },
      second: { assignee: "Dad", due: "2037-12-12" },
    });
    const oneNullDue = buildMergeTodoPayload(
      { ...base, id: "todo:a", assignee_person_id: "person:mum", due_date: "2037-12-12" },
      { ...base, id: "todo:b", assignee_person_id: "person:mum", due_date: null }
    );
    expect(oneNullDue.conflict).toBeNull();
    expect(oneNullDue).toMatchObject({ kind: "merge_todo", firstId: "todo:a", secondId: "todo:b" });
  });

  it("merge_todo never shows a raw person id as an assignee", () => {
    const base = { title: "Book MOT", assignee_label: null, due_date: null };
    const p = buildMergeTodoPayload(
      { ...base, id: "todo:a", assignee_person_id: "person:rob" },
      { ...base, id: "todo:b", assignee_person_id: "person:mum" }
    );
    expect(p.conflict).toEqual({
      first: { assignee: null, due: null },
      second: { assignee: null, due: null },
    });
  });

  it("merge_todo from the scan resolves a missing assignee label from the person node", async () => {
    const stub = stubFor("fill-todo-label");
    await stub.commitMutation({
      nodes: [
        { id: "person:rob", type: "Person", label: "Rob" },
        { id: "person:poppy", type: "Person", label: "Poppy" },
      ],
      edges: [],
    });
    await stub.applyTodoOps(
      [
        { op: "upsert", id: "todo:a", title: "Take bottles out", assignee_person_id: "person:rob", due_date: "2037-12-12" },
        { op: "upsert", id: "todo:b", title: "Take the bottles out", assignee_person_id: "person:rob", due_date: "2037-12-15" },
      ],
      { actorName: "Rob", nowIso: "2037-12-01T09:00:00.000Z" }
    );
    const payload = await (runInDurableObject as any)(stub, async (inst: any) => {
      const orig = inst.getTodoById.bind(inst);
      // Simulate a hydrated to-do that lost its label.
      inst.getTodoById = async (id: string) => ({ ...(await orig(id)), assignee_label: null });
      await inst.tidyUp({ nowIso: "2037-12-03T09:00:00.000Z", mode: "queue", gardener: false });
      return inst.ctx.storage.sql.exec("SELECT payload FROM tidy_queue WHERE kind = 'merge_todo'").toArray()[0]?.payload;
    });
    const p = JSON.parse(payload as string);
    expect(p.conflict.first.assignee).toBe("Rob");
    expect(JSON.stringify(p.conflict)).not.toContain("person:rob");
  });

  it("merge_todo from the scan reads both to-dos: different due dates are a conflict", async () => {
    const stub = stubFor("fill-todo-conflict");
    await stub.commitMutation({ nodes: [{ id: "person:rob", type: "Person", label: "Rob" }], edges: [] });
    await stub.applyTodoOps(
      [
        { op: "upsert", id: "todo:a", title: "Take bottles out", assignee_person_id: "person:rob", due_date: "2037-12-12" },
        { op: "upsert", id: "todo:b", title: "Take the bottles out", assignee_person_id: "person:rob", due_date: "2037-12-15" },
      ],
      { actorName: "Rob", nowIso: "2037-12-01T09:00:00.000Z" }
    );
    await stub.tidyUp({ nowIso: "2037-12-03T09:00:00.000Z", mode: "queue", gardener: false });
    const todo = (await queueRows(stub)).find((r) => r.kind === "merge_todo")!.payload;
    expect(todo).toMatchObject({
      conflict: { first: { assignee: "Rob", due: "2037-12-12" }, second: { assignee: "Rob", due: "2037-12-15" } },
    });
  });

  it("to-do pairs answered No are not queued again", async () => {
    const stub = stubFor("fill-todo-no");
    await seedHygieneFindings(stub);
    await stub.tidyUp({ nowIso: "2037-12-03T09:00:00.000Z", mode: "queue", gardener: false });
    await runInDurableObject(stub, async (_inst, state) => {
      state.storage.sql.exec("UPDATE tidy_queue SET status = 'no' WHERE kind = 'merge_todo'");
    });
    await stub.tidyUp({ nowIso: "2037-12-04T09:00:00.000Z", mode: "queue", gardener: false });
    const todos = (await queueRows(stub)).filter((r) => r.kind === "merge_todo");
    expect(todos.map((r) => r.status)).toEqual(["no"]);
  });

  it("gardener merges and held money details go to the queue, nothing staged", async () => {
    const stub = stubFor("fill-gardener");
    await stub.commitMutation({
      nodes: [
        { id: "person:robin-hartley", type: "Person", label: "Robin Hartley" },
        { id: "person:nadia", type: "Person", label: "Nadia", props: { role: "Partner" } },
        { id: "person:nadia-rowan", type: "Person", label: "Nadia Rowan", props: { email: "nadia@example.com" } },
      ],
      edges: [],
    });
    const output: GardenerOutput = {
      add_nodes: [
        {
          id: "account:nationwide-joint",
          type: "Account",
          label: "Nationwide joint account",
          attributes: [{ key: "sort_code", value: "07-00-93" }],
          evidence: "email",
        },
      ],
      add_edges: [],
      merges: [{ keep_id: "person:nadia-rowan", merge_id: "person:nadia", reason: "Same partner." }],
      questions: [],
    };

    const result = await stub.tidyUp({
      nowIso: "2037-12-05T08:00:00.000Z",
      mode: "queue",
      gardener: true,
      gardenerOutput: output,
    });

    expect(result.stagedActions).toEqual([]);
    expect(await stagedCount(stub)).toBe(0);
    const rows = await queueRows(stub);
    const merge = rows.find((r) => r.kind === "merge_person")!.payload;
    expect(merge).toMatchObject({ duplicateId: "person:nadia", canonicalId: "person:nadia-rowan", nodeType: "Person" });
    const money = rows.find((r) => r.kind === "save_money")!.payload as Extract<TidyPayload, { kind: "save_money" }>;
    expect(money.nodes.map((n) => (n as { id: string }).id)).toEqual(["account:nationwide-joint"]);
    expect(money.summary).toContain("Nationwide joint account");
    expect(money.summary).not.toMatch(/node|edge|graph|merge/i);
    expect(await stub.getNodeById("account:nationwide-joint")).toBeNull();
  });

  it("gap questions pending or asked move to the queue; answered ones do not", async () => {
    const stub = stubFor("fill-questions");
    await runInDurableObject(stub, async (_inst, state) => {
      const ins = (id: string, status: string) =>
        state.storage.sql.exec(
          "INSERT INTO graph_questions (id, dedupe_key, question, status, created_at) VALUES (?, ?, ?, ?, ?)",
          id,
          id,
          `Question ${id}?`,
          status,
          "2037-12-01T09:00:00.000Z"
        );
      ins("gq:pending", "pending");
      ins("gq:asked", "asked");
      ins("gq:answered", "answered");
    });
    await stub.tidyUp({ nowIso: "2037-12-03T09:00:00.000Z", mode: "queue", gardener: false });
    const gaps = (await queueRows(stub)).filter((r) => r.kind === "gap_question").map((r) => r.payload);
    expect(gaps).toHaveLength(2);
    expect(gaps).toEqual(
      expect.arrayContaining([
        { kind: "gap_question", questionId: "gq:pending", question: "Question gq:pending?" },
        { kind: "gap_question", questionId: "gq:asked", question: "Question gq:asked?" },
      ])
    );
  });

  it("unclear mentions at wrap-up are kept as a pick_match card, not saved", async () => {
    const stub = stubFor("fill-unclear");
    await stub.commitMutation({
      nodes: [
        { id: "person:nadia-rowan", type: "Person", label: "Nadia Rowan" },
        { id: "person:nadia-smith", type: "Person", label: "Nadia Smith" },
      ],
      edges: [],
    });
    const consolidated: MemoryConsolidationResult = {
      summary: "Chat about the dog.",
      durableFacts: [
        { id: "person:nadia", type: "Person", label: "Nadia", attributes: [] },
        { id: "pet:rex", type: "Pet", label: "Rex", attributes: [] },
      ],
      edges: [{ source_id: "person:nadia", target_id: "pet:rex", relation: "CARES_FOR", attributes: [] }],
    };
    await stub.applyConsolidation(consolidated, { sourceId: "ep:1", nowIso: "2037-12-05T10:00:00Z" });

    expect(await stub.getNodeById("person:nadia")).toBeNull();
    expect((await stub.getGraphSnapshot()).edges.filter((e) => e.relation === "CARES_FOR")).toHaveLength(0);
    const rows = (await queueRows(stub)).filter((r) => r.kind === "pick_match");
    expect(rows).toHaveLength(1);
    const p = rows[0]!.payload as Extract<TidyPayload, { kind: "pick_match" }>;
    expect(p).toMatchObject({ label: "Nadia", type: "Person", sourceId: "ep:1" });
    expect(p.candidates.map((c) => c.id).sort()).toEqual(["person:nadia-rowan", "person:nadia-smith"]);
    expect(p.mention).toMatchObject({ id: "person:nadia", type: "Person", label: "Nadia" });
    expect(p.edges).toEqual([expect.objectContaining({ source_id: "person:nadia", target_id: "pet:rex", relation: "CARES_FOR" })]);
    expect((await stub.tidySummary("2037-12-05T10:00:00Z")).waiting).toBe(1);
    expect(p.context).toBe("From a chat: Nadia · cares for · Rex");
    const [card] = await stub.listTidyCards({ nowIso: "2037-12-05T10:00:00Z" });
    expect(card).toMatchObject({ prompt: "Which Nadia did you mean?", detail: "From a chat: Nadia · cares for · Rex" });
  });

  it("schedules the nightly run at 02:00 household time", async () => {
    const stub = stubFor("fill-schedule");
    await stub.registerRecipient({ channel: "telegram", recipientId: "1", name: "Robin", role: "admin" }, "Europe/London");
    expect(await stub.scheduleNextTidyQueue(Date.parse("2037-12-10T12:00:00Z"))).toBe(Date.parse("2037-12-11T02:00:00Z"));
  });

  it("the alarm runs the nightly fill and schedules the next night", async () => {
    failModelCalls();
    const stub = stubFor("fill-alarm");
    await stub.registerRecipient({ channel: "telegram", recipientId: "1", name: "Robin", role: "admin" }, "Europe/London");
    await seedHygieneFindings(stub);
    // Make tonight's slot already due.
    const due = await stub.scheduleNextTidyQueue(Date.parse("2015-01-01T12:00:00Z"));
    expect(due).toBe(Date.parse("2015-01-02T02:00:00Z"));

    expect(await runDurableObjectAlarm(stub)).toBe(true);

    expect((await stub.tidySummary()).waiting).toBeGreaterThanOrEqual(3);
    const { next, lastRun } = await runInDurableObject(stub, async (_inst, state) => ({
      next: await state.storage.get<number>("next_tidy_queue_ms"),
      lastRun: await state.storage.get<number>("last_tidy_queue_run_ms"),
    }));
    expect(lastRun).toBeTypeOf("number");
    expect(next!).toBeGreaterThan(Date.now());
    expect(new Date(next!).toISOString()).toMatch(/T02:00:00\.000Z$/); // 02:00 London in winter
    expect(await stagedCount(stub)).toBe(0);
  });

  it("skips the model when nothing changed since the last run", async () => {
    failModelCalls();
    const stub = stubFor("fill-skip-model");
    await seedHygieneFindings(stub);
    const first = await stub.runNightlyTidyQueue(Date.now());
    expect(first.gardenerRan).toBe(true);
    expect(first.added).toBe(3);
    const second = await stub.runNightlyTidyQueue(Date.now());
    expect(second.gardenerRan).toBe(false);
    expect(second.added).toBe(0);

    // Something changes after the last run: the model runs again.
    await runInDurableObject(stub, async (_inst, state) => {
      state.storage.sql.exec("UPDATE nodes SET updated_at = ? WHERE id = 'person:rob'", new Date(Date.now() + 60_000).toISOString());
    });
    const third = await stub.runNightlyTidyQueue(Date.now());
    expect(third.gardenerRan).toBe(true);
  });

  it("eval families never schedule the nightly run", async () => {
    const stub = stubFor("eval-tidy");
    await stub.evalInit("eval-tidy");
    expect(await stub.scheduleNextTidyQueue()).toBe(-1);
    const alarm = await runInDurableObject(stub, async (_i, state) => state.storage.getAlarm());
    expect(alarm).toBeNull();
  });

  it("no weekly cards: hygiene is not scheduled and closing a chat does not run the tidy-up", async () => {
    const stub = stubFor("fill-no-weekly");
    await stub.registerRecipient({ channel: "telegram", recipientId: "1", name: "Robin", role: "admin" }, "Europe/London");
    const keys = await runInDurableObject(stub, async (_inst, state) => ({
      hygiene: await state.storage.get<number>("alarm_next_hygiene_ms"),
      tidy: await state.storage.get<number>("next_tidy_queue_ms"),
    }));
    expect(keys.hygiene).toBeUndefined();
    expect(keys.tidy).toBeTypeOf("number");

    const calls = await runInDurableObject(stub, async (inst) => {
      const anyInst = inst as unknown as Record<string, unknown>;
      expect(anyInst.maybeRunDailyGardener).toBeUndefined();
      let n = 0;
      const original = inst.tidyUp.bind(inst);
      anyInst.tidyUp = async (...args: Parameters<typeof inst.tidyUp>) => {
        n++;
        return original(...args);
      };
      await inst.scheduleEpisodeIdleCheck(Date.now() - 1000);
      await inst.alarm();
      return n;
    });
    expect(calls).toBe(0);
  });

  it("a leftover weekly hygiene alarm is cleared and does nothing else", async () => {
    const sent: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      sent.push(typeof input === "string" ? input : input.toString());
      return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 });
    });
    const stub = stubFor("fill-stale-hygiene");
    await stub.registerRecipient({ channel: "telegram", recipientId: "1", name: "Robin", role: "admin" }, "Europe/London");
    await stub.commitMutation({
      nodes: [
        { id: "person:dave", type: "Person", label: "Dave" },
        { id: "person:dave-the-plumber", type: "Person", label: "Dave the Plumber" },
      ],
      edges: [],
    });
    await runInDurableObject(stub, async (_inst, state) => {
      await state.storage.put("alarm_next_hygiene_ms", Date.now() - 60_000);
    });

    await runDurableObjectAlarm(stub);

    const after = await runInDurableObject(stub, async (_inst, state) => ({
      hygiene: await state.storage.get<number>("alarm_next_hygiene_ms"),
      lastRun: await state.storage.get<number>("last_tidy_queue_run_ms"),
    }));
    expect(after.hygiene).toBeUndefined();
    expect(after.lastRun).toBeUndefined();
    expect(sent).toEqual([]);
    expect(await stagedCount(stub)).toBe(0);
    expect(await queueRows(stub)).toEqual([]);
  });
});

describe("/tidy in chat", () => {
  it("fills the queue and points to the app, with no Confirm cards", async () => {
    failModelCalls();
    const familyId = "family-tidy-chat";
    const e = { ...testEnv, PUBLIC_BASE_URL: "https://kinbrain.example/" } as KinbrainEnv;
    await e.USER_ROUTING.put(telegramRoutingKey(7001), JSON.stringify({ familyId, role: "admin", status: "active" }));
    const stub = stubFor(familyId);
    await stub.commitMutation({
      nodes: [
        { id: "person:dave", type: "Person", label: "Dave", props: {} },
        { id: "person:dave-plumber", type: "Person", label: "Dave the Plumber", props: { trade: "plumber" } },
      ],
      edges: [],
    });
    const texts: string[] = [];
    const buttons: InteractiveButton[][] = [];
    const adapter: MessagingAdapter = {
      channel: "telegram",
      async verifySignature() { return true; },
      parseIncoming() { return []; },
      async sendText(_to, body) { texts.push(body); },
      async sendInteractiveButtons(_to, _body, b) { buttons.push(b); },
    };
    await processIncomingMessages(
      [{
        channel: "telegram", messageId: "m-tidy", senderId: "7001", routingKey: telegramRoutingKey(7001),
        senderName: "Dad", timestamp: "2037-12-10T10:00:00.000Z", text: "/tidy",
      }],
      e,
      { adapter }
    );
    const waiting = (await stub.tidySummary("2037-12-10T10:00:00.000Z")).waiting;
    expect(waiting).toBeGreaterThanOrEqual(1);
    expect(texts).toEqual([describeTidyQueueForChat(waiting, "https://kinbrain.example/app/")]);
    expect(buttons).toHaveLength(0);
    expect(await stagedCount(stub)).toBe(0);
  });
});
