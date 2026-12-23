import { describe, expect, it } from "vitest";
import { pendingCalendarInRange } from "../src/calendar/pending";

// A routine still waiting for its proposer's Confirm while another member asks /today.
const STAGED = [
  {
    id: "sa1",
    proposed_by: "Ella",
    payload: {
      calendarProposals: [
        { op: "upsert", title: "Ella's choir", start_at: "2037-11-11T18:00:00.000Z", rrule: "FREQ=WEEKLY;BYDAY=WE" },
        { op: "cancel", title: "Old thing", start_at: "2037-11-11" },
      ],
    },
  },
  { id: "sa2", proposed_by: "Tessa", payload: { calendarProposals: [{ op: "upsert", title: "Vet", start_at: "2037-11-22T10:00" }] } },
  { id: "sa3", proposed_by: "Tessa", payload: {} },
];

describe("pendingCalendarInRange", () => {
  it("lists a waiting routine and skips other days and non-upserts", () => {
    const got = pendingCalendarInRange(STAGED, "2037-11-11", "2037-11-11T23:59:59Z");
    expect(got).toEqual([
      { title: "Ella's choir", start_at: "2037-11-11T18:00:00.000Z", rrule: "FREQ=WEEKLY;BYDAY=WE", proposed_by: "Ella", staged_action_id: "sa1" },
    ]);
  });
  it("keeps a routine in later ranges, and one-off events only in their own", () => {
    const got = pendingCalendarInRange(STAGED, "2037-11-18", "2037-11-22");
    expect(got.map((g) => g.title)).toEqual(["Ella's choir", "Vet"]);
    expect(pendingCalendarInRange(STAGED, "2037-11-03", "2037-11-07")).toEqual([]);
  });
});
