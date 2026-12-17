import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import type { KinbrainEnv } from "../src/env";
import { checkEdgeTypes } from "../src/graph/edgeRules";
import { edgeProblems } from "../src/ai/nodeReuse";

const testEnv: KinbrainEnv = env;

afterEach(async () => {
  await reset();
});

describe("graph edge guard", () => {
  it("knows which way relations go", () => {
    expect(checkEdgeTypes("Account", "Organization", "BILLED_BY")).toBe("ok");
    expect(checkEdgeTypes("Organization", "Account", "BILLED_BY")).toBe("reversed");
    expect(checkEdgeTypes("Person", "Organization", "WORKS_AT")).toBe("ok");
    expect(checkEdgeTypes("Pet", "Person", "PARENT_OF")).toBe("invalid");
    expect(checkEdgeTypes("Project", "Person", "PART_OF")).toBe("reversed");
    expect(checkEdgeTypes("Person", "Document", "RELATED_TO")).toBe("ok");
  });

  it("drops dangling edges and flips backwards ones on commit", async () => {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("edge-guard-1"));
    await stub.commitMutation({
      nodes: [
        { id: "person:robin", type: "Person", label: "Robin" },
        { id: "vehicle:ap65rsx", type: "Vehicle", label: "AP65RSX" },
        { id: "org:certas", type: "Organization", label: "Certas Energy" },
        { id: "account:oil", type: "Account", label: "Heating oil account" },
      ],
      edges: [
        { source_id: "person:robin", target_id: "asset:ap65rsx", relation: "OWNS" },
        { source_id: "org:certas", target_id: "account:oil", relation: "BILLED_BY" },
        { source_id: "person:robin", target_id: "vehicle:ap65rsx", relation: "OWNS" },
      ],
    });
    const snapshot = await stub.getGraphSnapshot();
    const edges = snapshot.edges.map((e) => `${e.source_id} ${e.relation} ${e.target_id}`).sort();
    expect(edges).toEqual([
      "account:oil BILLED_BY org:certas",
      "person:robin OWNS vehicle:ap65rsx",
    ]);
  });

  it("tells the model about a wrong id, with a suggestion", async () => {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("edge-guard-2"));
    await stub.commitMutation({
      nodes: [
        { id: "person:robin", type: "Person", label: "Robin" },
        { id: "vehicle:ap65rsx", type: "Vehicle", label: "AP65RSX" },
        { id: "pet:bramble", type: "Pet", label: "Bramble" },
      ],
      edges: [],
    });
    const dangling = await edgeProblems(stub, [], [
      { source_id: "person:robin", target_id: "asset:ap65rsx", relation: "OWNS" },
    ]);
    expect(dangling).toContain('Did you mean "vehicle:ap65rsx"?');

    const wrongTypes = await edgeProblems(stub, [], [
      { source_id: "pet:bramble", target_id: "person:robin", relation: "PARENT_OF" },
    ]);
    expect(wrongTypes).toContain("PARENT_OF cannot join a Pet to a Person");

    expect(
      await edgeProblems(stub, [{ id: "place:home", type: "Place" }], [
        { source_id: "person:robin", target_id: "place:home", relation: "LIVES_AT" },
      ])
    ).toBeNull();
  });
});
