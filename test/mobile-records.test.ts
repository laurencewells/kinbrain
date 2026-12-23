import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/index";
import type { EmailSender, OtpEmailParams } from "../src/email/resend";
import { putPortalUser } from "../src/security/routing";

class CaptureEmailSender implements EmailSender {
  lastCode = "";
  async sendOtp(params: OtpEmailParams): Promise<void> {
    this.lastCode = params.code;
  }
}

async function setup() {
  const familyId = `mob_rec_${crypto.randomUUID().slice(0, 8)}`;
  const email = `${familyId}@example.com`;
  await putPortalUser(env, { email, familyId, role: "member", status: "active" });
  const emailSender = new CaptureEmailSender();
  const app = createApp({ mobileEmailSender: emailSender, disableQueue: true });
  const testEnv = { ...env };
  const post = (path: string, body: unknown) =>
    app.fetch(
      new Request(`https://kinbrain.example.com${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      testEnv
    );
  await post("/api/mobile/auth/request-code", { email });
  const verify = await post("/api/mobile/auth/verify-code", { email, code: emailSender.lastCode });
  const { token } = (await verify.json()) as { token: string };
  const call = (method: string, path: string, body?: unknown) =>
    app.fetch(
      new Request(`https://kinbrain.example.com/api/mobile${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }),
      testEnv
    );
  const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName(familyId));
  return { call, stub };
}

