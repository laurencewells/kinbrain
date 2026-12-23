import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import type { KinbrainEnv } from "../src/env";
import {
  coreTitle,
  findClashes,
  findCrossDayDuplicates,
  findDuplicates,
  findOverdueStillOpen,
  findProjectSchedulePressure,
  findRenewalWithoutTodo,
  findUnassignedLogistics,
  rankAndCapFlags,
  type BriefingOccurrence,
} from "../src/briefing/insights";
import { buildHeadsUpPrompt, parseHeadsUp } from "../src/briefing/headsUp";

const testEnv: KinbrainEnv = env;

afterEach(async () => {
  await reset();
});

function occ(
  id: string,
  title: string,
  start_at: string,
  extra: Partial<BriefingOccurrence> = {}
): BriefingOccurrence {
  return {
    event_id: id,
    instanceDate: start_at.slice(0, 10),
    title,
    start_at,
    end_at: null,
    all_day: false,
    location: null,
    ...extra,
  };
}

describe("briefing insights (deterministic)", () => {
  it("finds a clash between two different things at the same time", () => {
    const flags = findClashes([
      occ("cal:judo", "Spin Class (PeakJudo)", "2037-11-11T18:00:00.000Z"),
      occ("cal:pta", "PTA Fundraising Committee", "2037-11-11T18:00:00.000Z"),
      occ("cal:badminton", "Badminton with Priya", "2037-11-10T17:00:00.000Z"),
    ]);
    expect(flags).toHaveLength(1);
    expect(flags[0]!.text).toContain("Spin Class");
    expect(flags[0]!.text).toContain("PTA");
  });

  it("uses end times, and treats back-to-back as no clash", () => {
    expect(
      findClashes([
        occ("a", "Swim", "2037-11-11T09:00:00Z", { end_at: "2037-11-11T10:00:00Z" }),
        occ("b", "Dentist", "2037-11-11T10:00:00Z"),
      ])
    ).toHaveLength(0);
    expect(
      findClashes([
        occ("a", "Swim", "2037-11-11T09:00:00Z", { end_at: "2037-11-11T11:00:00Z" }),
        occ("b", "Dentist", "2037-11-11T10:30:00Z"),
      ])
    ).toHaveLength(1);
  });

  it("finds the same thing entered twice on one day", () => {
    expect(coreTitle("Bristol Office (Canal Street)")).toBe("bristol office");
    const flags = findDuplicates([
      occ("cal:lo", "Bristol Office", "2037-11-10", { all_day: true }),
      occ("cal:lo-ws", "Bristol Office (Canal Street)", "2037-11-10T09:00:00.000Z"),
      occ("cal:lo-2", "Bristol Office", "2037-11-18", { all_day: true }),
      occ("cal:dog", "Dog Sitter (Bramble & Pepper)", "2037-11-10T13:00:00.000Z"),
    ]);
    expect(flags).toHaveLength(1);
    expect(flags[0]!.text).toContain("2037-11-10");
    // Not a clash either: a duplicate is reported once, as a duplicate.
    expect(
      findClashes([
        occ("x", "Bristol Office", "2037-11-10T09:00:00Z"),
        occ("y", "Bristol Office (Canal Street)", "2037-11-10T09:00:00Z"),
      ])
    ).toHaveLength(0);
  });

  it("joins an overdue bill to its still-open to-do", () => {
    const flags = findOverdueStillOpen(
      [{ label: "Northfield Water Bill (31 Oct 2037)", date: "2037-10-31" }],
      ["Buy wrapping paper", "Pay Northfield Water bill"]
    );
    expect(flags).toHaveLength(1);
    expect(flags[0]!.text).toContain("Pay Northfield Water bill");
    expect(
      findOverdueStillOpen([{ label: "Car insurance renewal", date: "2037-10-31" }], ["Pay Northfield Water bill"])
    ).toHaveLength(0);
  });

  it("connects heavy personal projects with busy upcoming days", () => {
    const flags = findProjectSchedulePressure(
      [
        {
          id: "project:kinbrain",
          label: "Kinbrain",
          targetDate: "2037-11-12",
          nextStep: "Ship gap questions",
          timeLoad: "high",
        },
        {
          id: "project:far",
          label: "Summer Garden",
          targetDate: "2038-05-04",
          nextStep: null,
          timeLoad: "low",
        },
      ],
      [
        occ("cal:1", "Dentist", "2037-11-09T09:00:00Z"),
        occ("cal:2", "Parents Evening", "2037-11-10T18:00:00Z"),
      ],
      "2037-11-08"
    );
    expect(flags).toHaveLength(1);
    expect(flags[0]!.kind).toBe("project_pressure");
    expect(flags[0]!.text).toContain("Kinbrain");
    expect(flags[0]!.text).toContain("2 scheduled commitments");
    expect(flags[0]!.text).toContain("Ship gap questions");
  });

  it("spots off-site child events within 48h with no driver assigned", () => {
    const flags = findUnassignedLogistics(
      [
        occ("cal:swim", "Ella's Swimming", "2037-11-09T17:00:00Z", {
          location: "Leisure Centre",
          links: [{ node_id: "person:ella", relation: "ATTENDS" }],
        }),
        occ("cal:covered", "Football", "2037-11-09T10:00:00Z", {
          location: "Rec Ground",
          links: [
            { node_id: "person:ella", relation: "ATTENDS" },
            { node_id: "person:robin", relation: "DRIVES_TO" },
          ],
        }),
      ],
      "2037-11-08",
      "person:robin"
    );
    expect(flags).toHaveLength(1);
    expect(flags[0]!.kind).toBe("missing_driver");
    expect(flags[0]!.text).toContain("Ella's Swimming");
    expect(flags[0]!.text).toContain("no driver assigned");
  });

  it("flags an upcoming renewal that has no open to-do yet", () => {
    const flags = findRenewalWithoutTodo(
      [
        { label: "Volvo MOT", date: "2037-11-17", daysUntil: 9 },
        { label: "Northfield Water", date: "2037-11-16", daysUntil: 8 },
      ],
      ["Pay Northfield Water bill"]
    );
    expect(flags).toHaveLength(1);
    expect(flags[0]!.kind).toBe("renewal_without_todo");
    expect(flags[0]!.text).toContain("Volvo MOT");
  });

  it("ranks flags by urgency and caps to keep the Heads-up calm", () => {
    const ranked = rankAndCapFlags(
      [
        { kind: "duplicate", text: "dup" },
        { kind: "renewal_without_todo", text: "renewal" },
        { kind: "project_pressure", text: "proj" },
        { kind: "missing_driver", text: "driver" },
        { kind: "clash", text: "clash" },
      ],
      3
    );
    expect(ranked.map((f) => f.kind)).toEqual(["clash", "missing_driver", "project_pressure"]);
  });
});

