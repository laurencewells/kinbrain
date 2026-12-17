#!/usr/bin/env node
/**
 * Retakes the app screenshots used on the homepage (public/img/shot-*.png) and in the
 * README (docs/assets/screenshots/*.png) from the Flutter app in demo mode.
 *
 * Usage: node scripts/screenshots.mjs
 *
 * Needs `flutter` on PATH and Playwright's Chromium. Set CHROMIUM_PATH if Playwright's
 * own browser isn't installed (e.g. /opt/pw-browsers/chromium). SKIP_BUILD=1 reuses the
 * last demo build in mobile/build/web-demo.
 */

import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const mobileDir = join(root, "mobile");
const buildDir = join(mobileDir, "build", "web-demo");
const siteDir = join(root, "public", "img");
const readmeDir = join(root, "docs", "assets", "screenshots");

if (!process.env.SKIP_BUILD) {
  const args = ["build", "web", "--release", "--base-href=/", "--dart-define=KINBRAIN_DEMO=true", "-o", buildDir];
  console.log(`flutter ${args.join(" ")}`);
  const r = spawnSync("flutter", args, { cwd: mobileDir, stdio: "inherit", shell: process.platform === "win32" });
  if (r.status !== 0) process.exit(r.status || 1);
}
if (!existsSync(join(buildDir, "index.html"))) {
  console.error(`No demo build at ${buildDir}.`);
  process.exit(1);
}

const TYPES = {
  ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json",
  ".wasm": "application/wasm", ".png": "image/png", ".otf": "font/otf", ".ttf": "font/ttf", ".css": "text/css",
};
const server = createServer((req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)).replace(/^(\.\.[/\\])+/, "");
  let file = join(buildDir, path);
  if (!existsSync(file) || statSync(file).isDirectory()) file = join(buildDir, "index.html");
  res.writeHead(200, { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream" });
  res.end(readFileSync(file));
});
await new Promise((ok) => server.listen(0, ok));
const base = `http://localhost:${server.address().port}/`;

mkdirSync(siteDir, { recursive: true });
mkdirSync(readmeDir, { recursive: true });

const browser = await chromium.launch(
  process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}
);

/** Opens the demo app in a phone-sized page with Flutter's accessibility tree on. */
async function open(colorScheme) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, colorScheme });
  await page.goto(base, { waitUntil: "networkidle" });
  await page.waitForSelector("flt-semantics-placeholder", { state: "attached", timeout: 30000 });
  await page.evaluate(() => document.querySelector("flt-semantics-placeholder")?.click());
  await page.waitForTimeout(2500);
  return page;
}

async function tap(page, name) {
  await page.getByRole("button", { name, exact: false }).or(page.getByRole("tab", { name, exact: false })).first().click();
  // Move the pointer off the nav bar so no hover tooltip is in the shot.
  await page.mouse.move(-20, -20);
  await page.waitForTimeout(2000);
}

async function save(page, name, { site = true, readme = true } = {}) {
  // Let the accessibility overlay settle; it is invisible but don't capture mid-animation.
  await page.waitForTimeout(500);
  if (site) await page.screenshot({ path: join(siteDir, `shot-${name}.png`) });
  if (readme) await page.screenshot({ path: join(readmeDir, `${name}.png`) });
  console.log(`saved ${name}`);
}

const steps = {
  async "chat-light"(page) {},
  async "calendar-light"(page) { await tap(page, "Calendar"); },
  async "todos-light"(page) { await tap(page, "To-dos"); },
  async "shopping-light"(page) { await tap(page, "To-dos"); await tap(page, "Shopping"); },
  async "brain-light"(page) { await tap(page, "Brain"); },
  async "brain-graph-light"(page) {
    await tap(page, "Brain");
    await tap(page, "Graph");
    // The force layout keeps moving for a moment after it first draws.
    await page.waitForTimeout(3000);
  },
  async "briefing-light"(page) {
    await page.mouse.click(362, 27);
    await page.waitForTimeout(1500);
    await tap(page, "Preview");
    await page.mouse.move(195, 500);
    await page.mouse.wheel(0, 320);
    await page.mouse.move(-20, -20);
    await page.waitForTimeout(1500);
  },
  async "tidy-light"(page) {
    // The avatar in the top-right opens Settings; Tidy up is listed there.
    await page.mouse.click(362, 27);
    await page.waitForTimeout(1500);
    await page.mouse.click(195, 253); // the "Tidy up · N waiting" row
    await page.mouse.move(-20, -20);
    await page.waitForTimeout(2000);
  },
};

// Shots the homepage doesn't use; they go to the README folder only.
const readmeOnly = new Set(["brain-graph-light"]);

for (const [name, go] of Object.entries(steps)) {
  const page = await open("light");
  await go(page);
  await save(page, name, { site: !readmeOnly.has(name) });
  await page.close();
}

{
  const page = await open("dark");
  await save(page, "chat-dark");
  await tap(page, "Calendar");
  await save(page, "calendar-dark");
  await page.close();
}

await browser.close();
server.close();
