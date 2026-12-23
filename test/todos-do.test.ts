import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { TODO_ID_MAX_LEN } from "../src/todos/types";

afterEach(async () => {
  await reset();
});

describe("KinbrainDO TODO Schema, CRUD, Recurrence Ops, Search, Neighbors & Atomic Undo", () => {
  it("creates personal and shared TODOs with links and calendar_event_id, and filters accurately in listTodos", async () => {
    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName("todo-fam-1"));

    await stub.commitMutation({
      nodes: [
        { id: "person:rob", type: "Person", label: "Rob" },
        { id: "person:poppy", type: "Person", label: "Poppy" },
        { id: "vehicle:volvo", type: "Vehicle", label: "Volvo XC60" },
        { id: "doc:mot-cert", type: "Document", label: "MOT Certificate" },
      ],
      edges: [],
    });

    await stub.upsertCalendarEvent({
      id: "cal:volvo-mot",
      kind: "deadline",
      title: "Volvo MOT Due",
      start_at: "2037-12-15",
      all_day: true,
      timezone: "Europe/London",
    });

    const res = await stub.applyTodoOps(
      [
        {
          op: "upsert",
          title: "Book Volvo MOT",
          notes: "Call local garage",
          assignee_person_id: "person:poppy",
          priority: "high",
          due_date: "2037-12-01",
          calendar_event_id: "cal:volvo-mot",
          links: [
            { node_id: "vehicle:volvo", relation: "ABOUT" },
            { node_id: "doc:mot-cert", relation: "REQUIRES" },
          ],
        },
        {
          op: "upsert",
          title: "Defrost freezer",
          assignee_person_id: null,
          due_date: "2037-12-10",
        },
        {
          op: "upsert",
          title: "Organize shed",
          assignee_person_id: null,
        },
      ],
      {
        actorName: "Rob",
        actorPersonId: "person:rob",
        nowIso: "2037-12-03T10:00:00Z",
      }
    );

    expect(res.ok).toBe(true);
    expect(res.todos).toHaveLength(3);
    // Cross-person heads-up emitted for Poppy, not for shared TODOs
    expect(res.headsUps).toHaveLength(1);
    expect(res.headsUps[0]).toMatchObject({
      title: "Book Volvo MOT",
      assigneePersonId: "person:poppy",
      assigneeLabel: "Poppy",
      actorName: "Rob",
      action: "created",
    });

    const motTodo = await stub.getTodoById("todo:book-volvo-mot");
    expect(motTodo).not.toBeNull();
    expect(motTodo?.assignee_person_id).toBe("person:poppy");
    expect(motTodo?.assignee_label).toBe("Poppy");
    expect(motTodo?.calendar_event_id).toBe("cal:volvo-mot");
    expect(motTodo?.calendar_event_title).toBe("Volvo MOT Due");
    expect(motTodo?.links).toHaveLength(2);
    expect(motTodo?.links.find((l) => l.relation === "ABOUT")?.node_label).toBe(
      "Volvo XC60"
    );

    // Filter by shared
    const shared = await stub.listTodos({ scope: "shared" });
    expect(shared.map((t) => t.title)).toEqual([
      "Defrost freezer",
      "Organize shed",
    ]);

    // Filter by person
    const tillyTodos = await stub.listTodos({
      scope: "person",
      assigneePersonId: "person:poppy",
    });
    expect(tillyTodos.map((t) => t.title)).toEqual(["Book Volvo MOT"]);

    // Filter by all
    const allOpen = await stub.listTodos({ scope: "all" });
    expect(allOpen).toHaveLength(3);

    // Filter by overdueOnly relative to 2037-12-03
    const overdue = await stub.listTodos({
      scope: "all",
      overdueOnly: true,
      todayLocal: "2037-12-03",
    });
    expect(overdue.map((t) => t.title)).toEqual(["Book Volvo MOT"]);

    // Filter by dueBefore
    const dueSoon = await stub.listTodos({
      scope: "all",
      dueBefore: "2037-12-10",
    });
    expect(dueSoon.map((t) => t.title)).toEqual([
      "Book Volvo MOT",
      "Defrost freezer",
    ]);

    // Complete a one-off TODO and verify status filtering + reopen
    const completeRes = await stub.applyTodoOps(
      [{ op: "complete", id: "todo:organize-shed" }],
      { actorName: "Rob", nowIso: "2037-12-03T12:00:00Z" }
    );
    expect(completeRes.ok).toBe(true);
    expect((await stub.listTodos({ status: "done" })).map((t) => t.title)).toEqual([
      "Organize shed",
    ]);
    expect((await stub.listTodos({ status: "open" })).length).toBe(2);
    expect((await stub.listTodos({ status: "all" })).length).toBe(3);

    // Reopen the completed TODO with a new due_date
    const reopenRes = await stub.applyTodoOps(
      [{ op: "reopen", id: "todo:organize-shed", due_date: "2037-12-20" }],
      { actorName: "Rob", nowIso: "2037-12-03T13:00:00Z" }
    );
    expect(reopenRes.ok).toBe(true);
    const reopened = await stub.getTodoById("todo:organize-shed");
    expect(reopened?.status).toBe("open");
    expect(reopened?.due_date).toBe("2037-12-20");

    // Reassigning a shared open TODO to Poppy emits a 'reassigned' heads-up
    const reassignRes = await stub.applyTodoOps(
      [
        {
          op: "upsert",
          id: "todo:defrost-freezer",
          title: "Defrost freezer",
          assignee_person_id: "person:poppy",
        },
      ],
      {
        actorName: "Rob",
        actorPersonId: "person:rob",
        nowIso: "2037-12-03T14:00:00Z",
      }
    );
    expect(reassignRes.ok).toBe(true);
    expect(reassignRes.headsUps).toHaveLength(1);
    expect(reassignRes.headsUps[0]).toMatchObject({
      todoId: "todo:defrost-freezer",
      assigneePersonId: "person:poppy",
      action: "reassigned",
    });

    // getGraphSnapshot includes todos
    const snapshot = await stub.getGraphSnapshot();
    expect(snapshot.todos?.length).toBe(3);
  });

  it("rejects unknown assignee_person_id, calendar_event_id, and linked nodes cleanly without SQLite FK errors", async () => {
    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName("todo-fam-2"));

    await stub.commitMutation({
      nodes: [
        { id: "person:rob", type: "Person", label: "Rob" },
        { id: "vehicle:volvo", type: "Vehicle", label: "Volvo XC60" },
      ],
      edges: [],
    });

    // Unknown assignee
    const badAssignee = await stub.applyTodoOps(
      [
        {
          op: "upsert",
          title: "Feed ghost",
          assignee_person_id: "person:ghost",
        },
      ],
      { actorName: "Rob", actorPersonId: "person:rob" }
    );
    expect(badAssignee.ok).toBe(false);
    expect(badAssignee.error).toMatch(/person:ghost/i);

    // Non-Person node used as assignee
    const nonPersonAssignee = await stub.applyTodoOps(
      [
        {
          op: "upsert",
          title: "Wash car",
          assignee_person_id: "vehicle:volvo",
        },
      ],
      { actorName: "Rob", actorPersonId: "person:rob" }
    );
    expect(nonPersonAssignee.ok).toBe(false);
    expect(nonPersonAssignee.error).toMatch(/person/i);

    // Unknown calendar_event_id
    const badCalendar = await stub.applyTodoOps(
      [
        {
          op: "upsert",
          title: "Prepare snacks",
          calendar_event_id: "cal:nonexistent",
        },
      ],
      { actorName: "Rob", actorPersonId: "person:rob" }
    );
    expect(badCalendar.ok).toBe(false);
    expect(badCalendar.error).toMatch(/cal:nonexistent/i);

    // Unknown todo_links node_id
    const badLink = await stub.applyTodoOps(
      [
        {
          op: "upsert",
          title: "Check tyres",
          links: [{ node_id: "vehicle:missing-car", relation: "ABOUT" }],
        },
      ],
      { actorName: "Rob", actorPersonId: "person:rob" }
    );
    expect(badLink.ok).toBe(false);
    expect(badLink.error).toMatch(/vehicle:missing-car/i);

    // Nothing should have been persisted
    expect(await stub.listTodos({ status: "all" })).toHaveLength(0);
  });

  it("handles same title across different scopes without false collisions and deduplicates within the same scope", async () => {
    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName("todo-fam-3"));

    await stub.commitMutation({
      nodes: [
        { id: "person:rob", type: "Person", label: "Rob" },
        { id: "person:poppy", type: "Person", label: "Poppy" },
      ],
      edges: [],
    });

    const first = await stub.applyTodoOps(
      [
        {
          op: "upsert",
          title: "Pack passport",
          assignee_person_id: "person:rob",
        },
      ],
      { actorName: "Rob", actorPersonId: "person:rob", deduplicate: true }
    );
    expect(first.ok).toBe(true);
    expect(first.todos).toHaveLength(1);
    const memberId = first.todos[0]!.id;

    // Different person should NOT match findDuplicateTodo
    const dupForPoppy = await stub.findDuplicateTodo({
      title: "Pack passport",
      assignee_person_id: "person:poppy",
    });
    expect(dupForPoppy).toBeNull();

    // Creating same title for Poppy produces a distinct suffixed ID <= 44 chars
    const second = await stub.applyTodoOps(
      [
        {
          op: "upsert",
          title: "Pack passport",
          assignee_person_id: "person:poppy",
        },
      ],
      { actorName: "Rob", actorPersonId: "person:rob", deduplicate: true }
    );
    expect(second.ok).toBe(true);
    expect(second.todos).toHaveLength(1);
    const tillyId = second.todos[0]!.id;
    expect(tillyId).not.toBe(memberId);
    expect(tillyId.length).toBeLessThanOrEqual(TODO_ID_MAX_LEN);

    // Duplicate in the SAME scope (no new metadata) returns skippedDuplicates / already_exists
    const dupForMember = await stub.findDuplicateTodo({
      title: "Pack passport",
      assignee_person_id: "person:rob",
    });
    expect(dupForMember?.todo.id).toBe(memberId);
    expect(dupForMember?.score).toBe(1);

    const sameScopeDup = await stub.applyTodoOps(
      [
        {
          op: "upsert",
          title: "Pack passport",
          assignee_person_id: "person:rob",
        },
      ],
      { actorName: "Rob", actorPersonId: "person:rob", deduplicate: true }
    );
    expect(sameScopeDup.ok).toBe(true);
    expect(sameScopeDup.skippedDuplicates).toHaveLength(1);
    expect(sameScopeDup.skippedDuplicates[0]!.existingId).toBe(memberId);
    expect(sameScopeDup.skippedDuplicates[0]!.reason).toMatch(/already_exists/i);

    // Duplicate in SAME scope WITH enriching metadata updates in place
    const enriched = await stub.applyTodoOps(
      [
        {
          op: "upsert",
          title: "Pack passport",
          assignee_person_id: "person:rob",
          due_date: "2037-12-20",
          notes: "Check expiry date",
        },
      ],
      { actorName: "Rob", actorPersonId: "person:rob", deduplicate: true }
    );
    expect(enriched.ok).toBe(true);
    expect(enriched.todos).toHaveLength(1);
    expect(enriched.todos[0]!.id).toBe(memberId);
    expect(enriched.todos[0]!.due_date).toBe("2037-12-20");
    expect(enriched.todos[0]!.notes).toBe("Check expiry date");

    // Still only 2 TODOs total (one Rob, one Poppy)
    expect(await stub.listTodos({ status: "all" })).toHaveLength(2);

    // Very long colliding titles stay <= 44 chars even with suffixing
    const longTitle =
      "Check central heating boiler pressure gauge and bleed radiators upstairs";
    const long1 = await stub.applyTodoOps(
      [{ op: "upsert", title: longTitle, assignee_person_id: "person:rob" }],
      { actorName: "Rob", actorPersonId: "person:rob", deduplicate: true }
    );
    const long2 = await stub.applyTodoOps(
      [{ op: "upsert", title: longTitle, assignee_person_id: "person:poppy" }],
      { actorName: "Rob", actorPersonId: "person:rob", deduplicate: true }
    );
    expect(long1.ok && long2.ok).toBe(true);
    expect(long1.todos[0]!.id).not.toBe(long2.todos[0]!.id);
    expect(long1.todos[0]!.id.length).toBeLessThanOrEqual(TODO_ID_MAX_LEN);
    expect(long2.todos[0]!.id.length).toBeLessThanOrEqual(TODO_ID_MAX_LEN);
  });

  it("handles recurring TODOs: complete logs completion and rolls due_date, skip preserves last_completed_at, COUNT=2 ends series", async () => {
    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName("todo-fam-4"));

    await stub.commitMutation({
      nodes: [{ id: "person:rob", type: "Person", label: "Rob" }],
      edges: [],
    });

    // 2037-12-03 is a Thursday
    const created = await stub.applyTodoOps(
      [
        {
          op: "upsert",
          id: "todo:bottles",
          title: "Take the bottles out",
          assignee_person_id: "person:rob",
          rrule: "FREQ=WEEKLY;BYDAY=TH",
        },
        {
          op: "upsert",
          id: "todo:antibiotics",
          title: "Give dog ear drops",
          rrule: "FREQ=DAILY;COUNT=2",
          due_date: "2037-12-03",
        },
      ],
      {
        actorName: "Rob",
        actorPersonId: "person:rob",
        nowIso: "2037-12-03T09:00:00Z",
      }
    );
    expect(created.ok).toBe(true);

    const bins0 = await stub.getTodoById("todo:bottles");
    expect(bins0?.due_date).toBe("2037-12-03");
    expect(bins0?.recurrence_start_date).toBe("2037-12-03");

    // Complete Thursday Dec 3 -> rolls to Dec 10 and logs completion (skipped = false)
    const comp1 = await stub.applyTodoOps([{ op: "complete", id: "todo:bottles" }], {
      actorName: "Rob",
      actorPersonId: "person:rob",
      nowIso: "2037-12-03T19:00:00Z",
    });
    expect(comp1.ok).toBe(true);
    const bins1 = await stub.getTodoById("todo:bottles");
    expect(bins1?.status).toBe("open");
    expect(bins1?.due_date).toBe("2037-12-10");
    expect(bins1?.recurrence_start_date).toBe("2037-12-03");
    expect(bins1?.last_completed_at).toBe("2037-12-03T19:00:00Z");
    expect(bins1?.last_completed_by).toBe("Rob");

    // Skip Thursday Dec 10 -> rolls to Dec 17, logs skipped=true, leaves last_completed_at unchanged
    const skip1 = await stub.applyTodoOps([{ op: "skip", id: "todo:bottles" }], {
      actorName: "Rob",
      actorPersonId: "person:rob",
      nowIso: "2037-12-10T10:00:00Z",
    });
    expect(skip1.ok).toBe(true);
    const bins2 = await stub.getTodoById("todo:bottles");
    expect(bins2?.status).toBe("open");
    expect(bins2?.due_date).toBe("2037-12-17");
    expect(bins2?.recurrence_start_date).toBe("2037-12-03");
    expect(bins2?.last_completed_at).toBe("2037-12-03T19:00:00Z");

    // listTodoCompletions excludes skipped by default, includes when includeSkipped: true
    const nonSkipped = await stub.listTodoCompletions({ todoId: "todo:bottles" });
    expect(nonSkipped).toHaveLength(1);
    expect(nonSkipped[0]!.skipped).toBe(false);
    expect(nonSkipped[0]!.completed_for_date).toBe("2037-12-03");
    expect(nonSkipped[0]!.todo_title).toBe("Take the bottles out");
    expect(nonSkipped[0]!.assignee_label).toBe("Rob");

    const allCompletions = await stub.listTodoCompletions({
      todoId: "todo:bottles",
      includeSkipped: true,
    });
    expect(allCompletions).toHaveLength(2);
    expect(allCompletions.some((c) => c.skipped && c.completed_for_date === "2037-12-10")).toBe(
      true
    );

    // COUNT=2: 1st completion advances to 2037-12-04 (still open), 2nd completion marks status = 'done'
    await stub.applyTodoOps([{ op: "complete", id: "todo:antibiotics" }], {
      actorName: "Rob",
      nowIso: "2037-12-03T20:00:00Z",
    });
    const ab1 = await stub.getTodoById("todo:antibiotics");
    expect(ab1?.status).toBe("open");
    expect(ab1?.due_date).toBe("2037-12-04");

    await stub.applyTodoOps([{ op: "complete", id: "todo:antibiotics" }], {
      actorName: "Rob",
      nowIso: "2037-12-04T20:00:00Z",
    });
    const ab2 = await stub.getTodoById("todo:antibiotics");
    expect(ab2?.status).toBe("done");
  });

  it("atomically rolls back created, completed (recurring), and cancelled TODOs + linked nodes via commitTodosWithUndo and undoMutation", async () => {
    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName("todo-fam-5"));

    await stub.commitMutation({
      nodes: [
        { id: "person:rob", type: "Person", label: "Rob" },
        { id: "vehicle:volvo", type: "Vehicle", label: "Volvo XC60" },
      ],
      edges: [],
    });

    // Seed two existing TODOs: one recurring, one one-off
    await stub.applyTodoOps(
      [
        {
          op: "upsert",
          id: "todo:bottles",
          title: "Take the bottles out",
          assignee_person_id: "person:rob",
          rrule: "FREQ=WEEKLY;BYDAY=TH",
          due_date: "2037-12-03",
        },
        {
          op: "upsert",
          id: "todo:wax-car",
          title: "Wax Volvo",
          links: [{ node_id: "vehicle:volvo", relation: "ABOUT" }],
        },
      ],
      {
        actorName: "Rob",
        actorPersonId: "person:rob",
        nowIso: "2037-12-03T08:00:00Z",
      }
    );

    const commitRes = await stub.commitTodosWithUndo({
      summary: "Complete bottles, cancel wax, add new garage TODO + place node",
      actorName: "Rob",
      actorPersonId: "person:rob",
      nowIso: "2037-12-03T18:00:00Z",
      nodes: [
        {
          id: "place:kwik-fit",
          type: "Place",
          label: "Kwik Fit Garage",
          props: { town: "Bath" },
        },
      ],
      edges: [],
      ops: [
        { op: "complete", id: "todo:bottles" },
        { op: "cancel", id: "todo:wax-car", reason: "Sold wax" },
        {
          op: "upsert",
          id: "todo:book-tyres",
          title: "Book new tyres",
          links: [
            { node_id: "vehicle:volvo", relation: "ABOUT" },
            { node_id: "place:kwik-fit", relation: "LOCATED_AT" },
          ],
        },
      ],
    });

    expect(commitRes.ok).toBe(true);
    expect(commitRes.mutationId).toBeTruthy();

    // Verify mutated state
    expect((await stub.getTodoById("todo:bottles"))?.due_date).toBe("2037-12-10");
    expect(await stub.listTodoCompletions({ todoId: "todo:bottles" })).toHaveLength(1);
    expect((await stub.getTodoById("todo:wax-car"))?.status).toBe("cancelled");
    expect(await stub.getTodoById("todo:book-tyres")).not.toBeNull();
    expect(await stub.getNodeById("place:kwik-fit")).not.toBeNull();

    // Undo atomically
    const undoRes = await stub.undoMutation(commitRes.mutationId, "Rob");
    expect(undoRes.status).toBe("undone");

    // Verify exact prior state restored
    const restoredBins = await stub.getTodoById("todo:bottles");
    expect(restoredBins?.due_date).toBe("2037-12-03");
    expect(restoredBins?.last_completed_at).toBeNull();
    expect(await stub.listTodoCompletions({ todoId: "todo:bottles" })).toHaveLength(0);

    const restoredWax = await stub.getTodoById("todo:wax-car");
    expect(restoredWax?.status).toBe("open");
    expect(restoredWax?.links).toHaveLength(1);

    expect(await stub.getTodoById("todo:book-tyres")).toBeNull();
    expect(await stub.getNodeById("place:kwik-fit")).toBeNull();
  });

  it("surfaces TODOs in searchBrain (FTS5 + LIKE) and getNeighbors for linked and assigned nodes", async () => {
    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName("todo-fam-6"));

    await stub.commitMutation({
      nodes: [
        { id: "person:poppy", type: "Person", label: "Poppy" },
        { id: "vehicle:volvo", type: "Vehicle", label: "Volvo XC60" },
      ],
      edges: [],
    });

    await stub.applyTodoOps(
      [
        {
          op: "upsert",
          id: "todo:bottles",
          title: "Take the bottles out",
          notes: "Green recycling wheelie bin",
          assignee_person_id: "person:poppy",
        },
        {
          op: "upsert",
          id: "todo:volvo-service",
          title: "Book Volvo annual service",
          assignee_person_id: null,
          links: [{ node_id: "vehicle:volvo", relation: "ABOUT" }],
        },
      ],
      { actorName: "Poppy", actorPersonId: "person:poppy" }
    );

    const todoHits = await stub.searchBrain({
      query: "bottles",
      scopes: ["todo"],
    });
    expect(todoHits).toHaveLength(1);
    expect(todoHits[0]!.scope).toBe("todo");
    expect(todoHits[0]!.id).toBe("todo:bottles");

    // Default scopes also include todos
    const defaultHits = await stub.searchBrain({ query: "wheelie" });
    expect(defaultHits.some((h) => h.scope === "todo" && h.id === "todo:bottles")).toBe(
      true
    );

    // getNeighbors on linked vehicle returns the linked TODO
    const volvoNeighbors = await stub.getNeighbors({ nodeId: "vehicle:volvo" });
    expect(
      volvoNeighbors.todos?.some((t) => t.id === "todo:volvo-service")
    ).toBe(true);

    // getNeighbors on assigned person returns their assigned TODO
    const tillyNeighbors = await stub.getNeighbors({ nodeId: "person:poppy" });
    expect(tillyNeighbors.todos?.some((t) => t.id === "todo:bottles")).toBe(true);
  });

  it("commits staged todoProposals via confirmStagedAction with cross-person todoHeadsUps, resolves recipients, and supports soft/hard deleteTodo", async () => {
    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName("todo-fam-7"));

    await stub.commitMutation({
      nodes: [
        { id: "person:rob", type: "Person", label: "Rob Hartley" },
        { id: "person:poppy", type: "Person", label: "Poppy Hartley" },
      ],
      edges: [],
    });

    await stub.registerRecipient({
      channel: "telegram",
      recipientId: "tg-rob",
      name: "Rob",
      role: "admin",
      personId: "person:rob",
    });
    await stub.registerRecipient({
      channel: "telegram",
      recipientId: "tg-poppy",
      name: "Poppy",
      role: "admin",
    });

    // resolvePersonByNameOrId & resolveRecipientForPerson
    const resolvedPoppy = await stub.resolvePersonByNameOrId({ name: "poppy" });
    expect(resolvedPoppy?.id).toBe("person:poppy");
    const tillyRecipient = await stub.resolveRecipientForPerson("person:poppy");
    expect(tillyRecipient).toMatchObject({
      channel: "telegram",
      recipientId: "tg-poppy",
    });
    const memberRecipient = await stub.resolveRecipientForPerson("person:rob");
    expect(memberRecipient).toMatchObject({
      channel: "telegram",
      recipientId: "tg-rob",
      personId: "person:rob",
    });

    const staged = await stub.stageAction("Rob", {
      summary: "Add dentist call to Poppy's TODO and groceries to Rob's",
      stakes: "high",
      reason: "Strict approval mode",
      senderId: "tg-rob",
      senderName: "Rob",
      nodes: [],
      edges: [],
      todoProposals: [
        {
          op: "upsert",
          title: "Call the dentist",
          assignee_person_id: "person:poppy",
          due_date: "2037-12-05",
        },
        {
          op: "upsert",
          title: "Buy milk",
          assignee_person_id: "person:rob",
        },
      ],
    });

    const confirmed = await stub.confirmStagedAction(staged.id);
    expect(confirmed.status).toBe("confirmed");
    // Only Poppy gets a heads-up (Rob assigned Buy milk to himself)
    expect(confirmed.todoHeadsUps).toHaveLength(1);
    expect(confirmed.todoHeadsUps?.[0]).toMatchObject({
      title: "Call the dentist",
      assigneePersonId: "person:poppy",
      assigneeLabel: "Poppy Hartley",
      action: "created",
    });

    const dentist = await stub.getTodoById("todo:call-the-dentist");
    expect(dentist?.status).toBe("open");

    // Soft delete cancels the TODO
    const softDel = await stub.deleteTodo("todo:call-the-dentist", {
      actorName: "Poppy",
    });
    expect(softDel).toEqual({ deleted: true, hard: false });
    expect((await stub.getTodoById("todo:call-the-dentist"))?.status).toBe(
      "cancelled"
    );

    // Hard delete removes the row entirely
    const hardDel = await stub.deleteTodo("todo:call-the-dentist", {
      hard: true,
      actorName: "Poppy",
    });
    expect(hardDel).toEqual({ deleted: true, hard: true });
    expect(await stub.getTodoById("todo:call-the-dentist")).toBeNull();
  });

  it("never resolves Telegram group chats for DM heads-ups and skips name-fallback recipients bound to a different personId", async () => {
    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName("todo-fam-dm-guard"));

    await stub.commitMutation({
      nodes: [
        { id: "person:poppy", type: "Person", label: "Poppy Hartley" },
        { id: "person:rob", type: "Person", label: "Rob Hartley" },
      ],
      edges: [],
    });

    // Register a Telegram group chat (-100999) whose last sender name happened to be "Poppy"
    await stub.registerRecipient({
      channel: "telegram",
      recipientId: "-100999",
      name: "Poppy",
      role: "member",
    });
    // Also register a DM recipient whose name happens to be "Poppy" but is explicitly linked to person:rob
    await stub.registerRecipient({
      channel: "telegram",
      recipientId: "7001",
      name: "Poppy",
      role: "admin",
      personId: "person:rob",
    });

    // Poppy has no personal DM registered yet -> MUST return null (never the group chat or Rob's DM)
    expect(await stub.resolveRecipientForPerson("person:poppy")).toBeNull();

    // Even if a group chat somehow had personId set directly, it must still be excluded
    await stub.registerRecipient({
      channel: "telegram",
      recipientId: "-100999",
      name: "Poppy",
      role: "member",
      personId: "person:poppy",
    });
    expect(await stub.resolveRecipientForPerson("person:poppy")).toBeNull();

    // Once Poppy's personal DM "7002" is registered, resolveRecipientForPerson returns "7002"
    await stub.registerRecipient({
      channel: "telegram",
      recipientId: "7002",
      name: "Poppy",
      role: "member",
      personId: "person:poppy",
    });
    const resolved = await stub.resolveRecipientForPerson("person:poppy");
    expect(resolved).toMatchObject({
      channel: "telegram",
      recipientId: "7002",
      personId: "person:poppy",
    });
  });

  it("rejects complete/skip on cancelled TODOs and treats double-completing a one-off TODO as an idempotent no-op", async () => {
    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName("todo-fam-status-guards"));

    await stub.applyTodoOps(
      [
        {
          op: "upsert",
          id: "todo:one-off-guard",
          title: "Send insurance form",
          due_date: "2037-12-05",
        },
        {
          op: "upsert",
          id: "todo:cancelled-one-off",
          title: "Old cancelled errand",
        },
        {
          op: "upsert",
          id: "todo:cancelled-recurring",
          title: "Old cancelled chore",
          rrule: "FREQ=WEEKLY;BYDAY=TH",
          due_date: "2037-12-03",
        },
      ],
      { actorName: "Rob", nowIso: "2037-12-03T08:00:00Z" }
    );

    // Cancel both cancelled test items
    await stub.applyTodoOps(
      [
        { op: "cancel", id: "todo:cancelled-one-off" },
        { op: "cancel", id: "todo:cancelled-recurring" },
      ],
      { actorName: "Rob", nowIso: "2037-12-03T08:30:00Z" }
    );

    // Completing cancelled one-off or recurring TODO is rejected
    const completeCancelledOneOff = await stub.applyTodoOps(
      [{ op: "complete", id: "todo:cancelled-one-off" }],
      { actorName: "Rob", nowIso: "2037-12-03T09:00:00Z" }
    );
    expect(completeCancelledOneOff.ok).toBe(false);
    expect(completeCancelledOneOff.error).toMatch(/cancelled/i);

    const completeCancelledRec = await stub.applyTodoOps(
      [{ op: "complete", id: "todo:cancelled-recurring" }],
      { actorName: "Rob", nowIso: "2037-12-03T09:00:00Z" }
    );
    expect(completeCancelledRec.ok).toBe(false);
    expect(completeCancelledRec.error).toMatch(/cancelled/i);

    // Skipping a cancelled recurring TODO is rejected
    const skipCancelledRec = await stub.applyTodoOps(
      [{ op: "skip", id: "todo:cancelled-recurring" }],
      { actorName: "Rob", nowIso: "2037-12-03T09:00:00Z" }
    );
    expect(skipCancelledRec.ok).toBe(false);
    expect(skipCancelledRec.error).toMatch(/cancelled/i);

    // Double-completing a one-off TODO inserts only 1 completion row and keeps original metadata
    const firstComplete = await stub.applyTodoOps(
      [{ op: "complete", id: "todo:one-off-guard" }],
      { actorName: "Rob", nowIso: "2037-12-03T10:00:00Z" }
    );
    expect(firstComplete.ok).toBe(true);

    const secondComplete = await stub.applyTodoOps(
      [{ op: "complete", id: "todo:one-off-guard" }],
      { actorName: "Poppy", nowIso: "2037-12-03T15:00:00Z" }
    );
    expect(secondComplete.ok).toBe(true);

    const completions = await stub.listTodoCompletions({
      todoId: "todo:one-off-guard",
      includeSkipped: true,
    });
    expect(completions).toHaveLength(1);
    expect(completions[0]!.completed_by).toBe("Rob");
    expect(completions[0]!.completed_at).toBe("2037-12-03T10:00:00Z");

    const todo = await stub.getTodoById("todo:one-off-guard");
    expect(todo?.status).toBe("done");
    expect(todo?.last_completed_at).toBe("2037-12-03T10:00:00Z");
    expect(todo?.last_completed_by).toBe("Rob");
  });
});
