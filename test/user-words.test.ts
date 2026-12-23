import { describe, expect, it } from "vitest";
import { findPersonPhrase, hasClockTime } from "../src/ai/userWords";

const NOW = "2037-12-06T12:00:00Z";
const TZ = "Europe/London";

describe("findPersonPhrase", () => {
  const priya = { label: "Priya Patel" };
  it.each([
    ["Dr Patel wants to see Leo", priya, "Dr Patel"],
    ["Dr. Patel called", priya, "Dr. Patel"],
    ["Nadia is coming", { label: "Nadia Rowan" }, "Nadia"],
    ["Nadia Smith", { label: "Nadia Smith" }, "Nadia Smith"],
    ["Poppy's party", { label: "Poppy Hartley" }, "Poppy"],
    ["Rob's car", { label: "Robin Hartley", props: { nickname: "Rob" } }, "Rob"],
    ["my daughter has swimming", { label: "Poppy Hartley" }, null],
    ["Smith", { label: "Nadia Smith" }, "Smith"],
    ["Natalie", { label: "Nadia Smith" }, null],
    ["Nadia, Tom and Poppy", { label: "Nadia Rowan" }, "Nadia"],
  ] as const)("%s -> %s", (text, person, expected) => {
    expect(findPersonPhrase(text, person)).toBe(expected);
  });
});

describe("hasClockTime", () => {
  it.each([
    "Dentist Tuesday at 3",
    "10am",
    "dentist 15:30 Friday",
    "half 2 on Monday",
    "noon",
    "at midday",
    "quarter past 3",
    "quarter to 4",
    "half past three",
    "at three",
    "nine thirty",
    "at 1530",
    "7.30",
    // Bare 24-hour answers to "What time is X?".
    "0815",
    "1945",
    "Tuesday 1945",
    "they're coming at 1115 on the 9th",
  ])("%s has a time", (t) => {
    expect(hasClockTime(t, NOW, TZ)).toBe(true);
  });
  it.each(["Dentist on Tuesday", "Tuesday morning", "after school Friday", "Football every Thursday", "on the 3rd", "12/12", "in 2037", "12.12.37", "trip in 2038 to Paris", "the 1800 calories a day plan"])("%s has no time", (t) => {
    expect(hasClockTime(t, NOW, TZ)).toBe(false);
  });
});
