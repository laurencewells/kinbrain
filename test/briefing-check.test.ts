import { describe, expect, it } from "vitest";
import { checkByCode } from "../src/briefing/check";
import { buildFacts } from "../src/briefing/facts";
import { occ } from "./helpers/briefingOcc";

const TZ = "Europe/London";
const TODAY = "2037-11-11";
const NAMES: Record<string, string> = {
  "person:rebecca": "Rebecca Kendall",
  "person:tilly": "Tilly Kendall",
  "person:matthew": "Matthew Kendall",
};

// F1 judo, F2 PTA (today 6pm, Matthew); F3 hearing test (tomorrow 2:20pm, Rebecca); F4 Spain trip (Tilly, all day 12th–14th).
const facts = buildFacts({
  occurrences: [
    occ({ title: "Spin Class", start_at: "2037-11-11T18:00:00Z", end_at: "2037-11-11T18:45:00Z", location: "JudoCo Central", people: [["person:matthew", "ATTENDS"]] }),
    occ({ title: "PTA Focus Group", start_at: "2037-11-11T18:00:00Z", end_at: "2037-11-11T20:00:00Z", location: "Google Meet", people: [["person:matthew", "ATTENDS"]] }),
    occ({ title: "Adult Hearing Test", start_at: "2037-11-12T14:20:00Z", location: "Clearsound Fernley", people: [["person:rebecca", "ATTENDS"]] }),
    occ({ title: "Spain", start_at: "2037-11-14", end_at: "2037-11-16", people: [["person:tilly", "ATTENDS"]] }),
  ],
  todos: [],
  flags: [{ kind: "clash", text: "Spin Class and PTA Focus Group overlap on 2037-11-11." }],
  household: new Set(Object.keys(NAMES)),
  nameOf: (id) => NAMES[id] ?? id,
  tz: TZ,
});

const ctx = {
  today: TODAY,
  readerId: "person:matthew",
  members: [
    { id: "person:rebecca", names: ["rebecca", "becca"] },
    { id: "person:tilly", names: ["tilly"] },
    { id: "person:matthew", names: ["matthew"] },
  ],
};

const check = (text: string, cites: string[]) => checkByCode({ text, facts: cites }, facts, ctx);

