import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import type { KinbrainEnv } from "../src/env";
import { buildGardenerPrompt, type GardenerOutput } from "../src/graph/gardener";

const testEnv: KinbrainEnv = env;

afterEach(async () => {
  await reset();
});

async function seed(name: string) {
  const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(name));
  await stub.commitMutation({
    nodes: [
      { id: "person:robin-hartley", type: "Person", label: "Robin Hartley" },
      { id: "person:nadia", type: "Person", label: "Nadia", props: { role: "Partner" } },
      { id: "person:nadia-rowan", type: "Person", label: "Nadia Rowan", props: { email: "nadia@example.com" } },
      { id: "pet:bramble", type: "Pet", label: "Bramble" },
      { id: "org:northfield-energy", type: "Organization", label: "Northfield Energy" },
    ],
    edges: [],
  });
  await stub.upsertCalendarEvent({
    id: "cal:yoga",
    kind: "event",
    title: "Yoga (PeakJudo)",
    start_at: "2037-11-08T09:30:00Z",
    location: "PeakJudoHQ",
    timezone: "Europe/London",
  });
  await stub.upsertProfile("household", "Robin and Nadia live at 12 Orchard Lane, Millbrook with dogs Bramble and Pepper.", "test");
  return stub;
}

const proposal: GardenerOutput = {
  add_nodes: [
    { id: "org:peak-fitness", type: "Organization", label: "PeakJudo", attributes: [], evidence: "calendar: Yoga (PeakJudo)" },
    { id: "place:home", type: "Place", label: "Home", attributes: [{ key: "address", value: "12 Orchard Lane, Millbrook" }], evidence: "profile" },
    { id: "pet:pepper", type: "Pet", label: "Pepper", attributes: [], evidence: "profile" },
    { id: "pet:bramble-dog", type: "Pet", label: "Bramble", attributes: [], evidence: "profile (already exists)" },
  ],
  add_edges: [
    { source_id: "person:robin-hartley", target_id: "pet:bramble-dog", relation: "OWNS", evidence: "profile" },
    { source_id: "person:robin-hartley", target_id: "pet:pepper", relation: "OWNS", evidence: "profile" },
    { source_id: "place:home", target_id: "person:robin-hartley", relation: "LIVES_AT", evidence: "profile (backwards)" },
    { source_id: "person:robin-hartley", target_id: "org:ghost", relation: "WORKS_AT", evidence: "invented" },
    { source_id: "pet:bramble", target_id: "person:nadia", relation: "PARENT_OF", evidence: "nonsense" },
  ],
  merges: [
    { keep_id: "person:nadia-rowan", merge_id: "person:nadia", reason: "Flight booking names Natalie Rowan; same partner." },
    { keep_id: "person:nadia", merge_id: "pet:bramble", reason: "wrong types" },
  ],
  questions: ["What is the dentist practice called?"],
};

