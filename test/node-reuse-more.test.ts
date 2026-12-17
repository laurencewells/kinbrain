import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import type { KinbrainEnv } from "../src/env";
import { reuseExistingNodes } from "../src/ai/nodeReuse";

const testEnv: KinbrainEnv = env;

afterEach(async () => {
  await reset();
});

describe("entity reuse: accounts, aliases, first names, addresses", () => {
  it("maps new nodes onto existing ones when they are unambiguously the same", async () => {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("reuse-more"));
    await stub.commitMutation({
      nodes: [
        { id: "account:heating-oil", type: "Account", label: "Heating Oil Account (1637546)" },
        { id: "person:robin-hartley", type: "Person", label: "Robin Hartley", props: { nickname: "Rob" } },
        { id: "person:nadia-rowan", type: "Person", label: "Nadia Rowan" },
        { id: "person:nadia-smith", type: "Person", label: "Natalie Smith" },
        { id: "place:windmill-street-london", type: "Place", label: "Windmill Street Office", props: { address: "Windmill Street, London" } },
      ],
      edges: [],
    });

    const { nodes, remap } = await reuseExistingNodes(
      stub,
      [
        { id: "account:certas-oil", type: "Account", label: "Certas Energy Oil Account", props: { account_number: "1637546" } },
        { id: "person:rob", type: "Person", label: "Rob" },
        { id: "person:nadia", type: "Person", label: "Nadia" },
        { id: "place:windmill-st", type: "Place", label: "Windmill Street, London" },
        { id: "account:edf", type: "Account", label: "EDF Energy", props: { account_number: "A-FE931E91" } },
      ],
      []
    );
    expect(remap.get("account:certas-oil")).toBe("account:heating-oil");
    expect(remap.get("person:rob")).toBe("person:robin-hartley");
    expect(remap.get("person:nadia")).toBe("person:nadia-rowan");
    expect(remap.get("place:windmill-st")).toBe("place:windmill-street-london");
    expect(remap.has("account:edf")).toBe(false);
    expect(nodes.map((n) => n.id)).toContain("account:edf");
  });

  it("does not merge a full name into a first-name-only node, or an ambiguous first name", async () => {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("reuse-more-2"));
    await stub.commitMutation({
      nodes: [
        { id: "person:sam", type: "Person", label: "Sam" },
        { id: "person:tom-a", type: "Person", label: "Tom Archer" },
        { id: "person:tom-b", type: "Person", label: "Tom Baker" },
      ],
      edges: [],
    });
    const { remap, unclear } = await reuseExistingNodes(
      stub,
      [
        { id: "person:sam-smith", type: "Person", label: "Sam Smith" },
        { id: "person:tom", type: "Person", label: "Tom" },
      ],
      []
    );
    expect(remap.size).toBe(0);
    expect(unclear.map((u) => u.mentionId).sort()).toEqual(["person:sam-smith", "person:tom"]);
  });
});