describe("checkByCode", () => {
  it("rejects the 2037-11-11 bullet that pinned Rebecca's hearing test on Tilly", () => {
    const res = check(
      "Tilly has choir on 2037-11-13 ending at 5:45pm (with her lift stopping near the library), but her hearing test in Fernley is unassigned. Who is driving her?",
      ["F3"]
    );
    expect(res.ok).toBe(false);
  });

  it("says why: a person on someone else's entry", () => {
    const res = check("Tilly's hearing test is tomorrow at 2:20pm; who is taking her?", ["F3"]);
    expect(res).toEqual({ ok: false, reason: "Tilly is not on F3" });
  });

  it("passes a correct clash", () => {
    expect(check("Your Spin Class session and the PTA Focus Group both start at 6pm on 2037-11-11; you'll need to move one.", ["F1", "F2"])).toEqual({ ok: true });
    expect(check("Today, your judo session (6–6:45pm) clashes with the PTA call (6–8pm).", ["F1", "F2", "X1"])).toEqual({ ok: true });
  });

  it("knows nicknames, both ways", () => {
    expect(check("Becca's hearing test is tomorrow at 2:20pm in Fernley.", ["F3"])).toEqual({ ok: true });
    const tillyFacts = facts.map((f) => (f.id === "F3" ? { ...f, people: [{ id: "person:tilly", name: "Tilly", role: "attending" as const }] } : f));
    expect(checkByCode({ text: "Becca's hearing test is tomorrow at 2:20pm.", facts: ["F3"] }, tillyFacts, ctx)).toEqual({ ok: false, reason: "Rebecca is not on F3" });
  });

  it("catches a person tied to someone else's entry even when they're on another cited fact", () => {
    expect(check("Tilly is in Spain from 2037-11-14, so her hearing test needs moving.", ["F4", "F3"])).toEqual({
      ok: false,
      reason: "Adult Hearing Test is Rebecca's, not Tilly's",
    });
  });

  it("holds dates to the cited facts", () => {
    expect(check("Rebecca's hearing test on 2037-11-13 needs a lift.", ["F3"])).toEqual({ ok: false, reason: "date 2037-11-13 not on a cited fact" });
    expect(check("Rebecca's hearing test on Friday needs a lift.", ["F3"])).toEqual({ ok: false, reason: "date 2037-11-13 not on a cited fact" });
    expect(check("Tilly is in Spain on 2037-11-15, so plan around her.", ["F4"])).toEqual({ ok: true });
  });

  it("holds times to the cited facts", () => {
    expect(check("Rebecca's hearing test tomorrow is at 3pm.", ["F3"])).toEqual({ ok: false, reason: "time 3pm not on a cited fact" });
  });

  it("needs real citations", () => {
    expect(check("Something is on.", [])).toEqual({ ok: false, reason: "cites nothing" });
    expect(check("Something is on.", ["F9"])).toEqual({ ok: false, reason: "unknown fact F9" });
  });

  it("lets the household profile vouch for a person, never for a day or time", () => {
    expect(check("Tilly may need a lift since her bus doesn't run that late.", ["P"])).toEqual({ ok: true });
    expect(check("Tilly has choir on 2037-11-13.", ["P"])).toEqual({ ok: false, reason: "date 2037-11-13 not on a cited fact" });
  });

  // Final review findings.
  it("C1: 'today' or 'tonight' about tomorrow's entry is a wrong day", () => {
    expect(check("Rebecca's hearing test is today at 2:20pm.", ["F3"])).toEqual({ ok: false, reason: "date 2037-11-11 not on a cited fact" });
    expect(check("Rebecca's hearing test is tonight.", ["F3"])).toEqual({ ok: false, reason: "date 2037-11-11 not on a cited fact" });
  });

  it("C2: 'your' someone else's entry, and 'you' with no reader on the facts", () => {
    expect(check("Your hearing test is tomorrow at 2:20pm, who is covering the dogs?", ["F3"])).toEqual({
      ok: false,
      reason: "Adult Hearing Test is Rebecca's, not yours",
    });
    expect(check("You need to leave for Fernley by 2pm tomorrow.", ["F3"])).toEqual({ ok: false, reason: "you are not on F3" });
    // A question to the reader about a flagged problem is fine.
    expect(check("Rebecca's hearing test tomorrow has no lift yet: can you take her?", ["F3", "X1"])).toEqual({ ok: true });
    expect(checkByCode({ text: "Your judo session clashes with the PTA call today.", facts: ["F1", "F2"] }, facts, { ...ctx, readerId: null })).toEqual({
      ok: false,
      reason: "says 'you' but there is no single reader",
    });
  });

  it("I5: someone tied to another person's entry without a possessive", () => {
    expect(check("Tilly has a hearing test tomorrow at 2:20pm.", ["F3", "F4"])).toEqual({ ok: false, reason: "Adult Hearing Test is Rebecca's, not Tilly's" });
  });

  it("I6: dates must be ISO, and 24-hour times are checked too", () => {
    expect(check("Becca has her hearing test on Fri 13 Nov at 2:20pm.", ["F3"])).toEqual({ ok: false, reason: "date not written as YYYY-MM-DD: Fri 13 Nov" });
    expect(check("Rebecca's hearing test is on the 11th.", ["F3"])).toEqual({ ok: false, reason: "date not written as YYYY-MM-DD: the 11th" });
    expect(check("Rebecca's hearing test tomorrow is at 15:00.", ["F3"])).toEqual({ ok: false, reason: "time 15:00 not on a cited fact" });
    expect(check("Rebecca's hearing test tomorrow is at 14:20.", ["F3"])).toEqual({ ok: true });
    expect(check("Rebecca's hearing test tomorrow is at noon.", ["F3"])).toEqual({ ok: false, reason: "time noon not on a cited fact" });
    // "may" as a verb is not a month.
    expect(check("Rebecca may need a lift to her hearing test tomorrow.", ["F3"])).toEqual({ ok: true });
  });
});
