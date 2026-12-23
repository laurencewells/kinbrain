import {
  createExecutionContext,
  reset,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { TelegramAdapter, telegramRoutingKey } from "../src/adapters/telegram";
import type { DownloadedMedia, InteractiveButton } from "../src/adapters/types";
import type { ExtractionInput, GraphExtractor } from "../src/ai/extractor";
import type { KinbrainEnv } from "../src/env";
import type { ExtractionResult } from "../src/graph/types";
import { createApp } from "../src/index";
import { getEncryptedHouseholdObject, isVaultEnvelope } from "../src/security/r2Vault";

const testEnv: KinbrainEnv = env;
const TEST_ADMIN_TOKEN = "test-verify-token";
const TG_SECRET = "test-telegram-secret";

function tgRequest(update: Record<string, unknown>) {
  return new Request("https://kinbrain.test/webhook/telegram", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-telegram-bot-api-secret-token": TG_SECRET,
    },
    body: JSON.stringify(update),
  });
}

class RecordingTelegramAdapter extends TelegramAdapter {
  readonly sentTexts: Array<{ recipientId: string; body: string }> = [];
  readonly sentButtons: Array<{
    recipientId: string;
    body: string;
    buttons: InteractiveButton[];
  }> = [];
  mediaStub: DownloadedMedia | null = null;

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

  override async downloadMedia(): Promise<DownloadedMedia | null> {
    return this.mediaStub;
  }
}

afterEach(async () => {
  await reset();
});