describe("heads-up parsing", () => {
  it("keeps up to three bullets and treats NONE as nothing", () => {
    expect(parseHeadsUp("NONE")).toBeNull();
    expect(parseHeadsUp("Sure! Here you go:\n- **Wed** clash\n* Pack kit\n- Book the vet\n- Pay the bill\n- Call Mum")).toEqual([
      "- Wed clash",
      "- Pack kit",
      "- Book the vet",
    ]);
    expect(parseHeadsUp("no bullets here")).toBeNull();
  });

  it("drops a bullet that only restates a listed item, and repeats of an earlier bullet", () => {
    const briefing = [
      "Shared Household TODOs:",
      "- Put the bottles out (due 2037-11-10) [🔁 weekly Tue]",
      "Your Schedule:",
      "- 2037-11-11T17:30:00Z — Leo's football [Attending | @ Riverside ground]",
    ].join("\n");
    const out = parseHeadsUp(
      [
        "- Put the bottles out on 2037-11-10, it's weekly.",
        "- Nobody is driving Leo to football on 2037-11-11 at 5:30pm while Viv is in Leeds: can you take him?",
        "- Leo's football on 2037-11-11 has no driver while Viv is in Leeds.",
      ].join("\n"),
      briefing
    );
    expect(out).toEqual([
      "- Nobody is driving Leo to football on 2037-11-11 at 5:30pm while Viv is in Leeds: can you take him?",
    ]);
  });

  it("knows the new • bullets are listed items too", () => {
    const briefing = ["To do", "• Shared: Put the bottles out (due 2037-11-10)"].join("\n");
    expect(parseHeadsUp("- Put the bottles out on 2037-11-10.", briefing)).toBeNull();
  });

  it("puts flags, profile and the briefing in the prompt", () => {
    const prompt = buildHeadsUpPrompt({
      briefing: "- 2037-11-10 — Bristol Office",
      flags: [{ kind: "clash", text: "Clash: A and B" }],
      profile: "Home: Millbrook",
      today: "2037-11-07",
    });
    expect(prompt).toContain("Clash: A and B");
    expect(prompt).toContain("Home: Millbrook");
    expect(prompt).toContain("Bristol Office");
  });
});

