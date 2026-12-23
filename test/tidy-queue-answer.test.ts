import { reset, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { buildMergeTodoPayload, type TidyPayload } from "../src/graph/tidyQueue";

afterEach(async () => {
  await reset();
});

let n = 0;
function stub() {
  return env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName(`tidy-answer-${++n}`));
}

const NOW = "2037-12-10T12:00:00.000Z";
const BANNED = /\b(node|edge|merge|graph)/i;

async function sql<T = any>(s: ReturnType<typeof stub>, query: string, ...args: unknown[]): Promise<T[]> {
  return (runInDurableObject as any)(s, async (inst: any) =>
    inst.ctx.storage.sql.exec(query, ...args).toArray()
  );
}

async function rowOf(s: ReturnType<typeof stub>) {
  return (await sql(s, "SELECT * FROM tidy_queue"))[0];
}

async function onlyId(s: ReturnType<typeof stub>) {
  return (await rowOf(s)).id as string;
}

async function seedPeople(s: ReturnType<typeof stub>) {
  await s.commitMutation({
    nodes: [
      { id: "person:mike", type: "Person", label: "Mike" },
      { id: "person:michael", type: "Person", label: "Michael Thornton" },
      { id: "place:school", type: "Place", label: "School" },
    ],
    edges: [{ source_id: "person:mike", target_id: "place:school", relation: "ATTENDS" }],
  });
}

const mergePerson: TidyPayload = {
  kind: "merge_person",
  duplicateId: "person:mike",
  duplicateLabel: "Mike",
  canonicalId: "person:michael",
  canonicalLabel: "Michael Thornton",
  nodeType: "Person",
};

