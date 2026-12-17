export interface FileSkillInput {
  r2Key: string;
  data: ArrayBuffer;
  mimeType: string;
  filename: string;
  kind: "image" | "document" | "audio" | "video";
  messageId: string;
  caption?: string;
  senderName: string;
  timestamp: string;
}

export interface MultimodalAttachment {
  data: Uint8Array;
  mediaType: string;
  filename?: string;
}

export interface ParsedFileResult {
  /** Identifier of the skill that handled this file. */
  skillName: string;
  /** Stable canonical ID for the auto-archived Document node (`doc:...`). */
  documentNodeId: string;
  /** Human-readable label for the Document node. */
  documentLabel: string;
  /** Structured attributes stored directly on the auto-archived Document node. */
  documentProps: Record<string, string>;
  /** Plain-text or structured representation extracted locally for the LLM prompt. */
  extractedText?: string;
  /** Skill-specific guidance appended to the LLM extraction prompt. */
  extractionHints?: string;
  /** Optional raw file bytes forwarded to a multimodal LLM (Gemini) over HTTPS. */
  multimodalAttachment?: MultimodalAttachment;
  /** True if text or binary content exceeded inline limits and was truncated/skipped. */
  truncated?: boolean;
}

export interface FileParserSkill {
  readonly name: string;
  readonly description: string;
  canHandle(input: FileSkillInput): boolean;
  parse(input: FileSkillInput): Promise<ParsedFileResult>;
}

/**
 * Safe inline payload ceiling for Cloudflare Workers RAM and Gemini's 20 MB
 * total inline request limit (base64 expands bytes by ~33%).
 */
export const MAX_INLINE_MULTIMODAL_BYTES = 12 * 1024 * 1024;

export function normalizeMimeType(raw?: string): string {
  if (!raw) return "application/octet-stream";
  return raw.split(";")[0]?.trim().toLowerCase() || "application/octet-stream";
}

export function fileExtension(filename: string): string {
  const base = filename.split("/").pop() ?? filename;
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "";
  return base.slice(dot + 1).toLowerCase();
}

export function slugify(raw: string, maxLen = 48): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return (cleaned || "file").slice(0, maxLen);
}

/**
 * Generates a readable, collision-resistant Document node ID such as
 * `doc:school-flyer-pdf-wamid-123` so separate uploads do not overwrite each other.
 */
export function buildDocumentNodeId(filename: string, messageId: string): string {
  const nameSlug = slugify(filename, 40);
  const msgSlug = slugify(messageId, 20);
  return `doc:${nameSlug}-${msgSlug}`;
}

export function buildDocumentLabel(input: FileSkillInput): string {
  const caption = input.caption?.trim();
  if (caption && caption.length <= 80) {
    return `${input.filename} — ${caption}`;
  }
  return input.filename;
}

export function baseDocumentProps(
  input: FileSkillInput,
  skillName: string,
  extra: Record<string, string> = {}
): Record<string, string> {
  return {
    r2_key: input.r2Key,
    mime_type: normalizeMimeType(input.mimeType),
    filename: input.filename,
    kind: input.kind,
    size_bytes: String(input.data.byteLength),
    parser_skill: skillName,
    uploaded_by: input.senderName,
    uploaded_at: input.timestamp,
    ...extra,
  };
}
