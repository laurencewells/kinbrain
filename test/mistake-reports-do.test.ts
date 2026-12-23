import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";

afterEach(async () => {
  await reset();
});

function stubFor(name: string) {
  return env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName(name));
}

async function seedDuplicates(stub: ReturnType<typeof stubFor>) {
  await stub.commitMutation({
    nodes: [{ id: "person:tilly", type: "Person", label: "Tilly" }],
    edges: [],
  });
  const first = await stub.upsertCalendarEvent({
    id: "cal:eye1",
    kind: "event",
    title: "Hearing test Tilly",
    start_at: "2037-12-10T09:00:00Z",
    links: [{ node_id: "person:tilly", relation: "ATTENDS" }],
  });
  await stub.upsertCalendarEvent({
    id: "cal:eye2",
    kind: "event",
    title: "Tilly hearing test",
    start_at: "2037-12-11T09:00:00Z",
  });
  await stub.upsertCalendarEvent({
    id: "cal:swim",
    kind: "event",
    title: "Swimming",
    start_at: "2037-12-10T16:00:00Z",
  });
  return first;
}

describe("mistake reports in the household DO", () => {
  it("freezes the target event and its near-duplicate, trims the comment", async () => {
    const stub = stubFor("mistakes-1");
    const first = await seedDuplicates(stub);
    const res = await stub.createMistakeReport({
      reporterId: "telegram:1",
      reporterName: "Viv",
      source: "app_event",
      targetKind: "event",
      targetId: first.id,
      reason: "duplicate",
      comment: "  same thing twice  ",
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.report.comment).toBe("same thing twice");
    expect(res.report.status).toBe("open");
    const events = res.report.snapshot.events;
    expect(events.find((e) => e.id === "cal:eye1")?.role).toBe("target");
    expect(events.find((e) => e.id === "cal:eye1")?.forPeople).toEqual(["Tilly"]);
    expect(events.find((e) => e.id === "cal:eye2")?.role).toBe("near_duplicate");
    expect(events.find((e) => e.id === "cal:swim")).toBeUndefined();
  });

  it("keeps the frozen copy after the event is deleted", async () => {
    const stub = stubFor("mistakes-2");
    const first = await seedDuplicates(stub);
    await stub.createMistakeReport({
      reporterId: "telegram:1",
      reporterName: "Viv",
      source: "app_event",
      targetKind: "event",
      targetId: first.id,
    });
    await stub.deleteCalendarEvent(first.id);
    const [report] = await stub.listMistakeReports();
    expect(report?.snapshot.events.find((e) => e.role === "target")?.title).toBe("Hearing test Tilly");
  });

  it("rate-limits a reporter to 20 an hour and caps comments at 2000 chars", async () => {
    const stub = stubFor("mistakes-3");
    for (let i = 0; i < 20; i++) {
      const r = await stub.createMistakeReport({
        reporterId: "telegram:1",
        reporterName: "Viv",
        source: "app_chat",
        comment: i === 0 ? "y".repeat(3000) : null,
      });
      expect(r.ok).toBe(true);
    }
    const blocked = await stub.createMistakeReport({ reporterId: "telegram:1", reporterName: "Viv", source: "app_chat" });
    expect(blocked).toEqual({ ok: false, error: "rate_limited" });
    const other = await stub.createMistakeReport({ reporterId: "telegram:2", reporterName: "Alex", source: "app_chat" });
    expect(other.ok).toBe(true);
    const all = await stub.listMistakeReports({ limit: 200 });
    expect(all).toHaveLength(21);
    expect(all.find((r) => r.comment && r.comment.length > 100)?.comment?.length).toBe(2000);
  });

  it("marks reviewed, filters by status, deletes", async () => {
    const stub = stubFor("mistakes-4");
    const r = await stub.createMistakeReport({ reporterId: "telegram:1", reporterName: "Viv", source: "app_chat" });
    if (!r.ok) throw new Error("expected ok");
    expect(await stub.setMistakeReportStatus(r.report.id, "reviewed")).toBe(true);
    expect(await stub.listMistakeReports({ status: "open" })).toHaveLength(0);
    expect(await stub.listMistakeReports({ status: "reviewed" })).toHaveLength(1);
    expect(await stub.deleteMistakeReport(r.report.id)).toBe(true);
    expect(await stub.deleteMistakeReport(r.report.id)).toBe(false);
    expect(await stub.setMistakeReportStatus("nope", "reviewed")).toBe(false);
  });

  it("keeps the last 7 sent briefings per recipient and snapshots the latest", async () => {
    const stub = stubFor("mistakes-5");
    for (let i = 1; i <= 8; i++) {
      await stub.recordSentBriefing("tg-chat-1", `briefing ${i}`, `2037-12-0${i}T07:30:00Z`);
    }
    await stub.recordSentBriefing("tg-chat-2", "other", "2037-12-09T07:30:00Z");
    expect(await stub.latestSentBriefing("tg-chat-1")).toEqual({ sentAt: "2037-12-08T07:30:00Z", text: "briefing 8" });
    expect(await stub.countSentBriefings("tg-chat-1")).toBe(7);
    const r = await stub.createMistakeReport({
      reporterId: "telegram:1",
      reporterName: "Viv",
      source: "briefing",
      targetKind: "briefing",
      channel: "telegram",
      senderId: "tg-chat-1",
    });
    if (!r.ok) throw new Error("expected ok");
    expect(r.report.snapshot.briefing?.text).toBe("briefing 8");
  });

  it("snapshots the reporter's recent conversation with Kinbrain's replies", async () => {
    const stub = stubFor("mistakes-6");
    await stub.recordMessage({ id: "m1", channel: "telegram", senderId: "tg-chat-1", senderName: "Viv", role: "user", text: "Tilly hearing test Weds 9am" });
    await stub.recordMessage({ id: "m1:reply", channel: "telegram", senderId: "tg-chat-1", senderName: "Kinbrain", role: "assistant", text: "Added for Thursday" });
    await stub.recordMessage({ id: "x1", channel: "telegram", senderId: "tg-chat-9", senderName: "Alex", role: "user", text: "unrelated" });
    const r = await stub.createMistakeReport({
      reporterId: "telegram:1",
      reporterName: "Viv",
      source: "chat",
      channel: "telegram",
      senderId: "tg-chat-1",
    });
    if (!r.ok) throw new Error("expected ok");
    expect(r.report.snapshot.messages.map((m) => m.id)).toEqual(["m1", "m1:reply"]);
  });
});

describe("review fixes", () => {
  it("includes a repeating event that started long ago in a briefing snapshot", async () => {
    const stub = stubFor("mistakes-fix-1");
    await stub.upsertCalendarEvent({
      id: "cal:swim-weekly",
      kind: "routine",
      title: "Swimming",
      start_at: "2015-09-02T16:00:00Z",
      rrule: "FREQ=WEEKLY;BYDAY=WE",
    });
    await stub.recordSentBriefing("tg-1", "Morning", new Date().toISOString());
    const r = await stub.createMistakeReport({ reporterId: "telegram:1", reporterName: "Viv", source: "briefing", targetKind: "briefing", channel: "telegram", senderId: "tg-1" });
    if (!r.ok) throw new Error("expected ok");
    expect(r.report.snapshot.events.find((e) => e.id === "cal:swim-weekly")?.role).toBe("briefing_window");
  });

  it("only counts events changed during the conversation as touched", async () => {
    const stub = stubFor("mistakes-fix-2");
    const old = new Date(Date.now() - 10 * 86_400_000).toISOString();
    await stub.recordMessage({ id: "q1", channel: "telegram", senderId: "tg-1", senderName: "Viv", role: "user", text: "hi", createdAt: old });
    await stub.recordMessage({ id: "q1:reply", channel: "telegram", senderId: "tg-1", senderName: "Kinbrain", role: "assistant", text: "hello", createdAt: old });
    // Changed today by someone else, long after the conversation.
    await stub.upsertCalendarEvent({ id: "cal:other", kind: "event", title: "Book club", start_at: "2037-12-20T19:00:00Z" });
    const r = await stub.createMistakeReport({ reporterId: "telegram:1", reporterName: "Viv", source: "chat", channel: "telegram", senderId: "tg-1" });
    if (!r.ok) throw new Error("expected ok");
    expect(r.report.snapshot.events.find((e) => e.id === "cal:other")).toBeUndefined();
  });

  it("snapshots the briefing whose channel message was quoted", async () => {
    const stub = stubFor("mistakes-fix-3");
    await stub.recordSentBriefing("tg-1", "Monday briefing", "2037-12-07T07:30:00Z", "701");
    await stub.recordSentBriefing("tg-1", "Tuesday briefing", "2037-12-08T07:30:00Z", "702");
    expect(await stub.sentBriefingByChannelId("tg-1", "701")).toEqual({ sentAt: "2037-12-07T07:30:00Z", text: "Monday briefing" });
    expect(await stub.sentBriefingByChannelId("tg-1", "999")).toBeNull();
    const r = await stub.createMistakeReport({ reporterId: "telegram:1", reporterName: "Viv", source: "briefing", targetKind: "briefing", channelMsgId: "701", channel: "telegram", senderId: "tg-1" });
    if (!r.ok) throw new Error("expected ok");
    expect(r.report.snapshot.briefing?.text).toBe("Monday briefing");
  });

  it("returns 10 reports by default and at most 50", async () => {
    const stub = stubFor("mistakes-fix-4");
    for (let i = 0; i < 12; i++) {
      await stub.createMistakeReport({ reporterId: `telegram:${i}`, reporterName: "Viv", source: "app_chat" });
    }
    expect(await stub.listMistakeReports()).toHaveLength(10);
    expect(await stub.listMistakeReports({ limit: 500 })).toHaveLength(12);
  });
});
