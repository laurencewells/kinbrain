import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { generateText, Output, type ModelMessage } from "ai";
import { resolveSecret, type KinbrainEnv } from "../env";
import { DEFAULT_APP_NAME, resolveAppName } from "../brand";
import {
  EDGE_RELATIONS,
  ExtractionResultSchema,
  NODE_TYPES,
  type ExtractionResult,
  type PreInterceptContext,
} from "../graph/types";
import type { ParsedFileResult } from "../skills/types";

export interface MediaReference {
  r2Key: string;
  mimeType: string;
  filename?: string;
  kind: "image" | "document" | "audio" | "video";
}

export interface ExtractionInput {
  /** The deployment's configured name (APP_NAME); defaults to Kinbrain. */
  appName?: string;
  senderName: string;
  timestamp: string;
  text?: string;
  mediaRef?: MediaReference;
  parsedFile?: ParsedFileResult;
  context: PreInterceptContext;
}

/**
 * BYO-AI extraction interface. Swap in any Vercel AI SDK model provider
 * (Google Gemini, OpenAI, Anthropic, Workers AI) or deterministic test double.
 */
export interface GraphExtractor {
  extract(input: ExtractionInput, env: KinbrainEnv): Promise<ExtractionResult>;
}

export function buildExtractionPrompt(input: ExtractionInput): string {
  const peopleJson = JSON.stringify(
    input.context.people.map((p) => ({
      id: p.id,
      label: p.label,
      props: p.props,
    })),
    null,
    2
  );

  const eventsJson = JSON.stringify(
    input.context.upcomingEvents.map((e) => ({
      id: e.id,
      label: e.label,
      props: e.props,
    })),
    null,
    2
  );

  const itemsJson =
    input.context.recentItems && input.context.recentItems.length > 0
      ? JSON.stringify(
          input.context.recentItems.map((i) => ({
            id: i.id,
            label: i.label,
            props: i.props,
          })),
          null,
          2
        )
      : "";

  const tasksJson =
    input.context.recentTasks && input.context.recentTasks.length > 0
      ? JSON.stringify(
          input.context.recentTasks.map((t) => ({
            id: t.id,
            label: t.label,
            props: t.props,
          })),
          null,
          2
        )
      : "";

  const documentsJson =
    input.context.recentDocuments && input.context.recentDocuments.length > 0
      ? JSON.stringify(
          input.context.recentDocuments.map((d) => ({
            id: d.id,
            label: d.label,
            props: d.props,
          })),
          null,
          2
        )
      : "";

  const organizationsJson =
    input.context.organizations && input.context.organizations.length > 0
      ? JSON.stringify(
          input.context.organizations.map((o) => ({
            id: o.id,
            label: o.label,
            props: o.props,
          })),
          null,
          2
        )
      : "";

  const assetsJson =
    input.context.assets && input.context.assets.length > 0
      ? JSON.stringify(
          input.context.assets.map((a) => ({
            id: a.id,
            label: a.label,
            props: a.props,
          })),
          null,
          2
        )
      : "";

  const edgesBlock =
    input.context.recentEdges && input.context.recentEdges.length > 0
      ? input.context.recentEdges
          .map((e) => `${e.source_id} --${e.relation}--> ${e.target_id}`)
          .join("\n")
      : "";

  const memoryBlock =
    input.context.memorySummaries && input.context.memorySummaries.length > 0
      ? input.context.memorySummaries
          .map((s) => `- [${s.from_ts.slice(0, 10)}] ${s.summary}`)
          .join("\n")
      : "";

  const recentChatBlock =
    input.context.recentMessages && input.context.recentMessages.length > 0
      ? input.context.recentMessages
          .map(
            (m) =>
              `[${m.created_at}] ${m.role === "assistant" ? (input.appName ?? DEFAULT_APP_NAME) : m.sender_name}: ${m.text}`
          )
          .join("\n")
      : "";

  let mediaSection = "";
  if (input.parsedFile) {
    const sections = [
      "",
      `Attached file (already archived in R2 and saved as Document node id="${input.parsedFile.documentNodeId}"):`,
      JSON.stringify(
        {
          documentNodeId: input.parsedFile.documentNodeId,
          label: input.parsedFile.documentLabel,
          skill: input.parsedFile.skillName,
          r2Key: input.mediaRef?.r2Key ?? input.parsedFile.documentProps.r2_key,
          mimeType:
            input.mediaRef?.mimeType ?? input.parsedFile.documentProps.mime_type,
          filename:
            input.mediaRef?.filename ?? input.parsedFile.documentProps.filename,
          kind: input.mediaRef?.kind ?? input.parsedFile.documentProps.kind,
          multimodalAttached: Boolean(input.parsedFile.multimodalAttachment),
        },
        null,
        2
      ),
      `REUSE id="${input.parsedFile.documentNodeId}" whenever linking this file (e.g. Document --PROVES--> Event/Task/Asset or Document --MENTIONS--> Person/Asset). Do NOT invent a duplicate Document node ID. You may include id="${input.parsedFile.documentNodeId}" in nodes if you want to enrich it with extracted attributes (like summary, transcript, vendor, amount, or date).`,
    ];
    if (input.parsedFile.extractionHints) {
      sections.push(`Parser skill guidance: ${input.parsedFile.extractionHints}`);
    }
    if (input.parsedFile.extractedText) {
      sections.push(
        `--- Extracted File Contents (${input.parsedFile.skillName}) ---`,
        input.parsedFile.extractedText,
        "--- End File Contents ---"
      );
    }
    mediaSection = sections.join("\n");
  } else if (input.mediaRef) {
    mediaSection = `\nAttached media stored in R2:\n${JSON.stringify(input.mediaRef, null, 2)}\nCreate a Document node with r2_key="${input.mediaRef.r2Key}" if the attachment is a receipt, flyer, form, or voice note.`;
  }

  const promptParts = [
    `Current timestamp: ${input.timestamp}`,
    `Sender profile name: ${input.senderName}`,
    "",
    "Existing household Person nodes (REUSE these exact IDs whenever referring to these people):",
    peopleJson,
    "",
    "Existing upcoming Event nodes (REUSE these exact IDs when updating or superseding an event):",
    eventsJson,
  ];

  if (itemsJson) {
    promptParts.push("", "Current shopping list items:", itemsJson);
  }
  if (tasksJson) {
    promptParts.push("", "Current Task nodes:", tasksJson);
  }
  if (documentsJson) {
    promptParts.push("", "Recent archived Document nodes:", documentsJson);
  }
  if (organizationsJson) {
    promptParts.push("", "Known Organization nodes:", organizationsJson);
  }
  if (assetsJson) {
    promptParts.push("", "Known Asset nodes:", assetsJson);
  }
  if (edgesBlock) {
    promptParts.push("", "Known Graph Relationships:", edgesBlock);
  }
  if (memoryBlock) {
    promptParts.push("", "Long-term household memory summaries:", memoryBlock);
  }
  if (recentChatBlock) {
    promptParts.push("", "Recent conversation history:", recentChatBlock);
  }
  if (mediaSection) {
    promptParts.push(mediaSection);
  }

  promptParts.push(
    "",
    "Incoming message:",
    input.text?.trim() || "(no text body; media-only message)"
  );

  return promptParts.join("\n");
}

