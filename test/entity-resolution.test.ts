import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { reuseExistingNodes } from "../src/ai/nodeReuse";
import { identifierEvidence } from "../src/graph/resolution";
import { labelsAreTypos } from "../src/graph/hygiene";
import type { KinbrainEnv } from "../src/env";

const testEnv: KinbrainEnv = env;

afterEach(async () => {
  await reset();
});

describe("identifier evidence", () => {
  it("matches identifiers across formats and spots conflicts", () => {
    const a = { type: "Person", label: "Mum", props: { phone: "+44 7700 900123" } };
    expect(identifierEvidence(a, { type: "Person", label: "Tessa Hartley", props: { mobile: "07700900123" } })).toEqual({
      verdict: "same",
      kind: "phone",
    });
    expect(identifierEvidence(a, { type: "Person", label: "Mum", props: { phone: "07700900999" } })).toEqual({
      verdict: "different",
      kind: "phone",
    });
    // Same email outweighs a changed phone.
    expect(
      identifierEvidence(
        { type: "Person", label: "Nadia", props: { email: "J@x.example", phone: "07700900111" } },
        { type: "Person", label: "Nadia G", props: { email: "j@x.example", phone: "07700900222" } }
      )?.verdict
    ).toBe("same");
    expect(identifierEvidence({ type: "Vehicle", label: "Golf AB19 XYZ" }, { type: "Vehicle", label: "Car", props: { registration: "ab19xyz" } })?.verdict).toBe("same");
  });

  it("treats clear spelling slips as typos, not near names or numbered things", () => {
    expect(labelsAreTypos("Sainsburys", "Sainsbury's")).toBe(true);
    expect(labelsAreTypos("Riverside Leisure Centre", "Riverside Leisure Center")).toBe(true);
    expect(labelsAreTypos("Oakwood Primary", "Oakwood Academy")).toBe(false);
    expect(labelsAreTypos("Bus route 12", "Bus route 14")).toBe(false);
    expect(labelsAreTypos("Smith Plumbing", "Smyth Plumbing")).toBe(false);
  });
});

describe("reuse at write time", () => {
  it("merges on identifiers and typos, never on conflicting identifiers or person look-alikes", async () => {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("resolution-reuse"));
    await stub.commitMutation({
      nodes: [
        { id: "person:tessa-hartley", type: "Person", label: "Tessa Hartley", props: { email: "tessa@example.com" } },
        { id: "person:dave", type: "Person", label: "Dave", props: { phone: "07700900123" } },
        { id: "person:nadia-rowan", type: "Person", label: "Nadia Rowan" },
        { id: "place:riverside", type: "Place", label: "Riverside Leisure Centre" },
      ],
      edges: [],
    });
    const out = await reuseExistingNodes(
      stub,
      [
        { id: "person:mum", type: "Person", label: "Mum", props: { email: "Tessa@example.com" } },
        { id: "person:dave-2", type: "Person", label: "Dave", props: { phone: "07700900999" } },
        { id: "person:nadia-rowen", type: "Person", label: "Nadia Rowen", props: {} },
        { id: "place:riverside-center", type: "Place", label: "Riverside Leisure Center", props: {} },
      ],
      []
    );
    expect(out.nodes.map((n) => n.id)).toEqual(["person:tessa-hartley", "person:dave-2", "person:nadia-rowen", "place:riverside"]);
  });
});

