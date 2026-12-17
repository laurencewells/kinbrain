import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { telegramRoutingKey } from "../src/adapters/telegram";
import type { MessagingAdapter } from "../src/adapters/types";
import type { KinbrainAgent, KinbrainAgentInput } from "../src/ai/agent";
import { providerSupportsInlineAudio } from "../src/ai/provider";
import type { KinbrainEnv } from "../src/env";
import { processIncomingMessages } from "../src/interceptor";
import {
  audioTranscribeSkill,
  maybeTranscribeAudioOnEdge,
} from "../src/skills/multimodalMedia";

describe("On-Edge Voice Note Transcription (@cf/openai/whisper for non-audio BYOK)", () => {
  it("identifies which BYOK providers accept raw inline audio blobs", () => {
    expect(providerSupportsInlineAudio("google")).toBe(true);
    expect(providerSupportsInlineAudio("anthropic")).toBe(false);
    expect(providerSupportsInlineAudio("openai")).toBe(false);
    expect(providerSupportsInlineAudio("openrouter")).toBe(false);
    expect(providerSupportsInlineAudio("ollama")).toBe(false);
  });

  it("skips Whisper for Google Gemini, transcribes on-edge for Anthropic/OpenAI, and degrades gracefully if AI errors", async () => {
    const fakeOgg = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 1, 2, 3, 4]).buffer;
    const baseParsed = await audioTranscribeSkill.parse({
      r2Key: "fam/2026-12-03/m1-voice.ogg",
      data: fakeOgg,
      mimeType: "audio/ogg",
      filename: "voice.ogg",
      kind: "audio",
      messageId: "m1",
      senderName: "Mum",
      timestamp: "2026-12-03T10:00:00.000Z",
    });

    const aiCalls: Array<{ model: string; audioLen: number }> = [];
    const mockEnv = {
      ...env,
      AI: {
        async run(model: string, input: { audio: number[] }) {
          aiCalls.push({ model, audioLen: input.audio.length });
          return { text: "Please pick up oat milk and bananas on the way home." };
        },
      },
    } as unknown as KinbrainEnv;

    // 1. Google Gemini keeps native inline audio without calling Workers AI
    const googleResult = await maybeTranscribeAudioOnEdge(
      baseParsed,
      fakeOgg,
      "google",
      mockEnv
    );
    expect(aiCalls).toHaveLength(0);
    expect(googleResult.multimodalAttachment).toBeDefined();

    // 2. Anthropic BYOK runs @cf/openai/whisper, sets transcript + extractedText, strips raw audio blob
    const anthropicResult = await maybeTranscribeAudioOnEdge(
      baseParsed,
      fakeOgg,
      "anthropic",
      mockEnv
    );
    expect(aiCalls).toHaveLength(1);
    expect(aiCalls[0]).toEqual({ model: "@cf/openai/whisper", audioLen: 8 });
    expect(anthropicResult.multimodalAttachment).toBeUndefined();
    expect(anthropicResult.extractedText).toContain("oat milk and bananas");
    expect(anthropicResult.documentProps.transcript).toContain(
      "oat milk and bananas"
    );
    expect(anthropicResult.documentProps.parse_status).toBe(
      "transcribed_on_edge"
    );

    // 3. If Workers AI throws, still strips unsupported audio blob and leaves helpful fallback hint
    const brokenEnv = {
      ...env,
      AI: {
        async run() {
          throw new Error("Workers AI transient outage");
        },
      },
    } as unknown as KinbrainEnv;
    const fallbackResult = await maybeTranscribeAudioOnEdge(
      baseParsed,
      fakeOgg,
      "openai",
      brokenEnv
    );
    expect(fallbackResult.multimodalAttachment).toBeUndefined();
    expect(fallbackResult.documentProps.parse_status).toBe(
      "transcription_failed"
    );
  });

  it("transcribes Telegram .ogg voice notes on-edge end-to-end when household uses Anthropic BYOK", async () => {
    const familyId = "family-voice-byok";
    const whisperCalls: string[] = [];
    const testEnv = {
      ...env,
      AI: {
        async run(model: string) {
          whisperCalls.push(model);
          return { text: "Remind me to book Leo's dentist appointment next Tuesday." };
        },
      },
    } as unknown as KinbrainEnv;

    await testEnv.USER_ROUTING.put(
      telegramRoutingKey(8201),
      JSON.stringify({ familyId, role: "admin", status: "active" })
    );

    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(familyId));
    await stub.setAiConfig({
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      apiKey: "sk-ant-test-key-1234567890",
      updatedBy: "Admin",
    });

    const capturedInputs: KinbrainAgentInput[] = [];
    const agent: KinbrainAgent = {
      async run(input) {
        capturedInputs.push(input);
        return {
          replyText: "Noted! I can schedule Leo's dentist appointment.",
          stagedProposals: [],
          committedLowStakes: [],
          toolCallsUsed: [],
        };
      },
    };

    const adapter: MessagingAdapter = {
      channel: "telegram",
      async verifySignature() {
        return true;
      },
      parseIncoming() {
        return [];
      },
      async downloadMedia() {
        return {
          data: new Uint8Array([0x4f, 0x67, 0x67, 0x53, 9, 8, 7, 6]).buffer,
          mimeType: "audio/ogg",
          filename: "voice-note.ogg",
        };
      },
      async sendText() {},
      async sendInteractiveButtons() {},
    };

    await processIncomingMessages(
      [
        {
          channel: "telegram",
          messageId: "voice-msg-1",
          senderId: "8201",
          routingKey: telegramRoutingKey(8201),
          senderName: "Dad",
          timestamp: "2026-12-03T12:00:00.000Z",
          media: {
            mediaId: "tg-voice-1",
            kind: "audio",
            mimeType: "audio/ogg",
            filename: "voice-note.ogg",
          },
        },
      ],
      testEnv,
      { adapter, agent }
    );

    expect(whisperCalls).toEqual(["@cf/openai/whisper"]);
    expect(capturedInputs).toHaveLength(1);
    expect(capturedInputs[0]!.parsedFile?.multimodalAttachment).toBeUndefined();
    expect(capturedInputs[0]!.parsedFile?.extractedText).toContain(
      "Leo's dentist appointment"
    );

    // Archived Document node in SQLite includes the on-edge transcript!
    const snapshot = await stub.getGraphSnapshot();
    const doc = snapshot.nodes.find((n) => n.type === "Document");
    expect(doc?.props.transcript).toContain("Leo's dentist appointment");
    expect(doc?.props.parse_status).toBe("transcribed_on_edge");
  });
});
