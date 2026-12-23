import { describe, expect, it } from "vitest";
import {
  TODO_ID_MAX_LEN,
  geminiOpToTodoProposalOp,
  normalizeCanonicalTodoId,
} from "../src/todos/types";
import {
  computeNextTodoDueDate,
  seedRecurringDueDate,
} from "../src/todos/recurrence";
import {
  TODO_DEL_PREFIX,
  TODO_DONE_PREFIX,
  TODO_LIST_PREFIX,
  formatTodoDoneMessage,
  formatTodoHeadsUpMessage,
  formatTodoListMessage,
} from "../src/todos/format";

describe("todos core", () => {
  it("normalizes canonical todo IDs and caps length for Telegram 64-byte callback_data", () => {
    expect(normalizeCanonicalTodoId("task:Take the bottles out")).toBe("todo:take-the-bottles-out");
    expect(normalizeCanonicalTodoId("chore:Water Plants")).toBe("todo:water-plants");
    expect(normalizeCanonicalTodoId("todo:already-clean")).toBe("todo:already-clean");
    const longTitle =
      "Remember to pick up the dry cleaning and drop off the parcel at the post office before 5pm on Friday afternoon please";
    const id = normalizeCanonicalTodoId(longTitle);
    expect(id.startsWith("todo:")).toBe(true);
    expect(id.length).toBeLessThanOrEqual(TODO_ID_MAX_LEN);
    expect(new TextEncoder().encode(`${TODO_LIST_PREFIX}m:${id}`).byteLength).toBeLessThanOrEqual(64);
    expect(new TextEncoder().encode(`${TODO_DONE_PREFIX}${id}`).byteLength).toBeLessThanOrEqual(64);
    expect(new TextEncoder().encode(`${TODO_DEL_PREFIX}${id}`).byteLength).toBeLessThanOrEqual(64);
  });

  it("maps Gemini flat todo proposal ops cleanly and rejects invalid ops", () => {
    const ok = geminiOpToTodoProposalOp({
      op: "upsert",
      title: "Take the bottles out",
      assignee_person_id: "person:rob",
      rrule: "FREQ=WEEKLY;BYDAY=TH",
      links: [{ node_id: "place:home", relation: "LOCATED_AT" }],
    });
    expect(ok.ok).toBe(true);
    if (ok.ok && ok.op.op === "upsert") {
      expect(ok.op.assignee_person_id).toBe("person:rob");
      expect(ok.op.links?.[0]?.relation).toBe("LOCATED_AT");
    }
    expect(geminiOpToTodoProposalOp({ op: "upsert" }).ok).toBe(false);
    expect(geminiOpToTodoProposalOp({ op: "complete" }).ok).toBe(false);
    expect(geminiOpToTodoProposalOp({ op: "reopen" }).ok).toBe(false);
    expect(geminiOpToTodoProposalOp({ op: "skip" }).ok).toBe(false);
    expect(geminiOpToTodoProposalOp({ op: "cancel" }).ok).toBe(false);
    const badOp = geminiOpToTodoProposalOp({
      op: "explode" as never,
      id: "todo:1",
    });
    expect(badOp.ok).toBe(false);
    if (!badOp.ok) {
      expect(badOp.error).toContain("Unsupported TODO operation");
    }
  });

  it("rolls recurring TODOs cleanly across on-time, early, late, fortnightly INTERVAL=2, month-end, UNTIL, and COUNT", () => {
    // Seed first Thursday on/after Wed 2037-12-02 -> Thu 2037-12-03
    expect(seedRecurringDueDate("FREQ=WEEKLY;BYDAY=TH", "2037-12-02", "Europe/London")).toBe("2037-12-03");
    // On-time Thursday completion -> next Thursday
    expect(
      computeNextTodoDueDate({
        rrule: "FREQ=WEEKLY;BYDAY=TH",
        recurrenceStartDate: "2037-12-03",
        currentDueDate: "2037-12-03",
        todayLocal: "2037-12-03",
      })
    ).toEqual({ nextDueDate: "2037-12-10", seriesEnded: false });
    // Early completion on Wednesday for Thursday -> still skips tomorrow to next Thursday
    expect(
      computeNextTodoDueDate({
        rrule: "FREQ=WEEKLY;BYDAY=TH",
        recurrenceStartDate: "2037-12-03",
        currentDueDate: "2037-12-03",
        todayLocal: "2037-12-02",
      })
    ).toEqual({ nextDueDate: "2037-12-10", seriesEnded: false });
    // Fortnightly INTERVAL=2 completed 10 days late (Sun 2037-12-13) -> stays anchored to 2037-12-17
    expect(
      computeNextTodoDueDate({
        rrule: "FREQ=WEEKLY;INTERVAL=2;BYDAY=TH",
        recurrenceStartDate: "2037-12-03",
        currentDueDate: "2037-12-03",
        todayLocal: "2037-12-13",
      })
    ).toEqual({ nextDueDate: "2037-12-17", seriesEnded: false });
    // COUNT=3 ends after 3rd occurrence (2037-12-03, 12-10, 12-17)
    expect(
      computeNextTodoDueDate({
        rrule: "FREQ=WEEKLY;BYDAY=TH;COUNT=3",
        recurrenceStartDate: "2037-12-03",
        currentDueDate: "2037-12-17",
        todayLocal: "2037-12-17",
      })
    ).toEqual({ nextDueDate: null, seriesEnded: true });
    // UNTIL=20371217 ends after 2037-12-17
    expect(
      computeNextTodoDueDate({
        rrule: "FREQ=WEEKLY;BYDAY=TH;UNTIL=20371217",
        recurrenceStartDate: "2037-12-03",
        currentDueDate: "2037-12-17",
        todayLocal: "2037-12-17",
      })
    ).toEqual({ nextDueDate: null, seriesEnded: true });
    // Month-end anchor on Jan 31 advances to Feb 28 (or Mar 31) without drifting to 28th permanently
    expect(
      computeNextTodoDueDate({
        rrule: "FREQ=MONTHLY",
        recurrenceStartDate: "2037-01-31",
        currentDueDate: "2037-01-31",
        todayLocal: "2037-01-31",
      }).nextDueDate
    ).toBe("2037-02-28");
    expect(
      computeNextTodoDueDate({
        rrule: "FREQ=MONTHLY",
        recurrenceStartDate: "2037-01-31",
        currentDueDate: "2037-02-28",
        todayLocal: "2037-02-28",
      }).nextDueDate
    ).toBe("2037-03-31");
    // Month-end with COUNT=2 ends after Feb 28
    expect(
      computeNextTodoDueDate({
        rrule: "FREQ=MONTHLY;COUNT=2",
        recurrenceStartDate: "2037-01-31",
        currentDueDate: "2037-02-28",
        todayLocal: "2037-02-28",
      })
    ).toEqual({ nextDueDate: null, seriesEnded: true });
    // Month-end with UNTIL=20370215 excludes Feb 28
    expect(
      computeNextTodoDueDate({
        rrule: "FREQ=MONTHLY;UNTIL=20370215",
        recurrenceStartDate: "2037-01-31",
        currentDueDate: "2037-01-31",
        todayLocal: "2037-01-31",
      })
    ).toEqual({ nextDueDate: null, seriesEnded: true });
    // Long-running DAILY series past 500 occurrences does not prematurely end
    expect(
      computeNextTodoDueDate({
        rrule: "FREQ=DAILY",
        recurrenceStartDate: "2024-01-01",
        currentDueDate: "2037-12-03",
        todayLocal: "2037-12-03",
      })
    ).toEqual({ nextDueDate: "2037-12-04", seriesEnded: false });
    // Multi-year YEARLY interval (> 4 years)
    expect(
      computeNextTodoDueDate({
        rrule: "FREQ=YEARLY;INTERVAL=5",
        recurrenceStartDate: "2037-06-15",
        currentDueDate: "2037-06-15",
        todayLocal: "2037-06-15",
      })
    ).toEqual({ nextDueDate: "2042-06-15", seriesEnded: false });
  });

  it("sorts overdue, due-today/soon, and undated items, caps buttons at 6, and omits buttons when viewCode is absent", () => {
    const base = {
      notes: null,
      status: "open" as const,
      assignee_person_id: null,
      created_by_person_id: null,
      created_by: null,
      priority: "normal" as const,
      rrule: null,
      recurrence_start_date: null,
      timezone: "Europe/London",
      calendar_event_id: null,
      last_completed_at: null,
      last_completed_by: null,
      source_msg_id: null,
      created_at: "2037-12-01T08:00:00Z",
      updated_at: "2037-12-01T08:00:00Z",
      links: [],
    };
    const items = [
      { ...base, id: "todo:u1", title: "Undated 1", due_date: null },
      { ...base, id: "todo:s1", title: "Soon task", due_date: "2037-12-05" },
      { ...base, id: "todo:o1", title: "Overdue task", due_date: "2037-12-01", priority: "high" as const },
      { ...base, id: "todo:t1", title: "Today task", due_date: "2037-12-03" },
      { ...base, id: "todo:u2", title: "Undated 2", due_date: null },
      { ...base, id: "todo:u3", title: "Undated 3", due_date: null },
      { ...base, id: "todo:u4", title: "Undated 4", due_date: null },
    ];

    const withButtons = formatTodoListMessage({
      viewCode: "s",
      heading: "Shared TODOs",
      todayLocal: "2037-12-03",
      sections: [{ title: "Shared", items }],
    });
    expect(withButtons.buttons).toHaveLength(6);
    expect(withButtons.buttons.map((b) => b.id)).toEqual([
      "td_l:s:todo:o1",
      "td_l:s:todo:t1",
      "td_l:s:todo:s1",
      "td_l:s:todo:u1",
      "td_l:s:todo:u2",
      "td_l:s:todo:u3",
    ]);
    expect(withButtons.body).toContain("! Overdue task — due 2037-12-01 (2d overdue)");
    expect(withButtons.body).toContain("Today task — due today");

    const readOnly = formatTodoListMessage({
      heading: "Poppy's TODOs",
      todayLocal: "2037-12-03",
      sections: [{ title: "Poppy", items }],
    });
    expect(readOnly.buttons).toEqual([]);
  });

  it("formats /todo lists with capped inline buttons, done log, and cross-person DM heads-up", () => {
    const headsUp = formatTodoHeadsUpMessage({
      todoId: "todo:call-dentist",
      title: "Call the dentist",
      assigneePersonId: "person:poppy",
      assigneeLabel: "Poppy",
      actorName: "Rob",
      dueDate: "2037-12-05",
      rrule: null,
      notes: "Ask about Friday slots",
      action: "created",
    });
    expect(headsUp.body).toContain("Rob added to your TODO");
    expect(headsUp.body).toContain("Call the dentist");
    expect(headsUp.body).toContain("  *Ask about Friday slots*");
    expect(headsUp.body).not.toContain("_Ask about Friday slots_");
    expect(headsUp.buttons.map((b) => b.id)).toEqual([
      "td_done:todo:call-dentist",
      "td_del:todo:call-dentist",
    ]);

    const list = formatTodoListMessage({
      viewCode: "m",
      heading: "TODOs",
      todayLocal: "2037-12-03",
      sections: [
        {
          title: "Your TODOs",
          items: [
            {
              id: "todo:bottles",
              title: "Take the bottles out",
              notes: null,
              status: "open",
              assignee_person_id: "person:rob",
              assignee_label: "Rob",
              created_by_person_id: "person:rob",
              created_by: "Rob",
              priority: "normal",
              due_date: "2037-12-03",
              rrule: "FREQ=WEEKLY;BYDAY=TH",
              recurrence_start_date: "2037-12-03",
              timezone: "Europe/London",
              calendar_event_id: null,
              last_completed_at: null,
              last_completed_by: null,
              source_msg_id: null,
              created_at: "2037-12-03T08:00:00Z",
              updated_at: "2037-12-03T08:00:00Z",
              links: [],
            },
          ],
        },
      ],
    });
    expect(list.body).toContain("Take the bottles out");
    expect(list.buttons[0]?.id).toBe("td_l:m:todo:bottles");

    const doneMsg = formatTodoDoneMessage(
      [
        {
          id: "comp:1",
          todo_id: "todo:bottles",
          todo_title: "Take the bottles out",
          assignee_label: "Rob",
          completed_for_date: "2037-12-03",
          completed_at: "2037-12-03T18:00:00Z",
          completed_by: "Rob",
          skipped: false,
        },
      ],
      "2037-12-03T19:00:00Z"
    );
    expect(doneMsg).toContain("Take the bottles out");
    expect(doneMsg).toContain("2037-12-03");
  });
});
