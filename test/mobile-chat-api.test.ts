import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/index";
import type { KinbrainAgent } from "../src/ai/agent";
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

describe("Mobile Chat API (/api/mobile/chat/*)", () => {
  it("persists messages, supports encrypted file upload, confirms/ignores staged actions, and supports 1-tap Undo", async () => {
    const familyId = `mob_chat_${crypto.randomUUID().slice(0, 8)}`;
    const email = `${familyId}@example.com`;
    await putPortalUser(env, { email, familyId, role: "admin", status: "active" });

    let seenTimeoutMs: number | undefined;
    const fakeAgent: KinbrainAgent = {
      async run(input) {
        seenTimeoutMs = input.agentTimeoutMs;
        const committed = await input.stub.commitMutationWithUndo(
          {
            nodes: [
              {
                id: "item:oat_milk",
                type: "Item",
                label: "Oat Milk",
                props: { category: "shopping" },
              },
            ],
            edges: [],
            sourceMsgId: input.messageId,
          },
          "Added Oat Milk to shopping list",
          input.senderName
        );

        const staged = await input.stub.stageAction(input.senderName, {
          stakes: "high",
          reason: "New place record",
          summary: "Add dentist appointment for Leo",
          nodes: [
            {
              id: "place:smile_dental",
              type: "Place",
              label: "Smile Dental",
              props: {},
            },
          ],
          edges: [],
        });

        return {
          replyText: `Added Oat Milk and staged Smile Dental${input.mediaRef ? ` (saw ${input.mediaRef.filename})` : ""}.`,
          stagedProposals: [{ staged, summary: staged.payload.summary }],
          committedLowStakes: [
            {
              summary: "Added Oat Milk to shopping list",
              nodeCount: 1,
              mutationId: committed.mutationId,
            },
          ],
          toolCallsUsed: ["commit_low_stakes", "propose_high_stakes"],
        };
      },
    };

    const emailSender = new CaptureEmailSender();
    const app = createApp({
      mobileEmailSender: emailSender,
      agent: fakeAgent,
      disableQueue: true,
    });
    const testEnv = { ...env };
    const token = await signInMobile(app, testEnv, emailSender, email);

    // 1. Send multipart message with a text attachment
    const form = new FormData();
    form.set("text", "Add oat milk and check this note");
    form.set(
      "file",
      new File(["Dentist on Tuesday at 10am"], "dentist.txt", {
        type: "text/plain",
      })
    );

    const msgRes = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/chat/message", {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        body: form,
      }),
      testEnv
    );
    expect(msgRes.status).toBe(200);
    const msgJson = (await msgRes.json()) as {
      reply: string;
      stagedActions: Array<{ id: string }>;
      undoMutationId: string | null;
    };
    expect(msgJson.reply).toContain("dentist.txt");
    expect(msgJson.stagedActions).toHaveLength(1);
    expect(msgJson.undoMutationId).toBeTruthy();
    // The app waits 70s for a chat reply: 60s agent budget + the short summing-up pass fits.
    expect(seenTimeoutMs).toBe(60_000);

    const actionId = msgJson.stagedActions[0]!.id;
    const undoMutationId = msgJson.undoMutationId!;

    // 2. History shows both turns + the pending staged action
    const histRes = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/chat/history", {
        headers: { authorization: `Bearer ${token}` },
      }),
      testEnv
    );
    expect(histRes.status).toBe(200);
    const histJson = (await histRes.json()) as {
      messages: Array<{ role: string; text: string }>;
      stagedActions: Array<{ id: string }>;
    };
    expect(histJson.messages.length).toBeGreaterThanOrEqual(2);
    expect(histJson.stagedActions.some((a) => a.id === actionId)).toBe(true);

    // 3. Confirm staged action -> commits Place node
    const confirmRes = await app.fetch(
      new Request(
        `https://kinbrain.example.com/api/mobile/chat/actions/${actionId}/confirm`,
        {
          method: "POST",
          headers: { authorization: `Bearer ${token}` },
        }
      ),
      testEnv
    );
    expect(confirmRes.status).toBe(200);

    // 4. Undo low-stakes mutation -> removes Oat Milk
    const undoRes = await app.fetch(
      new Request(
        `https://kinbrain.example.com/api/mobile/chat/undo/${undoMutationId}`,
        {
          method: "POST",
          headers: { authorization: `Bearer ${token}` },
        }
      ),
      testEnv
    );
    expect(undoRes.status).toBe(200);

    // 5. Verify graph reflects confirmed Place + Document and undone Item
    const graphRes = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/graph", {
        headers: { authorization: `Bearer ${token}` },
      }),
      testEnv
    );
    const graphJson = (await graphRes.json()) as {
      nodes: Array<{ id: string; type: string }>;
    };
    expect(graphJson.nodes.some((n) => n.id === "place:smile_dental")).toBe(true);
    expect(graphJson.nodes.some((n) => n.type === "Document")).toBe(true);
    expect(graphJson.nodes.some((n) => n.id === "item:oat_milk")).toBe(false);
  });

  it("history shows only the signed-in member's own app conversation", async () => {
    const familyId = `mob_hist_${crypto.randomUUID().slice(0, 8)}`;
    const alice = `alice_${familyId}@example.com`;
    const bob = `bob_${familyId}@example.com`;
    await putPortalUser(env, { email: alice, familyId, role: "admin", status: "active" });
    await putPortalUser(env, { email: bob, familyId, role: "member", status: "active" });

    const fakeAgent: KinbrainAgent = {
      async run(input) {
        return {
          replyText: `Reply to ${input.text}`,
          stagedProposals: [],
          committedLowStakes: [],
          toolCallsUsed: [],
        };
      },
    };
    const emailSender = new CaptureEmailSender();
    const app = createApp({ mobileEmailSender: emailSender, agent: fakeAgent, disableQueue: true });
    const testEnv = { ...env };
    const aliceToken = await signInMobile(app, testEnv, emailSender, alice);
    const bobToken = await signInMobile(app, testEnv, emailSender, bob);

    const send = (token: string, text: string) =>
      app.fetch(
        new Request("https://kinbrain.example.com/api/mobile/chat/message", {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({ text }),
        }),
        testEnv
      );
    expect((await send(aliceToken, "alice secret")).status).toBe(200);
    expect((await send(bobToken, "bob secret")).status).toBe(200);

    // Another member's Telegram DM in the same household.
    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName(familyId));
    await stub.recordMessage({
      id: `tg:${crypto.randomUUID()}`,
      channel: "telegram",
      senderId: "telegram:999",
      senderName: "Carol",
      role: "user",
      text: "carol secret",
      createdAt: new Date().toISOString(),
    });

    const history = async (token: string) => {
      const res = await app.fetch(
        new Request("https://kinbrain.example.com/api/mobile/chat/history", {
          headers: { authorization: `Bearer ${token}` },
        }),
        testEnv
      );
      expect(res.status).toBe(200);
      const json = (await res.json()) as { messages: Array<{ text: string }> };
      return json.messages.map((m) => m.text);
    };

    expect(await history(aliceToken)).toEqual(["alice secret", "Reply to alice secret"]);
    expect(await history(bobToken)).toEqual(["bob secret", "Reply to bob secret"]);
  });

  it("pages older messages and clears the chat view without deleting", async () => {
    const familyId = `mob_page_${crypto.randomUUID().slice(0, 8)}`;
    const email = `${familyId}@example.com`;
    await putPortalUser(env, { email, familyId, role: "admin", status: "active" });
    const fakeAgent: KinbrainAgent = {
      async run(input) {
        return { replyText: `ok ${input.text}`, stagedProposals: [], committedLowStakes: [], toolCallsUsed: [] };
      },
    };
    const emailSender = new CaptureEmailSender();
    const app = createApp({ mobileEmailSender: emailSender, agent: fakeAgent, disableQueue: true });
    const testEnv = { ...env };
    const token = await signInMobile(app, testEnv, emailSender, email);
    const call = (method: string, path: string, body?: unknown) =>
      app.fetch(
        new Request(`https://kinbrain.example.com/api/mobile${path}`, {
          method,
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        }),
        testEnv
      );
    for (const n of [1, 2, 3]) {
      expect((await call("POST", "/chat/message", { text: `m${n}` })).status).toBe(200);
    }
    type Page = { messages: Array<{ text: string; created_at: string }>; hasMore: boolean };

    const first = (await (await call("GET", "/chat/history?limit=4")).json()) as Page;
    expect(first.messages.map((m) => m.text)).toEqual(["m2", "ok m2", "m3", "ok m3"]);
    expect(first.hasMore).toBe(true);

    const older = (await (
      await call("GET", `/chat/history?limit=4&before=${encodeURIComponent(first.messages[0]!.created_at)}`)
    ).json()) as Page;
    expect(older.messages.map((m) => m.text)).toEqual(["m1", "ok m1"]);
    expect(older.hasMore).toBe(false);

    expect((await call("POST", "/chat/clear")).status).toBe(200);
    const cleared = (await (await call("GET", "/chat/history")).json()) as Page;
    expect(cleared.messages).toEqual([]);

    // Nothing was deleted.
    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName(familyId));
    expect((await stub.listRecentConversationMessages(50)).length).toBe(6);

    await call("POST", "/chat/message", { text: "after" });
    const after = (await (await call("GET", "/chat/history")).json()) as Page;
    expect(after.messages.map((m) => m.text)).toEqual(["after", "ok after"]);
  });
});
