import {
  createExecutionContext,
  reset,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TelegramAdapter, telegramRoutingKey } from "../src/adapters/telegram";
import type { DownloadedMedia, InteractiveButton } from "../src/adapters/types";
import {
  buildExtractionPrompt,
  buildExtractorMessages,
  type ExtractionInput,
  type GraphExtractor,
} from "../src/ai/extractor";
import type { KinbrainEnv } from "../src/env";
import { createApp } from "../src/index";
import {
  MAX_INLINE_MULTIMODAL_BYTES,
  parseFileWithSkills,
  type FileSkillInput,
} from "../src/skills";

const testEnv: KinbrainEnv = env;
const SECRET = "test-telegram-secret";

function toArrayBuffer(text: string): ArrayBuffer {
  const bytes = new TextEncoder().encode(text);
  const buf = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buf).set(bytes);
  return buf;
}

function makeSkillInput(overrides: Partial<FileSkillInput>): FileSkillInput {
  return {
    r2Key: "hartley/2026-12-02/1-sample.txt",
    data: toArrayBuffer("hello"),
    mimeType: "text/plain",
    filename: "sample.txt",
    kind: "document",
    messageId: "msg-1",
    senderName: "Robin",
    timestamp: "2026-12-02T12:00:00.000Z",
    ...overrides,
  };
}

class RecordingMediaTelegramAdapter extends TelegramAdapter {
  readonly sentTexts: Array<{ recipientId: string; body: string }> = [];
  readonly sentButtons: Array<{
    recipientId: string;
    body: string;
    buttons: InteractiveButton[];
  }> = [];
  readonly updatedMessages: Array<{
    recipientId: string;
    sourceMessageId: string;
    newBody: string;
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
  override async updateButtonMessage(
    recipientId: string,
    sourceMessageId: string,
    newBody: string
  ): Promise<void> {
    this.updatedMessages.push({ recipientId, sourceMessageId, newBody });
  }
  override async downloadMedia(): Promise<DownloadedMedia | null> {
    return this.mediaStub;
  }
  override async sendTyping(): Promise<void> {}
  override async acknowledgeCallback(): Promise<void> {}
}

function postTelegram(body: unknown) {
  return new Request("https://kinbrain.test/webhook/telegram", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-telegram-bot-api-secret-token": SECRET,
    },
    body: JSON.stringify(body),
  });
}

beforeEach(async () => {});

afterEach(async () => {
  await reset();
});

