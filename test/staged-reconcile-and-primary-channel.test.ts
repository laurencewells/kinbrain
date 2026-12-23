import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { selectBriefingRecipients } from "../src/KinbrainDO";
import { createApp } from "../src/index";
import type { EmailSender, OtpEmailParams } from "../src/email/resend";
import { putPortalUser } from "../src/security/routing";

class CaptureEmailSender implements EmailSender {
  lastCode = "";
  async sendOtp(params: OtpEmailParams): Promise<void> {
    this.lastCode = params.code;
  }
}

async function signInMobile(
  app: ReturnType<typeof createApp>,
  testEnv: typeof env,
  emailSender: CaptureEmailSender,
  email: string
): Promise<string> {
  await app.fetch(
    new Request("https://kinbrain.example.com/api/mobile/auth/request-code", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email }),
    }),
    testEnv
  );
  const res = await app.fetch(
    new Request("https://kinbrain.example.com/api/mobile/auth/verify-code", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, code: emailSender.lastCode }),
    }),
    testEnv
  );
  const json = (await res.json()) as { token: string };
  return json.token;
}

describe("selectBriefingRecipients", () => {
  it("defaults to in-app briefings and honours primaryChannels", () => {
    const base = {
      recipients: [
        { channel: "telegram", recipientId: "123456", name: "Matthew", personId: "person:matthew" },
        { channel: "app", recipientId: "mobile:matthew@example.com", name: "Matthew", personId: "person:matthew" },
        { channel: "telegram", recipientId: "-100999", name: "Family Group" },
      ],
    };

    // Default: prefers in-app briefing + group chat
    const def = selectBriefingRecipients(base);
    expect(def.map((r) => `${r.channel}:${r.recipientId}`)).toEqual([
      "telegram:-100999",
      "app:mobile:matthew@example.com",
    ]);

    // Prefer telegram explicitly
    const tg = selectBriefingRecipients({
      ...base,
      primaryChannels: { "person:matthew": "telegram" },
    });
    expect(tg.map((r) => `${r.channel}:${r.recipientId}`)).toEqual([
      "telegram:-100999",
      "telegram:123456",
    ]);

    // Mute daily briefings for Matthew
    const muted = selectBriefingRecipients({
      ...base,
      primaryChannels: { "person:matthew": "none" },
    });
    expect(muted.map((r) => `${r.channel}:${r.recipientId}`)).toEqual([
      "telegram:-100999",
    ]);
  });
});

describe("Per-member primary channel API & DM routing", () => {
  it("exposes linkedChannels in /me, updates primaryChannel, and routes DMs accordingly", async () => {
    const familyId = `prim_${crypto.randomUUID().slice(0, 8)}`;
    const memberEmail = `${familyId}-member@example.com`;
    await putPortalUser(env, {
      email: memberEmail,
      familyId,
      role: "member",
      status: "active",
      personId: "person:matthew",
    });

    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName(familyId));
    await stub.registerRecipient({
      channel: "telegram",
      recipientId: "123456",
      name: "Matthew",
      personId: "person:matthew",
    });

    const emailSender = new CaptureEmailSender();
    const app = createApp({ mobileEmailSender: emailSender, disableQueue: true });
    const token = await signInMobile(app, env, emailSender, memberEmail);

    // /me auto-registers the in-app briefing channel alongside Telegram
    const me1 = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/me", {
        headers: { authorization: `Bearer ${token}` },
      }),
      env
    );
    expect(me1.status).toBe(200);
    const me1Json = (await me1.json()) as {
      linkedChannels: string[];
      primaryChannel: string | null;
    };
    expect(me1Json.linkedChannels).toEqual(["app", "telegram"]);
    expect(me1Json.primaryChannel).toBeNull();

    // Delivering an in-app briefing writes straight into the member's Chat thread
    await stub.deliverDailyBriefing(
      { channel: "app", recipientId: `mobile:${memberEmail}`, name: "Matthew" },
      "Morning Matthew! Today: swimming at 5pm."
    );
    const thread = await stub.listThreadMessages("app", `mobile:${memberEmail}`, 10);
    expect(thread.messages.some((m) => m.text.includes("Morning Matthew! Today: swimming at 5pm."))).toBe(true);

    // Update own primary channel to telegram
    const setRes = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/settings/primary-channel", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ channel: "telegram" }),
      }),
      env
    );
    expect(setRes.status).toBe(200);
    const setJson = (await setRes.json()) as { primaryChannel: string };
    expect(setJson.primaryChannel).toBe("telegram");

    // resolveRecipientForPerson picks Telegram
    const dm = await stub.resolveRecipientForPerson("person:matthew");
    expect(dm?.channel).toBe("telegram");
    expect(dm?.recipientId).toBe("123456");

    // Non-admin cannot change another member's primary channel
    const forbidden = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/settings/primary-channel", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ channel: "none", personId: "person:partner" }),
      }),
      env
    );
    expect(forbidden.status).toBe(403);
  });
});

describe("Staged action auto-reconciliation & sourceChannel", () => {
  it("auto-dismisses duplicate pending calendar & todo cards once satisfied and tags sourceChannel", async () => {
    const familyId = `reconcile_${crypto.randomUUID().slice(0, 8)}`;
    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName(familyId));

    // Stage two cards for the same todo from two different channels
    const cardA = await stub.stageAction("Matthew", {
      summary: 'Add TODO: "Buy swimming goggles"',
      stakes: "high",
      reason: "Suggested from Telegram",
      sourceMessageId: "tg:abc123",
      nodes: [],
      edges: [],
      todoProposals: [
        {
          op: "upsert",
          title: "Buy swimming goggles",
          due_date: "2037-12-15",
        },
      ],
    });
    expect(cardA.payload.sourceChannel).toBe("telegram");

    const cardB = await stub.stageAction("Matthew", {
      summary: 'Add TODO: "Buy swimming goggles"',
      stakes: "high",
      reason: "Spotted while wrapping up a conversation",
      nodes: [],
      edges: [],
      todoProposals: [
        {
          op: "upsert",
          title: "Buy swimming goggles",
          due_date: "2037-12-15",
        },
      ],
    });
    expect(cardB.payload.sourceChannel).toBe("wrap_up");

    // Also stage a merge card (must NOT be auto-dismissed)
    const mergeCard = await stub.stageAction("tidy-up", {
      summary: 'Are "Viv" and "Vivian" the same person?',
      stakes: "high",
      reason: "Automated graph hygiene detected a likely duplicate",
      nodes: [],
      edges: [],
      mergeProposals: [
        {
          duplicateId: "person:viv",
          duplicateLabel: "Viv",
          canonicalId: "person:vivian",
          canonicalLabel: "Vivian",
          reason: "name prefix",
        },
      ],
    });
    expect(mergeCard.payload.sourceChannel).toBe("tidy");

    // Confirm cardA -> cardB is auto-dismissed; mergeCard stays pending
    const res = await stub.confirmStagedAction(cardA.id);
    expect(res.status).toBe("confirmed");

    const remaining = await stub.listPendingStagedActions(20);
    expect(remaining.map((a) => a.id)).toEqual([mergeCard.id]);
    expect(remaining[0]?.payload.sourceChannel).toBe("tidy");
  });
});
