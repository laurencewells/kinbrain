import { describe, expect, it } from "vitest";
import { scoreCandidates, type MatchCandidate, type MatchMention } from "../src/graph/matching";

const NOW = "2037-12-06T12:00:00Z";
const c = (id: string, label: string, extra: Partial<MatchCandidate> = {}): MatchCandidate => ({
  id,
  type: id.startsWith("org:") ? "Organization" : id.startsWith("vehicle:") ? "Vehicle" : "Person",
  label,
  props: {},
  ...extra,
});
const person = (label: string, props: Record<string, unknown> = {}): MatchMention => ({ type: "Person", label, props });

const rowan = c("person:nadia-rowan", "Nadia Rowan");
const smith = c("person:nadia-smith", "Nadia Smith");

type Row = [string, MatchMention, MatchCandidate[], string[], "merge" | "ask" | "create", string[]];
const rows: Row[] = [
  ["unique first name merges", person("Nadia"), [rowan], [], "merge", ["person:nadia-rowan"]],
  ["two Nadias ask", person("Nadia"), [rowan, smith], [], "ask", ["person:nadia-rowan", "person:nadia-smith"]],
  [
    "context picks the Nadia",
    person("Nadia"),
    [{ ...rowan, neighborIds: ["org:st-marys"] }, smith],
    ["org:st-marys"],
    "merge",
    ["person:nadia-rowan"],
  ],
  ["title + surname asks", person("Dr Patel"), [c("person:priya-patel", "Priya Patel")], [], "ask", ["person:priya-patel"]],
  ["near-spelt person asks", person("Popy"), [c("person:poppy", "Poppy")], [], "ask", ["person:poppy"]],
  ["business typo merges", { type: "Organization", label: "Sainsbury" }, [c("org:sainsburys", "Sainsburys")], [], "merge", ["org:sainsburys"]],
  ["exact name merges", { type: "Organization", label: "St Mary's" }, [c("org:st-marys", "St Mary's")], [], "merge", ["org:st-marys"]],
  [
    "registration merges",
    { type: "Vehicle", label: "Golf AB19 XYZ" },
    [c("vehicle:golf", "VW Golf", { props: { registration: "AB19XYZ" } })],
    [],
    "merge",
    ["vehicle:golf"],
  ],
  [
    "conflicting phone vetoes",
    person("Dave", { phone: "07700900999" }),
    [c("person:dave", "Dave", { props: { phone: "07700900123" } })],
    [],
    "create",
    [],
  ],
  ["nobody similar creates", person("Grandma Jo"), [c("person:poppy", "Poppy")], [], "create", []],
  ["full name vs first-name-only node asks", person("Nadia Rowan"), [c("person:nadia", "Nadia")], [], "ask", ["person:nadia"]],
  ["family member by first name merges", person("Poppy"), [c("person:poppy-taylor", "Poppy Taylor")], [], "merge", ["person:poppy-taylor"]],
  [
    "alias merges",
    person("Rob"),
    [c("person:robin", "Robin Hartley", { props: { nickname: "Rob" } })],
    [],
    "merge",
    ["person:robin"],
  ],
  ["two Toms ask", person("Tom"), [c("person:tom-a", "Tom Archer"), c("person:tom-b", "Tom Baker")], [], "ask", ["person:tom-a", "person:tom-b"]],
  [
    "distinct_from creates",
    person("Nadia", { distinct_from: "person:nadia-rowan,person:nadia-smith" }),
    [rowan, smith],
    [],
    "create",
    [],
  ],
  ["exact single-word name beats a partial one", person("Nadia"), [c("person:nadia", "Nadia"), smith], [], "merge", ["person:nadia"]],
  [
    "exact org beats its near-spelling",
    { type: "Organization", label: "Hove Park School" },
    [c("org:hove-park", "Hove Park School"), c("org:hove-parks", "Hove Park Schools")],
    [],
    "merge",
    ["org:hove-park"],
  ],
  ["hyphenated first name is not a short name", person("Mary"), [c("person:mary-jane", "Mary-Jane Lee")], [], "create", []],
  ["household member by full name merges", person("Poppy Taylor"), [c("person:poppy", "Poppy", { household: true })], [], "merge", ["person:poppy"]],
  [
    "full name still asks when two household members share it",
    person("Poppy Taylor"),
    [c("person:poppy", "Poppy", { household: true }), c("person:poppy-b", "Poppy", { household: true })],
    [],
    "ask",
    ["person:poppy", "person:poppy-b"],
  ],
  ["nickname of the only one merges", person("Mike"), [c("person:michael-thornton", "Michael Thornton")], [], "merge", ["person:michael-thornton"]],
  ["short nickname node merges", person("Beth"), [c("person:elizabeth", "Elizabeth")], [], "merge", ["person:elizabeth"]],
  ["nickname + same surname merges", person("Mike Thornton"), [c("person:michael-thornton", "Michael Thornton")], [], "merge", ["person:michael-thornton"]],
  ["nickname + different surname creates", person("Mike Smith"), [c("person:michael-thornton", "Michael Thornton")], [], "create", []],
  [
    "nickname with two candidates asks",
    person("Mike"),
    [c("person:michael-thornton", "Michael Thornton"), c("person:michael-lee", "Michael Lee")],
    [],
    "ask",
    ["person:michael-lee", "person:michael-thornton"],
  ],
  ["bare short form asks rather than merges", person("Dan"), [c("person:danielle", "Danielle Smith")], [], "ask", ["person:danielle"]],
  ["Mark is not Mike", person("Mark"), [c("person:mike", "Mike Thornton")], [], "create", []],
  ["accents fold", person("Zoe Smith"), [c("person:zoe", "Zoë Smith")], [], "merge", ["person:zoe"]],
  ["title before a full name merges", person("Dr Raj Patel"), [c("person:raj-patel", "Raj Patel")], [], "merge", ["person:raj-patel"]],
  ["stored title doesn't block a match", person("Raj Patel"), [c("person:raj-patel", "Dr Raj Patel")], [], "merge", ["person:raj-patel"]],
  ["title + surname still asks", person("Mrs Hartley"), [c("person:tessa-hartley", "Tessa Hartley")], [], "ask", ["person:tessa-hartley"]],
  ["middle name of the only one merges", person("Tessa Jane Hartley"), [c("person:tessa-hartley", "Tessa Hartley")], [], "merge", ["person:tessa-hartley"]],
  ["dropped middle name merges", person("Tessa Hartley"), [c("person:tessa-j", "Tessa Jane Hartley")], [], "merge", ["person:tessa-j"]],
  ["middle initial merges", person("Tessa J Hartley"), [c("person:tessa-j", "Tessa Jane Hartley")], [], "merge", ["person:tessa-j"]],
  [
    "a conflicting middle name rules a candidate out",
    person("Tessa Jane Hartley"),
    [c("person:tessa-hartley", "Tessa Hartley"), c("person:tessa-l-hartley", "Tessa Louise Hartley")],
    [],
    "merge",
    ["person:tessa-hartley"],
  ],
  [
    "plain name with two middle-named candidates asks",
    person("Tessa Hartley"),
    [c("person:tessa-j", "Tessa Jane Hartley"), c("person:tessa-l", "Tessa Louise Hartley")],
    [],
    "ask",
    ["person:tessa-j", "person:tessa-l"],
  ],
  [
    "conflicting middle names are never merged",
    person("Tessa Anne Hartley"),
    [c("person:tessa-j", "Tessa Jane Hartley")],
    [],
    "ask",
    ["person:tessa-j"],
  ],
  ["first initial asks", person("J. Smith"), [c("person:john-smith", "John Smith")], [], "ask", ["person:john-smith"]],
  ["one-letter slip asks", person("Jon Smith"), [c("person:john-smith", "John Smith")], [], "ask", ["person:john-smith"]],
  ["one-letter slip on a first name asks", person("Ana"), [c("person:anna-rowan", "Anna Rowan")], [], "ask", ["person:anna-rowan"]],
  ["swapped letter is someone else", person("Don"), [c("person:dan", "Dan Smith")], [], "create", []],
];

describe("scoreCandidates fixed cases", () => {
  it.each(rows)("%s", (_name, mention, candidates, contextIds, decision, ids) => {
    const out = scoreCandidates(mention, candidates, { contextIds, nowIso: NOW });
    expect(out.decision).toBe(decision);
    if (decision === "merge") expect(out.best?.id).toBe(ids[0]);
    if (decision === "ask") expect(out.ranked.map((r) => r.id).sort()).toEqual([...ids].sort());
  });

  it("recent use nudges but never decides alone", () => {
    const out = scoreCandidates(
      person("Nadia"),
      [
        { ...rowan, updated_at: NOW },
        { ...smith, updated_at: "2037-09-01T00:00:00Z" },
      ],
      { contextIds: [], nowIso: NOW }
    );
    expect(out.decision).toBe("ask");
  });
});
