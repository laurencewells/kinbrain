import { describe, expect, it } from "vitest";
import { areNicknames, foldAccents, givenNameRelation, isShortGivenName, middleNamesAgree } from "../src/graph/names";

describe("given-name equivalence", () => {
  it.each([
    ["Jake", "Jacob"],
    ["Jess", "Jessica"],
    ["Bob", "Robert"],
    ["Kate", "Katherine"],
    ["Steph", "Stephanie"],
    ["Bill", "William"],
    ["Peggy", "Margaret"],
  ])("%s is a nickname of %s", (a, b) => {
    expect(areNicknames(a, b)).toBe(true);
    expect(areNicknames(b, a)).toBe(true);
  });

  it.each([
    ["Jack", "Jake"],
    ["Liz", "Beth"],
    ["Alexander", "Alexandra"],
    ["John", "Jonathan"],
    ["constructor", "toString"],
  ])("%s and %s are not nicknames of each other", (a, b) => {
    expect(areNicknames(a, b)).toBe(false);
  });

  it("short forms need 3+ letters and stop at a hyphen", () => {
    expect(isShortGivenName("Jess", "Jessamy")).toBe(true);
    expect(isShortGivenName("Jo", "Joanne")).toBe(false);
    expect(isShortGivenName("Mary", "Mary-Jane")).toBe(false);
    expect(isShortGivenName("Ana", "Anna")).toBe(false);
  });

  it("relates names and folds accents", () => {
    expect(foldAccents("Zoë Renée")).toBe("Zoe Renee");
    expect(givenNameRelation("Zoë", "Zoe")).toBe("same");
    expect(givenNameRelation("Jake", "Jacob")).toBe("nickname");
    expect(givenNameRelation("Dan", "Danielle")).toBe("short");
    expect(givenNameRelation("Jake", "Jack")).toBeNull();
    expect(givenNameRelation("Jon", "John")).toBe("spelling");
    expect(givenNameRelation("Philip", "Phillip")).toBe("spelling");
    expect(givenNameRelation("Dan", "Don")).toBeNull();
    expect(givenNameRelation("J", "John")).toBe("initial");
  });

  it("middle names agree when one side has none or they match by initial", () => {
    expect(middleNamesAgree([], ["jane"])).toBe(true);
    expect(middleNamesAgree(["j"], ["jane"])).toBe(true);
    expect(middleNamesAgree(["anne"], ["jane"])).toBe(false);
  });
});
