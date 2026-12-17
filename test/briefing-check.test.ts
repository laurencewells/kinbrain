import { describe, expect, it } from "vitest";
import { checkByCode } from "../src/briefing/check";
import { buildFacts } from "../src/briefing/facts";
import { occ } from "./helpers/briefingOcc";

const TZ = "Europe/London";
const TODAY = "2026-12-09";
const NAMES: Record<string, string> = {
  "person:rebecca": "Rebecca Kendall",
  "person:rosie": "Rosie Kendall",
  "person:matthew": "Matthew Kendall",
};

// F1 gym, F2 PTA (today 6pm, Matthew); F3 eye test (tomorrow 2:20pm, Rebecca); F4 Spain trip (Rosie, all day 12th–14th).
const facts = buildFacts({
  occurrences: [
    occ({ title: "Functional Strength", start_at: "2026-12-09T18:00:00Z", end_at: "2026-12-09T18:45:00Z", location: "GymCo Central", people: [["person:matthew", "ATTENDS"]] }),
    occ({ title: "PTA Focus Group", start_at: "2026-12-09T18:00:00Z", end_at: "2026-12-09T20:00:00Z", location: "Microsoft Teams", people: [["person:matthew", "ATTENDS"]] }),
    occ({ title: "Adult Eye Test", start_at: "2026-12-10T14:20:00Z", location: "Specsavers Ashby", people: [["person:rebecca", "ATTENDS"]] }),
    occ({ title: "Spain", start_at: "2026-12-12", end_at: "2026-12-14", people: [["person:rosie", "ATTENDS"]] }),
  ],
  todos: [],
  flags: [{ kind: "clash", text: "Functional Strength and PTA Focus Group overlap on 2026-12-09." }],
  household: new Set(Object.keys(NAMES)),
  nameOf: (id) => NAMES[id] ?? id,
  tz: TZ,
});

const ctx = {
  today: TODAY,
  readerId: "person:matthew",
  members: [
    { id: "person:rebecca", names: ["rebecca", "becca"] },
    { id: "person:rosie", names: ["rosie"] },
    { id: "person:matthew", names: ["matthew"] },
  ],
};

const check = (text: string, cites: string[]) => checkByCode({ text, facts: cites }, facts, ctx);