describe("Webhook, R2 media vault & authenticated /debug/graph", () => {
  it("auto-commits low-stakes shopping items via waitUntil and serves /debug/graph with admin auth", async () => {
    await testEnv.USER_ROUTING.put(telegramRoutingKey(15551234), "family-smith");

    const adapter = new RecordingTelegramAdapter();
    let capturedInput: ExtractionInput | undefined;
    const extractor: GraphExtractor = {
      async extract(input): Promise<ExtractionResult> {
        capturedInput = input;
        return {
          actionable: true,
          stakes: "low",
          reason: "Routine shopping list item",
          summary: "Added Oat Milk to the shopping list.",
          nodes: [
            {
              id: "item:oat-milk",
              type: "Item",
              label: "Oat Milk",
              attributes: [{ key: "category", value: "groceries" }],
            },
          ],
          edges: [],
        };
      },
    };

    const app = createApp({ telegramAdapter: adapter, extractor });
    const ctx = createExecutionContext();
    const res = await app.fetch(
      tgRequest({
        update_id: 100,
        message: {
          message_id: 1,
          from: { id: 15551234, first_name: "Robin" },
          chat: { id: 15551234, type: "private" },
          date: 2143402800,
          text: "We're out of oat milk",
        },
      }),
      testEnv,
      ctx
    );

    expect(res.status).toBe(200);
    await waitOnExecutionContext(ctx);

    expect(capturedInput?.senderName).toBe("Robin");
    expect(adapter.sentTexts).toEqual([
      {
        recipientId: "15551234",
        body: "Added Oat Milk to the shopping list.",
      },
    ]);

    const unauthRes = await app.fetch(
      new Request("https://kinbrain.test/debug/graph?familyId=family-smith"),
      testEnv
    );
    expect(unauthRes.status).toBe(401);

    const graphRes = await app.fetch(
      new Request("https://kinbrain.test/debug/graph?familyId=family-smith", {
        headers: { Authorization: `Bearer ${TEST_ADMIN_TOKEN}` },
      }),
      testEnv
    );
    expect(graphRes.status).toBe(200);
    const graphJson = (await graphRes.json()) as {
      familyId: string;
      nodes: Array<{ id: string; label: string; type: string }>;
      edges: unknown[];
      staged_actions: unknown[];
    };
    expect(graphJson.familyId).toBe("family-smith");
    expect(graphJson.nodes).toHaveLength(1);
    expect(graphJson.nodes[0]?.id).toBe("item:oat-milk");
    expect(graphJson.staged_actions).toHaveLength(0);
  });

  it("injects pre-intercept Person context, stages high-stakes proposals with Confirm/Ignore, and commits on Confirm", async () => {
    await testEnv.USER_ROUTING.put(telegramRoutingKey(15559876), "family-jones");

    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("family-jones"));
    await stub.commitMutation({
      nodes: [
        {
          id: "person:leo",
          type: "Person",
          label: "Leo",
          props: { role: "child" },
        },
      ],
      edges: [],
    });

    const adapter = new RecordingTelegramAdapter();
    let seenPeopleIds: string[] = [];
    const extractor: GraphExtractor = {
      async extract(input): Promise<ExtractionResult> {
        seenPeopleIds = input.context.people.map((p) => p.id);
        return {
          actionable: true,
          stakes: "high",
          reason: "Child calendar event",
          summary: "Add Leo's Dentist Appointment on Dec 15 at 10:00 AM?",
          nodes: [
            {
              id: "event:dentist-2037-12-15",
              type: "Event",
              label: "Dentist Appointment",
              attributes: [{ key: "start_time", value: "2037-12-15T10:00:00Z" }],
            },
          ],
          edges: [
            {
              source_id: "person:leo",
              target_id: "event:dentist-2037-12-15",
              relation: "ATTENDS",
              attributes: [],
            },
          ],
        };
      },
    };

    const app = createApp({ telegramAdapter: adapter, extractor });

    const ctx1 = createExecutionContext();
    const res1 = await app.fetch(
      tgRequest({
        update_id: 200,
        message: {
          message_id: 2,
          from: { id: 15559876, first_name: "Taylor" },
          chat: { id: 15559876, type: "private" },
          date: 2143402800,
          text: "Leo has a dentist appointment Dec 15 at 10am",
        },
      }),
      testEnv,
      ctx1
    );
    expect(res1.status).toBe(200);
    await waitOnExecutionContext(ctx1);

    expect(seenPeopleIds).toEqual(["person:leo"]);
    expect(adapter.sentButtons).toHaveLength(1);
    const buttons = adapter.sentButtons[0]!.buttons;
    expect(buttons.map((b) => b.title)).toEqual(["Confirm", "Ignore"]);
    const confirmButtonId = buttons[0]!.id;
    expect(confirmButtonId.startsWith("confirm:")).toBe(true);

    let snapshot = await stub.getGraphSnapshot();
    expect(snapshot.nodes.map((n) => n.id)).toEqual(["person:leo"]);
    expect(snapshot.staged_actions).toHaveLength(1);

    const ctx2 = createExecutionContext();
    const res2 = await app.fetch(
      tgRequest({
        update_id: 201,
        callback_query: {
          id: "cb-1",
          from: { id: 15559876, first_name: "Taylor" },
          message: { message_id: 3, chat: { id: 15559876, type: "private" }, date: 2143402900 },
          data: confirmButtonId,
        },
      }),
      testEnv,
      ctx2
    );
    expect(res2.status).toBe(200);
    await waitOnExecutionContext(ctx2);

    snapshot = await stub.getGraphSnapshot();
    expect(snapshot.nodes.map((n) => n.id).sort()).toEqual([
      "event:dentist-2037-12-15",
      "person:leo",
    ]);
    expect(snapshot.edges).toEqual([
      {
        source_id: "person:leo",
        target_id: "event:dentist-2037-12-15",
        relation: "ATTENDS",
        props: {},
      },
    ]);
    expect(snapshot.staged_actions[0]?.status).toBe("confirmed");
  });

  it("encrypts and archives incoming media attachments to R2 MEDIA_BUCKET", async () => {
    await testEnv.USER_ROUTING.put(telegramRoutingKey(15550001), "family-media");

    const adapter = new RecordingTelegramAdapter();
    adapter.mediaStub = {
      data: await new Response("PDF-CONTENT").arrayBuffer(),
      mimeType: "application/pdf",
      filename: "school-flyer.pdf",
    };

    let extractedMediaKey: string | undefined;
    const extractor: GraphExtractor = {
      async extract(input): Promise<ExtractionResult> {
        extractedMediaKey = input.mediaRef?.r2Key;
        return {
          actionable: true,
          stakes: "high",
          reason: "School flyer document",
          summary: "Save school-flyer.pdf to Kinbrain?",
          nodes: [
            {
              id: "doc:school-flyer",
              type: "Document",
              label: "School Flyer",
              attributes: [{ key: "r2_key", value: input.mediaRef?.r2Key ?? "" }],
            },
          ],
          edges: [],
        };
      },
    };

    const app = createApp({ telegramAdapter: adapter, extractor });
    const ctx = createExecutionContext();
    const res = await app.fetch(
      tgRequest({
        update_id: 300,
        message: {
          message_id: 4,
          from: { id: 15550001, first_name: "Chris" },
          chat: { id: 15550001, type: "private" },
          date: 2143403000,
          caption: "Field trip permission slip",
          document: {
            file_id: "media-99",
            mime_type: "application/pdf",
            file_name: "school-flyer.pdf",
          },
        },
      }),
      testEnv,
      ctx
    );
    expect(res.status).toBe(200);
    await waitOnExecutionContext(ctx);

    expect(extractedMediaKey).toBeDefined();
    const storedObject = await testEnv.MEDIA_BUCKET.get(extractedMediaKey!);
    expect(storedObject).not.toBeNull();
    const rawBytes = new Uint8Array(await storedObject!.arrayBuffer());
    expect(isVaultEnvelope(rawBytes)).toBe(true);
    const decrypted = await getEncryptedHouseholdObject(testEnv, {
      familyId: extractedMediaKey!.split("/")[0]!,
      r2Key: extractedMediaKey!,
    });
    expect(decrypted.status).toBe("ok");
    if (decrypted.status === "ok") {
      expect(new TextDecoder().decode(decrypted.data)).toBe("PDF-CONTENT");
    }
  });
});
