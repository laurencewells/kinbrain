import {
  baseDocumentProps,
  buildDocumentLabel,
  buildDocumentNodeId,
  fileExtension,
  normalizeMimeType,
  type FileParserSkill,
  type FileSkillInput,
  type ParsedFileResult,
} from "./types";

const MAX_TEXT_CHARS = 24_000;
const EXCERPT_CHARS = 280;

const TEXT_EXTENSIONS = new Set([
  "txt",
  "md",
  "markdown",
  "csv",
  "tsv",
  "json",
  "jsonl",
  "xml",
  "yaml",
  "yml",
  "html",
  "htm",
  "vcf",
  "vcard",
  "log",
  "ini",
  "toml",
  "eml",
]);

const TEXT_MIMES = new Set([
  "application/json",
  "application/xml",
  "application/csv",
  "application/x-yaml",
  "application/yaml",
  "text/vcard",
  "text/x-vcard",
]);

function cleanHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export class TextDocumentSkill implements FileParserSkill {
  readonly name = "text-document";
  readonly description =
    "Decodes text, Markdown, CSV, JSON, HTML, and vCard documents for graph extraction";

  canHandle(input: FileSkillInput): boolean {
    const mime = normalizeMimeType(input.mimeType);
    const ext = fileExtension(input.filename);
    return (
      mime.startsWith("text/") ||
      TEXT_MIMES.has(mime) ||
      TEXT_EXTENSIONS.has(ext)
    );
  }

  async parse(input: FileSkillInput): Promise<ParsedFileResult> {
    const mime = normalizeMimeType(input.mimeType);
    const ext = fileExtension(input.filename);
    const raw = new TextDecoder("utf-8").decode(input.data);
    const cleaned =
      mime === "text/html" || ext === "html" || ext === "htm"
        ? cleanHtml(raw)
        : raw.trim();

    const truncated = cleaned.length > MAX_TEXT_CHARS;
    const extractedText = truncated
      ? `${cleaned.slice(0, MAX_TEXT_CHARS)}\n\n[... truncated from ${cleaned.length} chars]`
      : cleaned;

    const excerpt = cleaned.replace(/\s+/g, " ").slice(0, EXCERPT_CHARS);

    const hintsByExt =
      ext === "csv" || ext === "tsv" || mime === "text/csv"
        ? "This is a tabular CSV/TSV file. Extract meaningful household items, schedules, expenses, or contacts and link the archived Document node via PROVES or MENTIONS."
        : ext === "vcf" || ext === "vcard" || mime.includes("vcard")
          ? "This is a vCard contact file. Extract Person and Organization nodes (reusing existing Person IDs if they match) with phone/email/address attributes, and link via PROVES."
          : "Read the text document carefully and extract any household facts, events, tasks, shopping items, contacts, or assets. Link the archived Document node to extracted entities using PROVES or MENTIONS.";

    return {
      skillName: this.name,
      documentNodeId: buildDocumentNodeId(input.filename, input.messageId),
      documentLabel: buildDocumentLabel(input),
      documentProps: baseDocumentProps(input, this.name, {
        parse_status: truncated ? "parsed_truncated" : "parsed",
        char_count: String(cleaned.length),
        ...(excerpt ? { excerpt } : {}),
      }),
      extractedText,
      extractionHints: hintsByExt,
      truncated,
    };
  }
}

export const textDocumentSkill = new TextDocumentSkill();
