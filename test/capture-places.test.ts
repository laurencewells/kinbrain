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
    expect(isPhysicalLocation("Microsoft Teams")).toBe(false);
    expect(isPhysicalLocation("https://zoom.us/j/1")).toBe(false);
    expect(isPhysicalLocation("home")).toBe(false);
    expect(isPhysicalLocation("Bat & Ball, OX44 9HJ")).toBe(true);
    expect(placeFromLocation("Bat & Ball, OX44 9HJ")).toEqual({
      id: "place:bat-and-ball",
      type: "Place",
      label: "Bat & Ball",
      props: { address: "Bat & Ball, OX44 9HJ" },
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
      timestamp: "2026-12-05T09:00:00Z",
      approvalMode: "smart",
      state: makeState(),
    });

    const first = (await tools.propose_calendar_change.execute!(
      {
        summary: "Add family dinner",
        reason: "Dinner plan",
        operations: [
          { op: "upsert", id: "cal:dinner", kind: "event", title: "Family dinner", start_at: "2026-12-12T11:45:00Z", location: "Bat & Ball, OX44 9HJ" },
          { op: "upsert", id: "cal:pta", kind: "event", title: "PTA focus group", start_at: "2026-12-09T18:00:00Z", location: "Microsoft Teams" },
        ],
      },
      TOOL_CTX
    )) as { ok: boolean; actionId?: string; error?: string };
    expect(first.ok).toBe(true);
    await stub.confirmStagedAction(first.actionId!);

    expect((await stub.getNodeById("place:bat-and-ball"))?.label).toBe("Bat & Ball");
    const dinner = await stub.getCalendarEventById("cal:dinner");
    expect(dinner?.links.map((l) => `${l.relation} ${l.node_id}`)).toContain("LOCATED_AT place:bat-and-ball");
    const pta = await stub.getCalendarEventById("cal:pta");
    expect(pta?.links.some((l) => l.relation === "LOCATED_AT")).toBe(false);

    const second = (await tools.propose_calendar_change.execute!(
      {
        summary: "Add Sunday lunch",
        reason: "Lunch plan",
        operations: [{ op: "upsert", id: "cal:lunch", kind: "event", title: "Sunday lunch", start_at: "2026-12-20T12:00:00Z", location: "The Bat & Ball" }],
      },
      { ...TOOL_CTX, toolCallId: "tc-2" }
    )) as { ok: boolean; actionId?: string };
    await stub.confirmStagedAction(second.actionId!);
    const lunch = await stub.getCalendarEventById("cal:lunch");
    expect(lunch?.links.map((l) => `${l.relation} ${l.node_id}`)).toContain("LOCATED_AT place:bat-and-ball");
    const places = (await stub.listNodes("Place", 50)).map((n) => n.id);
    expect(places).toEqual(["place:bat-and-ball"]);
  });
});