describe("Mobile records API", () => {
  it("adds a person, refuses a duplicate, and edits its notes", async () => {
    const { call, stub } = await setup();

    const created = await call("POST", "/node", { type: "Person", label: "Granny Pat", notes: "Lives in Leeds" });
    expect(created.status).toBe(201);
    const { node } = (await created.json()) as { node: { id: string; type: string; label: string } };
    expect(node).toMatchObject({ type: "Person", label: "Granny Pat" });
    expect(node.id).toBe("person:granny-pat");

    const stored = await stub.getNodeById(node.id);
    expect(stored?.props.notes).toBe("Lives in Leeds");

    const dup = await call("POST", "/node", { type: "Person", label: "granny pat" });
    expect(dup.status).toBe(409);

    // The app sends notes inside props.
    const patched = await call("PATCH", `/node/${encodeURIComponent(node.id)}`, {
      label: "Granny Pat",
      props: { notes: "Moved to York" },
    });
    expect(patched.status).toBe(200);
    expect((await stub.getNodeById(node.id))?.props.notes).toBe("Moved to York");

    // Other details can be edited too; an empty value removes one.
    await call("PATCH", `/node/${encodeURIComponent(node.id)}`, {
      label: "Granny Pat",
      props: { notes: "Moved to York", phone: "01632 960001", "bad key!": "x" },
    });
    let props = (await stub.getNodeById(node.id))?.props ?? {};
    expect(props.phone).toBe("01632 960001");
    expect(props["bad key!"]).toBeUndefined();
    await call("PATCH", `/node/${encodeURIComponent(node.id)}`, { props: { phone: "" } });
    props = (await stub.getNodeById(node.id))?.props ?? {};
    expect(props.phone).toBeUndefined();
    expect(props.notes).toBe("Moved to York");
  });

  it("rejects record types the app cannot create", async () => {
    const { call } = await setup();
    const res = await call("POST", "/node", { type: "Document", label: "Something" });
    expect(res.status).toBe(400);
  });
  it("PATCH attendees replaces who's going and keeps other links", async () => {
    const { call, stub } = await setup();
    await stub.commitMutation({
      nodes: [
        { id: "person:viv", type: "Person", label: "Viv" },
        { id: "person:ella", type: "Person", label: "Ella" },
        { id: "item:kit", type: "Item", label: "Kit bag" },
      ],
      edges: [],
    });
    await stub.upsertCalendarEvent({
      id: "cal:match",
      kind: "event",
      title: "Match",
      start_at: "2037-12-12T10:00:00Z",
      timezone: "Europe/London",
      links: [
        { node_id: "person:viv", relation: "ATTENDS" },
        { node_id: "item:kit", relation: "REQUIRES" },
      ],
    });
    const res = await call("PATCH", "/calendar/cal:match", { attendees: ["person:ella"] });
    expect(res.status).toBe(200);
    const links = ((await stub.getCalendarEventById("cal:match"))?.links ?? []).map((l) => `${l.relation} ${l.node_id}`).sort();
    expect(links).toEqual(["ATTENDS person:ella", "REQUIRES item:kit"]);

    // Everyone: no Person links at all.
    await call("PATCH", "/calendar/cal:match", { attendees: [] });
    const after = ((await stub.getCalendarEventById("cal:match"))?.links ?? []).map((l) => `${l.relation} ${l.node_id}`);
    expect(after).toEqual(["REQUIRES item:kit"]);
  });
  it("PATCH involves links records ABOUT without making the event theirs, and kind can change", async () => {
    const { call, stub } = await setup();
    await stub.commitMutation({
      nodes: [
        { id: "person:viv", type: "Person", label: "Viv" },
        { id: "person:grandma-jean", type: "Person", label: "Grandma Jean" },
        { id: "pet:biscuit", type: "Pet", label: "Biscuit" },
      ],
      edges: [],
    });
    await stub.upsertCalendarEvent({
      id: "cal:visit",
      kind: "event",
      title: "Visit",
      start_at: "2037-12-12T10:00:00Z",
      timezone: "Europe/London",
      links: [{ node_id: "person:viv", relation: "ATTENDS" }],
    });
    const res = await call("PATCH", "/calendar/cal:visit", {
      involves: ["person:grandma-jean", "pet:biscuit"],
      kind: "routine",
    });
    expect(res.status).toBe(200);
    const saved = await stub.getCalendarEventById("cal:visit");
    expect(saved?.kind).toBe("routine");
    expect((saved?.links ?? []).map((l) => `${l.relation} ${l.node_id}`).sort()).toEqual([
      "ABOUT person:grandma-jean",
      "ABOUT pet:biscuit",
      "ATTENDS person:viv",
    ]);
    // Replacing involves keeps who's going.
    await call("PATCH", "/calendar/cal:visit", { involves: [] });
    const after = ((await stub.getCalendarEventById("cal:visit"))?.links ?? []).map((l) => `${l.relation} ${l.node_id}`);
    expect(after).toEqual(["ATTENDS person:viv"]);
    expect((await call("PATCH", "/calendar/cal:visit", { involves: ["thing:ghost"] })).status).toBe(400);
  });
  it("PATCH attendees refuses ids that aren't people, and keeps the links", async () => {
    const { call, stub } = await setup();
    await stub.commitMutation({
      nodes: [
        { id: "person:viv", type: "Person", label: "Viv" },
        { id: "item:kit", type: "Item", label: "Kit bag" },
      ],
      edges: [],
    });
    await stub.upsertCalendarEvent({
      id: "cal:match",
      kind: "event",
      title: "Match",
      start_at: "2037-12-12T10:00:00Z",
      timezone: "Europe/London",
      links: [{ node_id: "person:viv", relation: "ATTENDS" }],
    });
    expect((await call("PATCH", "/calendar/cal:match", { attendees: ["item:kit"] })).status).toBe(400);
    expect((await call("PATCH", "/calendar/cal:match", { attendees: ["person:ghost"] })).status).toBe(400);
    const links = ((await stub.getCalendarEventById("cal:match"))?.links ?? []).map((l) => `${l.relation} ${l.node_id}`);
    expect(links).toEqual(["ATTENDS person:viv"]);
  });

  it("PATCH attendees on one occurrence sets who goes to that occurrence", async () => {
    const { call, stub } = await setup();
    await stub.commitMutation({
      nodes: [
        { id: "person:viv", type: "Person", label: "Viv" },
        { id: "person:ella", type: "Person", label: "Ella" },
      ],
      edges: [],
    });
    await stub.upsertCalendarEvent({
      id: "cal:swim",
      kind: "routine",
      title: "Swimming",
      start_at: "2037-12-01T17:00:00Z",
      timezone: "Europe/London",
      rrule: "FREQ=WEEKLY;BYDAY=TU",
      links: [{ node_id: "person:viv", relation: "ATTENDS" }],
    });
    const res = await call("PATCH", "/calendar/cal:swim", {
      recurrenceInstanceDate: "2037-12-08",
      start_at: "2037-12-08T17:00:00Z",
      attendees: ["person:ella"],
    });
    expect(res.status).toBe(200);
    const { event } = (await res.json()) as { event: { id: string; links: Array<{ node_id: string; relation: string }> } };
    expect(event.links.map((l) => `${l.relation} ${l.node_id}`)).toEqual(["ATTENDS person:ella"]);
    // The series keeps Viv.
    const series = ((await stub.getCalendarEventById("cal:swim"))?.links ?? []).map((l) => `${l.relation} ${l.node_id}`);
    expect(series).toEqual(["ATTENDS person:viv"]);
  });
});
