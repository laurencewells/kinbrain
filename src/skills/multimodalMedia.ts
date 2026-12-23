import { extractText } from "unpdf";
import {
  providerSupportsInlineAudio,
  providerSupportsInlinePdf,
  type AiProviderName,
} from "../ai/provider";
import type { KinbrainEnv } from "../env";
import {
  MAX_INLINE_MULTIMODAL_BYTES,
  baseDocumentProps,
  buildDocumentLabel,
  buildDocumentNodeId,
  fileExtension,
  normalizeMimeType,
  type FileParserSkill,
  type FileSkillInput,
  type ParsedFileResult,
} from "./types";

interface MultimodalSkillConfig {
  name: string;
  description: string;
  fallbackMimeType: string;
  extractionHints: string;
  matches: (input: FileSkillInput, mime: string, ext: string) => boolean;
}

class MultimodalFileSkill implements FileParserSkill {
  readonly name: string;
  readonly description: string;
  private readonly config: MultimodalSkillConfig;

  constructor(config: MultimodalSkillConfig) {
    this.name = config.name;
    this.description = config.description;
    this.config = config;
  }

  canHandle(input: FileSkillInput): boolean {
    return this.config.matches(
      input,
      normalizeMimeType(input.mimeType),
      fileExtension(input.filename)
    );
  }

  async parse(input: FileSkillInput): Promise<ParsedFileResult> {
    const rawMime = normalizeMimeType(input.mimeType);
    const mediaType =
      rawMime === "application/octet-stream"
        ? this.config.fallbackMimeType
        : rawMime;

    const tooLarge = input.data.byteLength > MAX_INLINE_MULTIMODAL_BYTES;

    return {
      skillName: this.name,
      documentNodeId: buildDocumentNodeId(input.filename, input.messageId),
      documentLabel: buildDocumentLabel(input),
      documentProps: baseDocumentProps(input, this.name, {
        parse_status: tooLarge ? "too_large_for_inline" : "multimodal_ready",
      }),
      extractionHints: tooLarge
        ? `The attached ${input.kind} (${input.filename}, ${Math.round(input.data.byteLength / (1024 * 1024))} MB) exceeded the inline multimodal limit, so only its metadata and caption are available.`
        : this.config.extractionHints,
      ...(tooLarge
        ? { truncated: true }
        : {
            multimodalAttachment: {
              data: new Uint8Array(input.data),
              mediaType,
              filename: input.filename,
            },
          }),
    };
  }
}

export const pdfDocumentSkill: FileParserSkill = new MultimodalFileSkill({
  name: "pdf-document",
  description: "Reads PDF documents (bills, school flyers, forms, policies) via multimodal AI",
  fallbackMimeType: "application/pdf",
  extractionHints:
    "Inspect the attached PDF document thoroughly. Extract dates, events, deadlines, amounts due, vendors/organizations, people mentioned, and required actions or items. Link the archived Document node to extracted entities using PROVES (for bills, receipts, confirmations, policies, flyers) or MENTIONS.",
  matches: (_input, mime, ext) => mime === "application/pdf" || ext === "pdf",
});

export const imageVisionSkill: FileParserSkill = new MultimodalFileSkill({
  name: "image-vision",
  description: "Reads photos, screenshots, receipts, flyers, and handwritten notes via vision AI",
  fallbackMimeType: "image/jpeg",
  extractionHints:
    "Inspect the attached image carefully (OCR any text, dates, prices, store names, receipts, school flyers, handwritten lists, medicine labels, or screenshots). For grocery receipts or supermarket order screenshots: call `list_shopping`, emit `manage_shopping` `buy` ops ONLY for confident matches on the open list (decoding supermarket abbreviations like 'TESCO ORG WHOLE MILK 2.27L'), emit `record_history` ops with clean human-readable names and aisles for other grocery lines (never add unrequested lines to `open`, never create `Item` graph nodes), and leave unmatched or ambiguous open items on the list (1–4 remaining: name them & ask briefly; 5+ remaining: report count; 0 remaining: confirm clear). For handwritten shopping lists, add items via `manage_shopping`. For other documents, extract structured entities/calendar/TODOs and link the archived Document node via PROVES or MENTIONS. If it is purely a casual family photo with no actionable household info, set actionable=false / make no updates.",
  matches: (input, mime, ext) =>
    mime.startsWith("image/") ||
    input.kind === "image" ||
    ["jpg", "jpeg", "png", "webp", "gif", "heic", "heif"].includes(ext),
});

