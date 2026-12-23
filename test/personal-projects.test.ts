import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import type { KinbrainEnv } from "../src/env";
import {
  buildProjectSeedMutation,
  extractActiveProjects,
  formatProjectBriefingLine,
  isNodeVisibleToPerson,
} from "../src/graph/projects";

const testEnv: KinbrainEnv = env;

afterEach(async () => {
  await reset();
});

describe("member-scoped projects (pure helpers)", () => {
  it("hides personal projects from other members and household-wide views", () => {
    const personal = { props: { scope: "personal", owner_person_id: "person:robin" } };
    const shared = { props: { scope: "household" } };
    const legacy = { props: {} };

    expect(isNodeVisibleToPerson(personal, "person:robin")).toBe(true);
    expect(isNodeVisibleToPerson(personal, "person:nadia")).toBe(false);
    expect(isNodeVisibleToPerson(personal, null)).toBe(false);

    expect(isNodeVisibleToPerson(shared, "person:nadia")).toBe(true);
    expect(isNodeVisibleToPerson(shared, null)).toBe(true);
    expect(isNodeVisibleToPerson(legacy, "person:nadia")).toBe(true);
  });

  it("extracts active projects sorted by target date and skips paused/done/archived", () => {
    const active = extractActiveProjects(
      [
        {
          id: "project:kinbrain",
          type: "Project",
          label: "Kinbrain",
          props: {
            scope: "personal",
            owner_person_id: "person:robin",
            status: "active",
            target_date: "2037-12-15",
            next_step: "Ship gap questions",
            time_load: "high",
          },
          source_msg_id: null,
          updated_at: "2037-12-06T10:00:00Z",
        },
        {
          id: "project:loft",
          type: "Project",
          label: "Kitchen Extension",
          props: { scope: "household", status: "active", target_date: "2037-12-10" },
          source_msg_id: null,
          updated_at: "2037-12-05T10:00:00Z",
        },
        {
          id: "project:old",
          type: "Project",
          label: "Old Project",
          props: { scope: "household", status: "done" },
          source_msg_id: null,
          updated_at: "2037-12-01T10:00:00Z",
        },
      ],
      "person:robin"
    );

    expect(active.map((p) => p.id)).toEqual(["project:loft", "project:kinbrain"]);
    expect(formatProjectBriefingLine(active[1]!)).toBe(
      "- Kinbrain (target 2037-12-15 | heavy load | next: Ship gap questions)"
    );
  });

  it("builds a canonical project seed mutation with OWNS edge", () => {
    const m = buildProjectSeedMutation({
      label: "Kinbrain Assistant",
      scope: "personal",
      ownerPersonId: "person:robin",
      repo: "example/kinbrain",
      timeLoad: "high",
      targetDate: "2037-12-12",
    });
    expect(m.nodeId).toBe("project:kinbrain-assistant");
    expect(m.edges).toEqual([
      { source_id: "person:robin", target_id: "project:kinbrain-assistant", relation: "OWNS" },
    ]);
  });
});

describe("member-scoped projects in briefings (KinbrainDO)", () => {
  it("shows personal inflight projects in the owner's briefing but never another member's", async () => {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("projects-scoping"));
    await stub.commitMutation({
      nodes: [
        { id: "person:robin", type: "Person", label: "Robin Hartley" },
        { id: "person:nadia", type: "Person", label: "Nadia Rowan" },
      ],
      edges: [],
    });

    await stub.seedProject({
      label: "Kinbrain",
      scope: "personal",
      ownerPersonId: "person:robin",
      repo: "example/kinbrain",
      targetDate: "2037-12-10",
      nextStep: "Wire gentle questions",
      timeLoad: "high",
    });

    await stub.seedProject({
      label: "Loft Insulation",
      scope: "household",
      targetDate: "2037-12-20",
      nextStep: "Compare quotes",
    });

    const robinBriefing = await stub.buildDailyBriefing(
      "2037-12-06T07:30:00Z",
      { name: "Robin" },
      { dates: "iso" }
    );
    expect(robinBriefing).toContain("On the go:");
    expect(robinBriefing).toContain("Kinbrain");
    expect(robinBriefing).toContain("Loft Insulation");

    const beccaBriefing = await stub.buildDailyBriefing(
      "2037-12-06T07:30:00Z",
      { name: "Nadia" },
      { dates: "iso" }
    );
    expect(beccaBriefing).toContain("Loft Insulation");
    expect(beccaBriefing).not.toContain("Wire gentle questions");
    expect(beccaBriefing).not.toContain("example/kinbrain");
    expect(beccaBriefing).not.toMatch(/- Kinbrain \(/);
  });
});

describe("a paid bill stays out of the briefing", () => {
  it("hides a deadline about a settled bill, or whose TODO is done", async () => {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("paid-bill"));
    await stub.commitMutation({
      nodes: [
        { id: "person:robin", type: "Person", label: "Robin Hartley" },
        { id: "account:brightwatt", type: "Account", label: "Brightwatt Energy", props: { due_date: "2037-12-09", status: "paid" } },
        { id: "account:water", type: "Account", label: "Severn Trent", props: {} },
      ],
      edges: [],
    });
    await stub.applyCalendarProposalOps([
      { op: "upsert", id: "cal:brightwatt-due", kind: "deadline", title: "Brightwatt bill due", start_at: "2037-12-09", all_day: true, links: [{ node_id: "account:brightwatt", relation: "ABOUT" }] },
      { op: "upsert", id: "cal:water-due", kind: "deadline", title: "Water bill due", start_at: "2037-12-10", all_day: true, links: [{ node_id: "account:water", relation: "ABOUT" }] },
      { op: "upsert", id: "cal:council-due", kind: "deadline", title: "Council tax due", start_at: "2037-12-11", all_day: true },
    ]);
    await stub.applyTodoOps(
      [
        { op: "upsert", id: "todo:council", title: "Pay council tax", calendar_event_id: "cal:council-due", status: "done" },
      ],
      { actorName: "test" }
    );
    const briefing = await stub.buildDailyBriefing("2037-12-07T07:30:00Z", { name: "Robin" }, { dates: "iso" });
    expect(briefing).toContain("Water bill due");
    expect(briefing).not.toContain("Brightwatt");
    expect(briefing).not.toContain("Council tax");
  });
});