describe("briefing Heads-up (DO)", () => {
  it("puts clashes and duplicates at the top and names pending approvals", async () => {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("briefing-heads-up"));
    await stub.commitMutation({
      nodes: [{ id: "person:robin", type: "Person", label: "Robin Hartley" }],
      edges: [],
    });
    const mine = [{ node_id: "person:robin", relation: "ATTENDS" as const }];
    await stub.upsertCalendarEvent({
      id: "cal:judo",
      kind: "event",
      title: "Spin Class",
      start_at: "2037-11-11T18:00:00Z",
      timezone: "Europe/London",
      links: mine,
    });
    await stub.upsertCalendarEvent({
      id: "cal:pta",
      kind: "event",
      title: "PTA Focus Group",
      start_at: "2037-11-11T18:00:00Z",
      timezone: "Europe/London",
      links: mine,
    });
    await stub.upsertCalendarEvent({
      id: "cal:lo",
      kind: "event",
      title: "Bristol Office",
      start_at: "2037-11-10",
      all_day: true,
      timezone: "Europe/London",
    });
    await stub.upsertCalendarEvent({
      id: "cal:lo-ws",
      kind: "event",
      title: "Bristol Office (Canal Street)",
      start_at: "2037-11-10T09:00:00Z",
      timezone: "Europe/London",
    });

    const briefing = await stub.buildDailyBriefing("2037-11-07T07:30:00Z", { name: "Robin" });
    const lines = briefing.split("\n");
    expect(lines[0]).toContain("Saturday 7 November");
    expect(lines[2]).toBe("Heads-up");
    expect(briefing).toContain('Clash: "PTA Focus Group" and "Spin Class" overlap at Wed 11 Nov 6pm.');
    expect(briefing).toContain("Listed twice on Tue 10 Nov");
    expect(briefing).not.toMatch(/\d{4}-\d{2}-\d{2}/);

    const none = await stub.buildDailyBriefing("2037-11-07T07:30:00Z", { name: "Robin" }, { headsUp: "none" });
    expect(none).not.toContain("Heads-up");
  });

  it("surfaces project pressure for the project owner in Heads-up without leaking to other members", async () => {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("briefing-p3-p5"));
    await stub.commitMutation({
      nodes: [
        { id: "person:robin", type: "Person", label: "Robin Hartley" },
        { id: "person:nadia", type: "Person", label: "Nadia Rowan" },
        { id: "person:ella", type: "Person", label: "Ella" },
      ],
      edges: [],
    });
    await stub.seedProject({
      label: "Kinbrain",
      scope: "personal",
      ownerPersonId: "person:robin",
      targetDate: "2037-11-11",
      nextStep: "Finish insights",
      timeLoad: "high",
    });
    await stub.upsertCalendarEvent({
      id: "cal:swim",
      kind: "event",
      title: "Ella's Swimming",
      start_at: "2037-11-09T17:00:00Z",
      location: "Leisure Centre",
      timezone: "Europe/London",
      links: [{ node_id: "person:ella", relation: "ATTENDS" }],
    });

    const robin = await stub.buildDailyBriefing("2037-11-08T07:30:00Z", { name: "Robin" });
    expect(robin).toContain("Heads-up");
    expect(robin).toContain("Finish insights");
    expect(robin).toContain("no driver assigned");

    const nadia = await stub.buildDailyBriefing("2037-11-08T07:30:00Z", { name: "Nadia" });
    expect(nadia).toContain("no driver assigned");
    expect(nadia).not.toContain("Finish insights");
  });

  it("hides paid bills, generic chat filenames, far-future shared TODOs, and vague pending headers", async () => {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("briefing-calm-cleanup"));
    await stub.commitMutation({
      nodes: [
        { id: "person:robin", type: "Person", label: "Robin Hartley" },
        {
          id: "account:brightwatt",
          type: "Account",
          label: "Northfield Water Bill",
          props: { due_date: "2037-10-31", status: "paid" },
        },
        {
          id: "doc:chat-img",
          type: "Document",
          label: "file_5.jpg",
          props: { filename: "file_5.jpg" },
        },
      ],
      edges: [],
    });
    await stub.upsertCalendarEvent({
      id: "cal:judo",
      kind: "event",
      title: "Spin Class",
      start_at: "2037-11-09T18:00:00Z",
      timezone: "Europe/London",
      links: [
        { node_id: "person:robin", relation: "ATTENDS" },
        { node_id: "doc:chat-img", relation: "PROVES" },
      ],
    });
    await stub.applyTodoOps(
      [
        {
          op: "upsert",
          title: "Transfer quiz night money",
          priority: "high",
          assignee_person_id: null,
          due_date: "2037-11-13",
        },
        {
          op: "upsert",
          title: "Buy Christmas gifts for neighbours",
          priority: "normal",
          assignee_person_id: null,
          due_date: "2037-11-22",
        },
      ],
      { actorName: "test", nowIso: "2037-11-09T07:30:00Z" }
    );
    await stub.stageAction("test", {
      summary: "From your chat: shall I add these?\n• Add zoo trip on 22 Nov",
      stakes: "high",
      reason: "test",
      nodes: [],
      edges: [],
    });

    const briefing = await stub.buildDailyBriefing("2037-11-09T07:30:00Z", { name: "Robin" });
    expect(briefing).not.toContain("Northfield Water Bill");
    expect(briefing).not.toContain("file_5.jpg");
    expect(briefing).toContain("Transfer quiz night money");
    expect(briefing).not.toContain("Buy Christmas gifts for neighbours");
    expect(briefing).toContain("and 1 more later");
    expect(briefing).not.toContain("From your chat: shall I add these?");
    expect(briefing).toContain("Add zoo trip");
  });
});

