#!/usr/bin/env node
/**
 * Renders the web app icons from the logo sources in mobile/assets/icon/*.svg:
 * mobile/web/icons/Icon-{192,512}.png (rounded), Icon-maskable-{192,512}.png
 * (full bleed, glyph inside the 80% safe zone) and mobile/web/favicon.png.
 *
 * Usage: npm run icons   (after changing mobile/assets/icon/*.svg)
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "mobile", "assets", "icon");
const web = join(root, "mobile", "web");

for (const name of ["icon-full", "icon-foreground", "icon-background"]) {
  await sharp(readFileSync(join(src, `${name}.svg`))).resize(1024, 1024).png().toFile(join(src, `${name}.png`));
}

const full = readFileSync(join(src, "icon-full.svg"), "utf8");
const glyph = '<g transform="translate(2.5 -1)"';
if (!full.includes(glyph)) throw new Error(`icon-full.svg: expected the logo group to start with ${glyph}`);
const maskable = full
  .replace(glyph, `<g transform="translate(50 50) scale(0.8) translate(-50 -50)">${glyph}`)
  .replace("</svg>", "</g></svg>");
const rounded = (size) =>
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="${size}" height="${size}" rx="${size * 0.22}" fill="#fff"/></svg>`);

for (const size of [192, 512]) {
  await sharp(Buffer.from(maskable)).resize(size, size).png().toFile(join(web, "icons", `Icon-maskable-${size}.png`));
  const square = await sharp(Buffer.from(full)).resize(size, size).png().toBuffer();
  await sharp(square).composite([{ input: rounded(size), blend: "dest-in" }]).png().toFile(join(web, "icons", `Icon-${size}.png`));
}
const fav = await sharp(Buffer.from(full)).resize(32, 32).png().toBuffer();
await sharp(fav).composite([{ input: rounded(32), blend: "dest-in" }]).png().toFile(join(web, "favicon.png"));
console.log("Rendered mobile/web/icons/* and mobile/web/favicon.png");
