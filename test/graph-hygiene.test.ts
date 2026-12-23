import { describe, expect, it } from "vitest";
import {
  analyzeGraphHygiene,
  findMatchingCalendarEvent,
  formatHygieneDigest,
  mergePairKey,
} from "../src/graph/hygiene";
import type { GraphEdge, GraphNode } from "../src/graph/types";
import type { CalendarEventWithLinks } from "../src/calendar/types";
import type { TodoWithLinks } from "../src/todos/types";

function makeNode(
  id: string,
  type: GraphNode["type"],
  label: string,
  props: GraphNode["props"] = {},
  updatedAt = "2037-12-01T10:00:00.000Z"
): GraphNode {
  return {
    id,
    type,
    label,
    props,
    source_msg_id: null,
    updated_at: updatedAt,
  };
}

describe("Automated Graph Hygiene scanner (src/graph/hygiene.ts)", () => {
  it("detects near-duplicate nodes (subset qualifier and typo/punctuation) while avoiding false positives", () => {
    const nodes: GraphNode[] = [
      makeNode("person:dave", "Person", "Dave", {}),
      makeNode("person:dave-the-plumber", "Person", "Dave the Plumber", {
        phone: "07700900123",
        trade: "plumber",
      }),
      makeNode("org:sainsburys", "Organization", "Sainsburys", {}),
      makeNode("org:sainsbury-s", "Organization", "Sainsbury's", {
        category: "supermarket",
      }),
      // False-positive traps that must NOT be merged:
      makeNode("vehicle:car-1", "Vehicle", "Family Car 1", {}),
      makeNode("vehicle:car-2", "Vehicle", "Family Car 2", {}),
      makeNode("person:tessa", "Person", "Tessa", {}),
      makeNode("person:viv", "Person", "Viv", {}),
      // Events & Documents should never be fuzzy-merged:
      makeNode("event:dentist-jan", "Event", "Dentist", { date: "2037-01-10" }),
      makeNode("event:dentist-jun", "Event", "Dentist", { date: "2037-06-10" }),
      makeNode("doc:invoice-1", "Document", "Invoice", {}),
      makeNode("doc:invoice-2", "Document", "Invoice", {}),
    ];
    const edges: GraphEdge[] = [
      {
        source_id: "asset:boiler",
        target_id: "person:dave-the-plumber",
        relation: "SERVICED_BY",
        props: {},
      },
    ];

    const report = analyzeGraphHygiene(
      { nodes, edges },
      { nowIso: "2037-12-03T03:00:00.000Z" }
    );

    expect(report.duplicateMerges).toHaveLength(2);

    const daveMerge = report.duplicateMerges.find(
      (m) => m.nodeType === "Person"
    );
    expect(daveMerge).toBeDefined();
    expect(daveMerge?.duplicateId).toBe("person:dave");
    expect(daveMerge?.canonicalId).toBe("person:dave-the-plumber");

    const sainsburysMerge = report.duplicateMerges.find(
      (m) => m.nodeType === "Organization"
    );
    expect(sainsburysMerge).toBeDefined();
    expect(sainsburysMerge?.duplicateId).toBe("org:sainsburys");
    expect(sainsburysMerge?.canonicalId).toBe("org:sainsbury-s");
  });

  it("skips duplicate pairs that are already suppressed (pending or ignored)", () => {
    const nodes: GraphNode[] = [
      makeNode("person:dave", "Person", "Dave", {}),
      makeNode("person:dave-the-plumber", "Person", "Dave the Plumber", {}),
    ];

    const suppressed = new Set<string>([
      mergePairKey("person:dave-the-plumber", "person:dave"),
    ]);

    const report = analyzeGraphHygiene(
      { nodes, edges: [], suppressedMergePairs: suppressed },
      { nowIso: "2037-12-03T03:00:00.000Z" }
    );

    expect(report.duplicateMerges).toHaveLength(0);
  });

  it("identifies expired legacy Event nodes past the grace period and skips already archived ones", () => {
    const nodes: GraphNode[] = [
      makeNode("event:old-party", "Event", "Summer BBQ", {
        date: "2037-10-15",
      }),
      makeNode("event:recent", "Event", "Yesterday Dinner", {
        date: "2037-12-01",
      }),
      makeNode("event:upcoming", "Event", "Christmas Lunch", {
        date: "2037-12-25",
      }),
      makeNode("event:already-archived", "Event", "Old Trip", {
        date: "2037-08-01",
        archived: true,
      }),
    ];

    const report = analyzeGraphHygiene(
      { nodes, edges: [] },
      { nowIso: "2037-12-03T03:00:00.000Z", expiredEventGraceDays: 7 }
    );

    expect(report.expiredEvents).toHaveLength(1);
    expect(report.expiredEvents[0]).toMatchObject({
      nodeId: "event:old-party",
      label: "Summer BBQ",
      eventDate: "2037-10-15",
    });
    expect(report.expiredEvents[0]!.daysPast).toBeGreaterThan(40);
  });

  it("surfaces overdue open Tasks while ignoring completed or future tasks", () => {
    const nodes: GraphNode[] = [
      makeNode("task:boiler", "Task", "Book boiler service", {
        due_date: "2037-11-28",
        status: "open",
      }),
      makeNode("task:done", "Task", "Pay council tax", {
        due_date: "2037-11-01",
        status: "done",
      }),
      makeNode("task:future", "Task", "Order turkey", {
        due_date: "2037-12-15",
        status: "open",
      }),
    ];

    const report = analyzeGraphHygiene(
      { nodes, edges: [] },
      { nowIso: "2037-12-03T03:00:00.000Z" }
    );

    expect(report.overdueTasks).toHaveLength(1);
    expect(report.overdueTasks[0]).toMatchObject({
      nodeId: "task:boiler",
      label: "Book boiler service",
      dueDate: "2037-11-28",
      daysOverdue: 5,
    });
  });

  it("detects expiring Asset/Vehicle warranties within window and deduplicates against calendar deadlines", () => {
    const nodes: GraphNode[] = [
      makeNode("asset:dishwasher", "Asset", "Bosch Dishwasher", {
        warranty_expires: "2037-12-20",
      }),
      makeNode("vehicle:vw-golf", "Vehicle", "VW Golf", {
        mot_expiry: "2037-12-18",
      }),
      makeNode("asset:kinbrain", "Asset", "Samsung Kinbrain", {
        warranty_expires: "2038-06-01",
      }),
    ];

    const calendarEvents: CalendarEventWithLinks[] = [
      {
        id: "cal:mot-golf",
        uid: "cal:mot-golf@kinbrain",
        kind: "deadline",
        title: "VW Golf MOT Due",
        start_at: "2037-12-18",
        end_at: null,
        all_day: true,
        timezone: "Europe/London",
        rrule: null,
        exdates: [],
        recurrence_parent_id: null,
        recurrence_instance_date: null,
        location: null,
        notes: null,
        reminder_minutes: null,
        sequence: 0,
        supersedes_id: null,
        status: "confirmed",
        source_msg_id: null,
        created_by: "system",
        created_at: "2037-01-01T00:00:00.000Z",
        updated_at: "2037-01-01T00:00:00.000Z",
        links: [
          {
            node_id: "vehicle:vw-golf",
            relation: "ABOUT",
            props: {},
          },
        ],
      },
    ];

    const report = analyzeGraphHygiene(
      { nodes, edges: [], calendarEvents },
      { nowIso: "2037-12-03T03:00:00.000Z", warrantyWindowDays: 30 }
    );

    // VW Golf MOT is already tracked on the calendar; Bosch Dishwasher warranty is not.
    expect(report.expiringWarranties).toHaveLength(1);
    expect(report.expiringWarranties[0]).toMatchObject({
      nodeId: "asset:dishwasher",
      label: "Bosch Dishwasher",
      propKey: "warranty_expires",
      expiresOn: "2037-12-20",
      daysUntil: 17,
    });

    const digest = formatHygieneDigest(report);
    expect(digest).toContain("Bosch Dishwasher");
    expect(digest).toContain("2037-12-20");
  });

  it("matches duplicate calendar events on same date/time while allowing distinct times or dates", () => {
    const makeCal = (
      id: string,
      title: string,
      start_at: string,
      overrides: Partial<CalendarEventWithLinks> = {}
    ): CalendarEventWithLinks => ({
      id,
      uid: `${id}@kinbrain`,
      kind: "event",
      title,
      start_at,
      end_at: null,
      all_day: /^\d{4}-\d{2}-\d{2}$/.test(start_at),
      timezone: "Europe/London",
      rrule: null,
      exdates: [],
      recurrence_parent_id: null,
      recurrence_instance_date: null,
      location: null,
      notes: null,
      reminder_minutes: null,
      sequence: 0,
      supersedes_id: null,
      status: "confirmed",
      source_msg_id: null,
      created_by: "user",
      created_at: "2037-12-01T10:00:00.000Z",
      updated_at: "2037-12-01T10:00:00.000Z",
      links: [],
      ...overrides,
    });

    const existing = [
      makeCal("cal:dentist-2037-12-10", "Dentist", "2037-12-10", {
        all_day: true,
      }),
      makeCal(
        "cal:dentist-appointment-2037-12-10",
        "Dentist Appointment",
        "2037-12-10T14:00:00Z",
        {
          all_day: false,
          location: "High St Dental",
        }
      ),
      makeCal(
        "cal:dentist-afternoon-2037-12-10",
        "Dentist Checkup",
        "2037-12-10T18:30:00Z",
        { all_day: false }
      ),
      makeCal("cal:dentist-2037-12-20", "Dentist", "2037-12-20", {
        all_day: true,
      }),
    ];

    // Preventive matcher: same date + matching title (even all-day vs timed) finds existing event
    const match = findMatchingCalendarEvent(
      {
        kind: "event",
        title: "Dentist Appointment",
        start_at: "2037-12-10T14:15:00Z",
        all_day: false,
      },
      existing
    );
    expect(match?.id).toBe("cal:dentist-appointment-2037-12-10");

    // Different date is NOT a duplicate
    const noMatchDifferentDay = findMatchingCalendarEvent(
      {
        kind: "event",
        title: "Dentist",
        start_at: "2037-12-12",
        all_day: true,
      },
      existing
    );
    expect(noMatchDifferentDay).toBeNull();

    // Retroactive hygiene scan flags the all-day "Dentist" as duplicate of richer timed "Dentist Appointment"
    const report = analyzeGraphHygiene(
      { nodes: [], edges: [], calendarEvents: existing },
      { nowIso: "2037-12-03T03:00:00.000Z" }
    );
    expect(report.duplicateCalendarEvents).toHaveLength(1);
    expect(report.duplicateCalendarEvents[0]).toMatchObject({
      duplicateEventId: "cal:dentist-2037-12-10",
      canonicalEventId: "cal:dentist-appointment-2037-12-10",
    });
  });

  it("surfaces overdue open TODOs sorted by daysOverdue descending while excluding done/cancelled/future TODOs", () => {
    const makeTodo = (
      id: string,
      title: string,
      overrides: Partial<TodoWithLinks> = {}
    ): TodoWithLinks => ({
      id,
      title,
      notes: null,
      status: "open",
      assignee_person_id: null,
      created_by_person_id: null,
      created_by: "Rob",
      priority: "normal",
      due_date: null,
      rrule: null,
      recurrence_start_date: null,
      timezone: "Europe/London",
      calendar_event_id: null,
      last_completed_at: null,
      last_completed_by: null,
      source_msg_id: null,
      created_at: "2037-11-20T10:00:00.000Z",
      updated_at: "2037-11-20T10:00:00.000Z",
      assignee_label: null,
      calendar_event_title: null,
      links: [],
      ...overrides,
    });

    const todos: TodoWithLinks[] = [
      makeTodo("todo:shared-overdue", "Fix kitchen tap", {
        due_date: "2037-12-01",
        assignee_person_id: null,
        assignee_label: null,
      }),
      makeTodo("todo:rob-very-overdue", "Send HMRC return", {
        due_date: "2037-11-25",
        assignee_person_id: "person:rob",
        assignee_label: "Rob",
      }),
      makeTodo("todo:done-overdue", "Pay water bill", {
        due_date: "2037-11-10",
        status: "done",
        assignee_person_id: "person:rob",
        assignee_label: "Rob",
      }),
      makeTodo("todo:cancelled-overdue", "Cancel judo", {
        due_date: "2037-11-15",
        status: "cancelled",
      }),
      makeTodo("todo:due-today", "Buy milk", {
        due_date: "2037-12-03",
      }),
      makeTodo("todo:future", "Order turkey", {
        due_date: "2037-12-20",
      }),
    ];

    const report = analyzeGraphHygiene(
      { nodes: [], edges: [], todos },
      { nowIso: "2037-12-03T03:00:00.000Z" }
    );

    expect(report.overdueTasks).toHaveLength(2);
    expect(report.overdueTasks[0]).toMatchObject({
      nodeId: "todo:rob-very-overdue",
      label: "Send HMRC return",
      dueDate: "2037-11-25",
      daysOverdue: 8,
      assignee: "Rob",
    });
    expect(report.overdueTasks[1]).toMatchObject({
      nodeId: "todo:shared-overdue",
      label: "Fix kitchen tap",
      dueDate: "2037-12-01",
      daysOverdue: 2,
      assignee: "Shared",
    });
  });

  it("flags near-duplicate open TODOs in the same assignee scope as report-only and never flags identical titles across different assignees", () => {
    const makeTodo = (
      id: string,
      title: string,
      overrides: Partial<TodoWithLinks> = {}
    ): TodoWithLinks => ({
      id,
      title,
      notes: null,
      status: "open",
      assignee_person_id: null,
      created_by_person_id: null,
      created_by: "Rob",
      priority: "normal",
      due_date: null,
      rrule: null,
      recurrence_start_date: null,
      timezone: "Europe/London",
      calendar_event_id: null,
      last_completed_at: null,
      last_completed_by: null,
      source_msg_id: null,
      created_at: "2037-12-01T10:00:00.000Z",
      updated_at: "2037-12-01T10:00:00.000Z",
      assignee_label: null,
      calendar_event_title: null,
      links: [],
      ...overrides,
    });

    const todos: TodoWithLinks[] = [
      // Same assignee (person:rob) -> flagged
      makeTodo("todo:take-bottles-out", "Take bottles out", {
        assignee_person_id: "person:rob",
        assignee_label: "Rob",
      }),
      makeTodo("todo:take-the-bottles-out", "Take the bottles out", {
        assignee_person_id: "person:rob",
        assignee_label: "Rob",
      }),
      // Both shared (null) -> flagged
      makeTodo("todo:water-plants", "Water plants", {
        assignee_person_id: null,
        assignee_label: null,
      }),
      makeTodo("todo:water-the-plants", "Water the plants", {
        assignee_person_id: null,
        assignee_label: null,
      }),
      // Identical title on DIFFERENT assignees -> MUST NOT be flagged
      makeTodo("todo:rob-passport", "Pack passport", {
        assignee_person_id: "person:rob",
        assignee_label: "Rob",
      }),
      makeTodo("todo:poppy-passport", "Pack passport", {
        assignee_person_id: "person:poppy",
        assignee_label: "Poppy",
      }),
      makeTodo("todo:shared-passport", "Pack passport", {
        assignee_person_id: null,
        assignee_label: null,
      }),
      // Completed TODO should NOT be flagged against an open TODO
      makeTodo("todo:take-bottles-done", "Take bottles out", {
        status: "done",
        assignee_person_id: null,
        assignee_label: null,
      }),
    ];

    const report = analyzeGraphHygiene(
      { nodes: [], edges: [], todos },
      { nowIso: "2037-12-03T03:00:00.000Z" }
    );

    expect(report.duplicateMerges).toHaveLength(0);
    expect(report.duplicateTodos).toHaveLength(2);

    const memberDup = report.duplicateTodos.find(
      (d) => d.assigneeLabel === "Rob"
    );
    expect(memberDup).toBeDefined();
    expect(memberDup).toMatchObject({
      assigneeLabel: "Rob",
    });
    expect([memberDup!.firstTitle, memberDup!.secondTitle].sort()).toEqual([
      "Take bottles out",
      "Take the bottles out",
    ]);

    const sharedDup = report.duplicateTodos.find(
      (d) => d.assigneeLabel === null
    );
    expect(sharedDup).toBeDefined();
    expect([sharedDup!.firstTitle, sharedDup!.secondTitle].sort()).toEqual([
      "Water plants",
      "Water the plants",
    ]);

    // Ensure "Pack passport" across different assignees is never flagged
    expect(
      report.duplicateTodos.some(
        (d) =>
          d.firstTitle === "Pack passport" || d.secondTitle === "Pack passport"
      )
    ).toBe(false);

    const digest = formatHygieneDigest(report);
    expect(digest).toContain("Possible Duplicate TODOs (2):");
    expect(digest).toContain("Take bottles out");
    expect(digest).toContain("Take the bottles out");
    expect(digest).toContain("Water plants");
    expect(digest).toContain("Water the plants");
  });
});

