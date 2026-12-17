import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/index";
import { syncPersonMergesToRouting } from "../src/security/personMerges";
import type { EmailSender, OtpEmailParams } from "../src/email/resend";
import {
  getPortalUser,
  parseRoutingValue,
  putPortalUser,
  putRoutingMembership,
} from "../src/security/routing";

class CaptureEmailSender implements EmailSender {
  lastCode = "";
  async sendOtp(params: OtpEmailParams): Promise<void> {
    this.lastCode = params.code;
  }
}

const NOW = "2026-12-14T12:00:00.000Z";

function freshStub(prefix: string) {
  const familyId = `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
  return { familyId, stub: env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName(familyId)) };
}

async function seedLilies(stub: ReturnType<typeof freshStub>["stub"]) {
  await stub.commitMutation({
    nodes: [
      { id: "person:rosie", type: "Person", label: "Rosie" },
      { id: "person:rosie-2", type: "Person", label: "Rosie Kendall" },
    ],
    edges: [],
  });
  await stub.registerRecipient({
    channel: "telegram",
    recipientId: "913",
    name: "Rosie",
    personId: "person:rosie-2",
  });
}

describe("merging two people keeps their chat links", () => {
  it("repoints recipients and moves the primary channel", async () => {
    const { stub } = freshStub("pm");
    await seedLilies(stub);
    await stub.setMemberPrimaryChannel("person:rosie-2", "telegram", "test");

    const r = await stub.mergeNodes("person:rosie-2", "person:rosie");
    expect(r.merged).toBe(true);

    const cfg = await stub.getHouseholdConfig();
    expect(cfg.recipients.find((x) => x.recipientId === "913")?.personId).toBe("person:rosie");
    expect(cfg.primaryChannels?.["person:rosie"]).toBe("telegram");
    expect(cfg.primaryChannels).not.toHaveProperty("person:rosie-2");
  });

  it("keeps the kept person's channel choice", async () => {
    const { stub } = freshStub("pm");
    await seedLilies(stub);
    await stub.setMemberPrimaryChannel("person:rosie", "none", "test");
    await stub.setMemberPrimaryChannel("person:rosie-2", "telegram", "test");

    await stub.mergeNodes("person:rosie-2", "person:rosie");

    const cfg = await stub.getHouseholdConfig();
    expect(cfg.primaryChannels?.["person:rosie"]).toBe("none");
    expect(cfg.primaryChannels).not.toHaveProperty("person:rosie-2");
  });

  it("records nothing when non-person records merge", async () => {
    const { stub } = freshStub("pm");
    await stub.commitMutation({
      nodes: [
        { id: "place:a", type: "Place", label: "School" },
        { id: "place:b", type: "Place", label: "The school" },
      ],
      edges: [],
    });
    await stub.mergeNodes("place:b", "place:a");
    expect(await stub.listPersonMerges()).toEqual([]);
  });

  it("collapses chained merges onto the final person", async () => {
    const { stub } = freshStub("pm");
    await stub.commitMutation({
      nodes: [
        { id: "person:a", type: "Person", label: "A" },
        { id: "person:b", type: "Person", label: "B" },
        { id: "person:c", type: "Person", label: "C" },
      ],
      edges: [],
    });
    await stub.mergeNodes("person:b", "person:a");
    await stub.mergeNodes("person:a", "person:c");
    const merges = await stub.listPersonMerges();
    expect(merges).toEqual(
      expect.arrayContaining([
        { duplicateId: "person:b", canonicalId: "person:c" },
        { duplicateId: "person:a", canonicalId: "person:c" },
      ])
    );
    expect(merges).toHaveLength(2);
  });

  it("a to-do from a merged person's chat is still credited to them", async () => {
    const { stub } = freshStub("pm");
    await seedLilies(stub);
    await stub.mergeNodes("person:rosie-2", "person:rosie");
    const res = await stub.applyTodoOps(
      [{ op: "upsert", title: "Pack PE kit" }],
      { actorName: "Rosie", actorPersonId: "person:rosie-2" }
    );
    expect(res.ok).toBe(true);
    expect(res.todos).toHaveLength(1);
    expect(res.todos[0]!.created_by_person_id).toBe("person:rosie");
  });

  it("the tidy-card merge also repoints recipients", async () => {
    const { stub } = freshStub("pm");
    await seedLilies(stub);
    await stub.enqueueTidyItems(
      [
        {
          kind: "merge_person",
          duplicateId: "person:rosie-2",
          duplicateLabel: "Rosie Kendall",
          canonicalId: "person:rosie",
          canonicalLabel: "Rosie",
          nodeType: "Person",
        },
      ],
      NOW
    );
    const cards = await stub.listTidyCards({ nowIso: NOW });
    const res = await stub.answerTidyCard(cards[0]!.id, {
      answer: "yes",
      personId: "person:robin",
      nowIso: NOW,
    });
    expect(res.ok).toBe(true);
    const cfg = await stub.getHouseholdConfig();
    expect(cfg.recipients.find((x) => x.recipientId === "913")?.personId).toBe("person:rosie");
  });
});

describe("a re-created person id is not pulled into an old merge", () => {
  it("leaves a new person with the merged-away id alone", async () => {
    const { stub } = freshStub("pm");
    await stub.commitMutation({
      nodes: [
        { id: "person:sam", type: "Person", label: "Sam" },
        { id: "person:samuel", type: "Person", label: "Samuel" },
      ],
      edges: [],
    });
    await stub.mergeNodes("person:sam", "person:samuel");
    // A different Sam joins later and gets the same id.
    await stub.commitMutation({
      nodes: [{ id: "person:sam", type: "Person", label: "Sam (friend)" }],
      edges: [],
    });
    await stub.registerRecipient({
      channel: "telegram",
      recipientId: "777",
      name: "Sam",
      personId: "person:sam",
    });
    // An unrelated merge triggers the repoint.
    await stub.commitMutation({
      nodes: [
        { id: "person:x", type: "Person", label: "X" },
        { id: "person:y", type: "Person", label: "Y" },
      ],
      edges: [],
    });
    await stub.mergeNodes("person:x", "person:y");

    const cfg = await stub.getHouseholdConfig();
    expect(cfg.recipients.find((r) => r.recipientId === "777")?.personId).toBe("person:sam");
    expect((await stub.listPersonMerges()).map((m) => m.duplicateId)).not.toContain("person:sam");
  });
});

describe("the catch-up never breaks the request it runs in", () => {
  it("returns 0 when the household cannot be read", async () => {
    const broken = {
      listPersonMerges: async () => {
        throw new Error("boom");
      },
    } as unknown as Parameters<typeof syncPersonMergesToRouting>[2];
    await expect(syncPersonMergesToRouting(env, "fam", broken)).resolves.toBe(0);
  });
});

describe("chat records and sign-ins catch up after a merge", () => {
  it("GET /people repoints routing records and portal users", async () => {
    const { familyId, stub } = freshStub("pmkv");
    await seedLilies(stub);
    const adminEmail = `admin_${familyId}@example.com`;
    const rosieEmail = `rosie_${familyId}@example.com`;
    await putPortalUser(env, { email: adminEmail, familyId, role: "admin", createdBy: "test" });
    await putPortalUser(env, {
      email: rosieEmail,
      familyId,
      role: "member",
      createdBy: "test",
      personId: "person:rosie-2",
    });
    const routingKey = `telegram:913${familyId}`;
    await putRoutingMembership(env, routingKey, {
      familyId,
      role: "member",
      status: "active",
      label: "Rosie",
      personId: "person:rosie-2",
    });

    await stub.mergeNodes("person:rosie-2", "person:rosie");

    const emailSender = new CaptureEmailSender();
    const app = createApp({ mobileEmailSender: emailSender, disableQueue: true });
    const testEnv = { ...env };
    await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/auth/request-code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: adminEmail }),
      }),
      testEnv
    );
    const verify = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/auth/verify-code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: adminEmail, code: emailSender.lastCode }),
      }),
      testEnv
    );
    const { token } = (await verify.json()) as { token: string };

    const res = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/people", {
        headers: { authorization: `Bearer ${token}` },
      }),
      testEnv
    );
    expect(res.status).toBe(200);

    const routing = parseRoutingValue(await env.USER_ROUTING.get(routingKey));
    expect(routing?.personId).toBe("person:rosie");
    expect((await getPortalUser(env, rosieEmail))?.personId).toBe("person:rosie");
  });
});