describe("Kinbrain file parser skills", () => {
  it("parses .ics calendar invites with folded lines via ics-calendar skill", async () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "SUMMARY:Year 3 School Assembly",
      "DTSTART;TZID=Europe/London:20261210T093000",
      "DTEND;TZID=Europe/London:20261210T103000",
      "LOCATION:Main Hall\\, Oakwood Primary",
      "DESCRIPTION:Bring PE kit and ",
      " water bottle.",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");

    const parsed = await parseFileWithSkills(
      makeSkillInput({
        filename: "assembly.ics",
        mimeType: "text/calendar",
        data: toArrayBuffer(ics),
      })
    );

    expect(parsed.skillName).toBe("ics-calendar");
    expect(parsed.documentProps.event_count).toBe("1");
    expect(parsed.extractedText).toContain("Year 3 School Assembly");
    expect(parsed.extractedText).toContain("2026-12-10T09:30:00 (Europe/London)");
    expect(parsed.extractedText).toContain("Main Hall, Oakwood Primary");
    expect(parsed.extractedText).toContain("Bring PE kit and water bottle.");
    expect(parsed.multimodalAttachment).toBeUndefined();
  });

  it("decodes text/HTML/CSV files via text-document skill and builds excerpt", async () => {
    const html = "<html><body><style>.x{}</style><h1>Receipt</h1><p>Oat milk £2.50</p></body></html>";
    const parsed = await parseFileWithSkills(
      makeSkillInput({
        filename: "receipt.html",
        mimeType: "text/html",
        data: toArrayBuffer(html),
      })
    );

    expect(parsed.skillName).toBe("text-document");
    expect(parsed.extractedText).toBe("Receipt Oat milk £2.50");
    expect(parsed.documentProps.excerpt).toBe("Receipt Oat milk £2.50");
    expect(parsed.documentProps.parse_status).toBe("parsed");
  });

  it("prepares multimodal FilePart for PDFs, images, and voice notes", async () => {
    const pdfParsed = await parseFileWithSkills(
      makeSkillInput({
        filename: "boiler-invoice.pdf",
        mimeType: "application/pdf",
        data: toArrayBuffer("%PDF-1.7 mock"),
      })
    );
    expect(pdfParsed.skillName).toBe("pdf-document");
    expect(pdfParsed.multimodalAttachment?.mediaType).toBe("application/pdf");
    expect(pdfParsed.multimodalAttachment?.data.byteLength).toBeGreaterThan(0);

    const messages = buildExtractorMessages({
      senderName: "Robin",
      timestamp: "2026-12-02T12:00:00.000Z",
      text: "Boiler service invoice",
      parsedFile: pdfParsed,
      context: { people: [], upcomingEvents: [] },
    });
    expect(messages).toHaveLength(1);
    const content = messages[0]?.content;
    expect(Array.isArray(content)).toBe(true);
    if (Array.isArray(content)) {
      expect(content[0]?.type).toBe("text");
      expect(content[1]).toMatchObject({
        type: "file",
        mediaType: "application/pdf",
        filename: "boiler-invoice.pdf",
      });
    }

    const audioParsed = await parseFileWithSkills(
      makeSkillInput({
        filename: "voice.oga",
        mimeType: "application/octet-stream",
        kind: "audio",
        data: toArrayBuffer("OGG-BYTES"),
      })
    );
    expect(audioParsed.skillName).toBe("audio-transcribe");
    expect(audioParsed.multimodalAttachment?.mediaType).toBe("audio/ogg");
  });

  it("degrades oversized multimodal files and unsupported binaries to metadata-only", async () => {
    const huge = new ArrayBuffer(MAX_INLINE_MULTIMODAL_BYTES + 1);
    const largePdf = await parseFileWithSkills(
      makeSkillInput({
        filename: "huge-manual.pdf",
        mimeType: "application/pdf",
        data: huge,
      })
    );
    expect(largePdf.skillName).toBe("pdf-document");
    expect(largePdf.multimodalAttachment).toBeUndefined();
    expect(largePdf.truncated).toBe(true);
    expect(largePdf.documentProps.parse_status).toBe("too_large_for_inline");

    const zip = await parseFileWithSkills(
      makeSkillInput({
        filename: "archive.zip",
        mimeType: "application/zip",
        data: toArrayBuffer("PK\x03\x04"),
      })
    );
    expect(zip.skillName).toBe("binary-archive");
    expect(zip.documentProps.parse_status).toBe("metadata_only");
  });

  it("injects archived document ID and extracted file text into the Gemini prompt", async () => {
    const parsed = await parseFileWithSkills(
      makeSkillInput({
        filename: "groceries.txt",
        mimeType: "text/plain",
        data: toArrayBuffer("- Oat milk\n- Sourdough bread"),
      })
    );
    const prompt = buildExtractionPrompt({
      senderName: "Robin",
      timestamp: "2026-12-02T12:00:00.000Z",
      parsedFile: parsed,
      context: { people: [], upcomingEvents: [] },
    });
    expect(prompt).toContain(parsed.documentNodeId);
    expect(prompt).toContain("- Oat milk");
    expect(prompt).toContain("REUSE id=");
  });
});