describe("distinct_from", () => {
  it("analyzeGraphHygiene never proposes merging nodes marked distinct_from", () => {
    for (const [a, b] of [
      [makeNode("person:nadia", "Person", "Nadia", { distinct_from: "person:nadia-rowan" }), makeNode("person:nadia-rowan", "Person", "Nadia Rowan")],
      [makeNode("person:nadia", "Person", "Nadia"), makeNode("person:nadia-rowan", "Person", "Nadia Rowan", { distinct_from: "person:nadia" })],
    ]) {
      const control = analyzeGraphHygiene({ nodes: [makeNode("person:nadia", "Person", "Nadia"), makeNode("person:nadia-rowan", "Person", "Nadia Rowan")], edges: [] }, { nowIso: "2037-12-06T00:00:00Z" });
      expect(control.duplicateMerges).toHaveLength(1);
      const report = analyzeGraphHygiene({ nodes: [a!, b!], edges: [] }, { nowIso: "2037-12-06T00:00:00Z" });
      expect(report.duplicateMerges).toHaveLength(0);
    }
  });
});

describe("nickname duplicates", () => {
  const people = (a: string, b: string) =>
    analyzeGraphHygiene(
      { nodes: [makeNode("person:a", "Person", a), makeNode("person:b", "Person", b)], edges: [] },
      { nowIso: "2037-12-06T00:00:00Z" }
    ).duplicateMerges;

  it("suggests merging a nickname with its full name", () => {
    expect(people("Mike", "Michael Thornton")).toHaveLength(1);
    expect(people("Beth", "Elizabeth")).toHaveLength(1);
    expect(people("Beth Hartley", "Elizabeth Hartley")[0]?.reason).toBe("Nickname of the same name");
    expect(people("Zoë Smith", "Zoe Smith")).toHaveLength(1);
  });

  it("suggests titles, middle names, initials and one-letter slips", () => {
    expect(people("Dr Raj Patel", "Raj Patel")).toHaveLength(1);
    expect(people("Tessa Jane Hartley", "Tessa Hartley")).toHaveLength(1);
    expect(people("J Smith", "John Smith")[0]?.reason).toBe("Initial of the same name");
    expect(people("Jon Smith", "John Smith")[0]?.reason).toBe("First name spelt differently, same surname");
    expect(people("Ana", "Anna Rowan")).toHaveLength(1);
  });

  it("leaves different surnames and look-alike names alone", () => {
    expect(people("Mike Smith", "Michael Thornton")).toHaveLength(0);
    expect(people("Jack", "Mike")).toHaveLength(0);
    expect(people("Dan Smith", "Don Smith")).toHaveLength(0);
    expect(people("J Smith", "Mary Smith")).toHaveLength(0);
  });

  it("only applies nickname rules to people", () => {
    const report = analyzeGraphHygiene(
      { nodes: [makeNode("org:bob", "Organization", "Bob"), makeNode("org:robert", "Organization", "Robert")], edges: [] },
      { nowIso: "2037-12-06T00:00:00Z" }
    );
    expect(report.duplicateMerges).toHaveLength(0);
  });
});
