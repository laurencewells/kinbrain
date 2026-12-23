import { describe, expect, it } from "vitest";
import { linkKnownEntities } from "../src/ai/capture";
import { namesPerson } from "../src/calendar/whose";

// Someone outside the household who shares a member's first name is not that member.
const KNOWN = [{ id: "person:nadia-rowan", type: "Person", label: "Nadia Rowan", props: { nickname: "Nads" } }];
const linked = (title: string, notes = "") =>
  (linkKnownEntities([{ op: "upsert", title, notes, links: [] as Array<{ node_id: string; relation: string }> }], KNOWN, "calendar").ops[0]!.links ?? []).length > 0;

const OTHERS = ["Haircut with Nadia Smith", "Haircut (Nadia Smith)", "Haircut with Nads Smith", "Haircut with Nadia Smith's team", "Haircut with Nadia O’Rowan"];
const HER = [
  "Haircut with Nadia Rowan",
  "Haircut with Nadia",
  "Haircut (Nadia)",
  "Lunch with Nadia Friday",
  "Lunch with Nadia at noon",
  "Nadia Dentist Appointment",
  "Nadia Swimming",
  "Nadia's Dentist",
  "Lunch with Nadia Smith and Nadia Rowan",
];

describe("linkKnownEntities with a shared first name", () => {
  it.each(OTHERS)("%s is someone else", (t) => {
    expect(linked(t)).toBe(false);
    expect(linked("Haircut", t)).toBe(false);
  });
  it.each(HER)("%s is her", (t) => expect(linked(t)).toBe(true));
});

describe("namesPerson with a shared first name", () => {
  it.each(OTHERS.filter((t) => t.includes("Nadia")))("%s is someone else", (t) => expect(namesPerson(t, "Nadia Rowan")).toBe(false));
  it.each(HER)("%s is her", (t) => expect(namesPerson(t, "Nadia Rowan")).toBe(true));
  it("a person known by first name only still matches", () => expect(namesPerson("Haircut with Nadia Smith", "Nadia")).toBe(true));
});
