import { generateText, Output } from "ai";
import { z } from "zod";
import { GeminiCalendarProposalOpSchema } from "../calendar/types";
import type { KinbrainEnv } from "../env";
import { DEFAULT_APP_NAME, resolveAppName } from "../brand";
import { resolveLanguageModel, type StoredAiConfig } from "./provider";
import {
  EDGE_RELATIONS,
  ExtractedEdgeSchema,
  ExtractedNodeSchema,
  NODE_TYPES,
  type ConversationMessage,
  type MemorySummary,
  type PreInterceptContext,
} from "../graph/types";
import { GeminiTodoProposalOpSchema } from "../todos/types";

export const MemoryConsolidationResultSchema = z.object({
  title: z
    .string()
    .optional()
    .describe("Short 3-6 word topic title for this conversation episode"),
  topics: z
    .array(z.string())
    .optional()
    .describe("2-5 lowercase topic tags like ['building-control', 'extension']"),
  summary: z
    .string()
    .describe(
      "Compact 2-5 sentence family memory summary capturing key decisions, preferences, ongoing plans, and context from these messages"
    ),
  durableFacts: z
    .array(ExtractedNodeSchema)
    .describe(
      "Durable household facts worth brain-loading into the graph (e.g. Person preferences/allergies, Asset details, Organization contacts). Reuse existing canonical IDs. NEVER emit Event, Routine, Task, Item, or Document nodes here."
    ),
  edges: z
    .array(ExtractedEdgeSchema)
    .describe("Relationships connecting durableFacts to existing or new nodes"),
  updatedHouseholdProfile: z
    .string()
    .optional()
    .describe(
      "Optional updated compact Markdown household profile (max 1600 chars, Hermes MEMORY.md style: family members, home, cars/pets, active projects, core routines, travel/food preferences). Merge new lasting facts into the existing profile without dropping prior accurate facts."
    ),
  missedCalendarItems: z
    .array(GeminiCalendarProposalOpSchema)
    .optional()
    .describe(
      "Optional dated commitments, routines, or deadlines clearly agreed in chat that were not yet added to the Calendar (will be staged for human Confirm/Ignore)."
    ),
  missedTodoItems: z
    .array(GeminiTodoProposalOpSchema)
    .optional()
    .describe(
      "Optional household TODOs, chores, errands, or action items clearly discussed in chat that were not yet added to household TODOs (will be staged for human Confirm/Ignore)."
    ),
});

export type MemoryConsolidationResult = z.infer<
  typeof MemoryConsolidationResultSchema
>;

export interface MemoryConsolidationInput {
  /** The deployment's configured name (APP_NAME); defaults to Kinbrain. */
  appName?: string;
  existingSummaries: MemorySummary[];
  messages: ConversationMessage[];
  context: PreInterceptContext;
  existingHouseholdProfile?: string;
  storedAiConfig?: StoredAiConfig | null;
}

export interface ConversationSummarizer {
  consolidate(
    input: MemoryConsolidationInput,
    env: KinbrainEnv
  ): Promise<MemoryConsolidationResult>;
}

