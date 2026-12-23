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
        { id: "account:broadband", type: "Account", label: "Broadband Account (1234567)" },
        { id: "person:robin-hartley", type: "Person", label: "Robin Hartley", props: { nickname: "Rob" } },
        { id: "person:nadia-rowan", type: "Person", label: "Nadia Rowan" },
        { id: "person:nadia-smith", type: "Person", label: "Natalie Smith" },
        { id: "place:harbour-street-london", type: "Place", label: "Harbour Street Office", props: { address: "Harbour Street, London" } },
      ],
      edges: [],
    });

    const { nodes, remap } = await reuseExistingNodes(
      stub,
      [
        { id: "account:northfield-broadband", type: "Account", label: "Northfield Energy Broadband Account", props: { account_number: "1234567" } },
        { id: "person:rob", type: "Person", label: "Rob" },
        { id: "person:nadia", type: "Person", label: "Nadia" },
        { id: "place:harbour-st", type: "Place", label: "Harbour Street, London" },
        { id: "account:brightwatt", type: "Account", label: "Brightwatt Energy", props: { account_number: "A-AB12CD34" } },
      ],
      []
    );
    expect(remap.get("account:northfield-broadband")).toBe("account:broadband");
    expect(remap.get("person:rob")).toBe("person:robin-hartley");
    expect(remap.get("person:nadia")).toBe("person:nadia-rowan");
    expect(remap.get("place:harbour-st")).toBe("place:harbour-street-london");
    expect(remap.has("account:brightwatt")).toBe(false);
    expect(nodes.map((n) => n.id)).toContain("account:brightwatt");
  });

  it("does not merge a full name into a first-name-only node, or an ambiguous first name", async () => {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("reuse-more-2"));
    await stub.commitMutation({
      nodes: [
        { id: "person:viv", type: "Person", label: "Viv" },
        { id: "person:tom-a", type: "Person", label: "Tom Archer" },
        { id: "person:tom-b", type: "Person", label: "Tom Baker" },
      ],
      edges: [],
    });
    const { remap, unclear } = await reuseExistingNodes(
      stub,
      [
        { id: "person:viv-smith", type: "Person", label: "Viv Smith" },
        { id: "person:tom", type: "Person", label: "Tom" },
      ],
      []
    );
    expect(remap.size).toBe(0);
    expect(unclear.map((u) => u.mentionId).sort()).toEqual(["person:tom", "person:viv-smith"]);
  });
});
