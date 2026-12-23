import { describe, expect, it } from "vitest";
import { answeredUserText, replyForPendingAsk } from "../src/ai/agent";
import { clarificationQuestion } from "../src/ai/tools";

const msg = (id: string, role: "user" | "assistant", text: string, at: string, sender = "u-1") => ({
  id,
  role,
  text,
  created_at: at,
  sender_id: role === "user" ? sender : "kinbrain",
});
const current = { id: "m3", text: "Smith", senderId: "u-1", timestamp: "2037-12-07T10:05:00Z" };

describe("answeredUserText", () => {
  const history = [
    msg("m1", "user", "Nadia is coming to Poppy's party on Saturday at 2", "2037-12-07T10:00:00Z"),
    msg("a1", "assistant", "Which Nadia is coming — Nadia Rowan or Nadia Smith?", "2037-12-07T10:00:10Z"),
  ];

  it("returns the message Kinbrain's question was about", () => {
    expect(answeredUserText(history, current)).toBe("Nadia is coming to Poppy's party on Saturday at 2");
    // The current message may already be in the episode.
    expect(answeredUserText([...history, msg("m3", "user", "Smith", "2037-12-07T10:05:00Z")], current)).toBe(
      "Nadia is coming to Poppy's party on Saturday at 2"
    );
  });

  it("counts Kinbrain's 'if you tell me' reply as an invitation", async () => {
    const { NOT_FOUND_REPLY } = await import("../src/ai/agent");
    const h = [history[0]!, msg("a1", "assistant", NOT_FOUND_REPLY, "2037-12-07T10:00:10Z")];
    expect(answeredUserText(h, current)).toBe("Nadia is coming to Poppy's party on Saturday at 2");
  });

  it("is undefined when Kinbrain didn't ask, asked long ago, or someone else wrote it", () => {
    const told = [history[0]!, msg("a1", "assistant", "Added Poppy's party.", "2037-12-07T10:00:10Z")];
    expect(answeredUserText(told, current)).toBeUndefined();
    expect(answeredUserText(history, { ...current, timestamp: "2037-12-07T11:00:00Z" })).toBeUndefined();
    expect(answeredUserText(history, { ...current, senderId: "u-2" })).toBeUndefined();
    expect(answeredUserText([], current)).toBeUndefined();
    // A new request after "Anything else?" is not an answer.
    expect(answeredUserText(history, { ...current, text: "Also book the haircut for Leo on Friday please" })).toBeUndefined();
  });
});

describe("replyForPendingAsk", () => {
  const ask = { questions: ["Which Nadia do you mean, Nadia Rowan or Nadia Smith?"], writesAt: 0 };

  it("replaces a done-claim when nothing was written after the tool asked", () => {
    expect(replyForPendingAsk("I've scheduled Poppy's party with Nadia.", ask, 0)).toBe(ask.questions[0]);
  });

  it("keeps the model's own question, a later write, or no pending ask", () => {
    expect(replyForPendingAsk("Which Nadia — Rowan or Smith?", ask, 0)).toBe("Which Nadia — Rowan or Smith?");
    expect(replyForPendingAsk("Added it.", ask, 1)).toBe("Added it.");
    expect(replyForPendingAsk("Added it.", undefined, 0)).toBe("Added it.");
  });

  it("words person and time questions plainly", () => {
    expect(clarificationQuestion({ mention: "Nadia", options: ["Nadia Rowan (St Mary's)", "Nadia Smith"] })).toBe(
      "Which Nadia do you mean, Nadia Rowan (St Mary's) or Nadia Smith?"
    );
    expect(clarificationQuestion({ mention: "Dr Patel", options: ["Priya Patel"] })).toBe(
      "Is Dr Patel Priya Patel, or someone new?"
    );
    expect(clarificationQuestion({ mention: "Party", options: [], question: "What time is Party?" })).toBe(
      "What time is Party?"
    );
  });
});

describe("nodeFromLinkId", () => {
  it("names the node as the user wrote it, else from the id", async () => {
    const { nodeFromLinkId } = await import("../src/ai/capture");
    const text = "Leo's starting swimming at Riverside Leisure Centre. His coach is Dan Price, at St Mary's.";
    expect(nodeFromLinkId("person:dan-price", text)).toMatchObject({ type: "Person", label: "Dan Price" });
    expect(nodeFromLinkId("place:riverside-leisure-centre", text)).toMatchObject({ type: "Place", label: "Riverside Leisure Centre" });
    expect(nodeFromLinkId("org:st-marys", text)).toMatchObject({ type: "Organization", label: "St Marys" });
    expect(nodeFromLinkId("person:jo-bloggs", undefined)).toMatchObject({ label: "Jo Bloggs" });
    expect(nodeFromLinkId("person:dad", text)).toBeNull();
    expect(nodeFromLinkId("doc:abc", text)).toBeNull();
    expect(nodeFromLinkId("item:milk", text)).toBeNull();
  });
});

describe("weekends in the date context", () => {
  it("names this weekend and next weekend, from a weekday and from a Sunday", async () => {
    const { buildDateContext } = await import("../src/ai/agent");
    expect(buildDateContext("2037-12-07T12:00:00Z", "Europe/London")).toContain(
      "This weekend: Sat 2037-12-12-Sun 2037-12-13. Next weekend: Sat 2037-12-19-Sun 2037-12-20."
    );
    expect(buildDateContext("2037-12-13T12:00:00Z", "Europe/London")).toContain("This weekend: Sat 2037-12-12-Sun 2037-12-13.");
  });
});