function memorySystemPrompt(appName: string): string {
  return `You are ${appName}'s memory consolidation engine ("summarize & brain load").
Your job is to distill a batch of recent family chat messages into:
1. A crisp, factual rolling memory summary (2-5 sentences) capturing decisions, preferences, plans, and context worth remembering across future conversations.
2. Any durable household facts to brain-load into the knowledge graph (Allowed Node types: ${NODE_TYPES.filter((t) => t !== "Item").join(", ")}; Allowed Edge relations: ${EDGE_RELATIONS.join(", ")}).

Rules:
- ALWAYS reuse existing canonical IDs from the provided Person, Organization, Asset, and Document lists. Never invent a duplicate node!
- Canonical ID prefixes MUST be strictly: "person:", "asset:", "vehicle:", "place:", "pet:", "project:", "account:", "doc:", "org:" for durable graph nodes (never "organization:", "document:", "car:", or "location:"). Use "cal:" in missedCalendarItems and "todo:" in missedTodoItems.
- Focus durableFacts on lasting context (Person preferences/allergies/addresses, family relationships, Vehicle/Pet/Place/Project/Account/Asset details, Organization contacts) that may not have been captured turn-by-turn.
- NEVER create new Document nodes (Document nodes are only created by real file uploads with an r2_key), NEVER put dated events/routines into durableFacts (place uncaptured dated commitments in missedCalendarItems), and NEVER emit Task or Item nodes in durableFacts (place uncaptured errands, chores, or action items in missedTodoItems so they can be staged for confirmation).
- If the batch has no new durable graph facts beyond the narrative summary, return empty durableFacts and edges.`;
}

export function buildMemoryConsolidationPrompt(
  input: MemoryConsolidationInput
): string {
  const existingSummaryBlock =
    input.existingSummaries.length > 0
      ? input.existingSummaries
          .map((s) => `- [${s.from_ts.slice(0, 10)}..${s.to_ts.slice(0, 10)}] ${s.summary}`)
          .join("\n")
      : "(none yet)";

  const peopleJson = JSON.stringify(
    input.context.people.map((p) => ({
      id: p.id,
      label: p.label,
      props: p.props,
    })),
    null,
    2
  );

  const orgsJson = JSON.stringify(
    (input.context.organizations ?? []).map((o) => ({
      id: o.id,
      label: o.label,
      props: o.props,
    })),
    null,
    2
  );

  const assetsJson = JSON.stringify(
    (input.context.assets ?? []).map((a) => ({
      id: a.id,
      label: a.label,
      props: a.props,
    })),
    null,
    2
  );

  const docsJson = JSON.stringify(
    (input.context.recentDocuments ?? []).map((d) => ({
      id: d.id,
      label: d.label,
      filename: d.props.filename,
    })),
    null,
    2
  );

  const transcript = input.messages
    .map(
      (m) =>
        `[${m.created_at}] ${m.role === "assistant" ? (input.appName ?? DEFAULT_APP_NAME) : m.sender_name}: ${m.text}`
    )
    .join("\n");

  return [
    "Current living household profile (merge new lasting facts into updatedHouseholdProfile if anything meaningful changed; keep concise under 1600 chars):",
    input.existingHouseholdProfile?.trim() || "(empty — create a concise initial profile if lasting family facts appear below)",
    "",
    "Previous household memory summaries:",
    existingSummaryBlock,
    "",
    "Existing household Person nodes (REUSE these IDs):",
    peopleJson,
    "",
    "Existing Organization nodes (REUSE these IDs; prefix must be 'org:'):",
    orgsJson,
    "",
    "Existing Asset nodes (REUSE these IDs; prefix must be 'asset:'):",
    assetsJson,
    "",
    "Existing archived Document nodes (DO NOT create new Document nodes; only reference these IDs in edges if needed):",
    docsJson,
    "",
    "Conversation turns to consolidate:",
    transcript,
  ].join("\n");
}

export class GeminiConversationSummarizer implements ConversationSummarizer {
  async consolidate(
    input: MemoryConsolidationInput,
    env: KinbrainEnv
  ): Promise<MemoryConsolidationResult> {
    const resolved = await resolveLanguageModel(env, input.storedAiConfig, { role: "background" });

    const result = await generateText({
      model: resolved.model,
      system: memorySystemPrompt(resolveAppName(env)),
      prompt: buildMemoryConsolidationPrompt({ ...input, appName: input.appName ?? resolveAppName(env) }),
      output: Output.object({
        schema: MemoryConsolidationResultSchema,
      }),
    });

    return result.output;
  }
}

export const defaultConversationSummarizer: ConversationSummarizer =
  new GeminiConversationSummarizer();