describe("answering tidy cards", () => {
  it("Yes on a person card joins them silently", async () => {
    const s = stub();
    await seedPeople(s);
    await s.enqueueTidyItems([mergePerson], NOW);
    const id = await onlyId(s);
    const res = await s.answerTidyCard(id, { answer: "yes", personId: "person:robin", nowIso: NOW });
    expect(res).toEqual({ ok: true, applied: "Mike and Michael Thornton are now one person" });
    expect(BANNED.test((res as any).applied)).toBe(false);
    expect(await sql(s, "SELECT id FROM nodes WHERE id = 'person:mike'")).toEqual([]);
    const edges = await sql(s, "SELECT source_id FROM edges WHERE target_id = 'place:school'");
    expect(edges.map((e) => e.source_id)).toEqual(["person:michael"]);
    const row = await rowOf(s);
    expect(row.status).toBe("yes");
    expect(row.answered_by).toBe("person:robin");
    expect(await sql(s, "SELECT id FROM staged_actions")).toEqual([]);
    expect(await sql(s, "SELECT id FROM conversation_messages")).toEqual([]);
  });

  it("Yes on an event card joins the two events", async () => {
    const s = stub();
    for (const id of ["cal:a", "cal:b"]) {
      await s.upsertCalendarEvent({
        id,
        kind: "event",
        title: "Swimming",
        start_at: "2037-12-12T16:00:00Z",
        all_day: false,
        timezone: "Europe/London",
      });
    }
    await s.enqueueTidyItems(
      [
        {
          kind: "merge_event",
          duplicateEventId: "cal:a",
          duplicateTitle: "Swimming",
          duplicateStartAt: "2037-12-12T16:00:00Z",
          canonicalEventId: "cal:b",
          canonicalTitle: "Swimming",
          canonicalStartAt: "2037-12-12T16:00:00Z",
        },
      ],
      NOW
    );
    const res = await s.answerTidyCard(await onlyId(s), { answer: "yes", personId: "p", nowIso: NOW });
    expect(res.ok).toBe(true);
    expect(BANNED.test((res as any).applied)).toBe(false);
    const ids = (await sql(s, "SELECT id FROM calendar_events")).map((r) => r.id);
    expect(ids).toEqual(["cal:b"]);
    expect((await rowOf(s)).status).toBe("yes");
  });

  describe("events at different times", () => {
    async function seedTimes(s: ReturnType<typeof stub>) {
      await s.upsertCalendarEvent({ id: "cal:a", kind: "event", title: "Swimming", start_at: "2037-12-16T15:00:00Z",
        all_day: false, timezone: "Europe/London" });
      await s.upsertCalendarEvent({ id: "cal:b", kind: "event", title: "Swimming", start_at: "2037-12-16T16:00:00Z",
        end_at: "2037-12-16T17:00:00Z", all_day: false, timezone: "Europe/London", location: "Leisure centre" });
      await s.enqueueTidyItems(
        [{ kind: "merge_event", duplicateEventId: "cal:a", duplicateTitle: "Swimming", duplicateStartAt: "2037-12-16T15:00:00Z",
          canonicalEventId: "cal:b", canonicalTitle: "Swimming", canonicalStartAt: "2037-12-16T16:00:00Z" }],
        NOW
      );
    }

    it("is a pick card, and a plain Yes is refused", async () => {
      const s = stub();
      await seedTimes(s);
      const [card] = await s.listTidyCards({ nowIso: NOW });
      expect(card).toMatchObject({ prompt: "Same event — which time is right?", input: "pick" });
      const res = await s.answerTidyCard(card!.id, { answer: "yes", personId: "p", nowIso: NOW });
      expect(res).toMatchObject({ ok: false, status: 400 });
      expect((await sql(s, "SELECT id FROM calendar_events ORDER BY id")).map((r) => r.id)).toEqual(["cal:a", "cal:b"]);
      expect((await rowOf(s)).status).toBe("pending");
    });

    it("picking the duplicate side keeps the duplicate's time", async () => {
      const s = stub();
      await seedTimes(s);
      const res = await s.answerTidyCard(await onlyId(s), { answer: "yes", value: "duplicate", personId: "p", nowIso: NOW });
      expect(res.ok).toBe(true);
      const evs = await sql(s, "SELECT id, start_at, end_at, location FROM calendar_events");
      // The other event's end time belongs to its own start: never borrowed onto a different start.
      expect(evs).toEqual([{ id: "cal:a", start_at: "2037-12-16T15:00:00Z", end_at: null, location: "Leisure centre" }]);
      expect((await rowOf(s)).status).toBe("yes");
    });

    it("picking the canonical side keeps the canonical time", async () => {
      const s = stub();
      await seedTimes(s);
      const res = await s.answerTidyCard(await onlyId(s), { answer: "yes", value: "canonical", personId: "p", nowIso: NOW });
      expect(res.ok).toBe(true);
      expect(await sql(s, "SELECT id, start_at FROM calendar_events")).toEqual([
        { id: "cal:b", start_at: "2037-12-16T16:00:00Z" },
      ]);
    });

    it("rejects an unknown pick", async () => {
      const s = stub();
      await seedTimes(s);
      const res = await s.answerTidyCard(await onlyId(s), { answer: "yes", value: "both", personId: "p", nowIso: NOW });
      expect(res).toMatchObject({ ok: false, status: 400 });
    });
  });

  it("a second answer names who answered first, by name, never by id", async () => {
    const s = stub();
    await seedPeople(s);
    await s.commitMutation({ nodes: [{ id: "person:robin", type: "Person", label: "Robin" }], edges: [] });
    await s.enqueueTidyItems([mergePerson], NOW);
    const id = await onlyId(s);
    expect((await s.answerTidyCard(id, { answer: "no", personId: "person:robin", nowIso: NOW })).ok).toBe(true);
    expect(await s.answerTidyCard(id, { answer: "yes", personId: "p", nowIso: NOW })).toEqual({
      ok: false, status: 409, alreadyAnsweredBy: "Robin",
    });
  });

  it("a second answer after a sign-in with no person says nothing about who", async () => {
    const s = stub();
    await seedPeople(s);
    await s.enqueueTidyItems([mergePerson], NOW);
    const id = await onlyId(s);
    expect((await s.answerTidyCard(id, { answer: "no", personId: "portal:viv@example.com", nowIso: NOW })).ok).toBe(true);
    expect(await s.answerTidyCard(id, { answer: "yes", personId: "p", nowIso: NOW })).toEqual({ ok: false, status: 409 });
  });

  const money: TidyPayload = {
    kind: "save_money",
    summary: "Council tax, £182 a month",
    nodes: [
      { id: "bill:council-tax", type: "Account", label: "Council tax", props: { amount: 182 } },
      { id: "org:council", type: "Organization", label: "Council", props: {} },
    ],
    edges: [{ source_id: "bill:council-tax", target_id: "org:council", relation: "BILLED_BY", props: {} }],
  };

  it("Yes on a money card saves the held details", async () => {
    const s = stub();
    await s.enqueueTidyItems([money], NOW);
    const res = await s.answerTidyCard(await onlyId(s), { answer: "yes", personId: "p", nowIso: NOW });
    expect(res).toEqual({ ok: true, applied: "Saved" });
    expect((await sql(s, "SELECT id FROM nodes ORDER BY id")).map((r) => r.id)).toEqual([
      "bill:council-tax",
      "org:council",
    ]);
    expect(await sql(s, "SELECT relation FROM edges")).toEqual([{ relation: "BILLED_BY" }]);
    expect((await rowOf(s)).status).toBe("yes");
  });

  it("No on a money card saves nothing", async () => {
    const s = stub();
    await s.enqueueTidyItems([money], NOW);
    const res = await s.answerTidyCard(await onlyId(s), { answer: "no", personId: "p", nowIso: NOW });
    expect(res.ok).toBe(true);
    expect(await sql(s, "SELECT id FROM nodes")).toEqual([]);
    expect(await sql(s, "SELECT relation FROM edges")).toEqual([]);
    const row = await rowOf(s);
    expect(row.status).toBe("no");
    expect(row.answered_by).toBe("p");
  });

  describe("money cards over time", () => {
    const tax = (amount: number): TidyPayload => ({
      kind: "save_money",
      summary: `Council tax, £${amount} a month`,
      nodes: [{ id: "bill:council-tax", type: "Account", label: "Council tax", props: { amount } }],
      edges: [],
    });

    it("a new amount after a Yes is asked again", async () => {
      const s = stub();
      await s.enqueueTidyItems([tax(182)], NOW);
      expect((await s.answerTidyCard(await onlyId(s), { answer: "yes", personId: "p", nowIso: NOW })).ok).toBe(true);
      expect((await s.enqueueTidyItems([tax(190)], NOW)).added).toBe(1);
      const cards = await s.listTidyCards({ nowIso: NOW });
      expect(cards.map((c) => c.detail)).toEqual(["Council tax, £190 a month"]);
    });

    it("a newer card makes the older waiting one stale", async () => {
      const s = stub();
      await s.enqueueTidyItems([tax(182)], NOW);
      await s.enqueueTidyItems([tax(190)], NOW);
      const rows = await sql(s, "SELECT status, payload FROM tidy_queue ORDER BY rowid");
      expect(rows.map((r) => [r.status, JSON.parse(r.payload).summary])).toEqual([
        ["stale", "Council tax, £182 a month"],
        ["pending", "Council tax, £190 a month"],
      ]);
    });

    it("a newer card for the same link makes the older one stale", async () => {
      const s = stub();
      const fee = (f: string): TidyPayload => ({
        kind: "save_money", summary: `Judo ${f}`, nodes: [],
        edges: [{ source_id: "person:robin", target_id: "org:judo", relation: "PAYS", props: { fee: f } }],
      });
      await s.enqueueTidyItems([fee("£30")], NOW);
      await s.enqueueTidyItems([fee("£35")], NOW);
      const rows = await sql(s, "SELECT status FROM tidy_queue ORDER BY rowid");
      expect(rows.map((r) => r.status)).toEqual(["stale", "pending"]);
    });
  });

  describe("money cards that went out of date", () => {
    const judo: TidyPayload = {
      kind: "save_money", summary: "Dan pays the judo £30", nodes: [],
      edges: [{ source_id: "person:dan", target_id: "org:judo", relation: "PAYS", props: { fee: "£30" } }],
    };
    async function seedGym(s: ReturnType<typeof stub>) {
      await s.commitMutation({
        nodes: [
          { id: "person:dan", type: "Person", label: "Dan" },
          { id: "person:daniel", type: "Person", label: "Daniel Smith" },
          { id: "org:judo", type: "Organization", label: "Judo" },
        ],
        edges: [],
      });
      await s.enqueueTidyItems([judo], NOW);
    }

    it("goes stale when a person on the money link was joined into someone else, and saves nothing", async () => {
      const s = stub();
      await seedGym(s);
      expect((await s.mergeNodes("person:dan", "person:daniel")).merged).toBe(true);
      expect(await s.listTidyCards({ nowIso: NOW })).toEqual([]);
      const id = await onlyId(s);
      expect((await rowOf(s)).status).toBe("stale");
      const res = await s.answerTidyCard(id, { answer: "yes", personId: "p", nowIso: NOW });
      expect(res).toMatchObject({ ok: false, status: 409, stale: true });
      expect(await sql(s, "SELECT relation FROM edges WHERE relation = 'PAYS'")).toEqual([]);
    });

    it("ages out after 30 days", async () => {
      const s = stub();
      await seedGym(s);
      const later = new Date(Date.parse(NOW) + 31 * 86_400_000).toISOString();
      expect(await s.listTidyCards({ nowIso: later })).toEqual([]);
      expect((await rowOf(s)).status).toBe("stale");
    });
  });

  describe("which-one cards", () => {
    async function seedPick(s: ReturnType<typeof stub>) {
      await s.commitMutation({
        nodes: [
          { id: "person:dan-smith", type: "Person", label: "Dan Smith" },
          { id: "person:dan-jones", type: "Person", label: "Dan Jones" },
          { id: "org:football", type: "Organization", label: "Football club" },
        ],
        edges: [],
      });
      await s.enqueueTidyItems(
        [
          {
            kind: "pick_match",
            label: "Dan",
            type: "Person",
            sourceId: "conv:1",
            candidates: [
              { id: "person:dan-smith", label: "Dan Smith" },
              { id: "person:dan-jones", label: "Dan Jones" },
            ],
            mention: { id: "person:dan", type: "Person", label: "Dan", props: {}, source_msg_id: "conv:1" },
            edges: [
              { source_id: "person:dan", target_id: "org:football", relation: "PART_OF", props: {} },
              // Points at something that no longer exists by answer time.
              { source_id: "person:dan", target_id: "place:gone", relation: "LIVES_AT", props: {} },
            ],
          },
        ],
        NOW
      );
    }

    it("a pick points the saved links at the chosen person", async () => {
      const s = stub();
      await seedPick(s);
      const res = await s.answerTidyCard(await onlyId(s), {
        answer: "yes",
        value: "person:dan-smith",
        personId: "p",
        nowIso: NOW,
      });
      expect(res).toEqual({ ok: true, applied: "Got it — that's Dan Smith" });
      expect(await sql(s, "SELECT source_id, target_id, relation FROM edges")).toEqual([
        { source_id: "person:dan-smith", target_id: "org:football", relation: "PART_OF" },
      ]);
      expect(await sql(s, "SELECT id FROM nodes WHERE id = 'person:dan'")).toEqual([]);
      const row = await rowOf(s);
      expect(row.status).toBe("answered");
      expect(JSON.parse(row.answer)).toEqual({ value: "person:dan-smith" });
    });

    it("\"new\" saves the mention as its own person with its links", async () => {
      const s = stub();
      await seedPick(s);
      const res = await s.answerTidyCard(await onlyId(s), { answer: "yes", value: "new", personId: "p", nowIso: NOW });
      expect(res.ok).toBe(true);
      expect(BANNED.test((res as any).applied)).toBe(false);
      expect(await sql(s, "SELECT id, label FROM nodes WHERE id = 'person:dan'")).toEqual([
        { id: "person:dan", label: "Dan" },
      ]);
      expect(await sql(s, "SELECT source_id, target_id FROM edges")).toEqual([
        { source_id: "person:dan", target_id: "org:football" },
      ]);
      expect((await rowOf(s)).status).toBe("answered");
    });

    it("\"new\" goes stale if something with that id was saved since", async () => {
      const s = stub();
      await seedPick(s);
      await s.commitMutation({ nodes: [{ id: "person:dan", type: "Person", label: "Dan Brown", props: { note: "keep" } }], edges: [] });
      const res = await s.answerTidyCard(await onlyId(s), { answer: "yes", value: "new", personId: "p", nowIso: NOW });
      expect(res).toEqual({ ok: false, status: 409, stale: true });
      expect((await rowOf(s)).status).toBe("stale");
      expect(await sql(s, "SELECT label, props FROM nodes WHERE id = 'person:dan'")).toEqual([
        { label: "Dan Brown", props: JSON.stringify({ note: "keep" }) },
      ]);
      expect(await sql(s, "SELECT * FROM edges")).toEqual([]);
    });

    it("No saves nothing", async () => {
      const s = stub();
      await seedPick(s);
      const res = await s.answerTidyCard(await onlyId(s), { answer: "no", personId: "p", nowIso: NOW });
      expect(res.ok).toBe(true);
      expect(await sql(s, "SELECT * FROM edges")).toEqual([]);
      expect(await sql(s, "SELECT id FROM nodes WHERE id = 'person:dan'")).toEqual([]);
      expect((await rowOf(s)).status).toBe("no");
    });

    it("an unknown pick is a bad request", async () => {
      const s = stub();
      await seedPick(s);
      const res = await s.answerTidyCard(await onlyId(s), { answer: "yes", value: "person:bob", personId: "p", nowIso: NOW });
      expect(res).toMatchObject({ ok: false, status: 400 });
      expect((await rowOf(s)).status).toBe("pending");
      expect(await sql(s, "SELECT * FROM edges")).toEqual([]);
    });
  });

  it("Later hides the card for three days", async () => {
    const s = stub();
    await seedPeople(s);
    await s.enqueueTidyItems([mergePerson], NOW);
    const res = await s.answerTidyCard(await onlyId(s), { answer: "later", personId: "p", nowIso: NOW });
    expect(res.ok).toBe(true);
    const row = await rowOf(s);
    expect(row.status).toBe("later");
    expect(row.resurface_at).toBe("2037-12-13T12:00:00.000Z");
    expect(await s.listTidyCards({ nowIso: "2037-12-12T12:00:00.000Z" })).toEqual([]);
    expect(await s.listTidyCards({ nowIso: "2037-12-13T12:00:00.000Z" })).toHaveLength(1);
    // Nothing was joined.
    expect(await sql(s, "SELECT id FROM nodes WHERE id = 'person:mike'")).toHaveLength(1);
  });

  it("a resurfaced Later card can be answered", async () => {
    const s = stub();
    await seedPeople(s);
    await s.enqueueTidyItems([mergePerson], NOW);
    const id = await onlyId(s);
    await s.answerTidyCard(id, { answer: "later", personId: "p", nowIso: NOW });
    const early = await s.answerTidyCard(id, { answer: "yes", personId: "p", nowIso: "2037-12-11T12:00:00.000Z" });
    expect(early).toMatchObject({ ok: false, status: 409 });
    const res = await s.answerTidyCard(id, { answer: "yes", personId: "p", nowIso: "2037-12-14T12:00:00.000Z" });
    expect(res.ok).toBe(true);
    expect((await rowOf(s)).status).toBe("yes");
  });

  it("the second answer gets 409 and changes nothing", async () => {
    const s = stub();
    await seedPeople(s);
    await s.enqueueTidyItems([mergePerson], NOW);
    const id = await onlyId(s);
    await s.answerTidyCard(id, { answer: "no", personId: "person:robin", nowIso: NOW });
    const res = await s.answerTidyCard(id, { answer: "yes", personId: "person:viv", nowIso: NOW });
    // person:robin is not a saved person here, so no name is given (never the raw id).
    expect(res).toEqual({ ok: false, status: 409 });
    expect(await sql(s, "SELECT id FROM nodes WHERE id = 'person:mike'")).toHaveLength(1);
  });

  it("an out-of-date card gets 409 stale and is marked stale", async () => {
    const s = stub();
    await seedPeople(s);
    await s.enqueueTidyItems([mergePerson], NOW);
    const id = await onlyId(s);
    await s.mergeNodes("person:mike", "place:school");
    const res = await s.answerTidyCard(id, { answer: "yes", personId: "p", nowIso: NOW });
    expect(res).toEqual({ ok: false, status: 409, stale: true });
    expect((await rowOf(s)).status).toBe("stale");
  });

  it("an event card goes stale when one event has moved since it was made", async () => {
    const s = stub();
    for (const id of ["cal:a", "cal:b"]) {
      await s.upsertCalendarEvent({
        id, kind: "event", title: "Swimming", start_at: "2037-12-12T16:00:00Z", all_day: false, timezone: "Europe/London",
      });
    }
    const startAt = (await sql(s, "SELECT start_at FROM calendar_events WHERE id = 'cal:a'"))[0].start_at;
    await s.enqueueTidyItems(
      [
        {
          kind: "merge_event",
          duplicateEventId: "cal:a", duplicateTitle: "Swimming", duplicateStartAt: startAt,
          canonicalEventId: "cal:b", canonicalTitle: "Swimming", canonicalStartAt: startAt,
        },
      ],
      NOW
    );
    expect(await s.listTidyCards({ nowIso: NOW })).toHaveLength(1);
    await sql(s, "UPDATE calendar_events SET start_at = '2037-12-19T16:00:00Z' WHERE id = 'cal:a'");
    const res = await s.answerTidyCard(await onlyId(s), { answer: "yes", personId: "p", nowIso: NOW });
    expect(res).toEqual({ ok: false, status: 409, stale: true });
    expect((await rowOf(s)).status).toBe("stale");
    expect((await sql(s, "SELECT id FROM calendar_events ORDER BY id")).map((r) => r.id)).toEqual(["cal:a", "cal:b"]);
  });

  it("an event card whose title changed drops off the list", async () => {
    const s = stub();
    for (const id of ["cal:a", "cal:b"]) {
      await s.upsertCalendarEvent({
        id, kind: "event", title: "Swimming", start_at: "2037-12-12T16:00:00Z", all_day: false, timezone: "Europe/London",
      });
    }
    const startAt = (await sql(s, "SELECT start_at FROM calendar_events WHERE id = 'cal:a'"))[0].start_at;
    await s.enqueueTidyItems(
      [
        {
          kind: "merge_event",
          duplicateEventId: "cal:a", duplicateTitle: "Swimming", duplicateStartAt: startAt,
          canonicalEventId: "cal:b", canonicalTitle: "Swimming", canonicalStartAt: startAt,
        },
      ],
      NOW
    );
    await sql(s, "UPDATE calendar_events SET title = 'Swimming gala' WHERE id = 'cal:b'");
    expect(await s.listTidyCards({ nowIso: NOW })).toEqual([]);
    expect((await rowOf(s)).status).toBe("stale");
  });

  it("a failed join writes nothing and leaves the card open (502)", async () => {
    const s = stub();
    await seedPeople(s);
    await s.enqueueTidyItems([mergePerson], NOW);
    const id = await onlyId(s);
    const res = await (runInDurableObject as any)(s, async (inst: any) => {
      inst.mergeNodesInTransaction = () => {
        // Write something first, so the test proves it is rolled back.
        inst.ctx.storage.sql.exec("DELETE FROM nodes WHERE id = 'person:mike'");
        return { merged: false, repointedEdges: 0, error: "boom" };
      };
      return inst.answerTidyCard(id, { answer: "yes", personId: "p", nowIso: NOW });
    });
    expect(res).toEqual({ ok: false, status: 502, error: "boom" });
    const row = await rowOf(s);
    expect(row.status).toBe("pending");
    expect(row.answered_by).toBeNull();
    expect(await sql(s, "SELECT id FROM nodes WHERE id = 'person:mike'")).toHaveLength(1);
    expect(await sql(s, "SELECT id FROM audit_log WHERE action = 'tidy_answer'")).toEqual([]);
  });

  it("unknown card is 404", async () => {
    const s = stub();
    expect(await s.answerTidyCard("tidy:nope", { answer: "yes", personId: "p", nowIso: NOW })).toEqual({
      ok: false,
      status: 404,
    });
  });
});