export const audioTranscribeSkill: FileParserSkill = new MultimodalFileSkill({
  name: "audio-transcribe",
  description: "Transcribes voice notes and audio messages and extracts household graph updates",
  fallbackMimeType: "audio/ogg",
  extractionHints:
    "Listen to and transcribe the attached voice note or audio clip. Extract any shopping items, tasks, events, reminders, or logistics mentioned. If you update the archived Document node, include a concise `transcript` attribute. Link the archived Document node to extracted entities via MENTIONS or PROVES.",
  matches: (input, mime, ext) =>
    mime.startsWith("audio/") ||
    input.kind === "audio" ||
    ["oga", "ogg", "mp3", "m4a", "wav", "flac", "aac", "opus"].includes(ext),
});

export const videoMediaSkill: FileParserSkill = new MultimodalFileSkill({
  name: "video-media",
  description: "Inspects short video clips for visible or spoken household information",
  fallbackMimeType: "video/mp4",
  extractionHints:
    "Inspect the attached video clip for any visible text, dates, items, or spoken household reminders/logistics. Link the archived Document node via MENTIONS or PROVES. If it is purely casual social video with nothing to store, set actionable=false.",
  matches: (input, mime, ext) =>
    mime.startsWith("video/") ||
    input.kind === "video" ||
    ["mp4", "mov", "webm", "m4v"].includes(ext),
});

const MAX_PDF_EXTRACT_CHARS = 24_000;

/**
 * Extracts plain text from a PDF in-Worker using `unpdf` whenever the
 * household's active provider does not accept inline `application/pdf` blobs
 * (e.g. Databricks, OpenRouter, Ollama, or custom OpenAI-compatible gateways).
 * Google Gemini, Anthropic Claude, and native api.openai.com keep native PDFs.
 */
export async function maybeExtractPdfTextOnEdge(
  parsed: ParsedFileResult,
  rawData: ArrayBuffer,
  provider: AiProviderName,
  baseUrl?: string
): Promise<ParsedFileResult> {
  if (
    parsed.skillName !== "pdf-document" ||
    !parsed.multimodalAttachment ||
    providerSupportsInlinePdf(provider, baseUrl)
  ) {
    return parsed;
  }

  const { multimodalAttachment: _dropped, ...withoutPdf } = parsed;

  if (rawData.byteLength === 0) {
    return {
      ...withoutPdf,
      documentProps: {
        ...parsed.documentProps,
        parse_status: "pdf_empty",
      },
      extractionHints:
        "PDF file was empty. Ask the user to resend if needed.",
    };
  }

  try {
    const { totalPages, text } = await extractText(new Uint8Array(rawData), {
      mergePages: true,
    });
    const cleaned = (typeof text === "string" ? text : "").replace(/\r\n/g, "\n").trim();

    if (!cleaned) {
      return {
        ...withoutPdf,
        documentProps: {
          ...parsed.documentProps,
          page_count: String(totalPages),
          parse_status: "pdf_no_text",
        },
        extractionHints:
          "PDF was archived to R2, but contains no selectable text (likely a scanned image PDF) and this AI endpoint does not accept raw PDFs. Ask the user to send a screenshot/photo of the page or paste the key details.",
      };
    }

    const truncated = cleaned.length > MAX_PDF_EXTRACT_CHARS;
    const excerpt = truncated
      ? `${cleaned.slice(0, MAX_PDF_EXTRACT_CHARS)}\n\n[...truncated after ${MAX_PDF_EXTRACT_CHARS} characters]`
      : cleaned;

    return {
      ...withoutPdf,
      extractedText: excerpt,
      ...(truncated ? { truncated: true } : {}),
      documentProps: {
        ...parsed.documentProps,
        page_count: String(totalPages),
        excerpt: cleaned.slice(0, 500),
        parse_status: "pdf_text_extracted",
      },
      extractionHints:
        "This PDF's text was extracted on-edge. Inspect the extracted text thoroughly for dates, events, deadlines, amounts due, vendors/organizations, people mentioned, and required actions or items. Link the archived Document node to extracted entities using PROVES or MENTIONS.",
    };
  } catch (error) {
    console.error(
      JSON.stringify({
        message: "on-edge pdf text extraction failed",
        provider,
        error: error instanceof Error ? error.message : String(error),
      })
    );
    return {
      ...withoutPdf,
      documentProps: {
        ...parsed.documentProps,
        parse_status: "pdf_extract_failed",
      },
      extractionHints:
        "PDF was archived to R2, but text extraction hit an error on this provider. Let the user know the file was saved and ask them to paste key details or send a photo/screenshot if urgent.",
    };
  }
}

