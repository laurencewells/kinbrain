import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";

afterEach(async () => {
  await reset();
});

describe("KinbrainDO SQLite Calendar, Links, FTS5 & Multi-Table Undo", () => {
  it("stores events, routines, multi-day all-day trips, links, and honors inclusive all-day boundaries", async () => {
    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName("cal-fam-1"));

    // Seed graph nodes for calendar_links
    await stub.commitMutation({
      nodes: [
        { id: "person:leo", type: "Person", label: "Leo" },
        { id: "person:robin", type: "Person", label: "Robin" },
        { id: "person:tessa", type: "Person", label: "Tessa" },
        { id: "item:football-boots", type: "Item", label: "Football Boots" },
        { id: "doc:school-letter", type: "Document", label: "Autumn Club Letter.pdf" },
        { id: "vehicle:volvo-xc60", type: "Vehicle", label: "Volvo XC60" },
      ],
      edges: [],
    });

    const timed = await stub.upsertCalendarEvent({
      id: "cal:dentist",
      kind: "event",
      title: "Leo Dentist",
      start_at: "2037-12-10T10:00:00Z",
      end_at: "2037-12-10T11:00:00Z",
      timezone: "Europe/London",
      location: "High St Dental",
      links: [
        { node_id: "person:leo", relation: "ATTENDS" },
        { node_id: "person:robin", relation: "DRIVES_TO" },
      ],
    });
    expect(timed.id).toBe("cal:dentist");
    expect(timed.uid).toBe("cal:dentist@kinbrain.local");

    await stub.upsertCalendarEvent({
      id: "cal:football",
      kind: "routine",
      title: "Football Practice",
      start_at: "2037-12-03T17:00:00Z",
      end_at: "2037-12-03T18:00:00Z",
      timezone: "Europe/London",
      rrule: "FREQ=WEEKLY;BYDAY=TH",
      links: [
        { node_id: "person:leo", relation: "ATTENDS" },
        { node_id: "item:football-boots", relation: "REQUIRES" },
        { node_id: "doc:school-letter", relation: "PROVES" },
      ],
    });

    await stub.upsertCalendarEvent({
      id: "cal:christmas-trip",
      kind: "event",
      title: "Cornwall Trip",
      start_at: "2037-12-24",
      end_at: "2037-12-26",
      all_day: true,
      timezone: "Europe/London",
    });

    await stub.upsertCalendarEvent({
      id: "cal:volvo-mot",
      kind: "deadline",
      title: "Volvo MOT Due",
      start_at: "2037-12-10",
      all_day: true,
      timezone: "Europe/London",
      links: [{ node_id: "vehicle:volvo-xc60", relation: "ABOUT" }],
    });

    await stub.upsertCalendarEvent({
      id: "cal:tessa-bookclub",
      kind: "event",
      title: "Tessa Book Club",
      start_at: "2037-12-10T19:00:00Z",
      end_at: "2037-12-10T21:00:00Z",
      timezone: "Europe/London",
      links: [{ node_id: "person:tessa", relation: "ATTENDS" }],
    });

    // Hydrated links check
    const loaded = await stub.getCalendarEventById("cal:football");
    expect(loaded?.links).toHaveLength(3);
    expect(loaded?.links.find((l) => l.relation === "REQUIRES")?.node_label).toBe(
      "Football Boots"
    );

    // Inclusive all-day boundary: Dec 26 matches Dec 24-26 trip; Dec 27-28 does NOT.
    const dec26 = await stub.listCalendarOccurrences({
      from: "2037-12-26",
      to: "2037-12-26",
    });
    expect(dec26.some((o) => o.event_id === "cal:christmas-trip")).toBe(true);

    const dec27 = await stub.listCalendarOccurrences({
      from: "2037-12-27",
      to: "2037-12-28",
    });
    expect(dec27.some((o) => o.event_id === "cal:christmas-trip")).toBe(false);

    // checkCalendarAvailability detects overlapping timed events and ignores transparent all-day deadlines.
    const conflicts = await stub.checkCalendarAvailability({
      startAt: "2037-12-10T10:30:00Z",
      endAt: "2037-12-10T11:30:00Z",
    });
    expect(conflicts.map((c) => c.event_id)).toEqual(["cal:dentist"]);

    const deadlineOnlySlot = await stub.checkCalendarAvailability({
      startAt: "2037-12-10T14:00:00Z",
      endAt: "2037-12-10T15:00:00Z",
    });
    expect(deadlineOnlySlot).toHaveLength(0);

    // personId filtering: Robin sees his DRIVES_TO event + whole-family events (trip, MOT), NOT Tessa-only event.
    const robinDec = await stub.listCalendarOccurrences({
      from: "2037-12-01",
      to: "2037-12-31",
      personId: "person:robin",
    });
    const ids = new Set(robinDec.map((o) => o.event_id));
    expect(ids.has("cal:dentist")).toBe(true);
    expect(ids.has("cal:christmas-trip")).toBe(true);
    expect(ids.has("cal:volvo-mot")).toBe(true);
    expect(ids.has("cal:tessa-bookclub")).toBe(false);
    expect(ids.has("cal:football")).toBe(false);
  });

  it("supports single-instance routine reschedule, searchBrain, and getNeighbors cross-links", async () => {
    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName("cal-fam-2"));

    await stub.commitMutation({
      nodes: [
        { id: "person:leo", type: "Person", label: "Leo" },
        { id: "item:shin-pads", type: "Item", label: "Shin Pads" },
      ],
      edges: [],
    });

    await stub.upsertCalendarEvent({
      id: "cal:football",
      kind: "routine",
      title: "Football Training",
      start_at: "2037-12-03T17:00:00Z",
      end_at: "2037-12-03T18:00:00Z",
      timezone: "Europe/London",
      rrule: "FREQ=WEEKLY;BYDAY=TH",
      links: [
        { node_id: "person:leo", relation: "ATTENDS" },
        { node_id: "item:shin-pads", relation: "REQUIRES" },
      ],
    });

    // Move just the 2037-12-10 occurrence to Friday 2037-12-11 17:30Z
    await stub.applyCalendarProposalOps(
      [
        {
          op: "reschedule",
          id: "cal:football",
          recurrenceInstanceDate: "2037-12-10",
          start_at: "2037-12-11T17:30:00Z",
          end_at: "2037-12-11T18:30:00Z",
          location: "Indoor Hall",
        },
      ],
      { actor: "robin" }
    );

    const parent = await stub.getCalendarEventById("cal:football");
    expect(parent?.exdates).toContain("2037-12-10");

    const occs = await stub.listCalendarOccurrences({
      from: "2037-12-01T00:00:00Z",
      to: "2037-12-20T23:59:59Z",
    });
    expect(occs.map((o) => o.start_at)).toEqual([
      "2037-12-03T17:00:00.000Z",
      "2037-12-11T17:30:00.000Z",
      "2037-12-17T17:00:00.000Z",
    ]);
    const override = occs.find((o) => o.start_at === "2037-12-11T17:30:00.000Z");
    expect(override?.recurrence_parent_id).toBe("cal:football");
    expect(override?.links.some((l) => l.node_id === "person:leo")).toBe(true);

    // searchBrain surfaces calendar events
    const hits = await stub.searchBrain({ query: "Football" });
    expect(hits.some((h) => h.scope === "calendar" && h.id === "cal:football")).toBe(
      true
    );

    // getNeighbors("person:leo") includes linked calendarEvents
    const neighbors = await stub.getNeighbors({ nodeId: "person:leo" });
    expect(neighbors.calendarEvents?.some((c) => c.id === "cal:football")).toBe(true);
  });

  it("reverts calendar_events, calendar_links, nodes, and edges atomically on undoMutation and commits staged calendarProposals", async () => {
    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName("cal-fam-3"));

    await stub.commitMutation({
      nodes: [{ id: "person:maya", type: "Person", label: "Maya" }],
      edges: [],
    });

    // Seed an existing event that will be modified in the undoable commit
    await stub.upsertCalendarEvent({
      id: "cal:piano",
      kind: "event",
      title: "Piano Lesson",
      start_at: "2037-12-12T10:00:00Z",
      end_at: "2037-12-12T10:45:00Z",
      timezone: "Europe/London",
      links: [{ node_id: "person:maya", relation: "ATTENDS" }],
    });

    const commitRes = await stub.commitCalendarWithUndo(
      {
        nodes: [{ id: "item:sheet-music", type: "Item", label: "Sheet Music", props: {} }],
        edges: [],
        ops: [
          {
            op: "upsert",
            id: "cal:ballet",
            kind: "event",
            title: "Ballet Recital",
            start_at: "2037-12-14T15:00:00Z",
            end_at: "2037-12-14T16:30:00Z",
            links: [
              { node_id: "person:maya", relation: "ATTENDS" },
              { node_id: "item:sheet-music", relation: "REQUIRES" },
            ],
          },
          {
            op: "reschedule",
            id: "cal:piano",
            start_at: "2037-12-12T11:00:00Z",
            end_at: "2037-12-12T11:45:00Z",
          },
        ],
      },
      "Added Ballet Recital and moved Piano"
    );

    expect(commitRes.mutationId).toBeTruthy();
    expect(await stub.getCalendarEventById("cal:ballet")).not.toBeNull();
    expect((await stub.getCalendarEventById("cal:piano"))?.start_at).toBe(
      "2037-12-12T11:00:00Z"
    );
    expect(await stub.getNodeById("item:sheet-music")).not.toBeNull();

    const undoRes = await stub.undoMutation(commitRes.mutationId, "robin");
    expect(undoRes.status).toBe("undone");

    expect(await stub.getCalendarEventById("cal:ballet")).toBeNull();
    expect(await stub.getNodeById("item:sheet-music")).toBeNull();
    const restoredPiano = await stub.getCalendarEventById("cal:piano");
    expect(restoredPiano?.start_at).toBe("2037-12-12T10:00:00Z");
    expect(restoredPiano?.links).toHaveLength(1);

    // confirmStagedAction commits calendarProposals + nodes/edges atomically
    const staged = await stub.stageAction("robin", {
      summary: "Schedule School Play",
      stakes: "high",
      reason: "Calendar event",
      nodes: [{ id: "item:costume", type: "Item", label: "Star Costume", props: {} }],
      edges: [],
      calendarProposals: [
        {
          op: "upsert",
          id: "cal:school-play",
          kind: "event",
          title: "School Play",
          start_at: "2037-12-18T18:00:00Z",
          end_at: "2037-12-18T19:30:00Z",
          links: [
            { node_id: "person:maya", relation: "ATTENDS" },
            { node_id: "item:costume", relation: "REQUIRES" },
          ],
        },
      ],
    });

    const confirmed = await stub.confirmStagedAction(staged.id);
    expect(confirmed.status).toBe("confirmed");

    const play = await stub.getCalendarEventById("cal:school-play");
    expect(play?.title).toBe("School Play");
    expect(play?.links.some((l) => l.node_id === "item:costume")).toBe(true);
    expect(await stub.getCalendarVersion()).not.toBe("");

    const deleted = await stub.deleteCalendarEvent("cal:school-play", "robin");
    expect(deleted).toBe(true);
    expect(await stub.getCalendarEventById("cal:school-play")).toBeNull();
  });
});
