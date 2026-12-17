import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { planEdgeWrite } from "../src/graph/temporal";
import type { KinbrainEnv } from "../src/env";

const testEnv: KinbrainEnv = env;
const TODAY = "2026-12-05";

afterEach(async () => {
  await reset();
});

describe("planEdgeWrite", () => {
  const edge = (target: string, props = {}) => ({ source_id: "person:poppy", target_id: target, relation: "ENROLLED_AT" as const, props });

  it("ends the old school when a new one arrives", () => {
    const plan = planEdgeWrite(edge("org:st-marys"), null, [{ target_id: "org:oakwood", props: { year: "3" } }], "supersede", TODAY);
    expect(plan.write).toEqual({ valid_from: TODAY });
    expect(plan.end).toEqual([{ target_id: "org:oakwood", props: { year: "3", valid_until: TODAY, superseded_by: "org:st-marys" } }]);
  });

  it("keep mode never changes what is current", () => {
    expect(planEdgeWrite(edge("org:st-marys"), null, [{ target_id: "org:oakwood", props: {} }], "keep", TODAY)).toEqual({ write: null, end: [] });
    expect(planEdgeWrite(edge("org:oakwood"), { valid_until: "2026-09-01" }, [], "keep", TODAY)).toEqual({ write: null, end: [] });
  });

  it("re-stating merges props and keeps the start date", () => {
    const plan = planEdgeWrite(edge("org:oakwood", { year: "4" }), { valid_from: "2025-09-01", year: "3" }, [], "keep", TODAY);
    expect(plan.write).toEqual({ valid_from: "2025-09-01", year: "4" });
  });

  it("records past facts without touching the current one", () => {
    const plan = planEdgeWrite(edge("org:oakwood", { valid_until: "2025-07-20" }), null, [{ target_id: "org:st-marys", props: {} }], "supersede", TODAY);
    expect(plan).toEqual({ write: { valid_until: "2025-07-20" }, end: [] });
  });

  it("can end a non-exclusive fact explicitly, and revive an old value", () => {
    const owns = { source_id: "person:sam", target_id: "vehicle:golf", relation: "OWNS" as const, props: { valid_until: TODAY } };
    expect(planEdgeWrite(owns, { since: "2019" }, [], "supersede", TODAY).write).toEqual({ since: "2019", valid_until: TODAY });
    const back = planEdgeWrite(edge("org:oakwood"), { valid_until: "2026-01-01", superseded_by: "org:st-marys" }, [{ target_id: "org:st-marys", props: {} }], "supersede", TODAY);
    expect(back.write).toEqual({ valid_from: TODAY });
    expect(back.end[0]!.target_id).toBe("org:st-marys");
  });

  it("other relations can have several current values", () => {
    const plan = planEdgeWrite(
      { source_id: "person:sam", target_id: "org:b", relation: "WORKS_AT", props: {} },
      null,
      [{ target_id: "org:a", props: {} }],
      "supersede",
      TODAY
    );
    expect(plan).toEqual({ write: {}, end: [] });
  });
});

describe("dated facts in the Durable Object", () => {
  it("keeps school history, and Undo restores it", async () => {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("dated-facts"));
    await stub.commitMutation({
      nodes: [
        { id: "person:poppy", type: "Person", label: "Poppy" },
        { id: "org:oakwood", type: "Organization", label: "Oakwood Primary" },
        { id: "org:st-marys", type: "Organization", label: "St Mary's" },
      ],
      edges: [{ source_id: "person:poppy", target_id: "org:oakwood", relation: "ENROLLED_AT", props: { year: "3" } }],
    });
    const moved = await stub.commitMutationWithUndo(
      { nodes: [], edges: [{ source_id: "person:poppy", target_id: "org:st-marys", relation: "ENROLLED_AT" }] },
      "Poppy moved to St Mary's"
    );
    const enrolled = async () =>
      Object.fromEntries(
        (await stub.getGraphSnapshot()).edges
          .filter((e) => e.relation === "ENROLLED_AT")
          .map((e) => [e.target_id, e.props])
      );
    let now = await enrolled();
    expect(now["org:oakwood"]).toMatchObject({ year: "3", superseded_by: "org:st-marys" });
    expect(now["org:oakwood"]!.valid_until).toBeTruthy();
    expect(now["org:st-marys"]!.valid_from).toBeTruthy();

    // The gardener re-reading an old summary can't flip it back.
    await stub.commitMutationWithUndo(
      { nodes: [], edges: [{ source_id: "person:poppy", target_id: "org:oakwood", relation: "ENROLLED_AT" }] },
      "Tidy-up",
      "graph-gardener",
      { temporal: "keep" }
    );
    now = await enrolled();
    expect(now["org:oakwood"]!.valid_until).toBeTruthy();

    await stub.undoMutation(moved.mutationId);
    now = await enrolled();
    expect(now["org:st-marys"]).toBeUndefined();
    expect(now["org:oakwood"]).toEqual({ year: "3" });
  });
});