const WHISPER_MODEL = "@cf/openai/whisper";
const MAX_WHISPER_AUDIO_BYTES = 10 * 1024 * 1024; // 10 MiB

/**
 * Transparently transcribes voice notes on-edge via Cloudflare Workers AI
 * (`@cf/openai/whisper`) whenever the household's active BYOK provider does
 * not accept raw `.ogg`/Opus audio blobs inline (Anthropic, OpenAI, OpenRouter,
 * Ollama). Google Gemini keeps native inline audio untouched.
 */
export async function maybeTranscribeAudioOnEdge(
  parsed: ParsedFileResult,
  rawData: ArrayBuffer,
  provider: AiProviderName,
  env: KinbrainEnv
): Promise<ParsedFileResult> {
  if (
    parsed.skillName !== "audio-transcribe" ||
    !parsed.multimodalAttachment ||
    providerSupportsInlineAudio(provider)
  ) {
    return parsed;
  }

  const { multimodalAttachment: _dropped, ...withoutAudio } = parsed;

  if (!env.AI || rawData.byteLength === 0 || rawData.byteLength > MAX_WHISPER_AUDIO_BYTES) {
    return {
      ...withoutAudio,
      documentProps: {
        ...parsed.documentProps,
        parse_status: "transcription_unavailable",
      },
      extractionHints:
        "Voice note was archived to R2, but on-edge transcription was unavailable for this BYOK provider. Ask the user to confirm what they said if needed.",
    };
  }

  try {
    const response = (await env.AI.run(WHISPER_MODEL, {
      audio: Array.from(new Uint8Array(rawData)),
    })) as { text?: unknown; vtt?: unknown } | null;

    const transcript =
      typeof response?.text === "string" ? response.text.trim() : "";

    if (!transcript) {
      return {
        ...withoutAudio,
        documentProps: {
          ...parsed.documentProps,
          parse_status: "transcription_empty",
        },
        extractionHints:
          "Voice note was archived to R2, but on-edge Whisper returned an empty transcript. Briefly ask the user to repeat or type the note.",
      };
    }

    return {
      ...withoutAudio,
      extractedText: `[Voice note transcript]: ${transcript}`,
      documentProps: {
        ...parsed.documentProps,
        transcript: transcript.slice(0, 2000),
        parse_status: "transcribed_on_edge",
        transcription_model: WHISPER_MODEL,
      },
      extractionHints:
        "This voice note was transcribed on-edge via Whisper. Extract any shopping items, tasks, calendar events, reminders, or logistics from the transcript and link them to the archived Document node via MENTIONS or PROVES.",
    };
  } catch (error) {
    console.error(
      JSON.stringify({
        message: "on-edge whisper transcription failed",
        provider,
        error: error instanceof Error ? error.message : String(error),
      })
    );
    return {
      ...withoutAudio,
      documentProps: {
        ...parsed.documentProps,
        parse_status: "transcription_failed",
      },
      extractionHints:
        "Voice note was archived to R2, but on-edge transcription hit a temporary error. Let the user know the audio was saved and ask them to resend or summarize if urgent.",
    };
  }
}
