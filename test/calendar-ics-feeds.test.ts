import {
  createExecutionContext,
  reset,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TelegramAdapter, telegramRoutingKey } from "../src/adapters/telegram";
import type { InteractiveButton } from "../src/adapters/types";
import type { KinbrainAgent } from "../src/ai/agent";
import {
  mintCalendarFeedToken,
  narrowFeedFilter,
  revokeCalendarFeedToken,
} from "../src/calendar/feeds";
import { buildIcsFeed } from "../src/calendar/icsFeed";
import type { KinbrainEnv } from "../src/env";
import { createApp } from "../src/index";
import { putRoutingMembership } from "../src/security/routing";
import { parseIcsEvents } from "../src/skills/icsCalendar";

const testEnv: KinbrainEnv = env;
const SECRET = "test-telegram-secret";

class RecordingTelegramAdapter extends TelegramAdapter {
  readonly sentTexts: Array<{ recipientId: string; body: string }> = [];
  readonly sentButtons: Array<{
    recipientId: string;
    body: string;
    buttons: InteractiveButton[];
  }> = [];

  override async sendText(recipientId: string, body: string): Promise<void> {
    this.sentTexts.push({ recipientId, body });
  }
  override async sendInteractiveButtons(
    recipientId: string,
    body: string,
    buttons: InteractiveButton[]
  ): Promise<void> {
    this.sentButtons.push({ recipientId, body, buttons });
  }
  override async acknowledgeCallback(): Promise<void> {}
  override async sendTyping(): Promise<void> {}
}

function postTg(payload: unknown) {
  return new Request("https://kinbrain.test/webhook/telegram", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-telegram-bot-api-secret-token": SECRET,
    },
    body: JSON.stringify(payload),
  });
}

beforeEach(async () => {});

afterEach(async () => {
  await reset();
});

