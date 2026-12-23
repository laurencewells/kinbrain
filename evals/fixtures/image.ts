import { Resvg } from "@resvg/resvg-js";
import type { FixtureFile } from "../lib/types";

const W = 1240;
const H = 1754;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** A "photo of a paper letter": cream page on a desk-coloured background, rendered to PNG. */
export async function makeLetterImage(filename: string, lines: string[]): Promise<FixtureFile> {
  const text = lines
    .map(
      (l, i) =>
        `<text x="140" y="${240 + i * 64}" font-family="sans-serif" font-size="40" fill="#1a1a1a">${esc(l)}</text>`
    )
    .join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<rect width="${W}" height="${H}" fill="#8b7355"/>
<rect x="60" y="60" width="${W - 120}" height="${H - 120}" fill="#fbf7ea"/>
${text}
</svg>`;
  const png = new Resvg(svg, {
    fitTo: { mode: "width", value: W },
    font: { loadSystemFonts: true, defaultFontFamily: "sans-serif" },
  })
    .render()
    .asPng();
  return { filename, mimeType: "image/png", bytes: new Uint8Array(png) };
}