describe("missing driver is for children only", () => {
  it("flags Leo's football, not Robin's workshop, when the children are known", async () => {
    const { findUnassignedLogistics } = await import("../src/briefing/insights");
    const occ = (id: string, who: string) => ({
      event_id: id,
      instanceDate: "2037-11-10",
      title: id,
      start_at: "2037-11-10T17:30:00Z",
      end_at: null,
      all_day: false,
      location: "Somewhere",
      links: [{ node_id: who, relation: "ATTENDS" }],
    });
    const flags = findUnassignedLogistics(
      [occ("Workshop", "person:robin"), occ("Football", "person:leo")],
      "2037-11-09",
      "person:viv",
      new Set(["person:leo"])
    );
    expect(flags.map((f) => f.text)).toEqual(['"Football" on 2037-11-10 (Somewhere) has no driver assigned yet.']);
  });
});

describe("who and when (2037-11-11 hearing-test mix-up)", () => {
  const eye = (id: string, title: string, at: string, who: string, label: string): BriefingOccurrence => ({
    event_id: id,
    instanceDate: at.slice(0, 10),
    title,
    start_at: at,
    end_at: null,
    all_day: false,
    location: "Clearsound Fernley on the Hill",
    links: [{ node_id: who, relation: "ATTENDS", node_label: label }],
  });

  it("names whose event has no driver, so the model can't pin it on someone else", () => {
    const flags = findUnassignedLogistics(
      [eye("cal:eye", "Hearing Test", "2037-11-12T14:20:00Z", "person:tilly", "Tilly Kendall")],
      "2037-11-11",
      "person:matthew",
      new Set(["person:tilly"])
    );
    expect(flags[0]!.text).toBe(`Tilly's "Hearing Test" on 2037-11-12 (Clearsound Fernley on the Hill) has no driver assigned yet.`);
  });

  it("doesn't say the name twice when the title already has it", () => {
    const flags = findUnassignedLogistics(
      [eye("cal:swim", "Tilly's Swimming", "2037-11-12T17:00:00Z", "person:tilly", "Tilly Kendall")],
      "2037-11-11",
      "person:matthew",
      new Set(["person:tilly"])
    );
    expect(flags[0]!.text).toBe(`"Tilly's Swimming" on 2037-11-12 (Clearsound Fernley on the Hill) has no driver assigned yet.`);
  });

  it("never asks who drives a known adult, even when the children aren't known", () => {
    const flags = findUnassignedLogistics(
      [eye("cal:eye", "Adult Hearing Test", "2037-11-12T14:20:00Z", "person:rebecca", "Rebecca Kendall")],
      "2037-11-11",
      "person:matthew",
      new Set(),
      new Set(["person:rebecca"])
    );
    expect(flags).toEqual([]);
  });

  it("asks about the same appointment saved on two days for two people", () => {
    const flags = findCrossDayDuplicates([
      eye("cal:j", "Adult Hearing Test", "2037-11-12T14:20:00Z", "person:rebecca", "Rebecca Kendall"),
      eye("cal:l", "Tilly's Hearing Test", "2037-11-16T14:20:00Z", "person:tilly", "Tilly Kendall"),
    ]);
    expect(flags).toHaveLength(1);
    expect(flags[0]!.kind).toBe("possible_mixup");
    expect(flags[0]!.text).toContain("on 2037-11-12 for Rebecca");
    expect(flags[0]!.text).toContain("on 2037-11-16 for Tilly");
    // Outranks everything but a clash, so the cap can't drop it.
    expect(rankAndCapFlags([
      { kind: "duplicate", text: "d" },
      { kind: "renewal_without_todo", text: "r" },
      { kind: "project_pressure", text: "p" },
      flags[0]!,
    ])[0]!.kind).toBe("possible_mixup");
  });

  it("leaves real repeats and different places alone", () => {
    expect(findCrossDayDuplicates([
      eye("cal:a", "Physio", "2037-11-12T10:00:00Z", "person:rebecca", "Rebecca"),
      eye("cal:b", "Physio", "2037-11-16T10:00:00Z", "person:rebecca", "Rebecca"),
    ])).toEqual([]);
    expect(findCrossDayDuplicates([
      eye("cal:a", "Hearing Test", "2037-11-12T10:00:00Z", "person:rebecca", "Rebecca"),
      { ...eye("cal:b", "Hearing Test", "2037-11-16T10:00:00Z", "person:tilly", "Tilly"), location: "Boots Millbrook" },
    ])).toEqual([]);
    expect(findCrossDayDuplicates([
      eye("cal:a", "Hearing Test", "2037-11-12T10:00:00Z", "person:rebecca", "Rebecca"),
      eye("cal:b", "Hearing Test", "2037-11-27T10:00:00Z", "person:tilly", "Tilly"),
    ])).toEqual([]);
  });
});
