import { env, reset } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import type { KinbrainEnv } from "../src/env";
import { createApp } from "../src/index";
import { putPortalUser } from "../src/security/routing";
import { signInMobile } from "./helpers/mobileSession";

const testEnv = env as unknown as KinbrainEnv;
const FAMILY = "family-mistakes-api";

afterEach(async () => {
  await reset();
});

async function setup() {
  await putPortalUser(testEnv, { email: "admin@kinbrain.test", familyId: FAMILY, role: "admin", status: "active" });
  await putPortalUser(testEnv, { email: "member@kinbrain.test", familyId: FAMILY, role: "member", status: "active" });
  const admin = await signInMobile(testEnv, "admin@kinbrain.test");
  const member = await signInMobile(testEnv, "member@kinbrain.test");
  const app = createApp({ disableQueue: true });
  const call = (token: string, method: string, path: string, body?: unknown) =>
    app.fetch(
      new Request(`https://kinbrain.example.com/api/mobile${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      testEnv
    );
  return { admin, member, call };
}

describe("/api/mobile/mistakes", () => {
  it("lets a member report and only admins list, review and delete", async () => {
    const { admin, member, call } = await setup();
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(FAMILY));
    await stub.upsertCalendarEvent({ id: "cal:x", kind: "event", title: "Hearing test", start_at: "2037-12-10T09:00:00Z" });

    const created = await call(member, "POST", "/mistakes", {
      source: "app_event",
      targetKind: "event",
      targetId: "cal:x",
      reason: "wrong_date",
      comment: "Tuesday not Wednesday",
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };

    expect((await call(member, "GET", "/mistakes")).status).toBe(403);
    expect((await call(member, "POST", `/mistakes/${id}/reviewed`)).status).toBe(403);
    expect((await call(member, "DELETE", `/mistakes/${id}`)).status).toBe(403);

    const listed = await call(admin, "GET", "/mistakes");
    expect(listed.status).toBe(200);
    const { reports } = (await listed.json()) as { reports: Array<{ id: string; reason: string; comment: string; snapshot: { events: Array<{ id: string; role: string }> } }> };
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ id, reason: "wrong_date", comment: "Tuesday not Wednesday" });
    expect(reports[0]?.snapshot.events[0]).toMatchObject({ id: "cal:x", role: "target" });

    expect((await call(admin, "POST", `/mistakes/${id}/reviewed`)).status).toBe(200);
    const open = (await (await call(admin, "GET", "/mistakes?status=open")).json()) as { reports: unknown[] };
    expect(open.reports).toHaveLength(0);

    expect((await call(admin, "DELETE", `/mistakes/${id}`)).status).toBe(200);
    expect((await call(admin, "DELETE", `/mistakes/${id}`)).status).toBe(404);
    expect((await call(admin, "POST", `/mistakes/${id}/reviewed`)).status).toBe(404);
  });

  it("freezes the chat episode around a reported Kinbrain reply", async () => {
    const { admin, member, call } = await setup();
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(FAMILY));
    await stub.recordMessage({ id: "mob:1", channel: "app", senderId: "mobile:member@kinbrain.test", senderName: "member", role: "user", text: "Hearing test Weds", episodeId: "ep-1" });
    await stub.recordMessage({ id: "mob_reply:1", channel: "app", senderId: "kinbrain", senderName: "Kinbrain", role: "assistant", text: "Added Thursday", episodeId: "ep-1" });
    const created = await call(member, "POST", "/mistakes", { source: "app_chat", targetKind: "message", targetId: "mob_reply:1", reason: "wrong_date" });
    expect(created.status).toBe(201);
    const { reports } = (await (await call(admin, "GET", "/mistakes")).json()) as { reports: Array<{ snapshot: { messages: Array<{ id: string }> } }> };
    expect(reports[0]?.snapshot.messages.map((m) => m.id)).toEqual(["mob:1", "mob_reply:1"]);
  });

  it("doesn't attach the reporter's app chat to an event report", async () => {
    const { admin, member, call } = await setup();
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(FAMILY));
    await stub.recordMessage({ id: "mob:p", channel: "app", senderId: "mobile:member@kinbrain.test", senderName: "member", role: "user", text: "private thought", episodeId: "ep-p" });
    await stub.upsertCalendarEvent({ id: "cal:y", kind: "event", title: "Dentist", start_at: "2037-12-10T09:00:00Z" });
    await call(member, "POST", "/mistakes", { source: "app_event", targetKind: "event", targetId: "cal:y" });
    const { reports } = (await (await call(admin, "GET", "/mistakes")).json()) as { reports: Array<{ snapshot: { messages: unknown[] } }> };
    expect(reports[0]?.snapshot.messages).toEqual([]);
  });

  it("rejects a bad source or reason", async () => {
    const { member, call } = await setup();
    expect((await call(member, "POST", "/mistakes", { source: "ops" })).status).toBe(400);
    expect((await call(member, "POST", "/mistakes", { source: "app_chat", reason: "meh" })).status).toBe(400);
    expect((await call(member, "POST", "/mistakes", { source: "app_chat" })).status).toBe(201);
  });

  it("returns 429 once the reporter hits the hourly limit", async () => {
    const { member, call } = await setup();
    for (let i = 0; i < 20; i++) {
      expect((await call(member, "POST", "/mistakes", { source: "app_chat" })).status).toBe(201);
    }
    expect((await call(member, "POST", "/mistakes", { source: "app_chat" })).status).toBe(429);
  });
});