describe("scored reuse", () => {
  async function twoNadias(name: string) {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(name));
    await stub.commitMutation({
      nodes: [
        { id: "person:nadia-rowan", type: "Person", label: "Nadia Rowan" },
        { id: "person:nadia-smith", type: "Person", label: "Nadia Smith" },
        { id: "org:st-marys", type: "Organization", label: "St Mary's" },
      ],
      edges: [{ source_id: "person:nadia-rowan", target_id: "org:st-marys", relation: "ENROLLED_AT" }],
    });
    return stub;
  }

  it("reports two Nadias as unclear with hints", async () => {
    const stub = await twoNadias("scored-two-nadia");
    const out = await reuseExistingNodes(stub, [{ id: "person:nadia", type: "Person", label: "Nadia" }], []);
    expect(out.remap.size).toBe(0);
    expect(out.unclear).toEqual([
      {
        mentionId: "person:nadia",
        label: "Nadia",
        type: "Person",
        candidates: [
          { id: "person:nadia-rowan", label: "Nadia Rowan", hint: "St Mary's" },
          { id: "person:nadia-smith", label: "Nadia Smith" },
        ],
      },
    ]);
  });

  it("context from the same write picks the Nadia", async () => {
    const stub = await twoNadias("scored-context-nadia");
    const out = await reuseExistingNodes(stub, [{ id: "person:nadia", type: "Person", label: "Nadia" }], [], {
      contextIds: ["org:st-marys"],
    });
    expect(out.remap.get("person:nadia")).toBe("person:nadia-rowan");
    expect(out.unclear).toEqual([]);
  });

  it("context counts a new org id that merges into an existing one", async () => {
    const stub = await twoNadias("scored-context-new-org");
    const out = await reuseExistingNodes(
      stub,
      [
        { id: "person:nadia", type: "Person", label: "Nadia" },
        { id: "org:st-marys-school", type: "Organization", label: "St Mary's" },
      ],
      [{ source_id: "person:nadia", target_id: "org:st-marys-school" }]
    );
    expect(out.remap.get("org:st-marys-school")).toBe("org:st-marys");
    expect(out.remap.get("person:nadia")).toBe("person:nadia-rowan");
    expect(out.unclear).toEqual([]);
    expect(out.nodes.map((n) => n.id)).toEqual(["person:nadia-rowan", "org:st-marys"]);
  });

  it("a retry with the chosen id keeps the stored full name", async () => {
    const stub = await twoNadias("scored-retry-label");
    const out = await reuseExistingNodes(stub, [{ id: "person:nadia-rowan", type: "Person", label: "Nadia" }], []);
    expect(out.nodes[0]!.label).toBe("Nadia Rowan");
  });

  it("a letter naming a family child in full merges into the child", async () => {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("scored-household"));
    await stub.commitMutation({
      nodes: [
        { id: "person:robin", type: "Person", label: "Robin" },
        { id: "person:poppy", type: "Person", label: "Poppy" },
        { id: "person:viv", type: "Person", label: "Viv" },
      ],
      edges: [{ source_id: "person:robin", target_id: "person:poppy", relation: "PARENT_OF" }],
    });
    await stub.registerRecipient({ channel: "telegram", recipientId: "1", name: "Robin", role: "admin", personId: "person:robin" });
    const out = await reuseExistingNodes(
      stub,
      [
        { id: "person:poppy-taylor", type: "Person", label: "Poppy Taylor" },
        { id: "person:viv-smith", type: "Person", label: "Viv Smith" },
      ],
      []
    );
    expect(out.remap.get("person:poppy-taylor")).toBe("person:poppy");
    // Viv isn't known to be family here, so a "Viv Smith" may be someone else.
    expect(out.unclear.map((u) => u.mentionId)).toEqual(["person:viv-smith"]);
  });

  it("finds people beyond the 50 most recent", async () => {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("scored-many"));
    await stub.commitMutation({ nodes: [{ id: "person:priya-patel", type: "Person", label: "Priya Patel" }], edges: [] });
    await stub.commitMutation({
      nodes: Array.from({ length: 60 }, (_, i) => ({ id: `person:p${i}`, type: "Person" as const, label: `Person Number${i}` })),
      edges: [],
    });
    const out = await reuseExistingNodes(stub, [{ id: "person:priya", type: "Person", label: "Priya" }], []);
    expect(out.remap.get("person:priya")).toBe("person:priya-patel");
  });
});

describe("tidy-up suggestions", () => {
  it("asks about a shared identifier under different names, never about conflicting ones", async () => {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("resolution-hygiene"));
    await stub.commitMutation({
      nodes: [
        { id: "person:mum", type: "Person", label: "Mum", props: { phone: "07700900123" } },
        { id: "person:tessa-hartley", type: "Person", label: "Tessa Hartley", props: { phone: "+447700900123" } },
        { id: "person:dave", type: "Person", label: "Dave", props: { phone: "07700900555" } },
        { id: "person:dave-the-plumber", type: "Person", label: "Dave the Plumber", props: { phone: "07700900666" } },
      ],
      edges: [],
    });
    const report = await stub.previewGraphHygiene("2037-12-05T10:00:00Z");
    const pairs = report.duplicateMerges.map((m) => [m.duplicateId, m.canonicalId].sort().join(" ") + ` (${m.reason})`);
    expect(pairs).toEqual(["person:mum person:tessa-hartley (Same phone number)"]);
  });
});
