import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { telegramRoutingKey } from "../src/adapters/telegram";
import type {
  InteractiveButton,
  MessagingAdapter,
} from "../src/adapters/types";
import type { KinbrainAgent, KinbrainAgentInput } from "../src/ai/agent";
import {
  emailRoutingKey,
  type QueuedInboundEmailPayload,
} from "../src/email/ingest";
import type { KinbrainEnv } from "../src/env";
import {
  createApp,
  handleInboundEmail,
  handleIncomingQueueBatch,
  type QueuedIncomingPayload,
} from "../src/index";
import { processIncomingMessages } from "../src/interceptor";

describe("KinbrainDO Email Allowlist & Ingestion Idempotency", () => {
  it("manages approved sender allowlist (exact & @domain), denies unknown senders, and deduplicates Message-IDs", async () => {
    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName("family-email-do"));

    // Deny by default when allowlist is empty
    expect(await stub.isEmailSenderAllowed("parent@mail.example")).toBe(false);

    // Reject invalid pattern
    const invalid = await stub.addEmailAllowlistEntry("not-valid", "Admin");
    expect(invalid.ok).toBe(false);

    // Add exact email and domain wildcard
    const addedExact = await stub.addEmailAllowlistEntry(
      "Parent@mail.example",
      "Admin",
      "Mum"
    );
    expect(addedExact.ok).toBe(true);
    const addedDomain = await stub.addEmailAllowlistEntry(
      "@StMarys.example",
      "Admin",
      "School"
    );
    expect(addedDomain.ok).toBe(true);

    const list = await stub.listEmailAllowlist();
    expect(list).toHaveLength(2);
    expect(list.map((e) => e.pattern)).toEqual([
      "@stmarys.example",
      "parent@mail.example",
    ]);

    expect(await stub.isEmailSenderAllowed("parent@mail.example")).toBe(true);
    expect(await stub.isEmailSenderAllowed("headteacher@stmarys.example")).toBe(
      true
    );
    expect(await stub.isEmailSenderAllowed("spoof@evil-stmarys.example")).toBe(
      false
    );

    // Remove exact sender -> immediately denied
    const removed = await stub.removeEmailAllowlistEntry(
      "parent@mail.example",
      "Admin"
    );
    expect(removed.removed).toBe(true);
    expect(await stub.isEmailSenderAllowed("parent@mail.example")).toBe(false);

    // Idempotent claim by RFC 5322 Message-ID
    const claim1 = await stub.claimInboundEmail({
      id: "email-1",
      messageId: "<abc-123@stmarys.example>",
      sender: "office@stmarys.example",
      recipient: "hartley@kinbrain.example.com",
      subject: "Newsletter",
      attachmentCount: 1,
      receivedAt: "2037-12-03T09:00:00.000Z",
    });
    expect(claim1.claimed).toBe(true);

    // Retry with same Message-ID is rejected as already claimed
    const claim2 = await stub.claimInboundEmail({
      id: "email-2",
      messageId: "<abc-123@stmarys.example>",
      sender: "office@stmarys.example",
      recipient: "hartley@kinbrain.example.com",
      subject: "Newsletter",
      attachmentCount: 1,
      receivedAt: "2037-12-03T09:01:00.000Z",
    });
    expect(claim2.claimed).toBe(false);

    await stub.updateInboundEmailStatus("email-1", "processed");
    const recent = await stub.listRecentIngestedEmails(10);
    expect(recent).toHaveLength(1);
    expect(recent[0]).toMatchObject({
      id: "email-1",
      status: "processed",
      subject: "Newsletter",
    });
  });

  it("silently drops unrouted recipients and non-allowlisted senders, and queues approved emails to R2 + INCOMING_QUEUE without running LLM in email()", async () => {
    const familyId = "family-email-e2e";
    const inboundAddr = "hartley@kinbrain.example.com";
    const sentToQueue: QueuedIncomingPayload[] = [];
    const testEnv = {
      ...env,
      INCOMING_QUEUE: {
        async send(body: QueuedIncomingPayload) {
          sentToQueue.push(body);
        },
        async sendBatch() {},
      },
    } as unknown as KinbrainEnv;

    await testEnv.USER_ROUTING.put(
      emailRoutingKey(inboundAddr),
      JSON.stringify({ familyId, role: "member", status: "active" })
    );

    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(familyId));
    await stub.addEmailAllowlistEntry("@stmarys.example", "Dad", "St Marys");
    await stub.setApprovalMode("relaxed", "Dad");
    await stub.registerRecipient(
      { channel: "telegram", recipientId: "9001", name: "Dad", role: "admin" },
      "Europe/London"
    );
    await stub.registerRecipient(
      { channel: "telegram", recipientId: "9002", name: "Leo", role: "child" },
      "Europe/London"
    );

    const makeForwardableEmail = (
      from: string,
      to: string,
      rawMime: string
    ): ForwardableEmailMessage => {
      const bytes = new TextEncoder().encode(rawMime);
      const headers = new Headers();
      const msgIdMatch = rawMime.match(/^Message-ID:\s*(.+)$/im);
      if (msgIdMatch) headers.set("message-id", msgIdMatch[1]!.trim());
      return {
        from,
        to,
        headers,
        raw: new ReadableStream({
          start(controller) {
            controller.enqueue(bytes);
            controller.close();
          },
        }),
        rawSize: bytes.byteLength,
        setReject() {},
        async forward() {
          return { messageId: "fwd-1" };
        },
        async reply() {
          return { messageId: "rep-1" };
        },
      } as unknown as ForwardableEmailMessage;
    };

    const boundary = "----=_Part_999";
    const icsText = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "SUMMARY:School Sports Day",
      "DTSTART:20371212T093000Z",
      "DTEND:20371212T120000Z",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");

    const mime = [
      "From: School Office <office@stmarys.example>",
      `To: ${inboundAddr}`,
      "Subject: Friday Sports Day",
      "Message-ID: <sports-day-2037@stmarys.example>",
      "MIME-Version: 1.0",
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
      "",
      `--${boundary}`,
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Reminder: Sports Day is Friday 12 Dec at 09:30. Bring PE kit!",
      `--${boundary}`,
      'Content-Type: text/calendar; name="sports.ics"',
      'Content-Disposition: attachment; filename="sports.ics"',
      "Content-Transfer-Encoding: base64",
      "",
      btoa(icsText),
      `--${boundary}--`,
      "",
    ].join("\r\n");

    // 1. Unknown recipient -> silently dropped
    await handleInboundEmail(
      makeForwardableEmail("office@stmarys.example", "nobody@kinbrain.example.com", mime),
      testEnv
    );
    expect(sentToQueue).toHaveLength(0);

    // 2. Non-allowlisted sender -> silently dropped
    await handleInboundEmail(
      makeForwardableEmail("spammer@evil.example.com", inboundAddr, mime),
      testEnv
    );
    expect(sentToQueue).toHaveLength(0);

    // 3. Approved sender -> archived to R2 & enqueued immediately
    await handleInboundEmail(
      makeForwardableEmail("office@stmarys.example", inboundAddr, mime),
      testEnv
    );
    expect(sentToQueue).toHaveLength(1);
    const queued = sentToQueue[0] as QueuedInboundEmailPayload;
    expect(queued.kind).toBe("inbound_email");
    expect(queued.familyId).toBe(familyId);
    expect(queued.attachments).toHaveLength(1);
    expect(await testEnv.MEDIA_BUCKET.get(queued.bodyR2Key)).not.toBeNull();
    expect(await testEnv.MEDIA_BUCKET.get(queued.attachments[0]!.r2Key)).not.toBeNull();

    // 4. Duplicate SMTP retry with same Message-ID -> skipped idempotently
    await handleInboundEmail(
      makeForwardableEmail("office@stmarys.example", inboundAddr, mime),
      testEnv
    );
    expect(sentToQueue).toHaveLength(1);

    // 5. Queue consumer processes the email, runs agent (capped to 'smart' mode),
    //    archives Document nodes, and delivers Confirm/Ignore card cross-channel to Dad (not child Leo)!
    const capturedInputs: KinbrainAgentInput[] = [];
    const agent: KinbrainAgent = {
      async run(input) {
        capturedInputs.push(input);
        const staged = await input.stub.stageAction("Email (office@stmarys.example)", {
          summary: "Add School Sports Day (2037-12-12 09:30) from Friday Sports Day email?",
          stakes: "high",
          reason: "Calendar event extracted from school email",
          nodes: [],
          edges: [],
          calendarProposals: [
            {
              op: "upsert",
              kind: "event",
              title: "School Sports Day",
              start_at: "2037-12-12T09:30:00Z",
              end_at: "2037-12-12T12:00:00Z",
              all_day: false,
            },
          ],
        });
        return {
          replyText: "Found School Sports Day on 12 Dec at 09:30.",
          stagedProposals: [{ staged, summary: staged.payload.summary }],
          committedLowStakes: [],
          toolCallsUsed: ["propose_calendar_change"],
        };
      },
    };

    const sentTexts: Array<{ to: string; body: string }> = [];
    const sentButtons: Array<{
      to: string;
      body: string;
      buttons: InteractiveButton[];
    }> = [];
    const tgAdapter: MessagingAdapter = {
      channel: "telegram",
      async verifySignature() {
        return true;
      },
      parseIncoming() {
        return [];
      },
      async sendText(to, body) {
        sentTexts.push({ to, body });
      },
      async sendInteractiveButtons(to, body, buttons) {
        sentButtons.push({ to, body, buttons });
      },
    };

    let acked = false;
    const batch = {
      queue: "kinbrain-incoming",
      messages: [
        {
          id: "q-email-1",
          timestamp: new Date(),
          body: queued,
          attempts: 1,
          ack() {
            acked = true;
          },
          retry() {},
        },
      ],
      ackAll() {},
      retryAll() {},
    } as unknown as MessageBatch<QueuedIncomingPayload>;

    await handleIncomingQueueBatch(batch, testEnv, {
      telegramAdapter: tgAdapter,
      agent,
    });

    expect(acked).toBe(true);
    expect(capturedInputs).toHaveLength(1);
    // Untrusted external emails must cap 'relaxed' mode down to 'smart'!
    expect(capturedInputs[0]!.workingMemory.approvalMode).toBe("smart");
    expect(capturedInputs[0]!.text).toContain("<untrusted_email_content>");
    expect(capturedInputs[0]!.text).toContain("School Sports Day");

    // Cross-channel delivery: Dad (9001, admin) gets the Confirm/Ignore card; Child Leo (9002) does not
    expect(sentButtons.some((b) => b.to === "9001")).toBe(true);
    expect(sentButtons.some((b) => b.to === "9002")).toBe(false);
    expect(sentButtons[0]!.body).toContain("Friday Sports Day");
    expect(sentButtons[0]!.buttons.map((b) => b.title)).toEqual([
      "Confirm",
      "Ignore",
    ]);

    // Email & attachment Document nodes were archived into SQLite immediately
    const snapshot = await stub.getGraphSnapshot();
    const docNodes = snapshot.nodes.filter((n) => n.type === "Document");
    expect(docNodes.length).toBeGreaterThanOrEqual(2);
  });

  it("supports admin /email slash commands (0 AI tokens) and /admin/api/household/:id/email* endpoints", async () => {
    const familyId = "family-email-admin";
    const testEnv = {
      ...env,
      ADMIN_API_TOKEN: "email-admin-secret",
    } as KinbrainEnv;

    await testEnv.USER_ROUTING.put(
      telegramRoutingKey(8101),
      JSON.stringify({ familyId, role: "admin", status: "active" })
    );
    await testEnv.USER_ROUTING.put(
      telegramRoutingKey(8102),
      JSON.stringify({ familyId, role: "member", status: "active" })
    );

    const app = createApp();
    const authHeaders = {
      Authorization: "Bearer email-admin-secret",
      "Content-Type": "application/json",
    };

    // 1. Admin API: bind inbound email route + add allowlist entry
    const routeRes = await app.fetch(
      new Request(
        `https://kinbrain.test/admin/api/household/${familyId}/email/routes`,
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            address: "hartley-inbox@kinbrain.example.com",
            label: "Hartley Inbound",
          }),
        }
      ),
      testEnv
    );
    expect(routeRes.status).toBe(200);

    const allowRes = await app.fetch(
      new Request(
        `https://kinbrain.test/admin/api/household/${familyId}/email/allowlist`,
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            pattern: "@school.example",
            label: "Primary School",
          }),
        }
      ),
      testEnv
    );
    expect(allowRes.status).toBe(200);

    const getRes = await app.fetch(
      new Request(`https://kinbrain.test/admin/api/household/${familyId}/email`, {
        headers: { Authorization: "Bearer email-admin-secret" },
      }),
      testEnv
    );
    expect(getRes.status).toBe(200);
    const emailPanel = (await getRes.json()) as {
      inboundRoutes: Array<{ address: string }>;
      allowlist: Array<{ pattern: string }>;
    };
    expect(emailPanel.inboundRoutes.map((r) => r.address)).toContain(
      "hartley-inbox@kinbrain.example.com"
    );
    expect(emailPanel.allowlist.map((a) => a.pattern)).toContain(
      "@school.example"
    );

    // 2. Non-admin /email is blocked
    const sentTexts: Array<{ to: string; body: string }> = [];
    const adapter: MessagingAdapter = {
      channel: "telegram",
      async verifySignature() {
        return true;
      },
      parseIncoming() {
        return [];
      },
      async sendText(to, body) {
        sentTexts.push({ to, body });
      },
      async sendInteractiveButtons() {},
    };

    // 2. /email slash commands are disabled in chat (managed via /admin only)
    await processIncomingMessages(
      [
        {
          channel: "telegram",
          messageId: "em-1",
          senderId: "8102",
          routingKey: telegramRoutingKey(8102),
          senderName: "Member",
          timestamp: "2037-12-03T10:00:00.000Z",
          text: "/email allow mum@mail.example",
        },
      ],
      testEnv,
      { adapter }
    );
    expect(sentTexts[0]?.body.toLowerCase()).toContain("disabled in chat");

    await processIncomingMessages(
      [
        {
          channel: "telegram",
          messageId: "em-2",
          senderId: "8101",
          routingKey: telegramRoutingKey(8101),
          senderName: "Admin",
          timestamp: "2037-12-03T10:01:00.000Z",
          text: "/email allow mum@mail.example Mum",
        },
      ],
      testEnv,
      { adapter }
    );
    expect(sentTexts[1]?.body.toLowerCase()).toContain("disabled in chat");

    // 4. Admin API DELETE route & allowlist entry
    const delAllowRes = await app.fetch(
      new Request(
        `https://kinbrain.test/admin/api/household/${familyId}/email/allowlist/${encodeURIComponent("@school.example")}`,
        {
          method: "DELETE",
          headers: { Authorization: "Bearer email-admin-secret" },
        }
      ),
      testEnv
    );
    expect(delAllowRes.status).toBe(200);

    const delRouteRes = await app.fetch(
      new Request(
        `https://kinbrain.test/admin/api/household/${familyId}/email/routes/${encodeURIComponent("hartley-inbox@kinbrain.example.com")}`,
        {
          method: "DELETE",
          headers: { Authorization: "Bearer email-admin-secret" },
        }
      ),
      testEnv
    );
    expect(delRouteRes.status).toBe(200);
  });
});