describe("graph gardener", () => {
  it("prompts with the graph, calendar text and profile", async () => {
    const stub = await seed("gardener-prompt");
    const ctx = await stub.gatherGardenerContext("2037-11-07T08:00:00Z");
    const prompt = buildGardenerPrompt(ctx);
    expect(prompt).toContain('person:nadia-rowan (Person) "Nadia Rowan"');
    expect(prompt).toContain('"Yoga (PeakJudo)" @ PeakJudoHQ');
    expect(prompt).toContain("12 Orchard Lane");
  });

  it("applies additions silently and stages only merges for Confirm", async () => {
    const stub = await seed("gardener-stage");
    const { plan, applied, stagedActions } = await stub.applyGardenerOutput(proposal, { nowIso: "2037-11-07T08:00:00Z" });

    expect(plan.nodes.map((n) => n.id).sort()).toEqual(["org:peak-fitness", "pet:pepper", "place:home"]);
    const edges = plan.edges.map((e) => `${e.source_id} ${e.relation} ${e.target_id}`).sort();
    expect(edges).toEqual([
      "person:robin-hartley LIVES_AT place:home",
      "person:robin-hartley OWNS pet:bramble",
      "person:robin-hartley OWNS pet:pepper",
    ]);
    expect(plan.merges).toHaveLength(1);
    expect(plan.dropped.join(" | ")).toContain("org:ghost");

    // Additions land straight away, with no card.
    expect(applied).toMatchObject({ nodes: 3, edges: 3 });
    expect((await stub.getNodeById("pet:pepper"))?.label).toBe("Pepper");
    const snapshot = await stub.getGraphSnapshot();
    const live = snapshot.edges.map((e) => `${e.source_id} ${e.relation} ${e.target_id}`);
    expect(live).toContain("person:robin-hartley OWNS pet:bramble");
    expect(live).toContain("person:robin-hartley LIVES_AT place:home");

    // Only the merge asks, in plain words; questions no longer ride on the card.
    expect(stagedActions).toHaveLength(1);
    const card = stagedActions[0]!.payload.summary;
    expect(card).toContain('Are "Nadia" and "Nadia Rowan" the same person?');
    expect(card).not.toContain("What is the dentist practice called?");
    expect(card).not.toContain("fill the gaps");
    expect(card).not.toMatch(/graph|node|edge/i);
    await stub.confirmStagedAction(stagedActions[0]!.id);
    const after = await stub.getGraphSnapshot();
    expect(after.nodes.find((n) => n.id === "person:nadia" && !n.props.archived)).toBeUndefined();
  });

  it("silentOnly applies additions but stages nothing", async () => {
    const stub = await seed("gardener-silent");
    const { applied, stagedActions } = await stub.applyGardenerOutput(proposal, {
      nowIso: "2037-11-07T08:00:00Z",
      silentOnly: true,
    });
    expect(applied.nodes).toBe(3);
    expect(stagedActions).toHaveLength(0);
    expect(await stub.getNodeById("person:nadia")).not.toBeNull();
  });

  it("stages nothing when there is nothing new", async () => {
    const stub = await seed("gardener-empty");
    const { stagedActions } = await stub.applyGardenerOutput(
      { add_nodes: [], add_edges: [], merges: [], questions: [] },
      { nowIso: "2037-11-07T08:00:00Z" }
    );
    expect(stagedActions).toHaveLength(0);
  });
});

describe("gardener respects distinct_from", () => {
  it("never plans a merge of two nodes the user said are different", async () => {
    const { planGardenerChanges } = await import("../src/graph/gardener");
    const plan = planGardenerChanges(
      { add_nodes: [], add_edges: [], merges: [{ keep_id: "person:nadia-rowan", merge_id: "person:nadia", reason: "same Nadia" }], questions: [] } as never,
      {
        today: "2037-11-08",
        nodes: [
          { id: "person:nadia", type: "Person", label: "Nadia", props: { distinct_from: "person:nadia-rowan" } },
          { id: "person:nadia-rowan", type: "Person", label: "Nadia Rowan", props: {} },
        ],
        edges: [],
        calendar: [],
        todos: [],
        profile: null,
        summaries: [],
      }
    );
    expect(plan.merges).toHaveLength(0);
  });
});

describe("gardener reuses people by nickname", () => {
  const ctx = (nodes: Array<{ id: string; type: "Person"; label: string; props: Record<string, string> }>) => ({
    today: "2037-11-08",
    nodes,
    edges: [],
    calendar: [],
    todos: [],
    profile: null,
    summaries: [],
  });
  const add = (id: string, label: string) => ({ id, type: "Person", label, attributes: [], evidence: "chat" });

  it("folds a nickname into the one person it fits", async () => {
    const { planGardenerChanges } = await import("../src/graph/gardener");
    const plan = planGardenerChanges(
      {
        add_nodes: [add("person:mike", "Mike")],
        add_edges: [{ source_id: "person:mike", relation: "SIBLING_OF", target_id: "person:beth", evidence: "chat" }],
        merges: [],
        questions: [],
      } as never,
      ctx([
        { id: "person:michael-thornton", type: "Person", label: "Michael Thornton", props: {} },
        { id: "person:beth", type: "Person", label: "Beth", props: {} },
      ])
    );
    expect(plan.nodes).toHaveLength(0);
    expect(plan.edges.map((e) => [e.source_id, e.target_id])).toEqual([["person:michael-thornton", "person:beth"]]);
  });

  it("leaves out a person who might be one of several", async () => {
    const { planGardenerChanges } = await import("../src/graph/gardener");
    const plan = planGardenerChanges(
      { add_nodes: [add("person:mike", "Mike")], add_edges: [], merges: [], questions: [] } as never,
      ctx([
        { id: "person:michael-thornton", type: "Person", label: "Michael Thornton", props: {} },
        { id: "person:michael-lee", type: "Person", label: "Michael Lee", props: {} },
      ])
    );
    expect(plan.nodes).toHaveLength(0);
    expect(plan.dropped.join(" ")).toContain("might be");
  });
});
