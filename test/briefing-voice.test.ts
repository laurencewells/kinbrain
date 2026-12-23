import { describe, expect, it } from "vitest";
import { buildFacts } from "../src/briefing/facts";
import type { BriefingFlag } from "../src/briefing/insights";
import { composeCheckedVoice, type VoiceDraft, type VoiceModels } from "../src/briefing/voice";
import { occ } from "./helpers/briefingOcc";

const NAMES: Record<string, string> = {
  "person:rebecca": "Rebecca Kendall",
  "person:tilly": "Tilly Kendall",
  "person:matthew": "Matthew Kendall",
};
const FLAGS: BriefingFlag[] = [{ kind: "clash", text: "Spin Class and PTA Focus Group overlap on 2037-11-11." }];
// F1 judo, F2 PTA (today 6pm), F3 Rebecca's hearing test (tomorrow 2:20pm), X1 the clash.
const facts = buildFacts({
  occurrences: [
    occ({ title: "Spin Class", start_at: "2037-11-11T18:00:00Z", end_at: "2037-11-11T18:45:00Z", people: [["person:matthew", "ATTENDS"]] }),
    occ({ title: "PTA Focus Group", start_at: "2037-11-11T18:00:00Z", end_at: "2037-11-11T20:00:00Z", people: [["person:matthew", "ATTENDS"]] }),
    occ({ title: "Adult Hearing Test", start_at: "2037-11-12T14:20:00Z", location: "Clearsound Fernley", people: [["person:rebecca", "ATTENDS"]] }),
  ],
  todos: [],
  flags: FLAGS,
  household: new Set(Object.keys(NAMES)),
  nameOf: (id) => NAMES[id] ?? id,
  tz: "Europe/London",
});
const input = {
  facts,
  flags: FLAGS,
  profile: "Tilly gets the bus home from choir on Fridays.",
  today: "2037-11-11",
  reader: "Matthew Kendall",
  body: "Today\n• 6–6:45pm Spin Class",
  checkCtx: {
    today: "2037-11-11",
    readerId: "person:matthew",
    members: [
      { id: "person:rebecca", names: ["rebecca", "becca"] },
      { id: "person:tilly", names: ["tilly"] },
      { id: "person:matthew", names: ["matthew"] },
    ],
  },
};

const OPENER = { text: "Busy evening: your judo session and the PTA call both start at 6pm, so one has to move.", facts: ["F1", "F2"] };
const CLASH = { text: "Your Spin Class session clashes with the PTA Focus Group at 6pm today; move one.", facts: ["F1", "F2", "X1"] };
const ROSIE = { text: "Tilly has choir on 2037-11-13 ending at 5:45pm, but her hearing test in Fernley is unassigned.", facts: ["F3"] };

function models(draft: VoiceDraft | (() => Promise<VoiceDraft>), verdict?: (items: string[]) => boolean[] | Promise<never>) {
  const seen: string[] = [];
  const written: string[] = [];
  const m: VoiceModels = {
    write: async ({ system, prompt }) => {
      written.push(`${system}\n${prompt}`);
      return typeof draft === "function" ? draft() : draft;
    },
    check: async ({ prompt }) => {
      seen.push(prompt);
      const items = [...prompt.matchAll(/^(\d+)\. (.+)$/gm)].map((x) => x[2]!);
      const v = verdict ? await verdict(items) : items.map(() => true);
      return v.map((supported, index) => ({ index: index + 1, supported, reason: supported ? "ok" : "not in the facts" }));
    },
  };
  return { m, seen, written };
}

describe("composeCheckedVoice", () => {
  it("passes a backed opener and bullet through", async () => {
    const { m } = models({ opener: OPENER, headsUp: [CLASH] });
    const out = await composeCheckedVoice(input, m);
    expect(out.opener).toBe(OPENER.text);
    expect(out.headsUp).toEqual([`• ${CLASH.text}`]);
    expect(out.rejected).toEqual([]);
  });

  it("drops the Tilly bullet in code and never shows it to the model checker", async () => {
    const { m, seen } = models({ opener: OPENER, headsUp: [CLASH, ROSIE] });
    const out = await composeCheckedVoice(input, m);
    expect(out.headsUp).toEqual([`• ${CLASH.text}`]);
    expect(out.rejected).toEqual([{ text: ROSIE.text, by: "code", reason: "Tilly is not on F3" }]);
    expect(seen.join("\n")).not.toContain("Tilly has choir");
  });

  it("drops what the model checker can't support", async () => {
    const { m } = models({ opener: OPENER, headsUp: [CLASH] }, (items) => items.map((t) => !t.startsWith("Busy")));
    const out = await composeCheckedVoice(input, m);
    expect(out.opener).toBeNull();
    expect(out.rejected).toEqual([{ text: OPENER.text, by: "model", reason: "not in the facts" }]);
  });

  it("falls back to the code flags when no bullet survives", async () => {
    const { m } = models({ opener: null, headsUp: [ROSIE] });
    const out = await composeCheckedVoice(input, m);
    expect(out.headsUp).toEqual([`• ${FLAGS[0]!.text}`]);
  });

  it("still sends when the writer fails or returns nothing", async () => {
    const failed = await composeCheckedVoice(input, models(async () => { throw new Error("timeout"); }).m);
    expect(failed.opener).toBeNull();
    expect(failed.headsUp).toEqual([`• ${FLAGS[0]!.text}`]);
    expect(failed.rejected[0]!.by).toBe("error");
    const empty = await composeCheckedVoice(input, models({} as VoiceDraft).m);
    expect(empty.opener).toBeNull();
    expect(empty.headsUp).toEqual([`• ${FLAGS[0]!.text}`]);
  });

  it("uses nothing from the model when the checker fails (fail closed)", async () => {
    const { m } = models({ opener: OPENER, headsUp: [CLASH] }, () => Promise.reject(new Error("checker down")));
    const out = await composeCheckedVoice(input, m);
    expect(out.opener).toBeNull();
    expect(out.headsUp).toEqual([`• ${FLAGS[0]!.text}`]);
    expect(out.rejected.every((r) => r.by === "error")).toBe(true);
  });

  it("gives the checker only the fact table and the items, not the profile", async () => {
    const { m, seen } = models({ opener: OPENER, headsUp: [CLASH] });
    await composeCheckedVoice(input, m);
    expect(seen[0]).toContain("F3 | 2037-11-12 | 14:20 | Adult Hearing Test");
    expect(seen[0]).not.toContain("bus home from choir");
  });

  it("tells the checker today's date and who 'you' is", async () => {
    const { m, seen } = models({ opener: OPENER, headsUp: [CLASH] });
    await composeCheckedVoice(input, m);
    expect(seen[0]).toContain("Today is 2037-11-11 (Wednesday).");
    expect(seen[0]).toContain('The reader ("you") is Matthew Kendall.');
  });

  it("a household briefing (no reader) is written with names only", async () => {
    const { m, written, seen } = models({ opener: null, headsUp: [CLASH] });
    await composeCheckedVoice({ ...input, reader: null, checkCtx: { ...input.checkCtx, readerId: null } }, m);
    expect(written[0]).toContain('There is no single reader: never write "you"');
    // The clash bullet says "Your ...", so with no reader it's dropped in code.
    expect(seen).toHaveLength(0);
  });
});
