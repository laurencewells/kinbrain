import { describe, it, expect } from "vitest";
import { whoFromWords, decideWhose, selfIsSubject } from "../src/calendar/whose";

describe("whoFromWords", () => {
  it.each([
    ["I'm in London tomorrow", "self"],
    ["my dentist on Tuesday at 3pm", "self"],
    ["We're at Grandma's Sunday", "we"],
    ["whole family to the zoo Saturday", "family"],
    ["I'm taking everyone to the zoo", "family"],
    ["dentist Tuesday 3pm", "none"],
    ["Ella has swimming Monday", "none"],
    ["Imogen's party", "none"],
  ])("%s -> %s", (t, w) => expect(whoFromWords(t)).toBe(w));
});

describe("decideWhose", () => {
  it("self links the sender", () => expect(decideWhose({ words: "self", hasPersonLink: false, senderKnown: true })).toBe("link-sender"));
  it("self with unknown sender keeps", () => expect(decideWhose({ words: "self", hasPersonLink: false, senderKnown: false })).toBe("keep"));
  it("family is shared", () => expect(decideWhose({ words: "family", hasPersonLink: true, senderKnown: true })).toBe("shared"));
  it("we alone asks", () => expect(decideWhose({ words: "we", hasPersonLink: false, senderKnown: true })).toBe("ask"));
  it("we with Ella adds the sender", () => expect(decideWhose({ words: "we", hasPersonLink: true, senderKnown: true })).toBe("link-sender"));
  it("nobody asks", () => expect(decideWhose({ words: "none", hasPersonLink: false, senderKnown: true })).toBe("ask"));
  it("named person keeps", () => expect(decideWhose({ words: "none", hasPersonLink: true, senderKnown: true })).toBe("keep"));
});

describe("review fixes: words", () => {
  it.each([
    ["Family dinner Sunday", "family"],
    ["our family BBQ Saturday", "family"],
    ["US visa appointment Tuesday", "none"],
  ])("%s -> %s", (t, w) => expect(whoFromWords(t)).toBe(w));
});

describe("selfIsSubject", () => {
  it.each([
    ["I'm taking Poppy to swimming Monday at 5pm", true],
    ["Me and Poppy at the dentist Tuesday", true],
    ["I've got Poppy's parents evening Thursday", true],
    ["Can I add Poppy's dentist Tuesday at 3pm?", false],
    ["Put Leo's football in my calendar", false],
    ["My son Leo has football Saturday at 10", false],
    ["Remind me Poppy has a party Saturday", false],
    ["I need to add Poppy's dentist Tuesday", false],
  ])("%s -> %s", (t, want) => expect(selfIsSubject(t)).toBe(want));
});