describe("Hybrid file commit flow via Telegram webhook", () => {
  it("auto-archives Document node immediately and stages high-stakes extracted events for Confirm/Ignore", async () => {
    await testEnv.USER_ROUTING.put(telegramRoutingKey(1001), "family-hybrid");
    const adapter = new RecordingMediaTelegramAdapter();
    adapter.mediaStub = {
      data: toArrayBuffer("%PDF-1.7 field trip flyer"),
      mimeType: "application/pdf",
      filename: "field-trip.pdf",
    };

    let capturedInput: ExtractionInput | undefined;
    const extractor: GraphExtractor = {
      async extract(input) {
        capturedInput = input;
        const docId = input.parsedFile!.documentNodeId;
        return {
          actionable: true,
          stakes: "high",
          reason: "School trip date from PDF flyer",
          summary: "Add Science Museum Trip on Dec 18?",
          nodes: [
            {
              id: docId,
              type: "Document",
              label: "field-trip.pdf",
              attributes: [{ key: "summary", value: "Science Museum permission slip" }],
            },
            {
              id: "event:science-museum-2026-12-18",
              type: "Event",
              label: "Science Museum Trip",
              attributes: [{ key: "start_time", value: "2026-12-18T09:00:00Z" }],
            },
          ],
          edges: [
            {
              source_id: docId,
              target_id: "event:science-museum-2026-12-18",
              relation: "PROVES",
              attributes: [],
            },
          ],
        };
      },
    };

    const app = createApp({ telegramAdapter: adapter, extractor });
    const ctx = createExecutionContext();
    const res = await app.fetch(
      postTelegram({
        message: {
          message_id: 55,
          from: { id: 1001, first_name: "Robin" },
          chat: { id: 1001 },
          date: 1796247600,
          caption: "School trip form",
          document: {
            file_id: "tg-pdf-1",
            file_name: "field-trip.pdf",
            mime_type: "application/pdf",
          },
        },
      }),
      testEnv,
      ctx
    );
    expect(res.status).toBe(200);
    await waitOnExecutionContext(ctx);

    // 1. Multimodal bytes were handed to the extractor.
    expect(capturedInput?.parsedFile?.skillName).toBe("pdf-document");
    expect(capturedInput?.parsedFile?.multimodalAttachment?.mediaType).toBe("application/pdf");

    // 2. Document node is ALREADY committed in the graph, while the Event is still pending confirmation.
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("family-hybrid"));
    const beforeConfirm = await stub.getGraphSnapshot();
    expect(beforeConfirm.nodes.map((n: { id: string }) => n.id)).toEqual([
      capturedInput!.parsedFile!.documentNodeId,
    ]);
    expect(beforeConfirm.nodes[0]?.props.parser_skill).toBe("pdf-document");
    expect(beforeConfirm.staged_actions).toHaveLength(1);
    expect(beforeConfirm.staged_actions[0]?.status).toBe("pending");

    // 3. Confirm/Ignore buttons were sent mentioning the archived file.
    expect(adapter.sentButtons).toHaveLength(1);
    expect(adapter.sentButtons[0]?.body).toContain('Archived "field-trip.pdf"');
    const confirmId = adapter.sentButtons[0]!.buttons[0]!.id;

    // 4. Tapping Confirm commits the Event + PROVES edge and merges enriched Document attributes.
    const confirmCtx = createExecutionContext();
    await app.fetch(
      postTelegram({
        callback_query: {
          id: "cb-confirm-1",
          from: { id: 1001, first_name: "Robin" },
          message: { message_id: 56, chat: { id: 1001 } },
          data: confirmId,
        },
      }),
      testEnv,
      confirmCtx
    );
    await waitOnExecutionContext(confirmCtx);

    const afterConfirm = await stub.getGraphSnapshot();
    const docNode = afterConfirm.nodes.find(
      (n: { id: string }) => n.id === capturedInput!.parsedFile!.documentNodeId
    );
    expect(docNode?.props.r2_key).toBeDefined();
    expect(docNode?.props.summary).toBe("Science Museum permission slip");
    expect(afterConfirm.nodes.map((n: { id: string }) => n.id)).toContain(
      "event:science-museum-2026-12-18"
    );
    expect(afterConfirm.edges).toHaveLength(1);
    expect(adapter.updatedMessages).toHaveLength(1);
    expect(adapter.updatedMessages[0]).toMatchObject({
      recipientId: "1001",
      sourceMessageId: "56",
    });
    expect(adapter.updatedMessages[0]?.newBody).toContain("Confirmed by Robin");
  });

  it("auto-commits low-stakes shopping items extracted from a voice note without Confirm/Ignore", async () => {
    await testEnv.USER_ROUTING.put(telegramRoutingKey(1002), "family-voice");
    const adapter = new RecordingMediaTelegramAdapter();
    adapter.mediaStub = {
      data: toArrayBuffer("OGG-VOICE"),
      mimeType: "audio/ogg",
      filename: "voice.oga",
    };

    const extractor: GraphExtractor = {
      async extract(input) {
        const docId = input.parsedFile!.documentNodeId;
        return {
          actionable: true,
          stakes: "low",
          reason: "Shopping item from voice note",
          summary: "Added Coffee Beans to the shopping list.",
          nodes: [
            {
              id: docId,
              type: "Document",
              label: "voice.oga",
              attributes: [{ key: "transcript", value: "We need coffee beans" }],
            },
            {
              id: "item:coffee-beans",
              type: "Item",
              label: "Coffee Beans",
              attributes: [{ key: "category", value: "groceries" }],
            },
          ],
          edges: [
            {
              source_id: docId,
              target_id: "item:coffee-beans",
              relation: "PROVES",
              attributes: [],
            },
          ],
        };
      },
    };

    const app = createApp({ telegramAdapter: adapter, extractor });
    const ctx = createExecutionContext();
    await app.fetch(
      postTelegram({
        message: {
          message_id: 77,
          from: { id: 1002, first_name: "Robin" },
          chat: { id: 1002 },
          date: 1796247600,
          voice: { file_id: "tg-voice-1", mime_type: "audio/ogg" },
        },
      }),
      testEnv,
      ctx
    );
    await waitOnExecutionContext(ctx);

    expect(adapter.sentButtons).toHaveLength(0);
    expect(adapter.sentTexts).toEqual([
      { recipientId: "1002", body: "Added Coffee Beans to the shopping list." },
    ]);

    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("family-voice"));
    const snapshot = await stub.getGraphSnapshot();
    expect(snapshot.nodes.map((n: { id: string }) => n.id)).toContain("item:coffee-beans");
    const doc = snapshot.nodes.find((n: { type: string }) => n.type === "Document");
    expect(doc?.props.transcript).toBe("We need coffee beans");
    expect(doc?.props.parser_skill).toBe("audio-transcribe");
  });

  it("archives non-actionable photos and confirms archival to the user", async () => {
    await testEnv.USER_ROUTING.put(telegramRoutingKey(1003), "family-photo");
    const adapter = new RecordingMediaTelegramAdapter();
    adapter.mediaStub = {
      data: toArrayBuffer("JPEG-DATA"),
      mimeType: "image/jpeg",
      filename: "sunset.jpg",
    };

    const extractor: GraphExtractor = {
      async extract() {
        return {
          actionable: false,
          stakes: "low",
          reason: "Casual photo with no actionable household details",
          summary: "",
          nodes: [],
          edges: [],
        };
      },
    };

    const app = createApp({ telegramAdapter: adapter, extractor });
    const ctx = createExecutionContext();
    await app.fetch(
      postTelegram({
        message: {
          message_id: 88,
          from: { id: 1003, first_name: "Robin" },
          chat: { id: 1003 },
          date: 1796247600,
          photo: [{ file_id: "tg-photo-1" }],
        },
      }),
      testEnv,
      ctx
    );
    await waitOnExecutionContext(ctx);

    expect(adapter.sentTexts).toHaveLength(1);
    expect(adapter.sentTexts[0]?.body).toContain("Archived");

    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("family-photo"));
    const snapshot = await stub.getGraphSnapshot();
    expect(snapshot.nodes).toHaveLength(1);
    expect(snapshot.nodes[0]?.type).toBe("Document");
    expect(snapshot.nodes[0]?.props.parser_skill).toBe("image-vision");
  });
});