describe("to-do duplicates", () => {
  async function seedTodos(
    s: ReturnType<typeof stub>,
    a: Record<string, unknown>,
    b: Record<string, unknown>
  ) {
    await s.commitMutation({
      nodes: [
        { id: "person:mum", type: "Person", label: "Mum" },
        { id: "person:dad", type: "Person", label: "Dad" },
        { id: "place:garage", type: "Place", label: "Garage" },
        { id: "org:kwik", type: "Organization", label: "Kwik Fit" },
      ],
      edges: [],
    });
    await s.applyTodoOps(
      [
        { op: "upsert", id: "todo:a", title: "Book MOT", ...a },
        { op: "upsert", id: "todo:b", title: "Book the MOT", ...b },
      ] as any,
      { actorName: "Test", nowIso: NOW }
    );
    // todo:a is the older one.
    await sql(s, "UPDATE todos SET created_at = '2037-12-01T09:00:00.000Z' WHERE id = 'todo:a'");
    await sql(s, "UPDATE todos SET created_at = '2037-12-02T09:00:00.000Z' WHERE id = 'todo:b'");
  }
  const card = (conflict: any = null): TidyPayload => ({
    kind: "merge_todo", firstId: "todo:b", firstTitle: "Book the MOT", secondId: "todo:a", secondTitle: "Book MOT", conflict,
  });
  const conflict = {
    first: { assignee: "Dad", due: "2037-12-15" },
    second: { assignee: "Mum", due: "2037-12-12" },
  };

  it("Yes keeps the older to-do, fills its gaps and cancels the other", async () => {
    const s = stub();
    await seedTodos(s, { title: "Book MOT" }, { assignee_person_id: "person:dad", due_date: "2037-12-15" });
    await sql(s, "INSERT INTO todo_links (todo_id, node_id, relation) VALUES ('todo:b', 'org:kwik', 'ABOUT')");
    await sql(s, "INSERT INTO todo_links (todo_id, node_id, relation) VALUES ('todo:b', 'place:garage', 'LOCATED_AT')");
    await sql(s, "INSERT INTO todo_links (todo_id, node_id, relation) VALUES ('todo:a', 'org:kwik', 'ABOUT')");
    await s.enqueueTidyItems([card()], NOW);
    const res = await s.answerTidyCard(await onlyId(s), { answer: "yes", personId: "p", nowIso: NOW });
    expect(res).toEqual({ ok: true, applied: "Kept one to-do: Book MOT" });
    expect(BANNED.test((res as any).applied)).toBe(false);
    const [a] = await sql(s, "SELECT * FROM todos WHERE id = 'todo:a'");
    expect(a.status).toBe("open");
    expect(a.assignee_person_id).toBe("person:dad");
    expect(a.due_date).toBe("2037-12-15");
    const [b] = await sql(s, "SELECT * FROM todos WHERE id = 'todo:b'");
    expect(b.status).toBe("cancelled");
    expect(b.notes).toContain("Duplicate of: Book MOT");
    const links = await sql(s, "SELECT node_id, relation FROM todo_links WHERE todo_id = 'todo:a' ORDER BY node_id");
    expect(links).toEqual([
      { node_id: "org:kwik", relation: "ABOUT" },
      { node_id: "place:garage", relation: "LOCATED_AT" },
    ]);
    expect((await rowOf(s)).status).toBe("yes");
  });

  it("a conflict card applies the chosen side's assignee and due date to the older to-do", async () => {
    const s = stub();
    await seedTodos(
      s,
      { assignee_person_id: "person:mum", due_date: "2037-12-12" },
      { assignee_person_id: "person:dad", due_date: "2037-12-15" }
    );
    await s.enqueueTidyItems([card(conflict)], NOW);
    // "first" is todo:b (Dad, Mon): the older to-do todo:a takes Dad's values.
    const res = await s.answerTidyCard(await onlyId(s), { answer: "yes", value: "first", personId: "p", nowIso: NOW });
    expect(res.ok).toBe(true);
    const [a] = await sql(s, "SELECT * FROM todos WHERE id = 'todo:a'");
    expect(a.assignee_person_id).toBe("person:dad");
    expect(a.due_date).toBe("2037-12-15");
    expect(a.status).toBe("open");
    expect((await sql(s, "SELECT status FROM todos WHERE id = 'todo:b'"))[0].status).toBe("cancelled");
  });

  it("a conflict card with value second takes the second to-do's values", async () => {
    const s = stub();
    await seedTodos(
      s,
      { assignee_person_id: "person:mum", due_date: "2037-12-12" },
      { assignee_person_id: "person:dad", due_date: "2037-12-15" }
    );
    // Second is todo:a here (Mum, Fri) and todo:b is first; value second keeps Mum's.
    await s.enqueueTidyItems([card(conflict)], NOW);
    const res = await s.answerTidyCard(await onlyId(s), { answer: "yes", value: "second", personId: "p", nowIso: NOW });
    expect(res.ok).toBe(true);
    const [a] = await sql(s, "SELECT * FROM todos WHERE id = 'todo:a'");
    expect(a.assignee_person_id).toBe("person:mum");
    expect(a.due_date).toBe("2037-12-12");
  });

  it("a conflict card answered with plain yes is a 400 and changes nothing", async () => {
    const s = stub();
    await seedTodos(
      s,
      { assignee_person_id: "person:mum", due_date: "2037-12-12" },
      { assignee_person_id: "person:dad", due_date: "2037-12-15" }
    );
    await s.enqueueTidyItems([card(conflict)], NOW);
    const res = await s.answerTidyCard(await onlyId(s), { answer: "yes", personId: "p", nowIso: NOW });
    expect(res).toMatchObject({ ok: false, status: 400 });
    expect((await rowOf(s)).status).toBe("pending");
    expect((await sql(s, "SELECT status FROM todos WHERE id = 'todo:b'"))[0].status).toBe("open");
  });

  it("a to-do that is already done or cancelled makes the card stale (409)", async () => {
    for (const status of ["done", "cancelled"]) {
      const s = stub();
      await seedTodos(s, {}, {});
      await s.enqueueTidyItems([card()], NOW);
      await sql(s, "UPDATE todos SET status = ? WHERE id = 'todo:b'", status);
      const res = await s.answerTidyCard(await onlyId(s), { answer: "yes", personId: "p", nowIso: NOW });
      expect(res).toEqual({ ok: false, status: 409, stale: true });
      expect((await rowOf(s)).status).toBe("stale");
      expect((await sql(s, "SELECT status FROM todos WHERE id = 'todo:a'"))[0].status).toBe("open");
    }
  });

  async function cardFromRows(s: ReturnType<typeof stub>) {
    const rows = await sql(s, "SELECT id, title, assignee_person_id, due_date FROM todos ORDER BY id");
    const lab: Record<string, string> = { "person:mum": "Mum", "person:dad": "Dad" };
    const side = (r: any) => ({ ...r, assignee_label: r.assignee_person_id ? lab[r.assignee_person_id] : null });
    return buildMergeTodoPayload(side(rows[1]), side(rows[0])); // first = todo:b, second = todo:a
  }
  const todoState = (s: ReturnType<typeof stub>) =>
    sql(s, "SELECT id, title, status, assignee_person_id, due_date FROM todos ORDER BY id");

  it("a to-do whose assignee changed after queueing is stale and nothing is written", async () => {
    const s = stub();
    await seedTodos(s, { assignee_person_id: "person:mum" }, { assignee_person_id: "person:mum" });
    await s.enqueueTidyItems([await cardFromRows(s)], NOW);
    await sql(s, "UPDATE todos SET assignee_person_id = 'person:dad' WHERE id = 'todo:b'");
    const before = await todoState(s);
    const res = await s.answerTidyCard(await onlyId(s), { answer: "yes", personId: "p", nowIso: NOW });
    expect(res).toEqual({ ok: false, status: 409, stale: true });
    expect(await todoState(s)).toEqual(before);
    expect((await rowOf(s)).status).toBe("stale");
  });

  it("a conflict card goes stale when one side's due date is edited", async () => {
    const s = stub();
    await seedTodos(
      s,
      { assignee_person_id: "person:mum", due_date: "2037-12-12" },
      { assignee_person_id: "person:dad", due_date: "2037-12-15" }
    );
    await s.enqueueTidyItems([await cardFromRows(s)], NOW);
    await sql(s, "UPDATE todos SET due_date = '2037-12-20' WHERE id = 'todo:a'");
    const before = await todoState(s);
    const res = await s.answerTidyCard(await onlyId(s), { answer: "yes", value: "first", personId: "p", nowIso: NOW });
    expect(res).toEqual({ ok: false, status: 409, stale: true });
    expect(await todoState(s)).toEqual(before);
  });

  it("a one-field conflict (same assignee, different due date) is answered with a value", async () => {
    const s = stub();
    await seedTodos(
      s,
      { assignee_person_id: "person:mum", due_date: "2037-12-12" },
      { assignee_person_id: "person:mum", due_date: "2037-12-15" }
    );
    const payload = await cardFromRows(s);
    expect(payload.conflict).not.toBeNull();
    await s.enqueueTidyItems([payload], NOW);
    const res = await s.answerTidyCard(await onlyId(s), { answer: "yes", value: "first", personId: "p", nowIso: NOW });
    expect(res.ok).toBe(true);
    const [a] = await sql(s, "SELECT * FROM todos WHERE id = 'todo:a'");
    expect(a.due_date).toBe("2037-12-15");
    expect(a.assignee_person_id).toBe("person:mum");
    expect((await sql(s, "SELECT status FROM todos WHERE id = 'todo:b'"))[0].status).toBe("cancelled");
  });

  it("a failed to-do join rolls back and leaves the card open", async () => {
    const s = stub();
    await seedTodos(s, {}, { due_date: "2037-12-15" });
    await s.enqueueTidyItems([card()], NOW);
    const id = await onlyId(s);
    const res = await (runInDurableObject as any)(s, async (inst: any) => {
      inst.mergeTodosInTransaction = () => {
        inst.ctx.storage.sql.exec("UPDATE todos SET title = 'changed' WHERE id = 'todo:a'");
        throw new Error("boom");
      };
      return inst.answerTidyCard(id, { answer: "yes", personId: "p", nowIso: NOW });
    });
    expect(res).toMatchObject({ ok: false, status: 502 });
    expect((await rowOf(s)).status).toBe("pending");
    expect((await sql(s, "SELECT title FROM todos WHERE id = 'todo:a'"))[0].title).toBe("Book MOT");
  });
});

