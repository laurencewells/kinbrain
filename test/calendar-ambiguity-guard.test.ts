import { describe, expect, it } from "vitest";
import { ambiguousTargetError, instanceDateError } from "../src/ai/tools";

const NOW = "2037-12-04T10:00:00Z";
const poppy = { id: "cal:poppy-dentist", title: "Poppy dentist", start_at: "2037-12-08T15:30:00Z" }; // Tue
const leo = { id: "cal:leo-dentist", title: "Leo dentist", start_at: "2037-12-09T16:00:00Z" }; // Wed
const pool = [poppy, leo];

describe("ambiguousTargetError", () => {
  it("refuses when the message names only the shared word", () => {
    const err = ambiguousTargetError(poppy, pool, "Move the dentist to next Friday", NOW);
    expect(err).toMatch(/Ambiguous/);
    expect(err).toContain("Poppy dentist");
    expect(err).toContain("Leo dentist");
  });

  it("allows when the message names a distinguishing word", () => {
    expect(ambiguousTargetError(poppy, pool, "Move Poppy's dentist to Friday", NOW)).toBeNull();
  });

  it("allows when the message names the target's weekday before the new date", () => {
    expect(ambiguousTargetError(poppy, pool, "Move Tuesday's dentist to Friday", NOW)).toBeNull();
  });

  it("does not treat the new weekday as a selector", () => {
    const friPoppy = { ...poppy, start_at: "2037-12-11T15:30:00Z" };
    expect(ambiguousTargetError(friPoppy, [friPoppy, leo], "Move the dentist to Friday", NOW)).toMatch(/Ambiguous/);
  });

  it("ignores past rivals and unrelated titles", () => {
    const pastLeo = { ...leo, start_at: "2037-11-01T16:00:00Z" };
    expect(ambiguousTargetError(poppy, [poppy, pastLeo], "Move the dentist to Friday", NOW)).toBeNull();
    const swim = { id: "cal:swim", title: "Swimming", start_at: "2037-12-09T17:00:00Z" };
    expect(ambiguousTargetError(poppy, [poppy, swim], "Move the dentist to Friday", NOW)).toBeNull();
  });

  it("leaves follow-ups that mention no title word to the model", () => {
    expect(ambiguousTargetError(poppy, pool, "The first one", NOW)).toBeNull();
    expect(ambiguousTargetError(poppy, pool, undefined, NOW)).toBeNull();
  });
});

describe("instanceDateError", () => {
  const swim = {
    id: "cal:swimming",
    title: "Swimming",
    start_at: "2037-11-18T17:00:00.000Z",
    end_at: "2037-11-18T18:00:00.000Z",
    all_day: false,
    timezone: "Europe/London",
    rrule: "FREQ=WEEKLY;BYDAY=WE",
    exdates: [] as string[],
  };

  it("accepts a real occurrence date", () => {
    expect(instanceDateError(swim, "2037-12-09")).toBeNull();
    expect(instanceDateError(swim, "2037-12-09T00:00:00Z")).toBeNull();
  });

  it("rejects the new date passed as the instance", () => {
    const err = instanceDateError(swim, "2037-12-10");
    expect(err).toMatch(/not an occurrence/);
    expect(err).toContain("2037-12-09");
  });

  it("ignores non-recurring events", () => {
    expect(instanceDateError({ ...swim, rrule: null }, "2037-12-10")).toBeNull();
  });
});