/**
 * Builds the Vercel AI SDK message payload, attaching raw binary bytes inline
 * as a `file` part when a multimodal parser skill produced one.
 */
export function buildExtractorMessages(input: ExtractionInput): ModelMessage[] {
  const promptText = buildExtractionPrompt(input);
  const attachment = input.parsedFile?.multimodalAttachment;

  if (!attachment) {
    return [{ role: "user", content: promptText }];
  }

  return [
    {
      role: "user",
      content: [
        { type: "text", text: promptText },
        {
          type: "file",
          data: attachment.data,
          mediaType: attachment.mediaType,
          filename: attachment.filename,
        },
      ],
    },
  ];
}

function extractorSystemPrompt(appName: string): string {
  return `You are ${appName}, a private family second brain that converts casual family chat messages and uploaded files into a structured household knowledge graph.

Allowed Node types: ${NODE_TYPES.filter((t) => t !== "Item").join(", ")}
Allowed Edge relations: ${EDGE_RELATIONS.join(", ")}

Rules:
1. ANTI-HALLUCINATION ID REUSE: Always reuse existing Person, Event, and archived Document IDs provided in the prompt context. Never invent a duplicate ID for a person, event, or document that already exists.
2. Only create new IDs (stable lowercase slugs like "person:sam", "event:dentist-2026-12-10", "asset:boiler") for genuinely new entities.
3. STAKES CLASSIFICATION:
   - "low": ONLY trivial household reminders or bio notes with zero schedule, childcare, or financial impact.
   - "high": ANY calendar Event, kids/school/childcare logistics, money/bills/payments/purchases, schedule changes, travel, Asset/Organization updates, or anything using SUPERSEDES.
4. Keep "summary" short, natural, and suitable for a chat reply (1-2 sentences). For high-stakes proposals, clearly state what will be saved so the family member can tap Confirm or Ignore.
5. CONVERSATIONAL MEMORY & QUESTIONS: When the message is a greeting, casual chat, or a question about the household (e.g., "What's on our shopping list?", "What's happening this week?", "What did that flyer say?"), set actionable=false, return empty nodes and edges, and provide a helpful, concise, accurate answer in "reply" grounded in the household graph, archived documents, memory summaries, and recent conversation history. Always populate "reply" when actionable=false so the user gets a response.`;
}

export class GeminiGraphExtractor implements GraphExtractor {
  async extract(
    input: ExtractionInput,
    env: KinbrainEnv
  ): Promise<ExtractionResult> {
    const apiKey = await resolveSecret(env.GOOGLE_GENERATIVE_AI_API_KEY);
    if (!apiKey) {
      throw new Error("GOOGLE_GENERATIVE_AI_API_KEY secret is not configured");
    }

    const google = createGoogleGenerativeAI({ apiKey });
    const modelName = env.GOOGLE_AI_MODEL || "gemini-3.5-flash-lite";

    const result = await generateText({
      model: google(modelName),
      system: extractorSystemPrompt(resolveAppName(env)),
      messages: buildExtractorMessages({ ...input, appName: input.appName ?? resolveAppName(env) }),
      output: Output.object({
        schema: ExtractionResultSchema,
      }),
    });

    return result.output;
  }
}

export const defaultGraphExtractor: GraphExtractor = new GeminiGraphExtractor();
