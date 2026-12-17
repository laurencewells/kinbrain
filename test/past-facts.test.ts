import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { buildGraphShellTools, type AgentToolState } from "../src/ai/tools";
import type { KinbrainEnv } from "../src/env";
import { markPastFacts } from "../src/graph/pastFacts";

const TODAY = "2026-12-06";
type E = { source_id: string; target_id: string; relation: string; props?: Record<string, unknown> };
const edge = (target_id: string, relation = "ENROLLED_AT", props?: Record<string, unknown>): E => ({
  source_id: "person:poppy",
  target_id,
  relation,
  ...(props ? { props } : {}),
});
const ended = (edges: E[]) => edges.filter((e) => e.props?.valid_until).map((e) => e.target_id);

describe("facts the user said are in the past", () => {
  const nodes = [{ id: "org:oakwood-primary", label: "Oakwood Primary" }];

  it("'used to go to Oakwood' is history; Riverside, named after 'moved', stays current", () => {
    const out = markPastFacts(
      [edge("org:oakwood-primary"), edge("org:riverside")],
      nodes,
      "Poppy used to go to Oakwood Primary before she moved to Riverside. She still misses her friends there.",
      TODAY
    );
    expect(ended(out)).toEqual(["org:oakwood-primary"]);
    expect(out[0]!.props).toMatchObject({ valid_until: TODAY });
  });

  it("present tense is left alone", () => {
    expect(ended(markPastFacts([edge("org:oakwood-primary")], nodes, "Poppy goes to Oakwood Primary", TODAY))).toEqual([]);
  });

  it("old home ends, new home after 'now' stays current (short words like Elm/Oak count)", () => {
    const out = markPastFacts(
      [edge("place:4-elm-close", "LIVES_AT"), edge("place:12-oak-road", "LIVES_AT")],
      [{ id: "place:4-elm-close", label: "4 Elm Close" }, { id: "place:12-oak-road", label: "12 Oak Road" }],
      "We used to live at 4 Elm Close, now we're at 12 Oak Road",
      TODAY
    );
    expect(ended(out)).toEqual(["place:4-elm-close"]);
  });

  it("a comma ends the past clause", () => {
    const out = markPastFacts(
      [edge("vehicle:corsa", "OWNS"), edge("vehicle:niro", "OWNS")],
      [{ id: "vehicle:corsa", label: "Silver Corsa" }, { id: "vehicle:niro", label: "Kia Niro" }],
      "Sam used to drive the Corsa, she's got a Niro",
      TODAY
    );
    expect(ended(out)).toEqual(["vehicle:corsa"]);
  });

  it("other past cues: previously, formerly, her old", () => {
    for (const text of ["Poppy previously attended Oakwood", "She was formerly at Oakwood", "Her old school was Oakwood"]) {
      expect(ended(markPastFacts([edge("org:oakwood-primary")], nodes, text, TODAY)), text).toEqual(["org:oakwood-primary"]);
    }
  });

  it("keeps dates the model already gave, ignores structural relations and missing text", () => {
    const given = markPastFacts([edge("org:oakwood-primary", "ENROLLED_AT", { valid_until: "2024-07-20" })], nodes, "Poppy used to go to Oakwood", TODAY);
    expect(given[0]!.props).toEqual({ valid_until: "2024-07-20" });
    expect(ended(markPastFacts([edge("org:oakwood-primary", "MENTIONS")], nodes, "Poppy used to go to Oakwood", TODAY))).toEqual([]);
    expect(ended(markPastFacts([edge("org:oakwood-primary")], nodes, undefined, TODAY))).toEqual([]);
  });
});

describe("remember with a past fact (the fact-past-mention eval failure)", () => {
  afterEach(async () => {
    await reset();
  });

  it("'Poppy used to go to Oakwood' keeps Riverside current and records Oakwood as history", async () => {
    const testEnv: KinbrainEnv = env;
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("past-fact-remember"));
    await stub.commitMutation({
      nodes: [
        { id: "person:poppy", type: "Person", label: "Poppy" },
        { id: "org:riverside", type: "Organization", label: "Riverside Primary School" },
      ],
      edges: [{ source_id: "person:poppy", target_id: "org:riverside", relation: "ENROLLED_AT", props: { valid_from: "2025-09-01" } }],
    });
    const state: AgentToolState = { stagedProposals: [], committedLowStakes: [], toolCallsUsed: [], multimodalDocReads: 0 };
    const tools = buildGraphShellTools({
      familyId: "past-fact-remember",
      stub,
      env: testEnv,
      messageId: "m-1",
      senderId: "u-1",
      senderName: "Robin",
      timestamp: "2026-12-06T09:00:00Z",
      userText: "Poppy used to go to Oakwood Primary before she moved to Riverside. She still misses her friends there.",
      state,
    });
    // What the model sent in the eval: Oakwood as a plain, current enrolment.
    await tools.remember.execute!(
      {
        summary: "Poppy used to attend Oakwood Primary",
        nodes: [{ id: "org:oakwood-primary", type: "Organization", label: "Oakwood Primary", attributes: [] }],
        edges: [{ source_id: "person:poppy", target_id: "org:oakwood-primary", relation: "ENROLLED_AT", attributes: [] }],
      },
      { toolCallId: "tc", messages: [], context: {} }
    );
    const edges = (await stub.getGraphSnapshot()).edges.filter((e) => e.relation === "ENROLLED_AT");
    const props = (id: string) => edges.find((e) => e.target_id === id)?.props ?? {};
    expect(props("org:riverside").valid_until).toBeUndefined();
    expect(props("org:oakwood-primary").valid_until).toBe("2026-12-06");
  });
});