describe("checkByCode", () => {
  it("rejects the 2026-12-09 bullet that pinned Rebecca's eye test on Rosie", () => {
    const res = check(
      "Rosie has college on 2026-12-11 ending at 6:30pm (with her bus stopping near the gym), but her eye test in Ashby is unassigned. Who is driving her?",
      ["F3"]
    );
    expect(res.ok).toBe(false);
  });

  it("says why: a person on someone else's entry", () => {
    const res = check("Rosie's eye test is tomorrow at 2:20pm; who is taking her?", ["F3"]);
    expect(res).toEqual({ ok: false, reason: "Rosie is not on F3" });
  });

  it("passes a correct clash", () => {
    expect(check("Your Functional Strength session and the PTA Focus Group both start at 6pm on 2026-12-09; you'll need to move one.", ["F1", "F2"])).toEqual({ ok: true });
    expect(check("Today, your gym session (6–6:45pm) clashes with the PTA call (6–8pm).", ["F1", "F2", "X1"])).toEqual({ ok: true });
  });

  it("knows nicknames, both ways", () => {
    expect(check("Becca's eye test is tomorrow at 2:20pm in Ashby.", ["F3"])).toEqual({ ok: true });
    const rosieFacts = facts.map((f) => (f.id === "F3" ? { ...f, people: [{ id: "person:rosie", name: "Rosie", role: "attending" as const }] } : f));
    expect(checkByCode({ text: "Becca's eye test is tomorrow at 2:20pm.", facts: ["F3"] }, rosieFacts, ctx)).toEqual({ ok: false, reason: "Rebecca is not on F3" });
  });

  it("catches a person tied to someone else's entry even when they're on another cited fact", () => {
    expect(check("Rosie is in Spain from 2026-12-12, so her eye test needs moving.", ["F4", "F3"])).toEqual({
      ok: false,
      reason: "Adult Eye Test is Rebecca's, not Rosie's",
    });
  });

  it("holds dates to the cited facts", () => {
    expect(check("Rebecca's eye test on 2026-12-11 needs a lift.", ["F3"])).toEqual({ ok: false, reason: "date 2026-12-11 not on a cited fact" });
    expect(check("Rebecca's eye test on Friday needs a lift.", ["F3"])).toEqual({ ok: false, reason: "date 2026-12-11 not on a cited fact" });
    expect(check("Rosie is in Spain on 2026-12-13, so plan around her.", ["F4"])).toEqual({ ok: true });
  });

  it("holds times to the cited facts", () => {
    expect(check("Rebecca's eye test tomorrow is at 3pm.", ["F3"])).toEqual({ ok: false, reason: "time 3pm not on a cited fact" });
  });

  it("needs real citations", () => {
    expect(check("Something is on.", [])).toEqual({ ok: false, reason: "cites nothing" });
    expect(check("Something is on.", ["F9"])).toEqual({ ok: false, reason: "unknown fact F9" });
  });

  it("lets the household profile vouch for a person, never for a day or time", () => {
    expect(check("Rosie may need a lift since her bus doesn't run that late.", ["P"])).toEqual({ ok: true });
    expect(check("Rosie has college on 2026-12-11.", ["P"])).toEqual({ ok: false, reason: "date 2026-12-11 not on a cited fact" });
  });

  // Final review findings.
  it("C1: 'today' or 'tonight' about tomorrow's entry is a wrong day", () => {
    expect(check("Rebecca's eye test is today at 2:20pm.", ["F3"])).toEqual({ ok: false, reason: "date 2026-12-09 not on a cited fact" });
    expect(check("Rebecca's eye test is tonight.", ["F3"])).toEqual({ ok: false, reason: "date 2026-12-09 not on a cited fact" });
  });

  it("C2: 'your' someone else's entry, and 'you' with no reader on the facts", () => {
    expect(check("Your eye test is tomorrow at 2:20pm, who is covering the dogs?", ["F3"])).toEqual({
      ok: false,
      reason: "Adult Eye Test is Rebecca's, not yours",
    });
    expect(check("You need to leave for Ashby by 2pm tomorrow.", ["F3"])).toEqual({ ok: false, reason: "you are not on F3" });
    // A question to the reader about a flagged problem is fine.
    expect(check("Rebecca's eye test tomorrow has no lift yet: can you take her?", ["F3", "X1"])).toEqual({ ok: true });
    expect(checkByCode({ text: "Your gym session clashes with the PTA call today.", facts: ["F1", "F2"] }, facts, { ...ctx, readerId: null })).toEqual({
      ok: false,
      reason: "says 'you' but there is no single reader",
    });
  });

  it("I5: someone tied to another person's entry without a possessive", () => {
    expect(check("Rosie has an eye test tomorrow at 2:20pm.", ["F3", "F4"])).toEqual({ ok: false, reason: "Adult Eye Test is Rebecca's, not Rosie's" });
  });

  it("I6: dates must be ISO, and 24-hour times are checked too", () => {
    expect(check("Becca has her eye test on Fri 11 Dec at 2:20pm.", ["F3"])).toEqual({ ok: false, reason: "date not written as YYYY-MM-DD: Fri 11 Dec" });
    expect(check("Rebecca's eye test is on the 11th.", ["F3"])).toEqual({ ok: false, reason: "date not written as YYYY-MM-DD: the 11th" });
    expect(check("Rebecca's eye test tomorrow is at 15:00.", ["F3"])).toEqual({ ok: false, reason: "time 15:00 not on a cited fact" });
    expect(check("Rebecca's eye test tomorrow is at 14:20.", ["F3"])).toEqual({ ok: true });
    expect(check("Rebecca's eye test tomorrow is at noon.", ["F3"])).toEqual({ ok: false, reason: "time noon not on a cited fact" });
    // "may" as a verb is not a month.
    expect(check("Rebecca may need a lift to her eye test tomorrow.", ["F3"])).toEqual({ ok: true });
  });
});
