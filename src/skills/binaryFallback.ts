import {
  baseDocumentProps,
  buildDocumentLabel,
  buildDocumentNodeId,
  type FileParserSkill,
  type FileSkillInput,
  type ParsedFileResult,
} from "./types";

export class BinaryFallbackSkill implements FileParserSkill {
  readonly name = "binary-archive";
  readonly description =
    "Archives unsupported binary formats to R2 and records Document metadata in the graph";

  canHandle(_input: FileSkillInput): boolean {
    return true;
  }

  async parse(input: FileSkillInput): Promise<ParsedFileResult> {
    return {
      skillName: this.name,
      documentNodeId: buildDocumentNodeId(input.filename, input.messageId),
      documentLabel: buildDocumentLabel(input),
      documentProps: baseDocumentProps(input, this.name, {
        parse_status: "metadata_only",
      }),
      extractionHints:
        "This binary attachment format is archived in R2 as metadata-only (contents cannot be inspected directly). Use the filename and message caption to link the archived Document node to any relevant Person, Event, Task, or Asset.",
    };
  }
}

export const binaryFallbackSkill = new BinaryFallbackSkill();
