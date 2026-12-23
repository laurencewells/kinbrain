import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildGraphShellTools, type AgentToolState } from "../src/ai/tools";
import type { KinbrainEnv } from "../src/env";

/**
 * Agent Token Diet: what the read tools hand the model, measured on a small
 * realistic household. Sizes are JSON characters (about 4 per token).
 */
const testEnv: KinbrainEnv = env;
const call = { toolCallId: "tc", messages: [], context: {} };
const NOW = "2037-12-07T09:00:00Z";

beforeEach(async () => {});

afterEach(async () => {
  await reset();
});

export async function seedHousehold(name: string) {
  const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(name));
  await stub.commitMutation({
    nodes: [
      { id: "person:robin", type: "Person", label: "Robin Hartley", props: { role: "parent", phone: "07700 900001" } },
      { id: "person:viv", type: "Person", label: "Viv Hartley", props: { role: "parent" } },
      { id: "person:poppy", type: "Person", label: "Poppy Hartley", props: { role: "child", age: 9, allergies: "peanuts" } },
      { id: "person:leo", type: "Person", label: "Leo Hartley", props: { role: "child", age: 6 } },
      { id: "org:st-marys", type: "Organization", label: "St Mary's Primary", props: { phone: "01632 960000", email: "office@stmarys.example" } },
      { id: "org:otters", type: "Organization", label: "Otters Swim Club", props: {} },
      { id: "place:riverside", type: "Place", label: "Riverside Leisure Centre", props: { address: "1 River Lane, Millbrook" } },
      { id: "vehicle:golf", type: "Vehicle", label: "Blue VW Golf", props: { reg: "AB19 XYZ", year: 2019, colour: "blue", mot_due: "2038-03-14" } },
      { id: "pet:rex", type: "Pet", label: "Rex", props: { species: "dog", breed: "Labrador" } },
    ],
    edges: [
      { source_id: "person:poppy", target_id: "org:st-marys", relation: "ENROLLED_AT" },
      { source_id: "person:leo", target_id: "org:st-marys", relation: "ENROLLED_AT" },
      { source_id: "person:leo", target_id: "org:otters", relation: "RELATED_TO" },
      { source_id: "person:robin", target_id: "person:poppy", relation: "PARENT_OF" },
      { source_id: "person:robin", target_id: "person:leo", relation: "PARENT_OF" },
      { source_id: "person:viv", target_id: "pet:rex", relation: "CARES_FOR" },
      { source_id: "person:robin", target_id: "vehicle:golf", relation: "OWNS" },
    ],
  });
  await stub.applyCalendarProposalOps([
    {
      op: "upsert",
      id: "cal:swimming",
      kind: "routine",
      title: "Leo's swimming",
      start_at: "2037-11-25T17:00:00Z",
      end_at: "2037-11-25T18:00:00Z",
      rrule: "FREQ=WEEKLY;BYDAY=WE",
      location: "Riverside Leisure Centre",
      links: [
        { node_id: "person:leo", relation: "ATTENDS" },
        { node_id: "person:viv", relation: "DRIVES_TO" },
        { node_id: "place:riverside", relation: "LOCATED_AT" },
      ],
    },
    {
      op: "upsert",
      id: "cal:dentist",
      kind: "event",
      title: "Poppy dentist",
      start_at: "2037-12-08T15:30:00Z",
      end_at: "2037-12-08T16:00:00Z",
      notes: "Bring the referral letter",
      links: [{ node_id: "person:poppy", relation: "ATTENDS" }],
    },
    {
      op: "upsert",
      id: "cal:nativity",
      kind: "event",
      title: "Nativity play",
      start_at: "2037-12-10T14:00:00Z",
      end_at: "2037-12-10T15:00:00Z",
      links: [
        { node_id: "person:poppy", relation: "ATTENDS" },
        { node_id: "org:st-marys", relation: "ABOUT" },
      ],
    },
    { op: "upsert", id: "cal:mot", kind: "deadline", title: "MOT due", start_at: "2037-12-11", all_day: true, links: [{ node_id: "vehicle:golf", relation: "ABOUT" }] },
  ]);
  await stub.applyTodoOps(
    [
      { op: "upsert", id: "todo:slip", title: "Hand in trip permission slip", due_date: "2037-12-11", assignee_person_id: "person:poppy", links: [{ node_id: "org:st-marys", relation: "ABOUT" }] },
      { op: "upsert", id: "todo:bottles", title: "Put the bottles out", rrule: "FREQ=WEEKLY;BYDAY=TU" },
      { op: "upsert", id: "todo:vet", title: "Book Rex's vet check", assignee_person_id: "person:viv", links: [{ node_id: "pet:rex", relation: "ABOUT" }] },
    ],
    { actorName: "test" }
  );
  return stub;
}

export function toolsFor(name: string) {
  const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(name));
  const state: AgentToolState = { stagedProposals: [], committedLowStakes: [], toolCallsUsed: [], multimodalDocReads: 0 };
  return buildGraphShellTools({ familyId: name, stub, env: testEnv, messageId: "m", senderId: "u-1", senderName: "Robin", timestamp: NOW, state });
}

describe("read tool payload sizes", () => {
  it("measures each read tool on the household fixture", async () => {
    await seedHousehold("payload");
    const tools = toolsFor("payload");
    const run = async (name: string, args: unknown) =>
      (await (tools as unknown as Record<string, { execute?: (a: never, c: never) => Promise<unknown> }>)[name]!.execute!(args as never, call as never)) as unknown;
    const results: Record<string, unknown> = {
      list_calendar: await run("list_calendar", { from: "2037-12-07", to: "2037-12-14" }),
      list_todos: await run("list_todos", {}),
      check_availability: await run("check_availability", { startAt: "2037-12-09T17:00", endAt: "2037-12-09T18:00" }),
      list_nodes: await run("list_nodes", { type: "Person" }),
      search_brain: await run("search_brain", { query: "Poppy" }),
      get_neighbors: await run("get_neighbors", { nodeId: "person:leo" }),
    };
    const sizes = Object.fromEntries(Object.entries(results).map(([k, v]) => [k, JSON.stringify(v).length]));
    console.log("PAYLOAD SIZES", JSON.stringify(sizes));
    // Before the diet (2037-12-07) on this fixture, in JSON characters.
    const before: Record<string, number> = {
      list_calendar: 2306,
      list_todos: 1926,
      check_availability: 801,
      list_nodes: 664,
      search_brain: 466,
      get_neighbors: 1896,
    };
    for (const [tool, size] of Object.entries(sizes)) expect(size, tool).toBeLessThan(before[tool]! * 0.7);
    const all = JSON.stringify(results);
    // Local wall-clock times only: no UTC instants for the model to convert.
    expect(all).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(\.\d+)?Z/);
    expect(all).toContain('"when":"Wed 2037-12-09 17:00-18:00"');
    expect(all).toContain('"repeats":"weekly Wed"');
    expect(all).not.toMatch(/"(uid|source_msg_id|updated_at|created_at|timezone)"/);
  });
});