describe("Live .ics subscription feeds, scope security, ts-ics parser & /calendar command", () => {
  it("renders RFC 5545 .ics feeds with exclusive all-day DTEND (+1d), transparent deadlines, RRULE/EXDATE, and linked context", () => {
    const ics = buildIcsFeed({
      calendarName: "Hartley Family",
      timezone: "Europe/London",
      events: [
        {
          id: "cal:christmas-trip",
          uid: "cal:christmas-trip@kinbrain.local",
          kind: "event",
          title: "Cornwall Trip",
          start_at: "2037-12-24",
          end_at: "2037-12-26",
          all_day: true,
          timezone: "Europe/London",
          rrule: null,
          exdates: [],
          recurrence_parent_id: null,
          recurrence_instance_date: null,
          status: "confirmed",
          location: "St Ives",
          notes: "Cottage check-in 3pm",
          reminder_minutes: null,
          sequence: 0,
          supersedes_id: null,
          source_msg_id: null,
          created_by: "Robin",
          created_at: "2037-12-03T00:00:00Z",
          updated_at: "2037-12-03T00:00:00Z",
          links: [],
        },
        {
          id: "cal:volvo-mot",
          uid: "cal:volvo-mot@kinbrain.local",
          kind: "deadline",
          title: "Volvo MOT Due",
          start_at: "2037-12-15",
          end_at: null,
          all_day: true,
          timezone: "Europe/London",
          rrule: null,
          exdates: [],
          recurrence_parent_id: null,
          recurrence_instance_date: null,
          status: "confirmed",
          location: null,
          notes: null,
          reminder_minutes: 1440,
          sequence: 0,
          supersedes_id: null,
          source_msg_id: null,
          created_by: "Robin",
          created_at: "2037-12-03T00:00:00Z",
          updated_at: "2037-12-03T00:00:00Z",
          links: [
            {
              node_id: "vehicle:volvo-xc60",
              relation: "ABOUT",
              props: {},
              node_type: "Vehicle",
              node_label: "Volvo XC60",
            },
          ],
        },
        {
          id: "cal:football",
          uid: "cal:football@kinbrain.local",
          kind: "routine",
          title: "Football Practice",
          start_at: "2037-12-03T17:00:00Z",
          end_at: "2037-12-03T18:00:00Z",
          all_day: false,
          timezone: "Europe/London",
          rrule: "FREQ=WEEKLY;BYDAY=TH",
          exdates: ["2037-12-24"],
          recurrence_parent_id: null,
          recurrence_instance_date: null,
          status: "confirmed",
          location: "West Park",
          notes: null,
          reminder_minutes: 30,
          sequence: 1,
          supersedes_id: null,
          source_msg_id: null,
          created_by: "Robin",
          created_at: "2037-12-03T00:00:00Z",
          updated_at: "2037-12-03T00:00:00Z",
          links: [
            {
              node_id: "person:leo",
              relation: "ATTENDS",
              props: {},
              node_type: "Person",
              node_label: "Leo",
            },
            {
              node_id: "item:shin-pads",
              relation: "REQUIRES",
              props: {},
              node_type: "Item",
              node_label: "Shin Pads",
            },
            {
              node_id: "doc:club-letter",
              relation: "PROVES",
              props: {},
              node_type: "Document",
              node_label: "club-letter.pdf",
            },
          ],
        },
      ],
    });

    // Unfold RFC 5545 folded lines before asserting
    const unfolded = ics.replace(/\r?\n[ \t]/g, "");
    expect(unfolded).toContain("DTSTART;VALUE=DATE:20371224");
    expect(unfolded).toContain("DTEND;VALUE=DATE:20371227");
    expect(unfolded).toContain("TRANSP:TRANSPARENT");
    expect(unfolded).toContain("CATEGORIES:Deadline");
    expect(unfolded).toContain("RRULE:FREQ=WEEKLY;BYDAY=TH");
    expect(unfolded).toMatch(/EXDATE[^:]*:20371224/);
    expect(unfolded).toContain("Leo");
    expect(unfolded).toContain("Shin Pads");
    expect(unfolded).toContain("club-letter.pdf");
    expect(unfolded).toContain("BEGIN:VALARM");
  });

  it("serves GET /calendar/:token.ics with ETag/304, 404 on unknown/revoked, and blocks scope escalation", async () => {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("ics-fam"));
    await stub.commitMutation({
      nodes: [
        { id: "person:robin", type: "Person", label: "Robin" },
        { id: "person:tessa", type: "Person", label: "Tessa" },
      ],
      edges: [],
    });

    await stub.upsertCalendarEvent({
      id: "cal:robin-mtg",
      kind: "event",
      title: "Robin Dentist",
      start_at: "2037-12-10T10:00:00Z",
      end_at: "2037-12-10T11:00:00Z",
      links: [{ node_id: "person:robin", relation: "ATTENDS" }],
    });
    await stub.upsertCalendarEvent({
      id: "cal:tessa-private",
      kind: "event",
      title: "Tessa Private Physio",
      start_at: "2037-12-10T14:00:00Z",
      end_at: "2037-12-10T15:00:00Z",
      links: [{ node_id: "person:tessa", relation: "ATTENDS" }],
    });
    await stub.upsertCalendarEvent({
      id: "cal:family-trip",
      kind: "event",
      title: "Family Holiday",
      start_at: "2037-12-24",
      end_at: "2037-12-26",
      all_day: true,
    });
    await stub.upsertCalendarEvent({
      id: "cal:car-mot",
      kind: "deadline",
      title: "Car MOT Due",
      start_at: "2037-12-15",
      all_day: true,
    });
    await stub.upsertCalendarEvent({
      id: "cal:bin-day",
      kind: "routine",
      title: "Bottle Collection",
      start_at: "2037-12-03",
      all_day: true,
      rrule: "FREQ=WEEKLY;BYDAY=TH",
    });

    const app = createApp();

    // Unknown token -> 404
    const missing = await app.fetch(
      new Request("https://kinbrain.test/calendar/cal_doesnotexist.ics"),
      testEnv
    );
    expect(missing.status).toBe(404);

    // Scoped token: Robin + [event, routine]
    const scoped = await mintCalendarFeedToken(testEnv, {
      familyId: "ics-fam",
      label: "Robin No Deadlines",
      personId: "person:robin",
      kinds: ["event", "routine"],
      createdBy: "Robin",
    });

    // Attempt scope escalation via query params ?person=person:tessa&kind=deadline
    const narrowed = narrowFeedFilter(scoped, {
      personId: "person:tessa",
      kinds: ["deadline"],
    });
    expect(narrowed.personId).toBe("person:robin");
    expect(narrowed.kinds).toEqual(["event", "routine"]);

    const escalatedRes = await app.fetch(
      new Request(
        `https://kinbrain.test/calendar/${scoped.token}.ics?person=person:tessa&kind=deadline`
      ),
      testEnv
    );
    expect(escalatedRes.status).toBe(200);
    expect(escalatedRes.headers.get("content-type")).toContain("text/calendar");
    const etag = escalatedRes.headers.get("etag");
    expect(etag).toBeTruthy();

    const body = await escalatedRes.text();
    expect(body).toContain("Robin Dentist");
    expect(body).toContain("Family Holiday");
    expect(body).toContain("Bottle Collection");
    expect(body).not.toContain("Tessa Private Physio");
    expect(body).not.toContain("Car MOT Due");

    // Conditional ETag -> 304
    const notMod = await app.fetch(
      new Request(
        `https://kinbrain.test/calendar/${scoped.token}.ics?person=person:tessa&kind=deadline`,
        { headers: { "if-none-match": etag! } }
      ),
      testEnv
    );
    expect(notMod.status).toBe(304);

    // Unscoped family token narrowed via ?kind=event
    const unscoped = await mintCalendarFeedToken(testEnv, {
      familyId: "ics-fam",
      label: "All Family",
      createdBy: "Robin",
    });
    const eventsOnlyRes = await app.fetch(
      new Request(`https://kinbrain.test/calendar/${unscoped.token}.ics?kind=event`),
      testEnv
    );
    const eventsOnlyBody = await eventsOnlyRes.text();
    expect(eventsOnlyBody).toContain("Robin Dentist");
    expect(eventsOnlyBody).toContain("Tessa Private Physio");
    expect(eventsOnlyBody).not.toContain("Bottle Collection");
    expect(eventsOnlyBody).not.toContain("Car MOT Due");

    // Revoke token -> 404
    const revoked = await revokeCalendarFeedToken(testEnv, scoped.token, "ics-fam");
    expect(revoked).toBe(true);
    const afterRevoke = await app.fetch(
      new Request(`https://kinbrain.test/calendar/${scoped.token}.ics`),
      testEnv
    );
    expect(afterRevoke.status).toBe(404);
  });

  it("parses .ics invites with TZID, RRULE, and EXDATE via ts-ics", () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//Test//Test//EN",
      "BEGIN:VEVENT",
      "UID:football-1@test",
      "DTSTAMP:20371201T080000Z",
      "SUMMARY:Weekly Football",
      "DTSTART;TZID=Europe/London:20371203T170000",
      "DTEND;TZID=Europe/London:20371203T180000",
      "RRULE:FREQ=WEEKLY;BYDAY=TH",
      "EXDATE;TZID=Europe/London:20371224T170000",
      "LOCATION:West Park",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");

    const parsed = parseIcsEvents(ics);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.summary).toBe("Weekly Football");
    expect(parsed[0]?.dtStart).toContain("2037-12-03T17:00:00");
    expect(parsed[0]?.dtStart).toContain("Europe/London");
    expect(parsed[0]?.rrule).toContain("FREQ=WEEKLY");
    expect(parsed[0]?.exdates?.length).toBeGreaterThan(0);
  });

  it("handles /calendar, /calendar link (DM only), and /calendar revoke at 0 AI tokens", async () => {
    await putRoutingMembership(testEnv, telegramRoutingKey(7001), {
      familyId: "cmd-fam",
      role: "admin",
      status: "active",
      label: "Robin",
    });
    await putRoutingMembership(testEnv, telegramRoutingKey(-100999), {
      familyId: "cmd-fam",
      role: "admin",
      status: "active",
      label: "Hartley Group",
    });

    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("cmd-fam"));
    await stub.upsertCalendarEvent({
      id: "cal:dentist",
      kind: "event",
      title: "Dentist Checkup",
      start_at: "2037-12-04T10:00:00Z",
      end_at: "2037-12-04T11:00:00Z",
    });

    let agentCalls = 0;
    const agent: KinbrainAgent = {
      async run() {
        agentCalls++;
        return {
          replyText: "should not run",
          stagedProposals: [],
          committedLowStakes: [],
          toolCallsUsed: [],
        };
      },
    };
    const adapter = new RecordingTelegramAdapter();
    const app = createApp({ telegramAdapter: adapter, agent });

    // 1. /calendar shows upcoming 7 days at 0 AI tokens
    const ctx1 = createExecutionContext();
    await app.fetch(
      postTg({
        message: {
          message_id: 1,
          from: { id: 7001, first_name: "Robin" },
          chat: { id: 7001, type: "private" },
          date: 2143440000, // 2037-12-03T08:00:00Z
          text: "/calendar",
        },
      }),
      testEnv,
      ctx1
    );
    await waitOnExecutionContext(ctx1);
    expect(agentCalls).toBe(0);
    expect(adapter.sentTexts[0]?.body).toContain("Dentist Checkup");

    // 2. /calendar link and /calendar revoke are disabled in chat (admin console only)
    const ctxGroup = createExecutionContext();
    await app.fetch(
      postTg({
        message: {
          message_id: 2,
          from: { id: 7001, first_name: "Robin" },
          chat: { id: -100999, type: "supergroup", title: "Hartley Family" },
          date: 2143440010,
          text: "/calendar link",
        },
      }),
      testEnv,
      ctxGroup
    );
    await waitOnExecutionContext(ctxGroup);
    expect(adapter.sentTexts[1]?.body.toLowerCase()).toContain("disabled in chat");
    expect(adapter.sentTexts[1]?.body).not.toContain("cal_");

    const ctxDm = createExecutionContext();
    await app.fetch(
      postTg({
        message: {
          message_id: 3,
          from: { id: 7001, first_name: "Robin" },
          chat: { id: 7001, type: "private" },
          date: 2143440020,
          text: "/calendar link no-deadlines",
        },
      }),
      testEnv,
      ctxDm
    );
    await waitOnExecutionContext(ctxDm);
    expect(adapter.sentTexts[2]?.body.toLowerCase()).toContain("disabled in chat");

    const ctxRevoke = createExecutionContext();
    await app.fetch(
      postTg({
        message: {
          message_id: 4,
          from: { id: 7001, first_name: "Robin" },
          chat: { id: 7001, type: "private" },
          date: 2143440030,
          text: "/calendar revoke",
        },
      }),
      testEnv,
      ctxRevoke
    );
    await waitOnExecutionContext(ctxRevoke);
    expect(adapter.sentTexts[3]?.body.toLowerCase()).toContain("disabled in chat");
    expect(agentCalls).toBe(0);
  });
});
