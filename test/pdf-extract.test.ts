import { PDFDocument, StandardFonts } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { providerSupportsInlinePdf } from "../src/ai/provider";
import {
  maybeExtractPdfTextOnEdge,
  pdfDocumentSkill,
} from "../src/skills/multimodalMedia";

async function makeSamplePdf(text: string): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 300]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  if (text) {
    page.drawText(text, { x: 40, y: 240, size: 12, font });
  }
  const bytes = await doc.save();
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

describe("providerSupportsInlinePdf", () => {
  it("keeps native inline PDF for Google, Anthropic, and native OpenAI, and disables for custom endpoints", () => {
    expect(providerSupportsInlinePdf("google")).toBe(true);
    expect(providerSupportsInlinePdf("anthropic")).toBe(true);
    expect(providerSupportsInlinePdf("openai")).toBe(true);
    expect(providerSupportsInlinePdf("openai", "  ")).toBe(true);
    expect(providerSupportsInlinePdf("openai", "https://dbc.example.com/ai-gateway/mlflow/v1")).toBe(false);
    expect(providerSupportsInlinePdf("openrouter")).toBe(false);
    expect(providerSupportsInlinePdf("ollama")).toBe(false);
  });
});

describe("maybeExtractPdfTextOnEdge", () => {
  it("leaves multimodalAttachment untouched for providers that support inline PDFs", async () => {
    const buf = await makeSamplePdf("School Sports Day: Friday 18 Dec at 1:30pm");
    const parsed = await pdfDocumentSkill.parse({
      r2Key: "fam/newsletter.pdf",
      data: buf,
      mimeType: "application/pdf",
      filename: "newsletter.pdf",
      kind: "document",
      messageId: "m1",
      senderName: "Robin",
      timestamp: "2026-12-09T10:00:00Z",
    });
    const out = await maybeExtractPdfTextOnEdge(parsed, buf, "google");
    expect(out).toBe(parsed);
    expect(out.multimodalAttachment).toBeDefined();
  });

  it("extracts text on-edge via unpdf and strips multimodalAttachment for custom endpoints", async () => {
    const buf = await makeSamplePdf("School Sports Day: Friday 18 Dec at 1:30pm");
    const parsed = await pdfDocumentSkill.parse({
      r2Key: "fam/newsletter.pdf",
      data: buf,
      mimeType: "application/pdf",
      filename: "newsletter.pdf",
      kind: "document",
      messageId: "m2",
      senderName: "Robin",
      timestamp: "2026-12-09T10:00:00Z",
    });
    const out = await maybeExtractPdfTextOnEdge(
      parsed,
      buf,
      "openai",
      "https://dbc.example.com/ai-gateway/mlflow/v1"
    );
    expect(out.multimodalAttachment).toBeUndefined();
    expect(out.extractedText).toContain("School Sports Day");
    expect(out.extractedText).toContain("Friday 18 Dec");
    expect(out.documentProps.parse_status).toBe("pdf_text_extracted");
    expect(out.documentProps.page_count).toBe("1");
  });

  it("handles blank/image-only PDFs gracefully without passing raw binary", async () => {
    const buf = await makeSamplePdf("");
    const parsed = await pdfDocumentSkill.parse({
      r2Key: "fam/scan.pdf",
      data: buf,
      mimeType: "application/pdf",
      filename: "scan.pdf",
      kind: "document",
      messageId: "m3",
      senderName: "Robin",
      timestamp: "2026-12-09T10:00:00Z",
    });
    const out = await maybeExtractPdfTextOnEdge(
      parsed,
      buf,
      "openai",
      "https://dbc.example.com/ai-gateway/mlflow/v1"
    );
    expect(out.multimodalAttachment).toBeUndefined();
    expect(out.documentProps.parse_status).toBe("pdf_no_text");
    expect(out.extractionHints).toMatch(/scanned image PDF/i);
  });
});
