import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { buildGraphShellTools, type AgentToolState } from "../src/ai/tools";
import { isPhysicalLocation, placeFromLocation } from "../src/ai/capture";
import type { KinbrainEnv } from "../src/env";

const testEnv: KinbrainEnv = env;
const TOOL_CTX = { toolCallId: "tc", messages: [], context: {} };

afterEach(async () => {
  await reset();
});

function makeState(): AgentToolState {
  return { stagedProposals: [], committedLowStakes: [], toolCallsUsed: [], multimodalDocReads: 0 };
}

describe("capture: calendar locations become Place nodes", () => {
  it("parses locations", () => {
    expect(isPhysicalLocation("Google Meet")).toBe(false);
    expect(isPhysicalLocation("https://zoom.us/j/1")).toBe(false);
    expect(isPhysicalLocation("home")).toBe(false);
    expect(isPhysicalLocation("Hare & Hounds, AB12 3CD")).toBe(true);
    expect(placeFromLocation("Hare & Hounds, AB12 3CD")).toEqual({
      id: "place:hare-and-hounds",
      type: "Place",
      label: "Hare & Hounds",
      props: { address: "Hare & Hounds, AB12 3CD" },
    });
  });

  it("creates and links a Place on Confirm, and reuses it next time", async () => {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("capture-places"));
    await stub.commitMutation({ nodes: [{ id: "person:robin", type: "Person", label: "Robin" }], edges: [] });
    const tools = buildGraphShellTools({
      familyId: "capture-places",
      stub,
      env: testEnv,
      messageId: "m-1",
      senderId: "u-1",
      senderName: "Robin",
      timestamp: "2037-11-07T09:00:00Z",
      approvalMode: "smart",
      state: makeState(),
    });

    const first = (await tools.propose_calendar_change.execute!(
      {
        summary: "Add family dinner",
        reason: "Dinner plan",
        operations: [
          { op: "upsert", id: "cal:dinner", kind: "event", title: "Family dinner", start_at: "2037-11-14T11:45:00Z", location: "Hare & Hounds, AB12 3CD" },
          { op: "upsert", id: "cal:pta", kind: "event", title: "PTA focus group", start_at: "2037-11-11T18:00:00Z", location: "Google Meet" },
        ],
      },
      TOOL_CTX
    )) as { ok: boolean; actionId?: string; error?: string };
    expect(first.ok).toBe(true);
    await stub.confirmStagedAction(first.actionId!);

    expect((await stub.getNodeById("place:hare-and-hounds"))?.label).toBe("Hare & Hounds");
    const dinner = await stub.getCalendarEventById("cal:dinner");
    expect(dinner?.links.map((l) => `${l.relation} ${l.node_id}`)).toContain("LOCATED_AT place:hare-and-hounds");
    const pta = await stub.getCalendarEventById("cal:pta");
    expect(pta?.links.some((l) => l.relation === "LOCATED_AT")).toBe(false);

    const second = (await tools.propose_calendar_change.execute!(
      {
        summary: "Add Sunday lunch",
        reason: "Lunch plan",
        operations: [{ op: "upsert", id: "cal:lunch", kind: "event", title: "Sunday lunch", start_at: "2037-11-22T12:00:00Z", location: "The Hare & Hounds" }],
      },
      { ...TOOL_CTX, toolCallId: "tc-2" }
    )) as { ok: boolean; actionId?: string };
    await stub.confirmStagedAction(second.actionId!);
    const lunch = await stub.getCalendarEventById("cal:lunch");
    expect(lunch?.links.map((l) => `${l.relation} ${l.node_id}`)).toContain("LOCATED_AT place:hare-and-hounds");
    const places = (await stub.listNodes("Place", 50)).map((n) => n.id);
    expect(places).toEqual(["place:hare-and-hounds"]);
  });
});