describe("gap questions", () => {
  const QUESTION = "Which dentist do the kids go to?";
  const fact = {
    title: "t",
    topics: [],
    summary: "s",
    durableFacts: [
      { id: "org:smile-dental", type: "Organization", label: "Smile Dental", attributes: [{ key: "where", value: "high street" }] },
    ],
    edges: [],
  };

  async function seedQuestion(s: ReturnType<typeof stub>) {
    await sql(
      s,
      "INSERT INTO graph_questions (id, dedupe_key, question, status, created_at) VALUES ('q1', 'k1', ?, 'asked', ?)",
      QUESTION,
      NOW
    );
    await s.enqueueTidyItems([{ kind: "gap_question", questionId: "q1", question: QUESTION }], NOW);
    return onlyId(s);
  }

  async function answer(s: ReturnType<typeof stub>, id: string, input: any, summarizer?: any) {
    return (runInDurableObject as any)(s, async (inst: any) => {
      if (summarizer) inst.summarizer = typeof summarizer === "function" ? summarizer(inst) : summarizer;
      return inst.answerTidyCard(id, { personId: "person:robin", nowIso: NOW, ...input });
    });
  }

  it("a blank typed answer is 400 and changes nothing", async () => {
    const s = stub();
    const id = await seedQuestion(s);
    const res = await answer(s, id, { answer: "yes", value: "  " });
    expect(res).toEqual({ ok: false, status: 400, error: "Type an answer, or skip." });
    expect((await rowOf(s)).status).toBe("pending");
  });

  it("a typed answer is saved as facts, and the question and card are answered", async () => {
    const s = stub();
    await sql(s, "INSERT INTO nodes (id, type, label, props, updated_at) VALUES ('person:robin','Person','Robin','{}',?)", NOW);
    const id = await seedQuestion(s);
    let seen: any;
    const summarizer = { async consolidate(input: any) { seen = input; return fact; } };
    const text = "It's Smile Dental on the high street";
    const res = await answer(s, id, { answer: "yes", value: text }, summarizer);
    expect(res).toEqual({ ok: true, applied: "Thanks \u2014 saved" });
    expect(seen.messages.map((m: any) => [m.role, m.text, m.sender_name])).toEqual([
      ["assistant", QUESTION, "Kinbrain"],
      ["user", text, "Robin"],
    ]);
    const nodes = await sql(s, "SELECT source_msg_id FROM nodes WHERE label = 'Smile Dental'");
    expect(nodes).toHaveLength(1);
    expect(nodes[0].source_msg_id).toBe(`tidy:${id}`);
    expect((await sql(s, "SELECT status FROM graph_questions WHERE id = 'q1'"))[0].status).toBe("answered");
    const row = await rowOf(s);
    expect(row.status).toBe("answered");
    expect(JSON.parse(row.answer)).toEqual({ text });
    expect(row.answered_by).toBe("person:robin");
    expect(await sql(s, "SELECT id FROM conversation_messages")).toEqual([]);
  });

  it("saves only plain facts: no card, no event, no to-do; money waits as a tidy card", async () => {
    const s = stub();
    const id = await seedQuestion(s);
    const summarizer = {
      async consolidate() {
        return {
          ...fact,
          durableFacts: [
            ...fact.durableFacts,
            { id: "event:patel", type: "Event", label: "Dr Patel", attributes: [{ key: "start_time", value: "2037-12-15T15:00:00Z" }] },
            { id: "org:patel-clinic", type: "Organization", label: "Patel Clinic", attributes: [{ key: "fee", value: "\u00a360" }] },
          ],
          edges: [{ source_id: "org:smile-dental", target_id: "event:patel", relation: "RELATED_TO", attributes: [] }],
          missedCalendarItems: [
            { op: "upsert", title: "Dr Patel", start_at: "2037-12-15T15:00:00Z", kind: "event" },
          ],
          missedTodoItems: [{ op: "upsert", title: "Ring the dentist" }],
        };
      },
    };
    const res = await answer(s, id, { answer: "yes", value: "Dr Patel on Tuesday 3pm, Smile Dental, 60 pounds" }, summarizer);
    expect(res.ok).toBe(true);
    expect(await sql(s, "SELECT id FROM staged_actions")).toEqual([]);
    expect(await sql(s, "SELECT id FROM calendar_events")).toEqual([]);
    expect(await sql(s, "SELECT id FROM todos")).toEqual([]);
    expect(await sql(s, "SELECT id FROM nodes WHERE label = 'Dr Patel'")).toEqual([]);
    expect(await sql(s, "SELECT * FROM edges WHERE source_id LIKE '%patel' OR target_id LIKE '%patel'")).toEqual([]);
    expect(await sql(s, "SELECT id FROM nodes WHERE label = 'Smile Dental'")).toHaveLength(1);
    const money = await sql(s, "SELECT payload FROM tidy_queue WHERE kind = 'save_money'");
    expect(money).toHaveLength(1);
    expect(JSON.parse(money[0].payload).nodes.length).toBeGreaterThan(0);
    expect(JSON.stringify(await sql(s, "SELECT props FROM nodes WHERE label = 'Patel Clinic'"))).not.toContain("60");
  });

  it("a failing summarizer is 502 and leaves the card and question untouched", async () => {
    const s = stub();
    const id = await seedQuestion(s);
    const summarizer = { async consolidate() { throw new Error("model down"); } };
    const res = await answer(s, id, { answer: "yes", value: "Smile Dental" }, summarizer);
    expect(res.ok).toBe(false);
    expect(res.status).toBe(502);
    expect(typeof res.error).toBe("string");
    expect((await rowOf(s)).status).toBe("pending");
    expect((await sql(s, "SELECT status FROM graph_questions WHERE id = 'q1'"))[0].status).toBe("asked");
  });

  it("a second answer after the first gets 409", async () => {
    const s = stub();
    const id = await seedQuestion(s);
    const summarizer = { async consolidate() { return fact; } };
    await answer(s, id, { answer: "yes", value: "Smile Dental" }, summarizer);
    const res = await answer(s, id, { answer: "yes", value: "Other" }, summarizer);
    expect(res.status).toBe(409);
  });

  it("an answer that lands while the model is busy loses with 409", async () => {
    const s = stub();
    const id = await seedQuestion(s);
    const summarizer = (inst: any) => ({
      async consolidate() {
        inst.ctx.storage.sql.exec("UPDATE tidy_queue SET status = 'answered', answered_by = 'person:other' WHERE id = ?", id);
        return fact;
      },
    });
    const res = await answer(s, id, { answer: "yes", value: "Smile Dental" }, summarizer);
    expect(res).toMatchObject({ ok: false, status: 409 });
    expect(await sql(s, "SELECT id FROM nodes WHERE label = 'Smile Dental'")).toEqual([]);
  });

  it("Don't know dismisses the question, and it can be asked again after 90 days", async () => {
    const s = stub();
    const id = await seedQuestion(s);
    const res = await answer(s, id, { answer: "no" });
    expect(res.ok).toBe(true);
    expect((await rowOf(s)).status).toBe("no");
    expect((await sql(s, "SELECT status FROM graph_questions WHERE id = 'q1'"))[0].status).toBe("dismissed");
    const later = (days: number) => new Date(Date.parse(NOW) + days * 86400000).toISOString();
    const item = { kind: "gap_question", questionId: "q1", question: QUESTION } as const;
    await s.enqueueTidyItems([item], later(30));
    expect((await rowOf(s)).status).toBe("no");
    await s.enqueueTidyItems([item], later(91));
    expect(await sql(s, "SELECT id FROM tidy_queue")).toHaveLength(1);
    expect((await rowOf(s)).status).toBe("pending");
  });
});
