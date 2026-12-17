import { binaryFallbackSkill } from "./binaryFallback";
import { icsCalendarSkill } from "./icsCalendar";
import {
  audioTranscribeSkill,
  imageVisionSkill,
  pdfDocumentSkill,
  videoMediaSkill,
} from "./multimodalMedia";
import { textDocumentSkill } from "./textDocument";
import type {
  FileParserSkill,
  FileSkillInput,
  ParsedFileResult,
} from "./types";

export { binaryFallbackSkill } from "./binaryFallback";
export { icsCalendarSkill, parseIcsEvents } from "./icsCalendar";
export {
  audioTranscribeSkill,
  imageVisionSkill,
  maybeExtractPdfTextOnEdge,
  maybeTranscribeAudioOnEdge,
  pdfDocumentSkill,
  videoMediaSkill,
} from "./multimodalMedia";
export { textDocumentSkill } from "./textDocument";
export * from "./types";

/**
 * Ordered registry of built-in Kinbrain file-parsing skills.
 * More specific formats (ICS, text/CSV/JSON, PDF, image, audio, video) match
 * before the catch-all binary archive fallback.
 */
export const DEFAULT_FILE_SKILLS: readonly FileParserSkill[] = [
  icsCalendarSkill,
  textDocumentSkill,
  pdfDocumentSkill,
  imageVisionSkill,
  audioTranscribeSkill,
  videoMediaSkill,
  binaryFallbackSkill,
];

/**
 * Selects the first matching skill and parses an uploaded file into graph metadata,
 * prompt text/hints, and (for multimodal formats) inline bytes for Gemini.
 */
export async function parseFileWithSkills(
  input: FileSkillInput,
  skills: readonly FileParserSkill[] = DEFAULT_FILE_SKILLS
): Promise<ParsedFileResult> {
  const matched =
    skills.find((skill) => skill.canHandle(input)) ?? binaryFallbackSkill;
  return matched.parse(input);
}
