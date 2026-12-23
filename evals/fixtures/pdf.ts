import { PDFDocument, StandardFonts, rgb, type PDFFont } from "pdf-lib";
import type { FixtureFile } from "../lib/types";

const W = 595.28;
const H = 841.89;
const MARGIN = 56;

function wrap(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (line && font.widthOfTextAtSize(next, size) > maxWidth) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

/** A4 PDF in Helvetica with a title and word-wrapped paragraphs (text is extractable). */
export async function makePdf(filename: string, title: string, paragraphs: string[]): Promise<FixtureFile> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  let page = doc.addPage([W, H]);
  let y = H - MARGIN;
  const ensure = (needed: number) => {
    if (y - needed < MARGIN) {
      page = doc.addPage([W, H]);
      y = H - MARGIN;
    }
  };
  for (const l of wrap(title, bold, 20, W - 2 * MARGIN)) {
    ensure(26);
    page.drawText(l, { x: MARGIN, y: y - 20, size: 20, font: bold, color: rgb(0.1, 0.1, 0.4) });
    y -= 26;
  }
  y -= 10;
  for (const p of paragraphs) {
    for (const l of wrap(p, font, 11, W - 2 * MARGIN)) {
      ensure(15);
      page.drawText(l, { x: MARGIN, y: y - 11, size: 11, font, color: rgb(0, 0, 0) });
      y -= 15;
    }
    y -= 8;
  }
  return { filename, mimeType: "application/pdf", bytes: await doc.save() };
}
