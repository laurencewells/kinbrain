#!/usr/bin/env node
/**
 * Builds the Flutter app for the web and copies it to public/app/, where the
 * Worker serves it at https://<domain>/app/.
 *
 * Usage: npm run build:web
 *
 * Optional env vars (passed to Flutter as --dart-define only when set):
 *   APP_NAME, KINBRAIN_API_BASE_URL
 *
 * Flutter is spawned straight from Node so the `/app/` base href is passed as one
 * argument (Git Bash on Windows would rewrite a bare `/app/` into a Windows path).
 */

import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const mobileDir = join(root, "mobile");
const buildDir = join(mobileDir, "build", "web");
const targetDir = join(root, "public", "app");

const DART_DEFINES = [
  "APP_NAME",
  "KINBRAIN_API_BASE_URL",
];

function readLocalAppName() {
  const localCfg = join(root, "wrangler.local.jsonc");
  if (!existsSync(localCfg)) return "";
  try {
    const raw = readFileSync(localCfg, "utf8");
    // Strip // and /* */ comments outside JSON strings, then remove trailing commas.
    const stripped = raw
      .replace(/"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g, (m) =>
        m.startsWith('"') ? m : ""
      )
      .replace(/,\s*([}\]])/g, "$1");
    const parsed = JSON.parse(stripped);
    const val = parsed?.vars?.APP_NAME;
    return typeof val === "string" ? val.trim() : "";
  } catch {
    return "";
  }
}

const resolvedAppName = process.env.APP_NAME?.trim() || readLocalAppName();

const args = ["build", "web", "--release", "--base-href=/app/"];
for (const name of DART_DEFINES) {
  const value = name === "APP_NAME" ? resolvedAppName : process.env[name]?.trim();
  if (value) args.push(`--dart-define=${name}=${value}`);
}

// Log the command without the define values.
const shown = args.map((a) => a.replace(/^(--dart-define=[^=]+)=.*$/, "$1=***"));
console.log(`flutter ${shown.join(" ")}`);
// `flutter` is a .bat on Windows, which needs a shell to resolve. The shell
// splits on spaces, so quote any argument that has one (e.g. APP_NAME="Kinbrain Dev").
const useShell = process.platform === "win32";
const spawnArgs = useShell ? args.map((a) => (/\s/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a)) : args;
const result = spawnSync("flutter", spawnArgs, {
  cwd: mobileDir,
  stdio: "inherit",
  shell: useShell,
});

if (result.error) {
  console.error(`Could not run flutter: ${result.error.message}`);
  process.exit(1);
}
if (result.status !== 0) {
  console.error(`flutter build web failed (exit ${result.status ?? "signal " + result.signal}).`);
  process.exit(result.status || 1);
}
if (!existsSync(join(buildDir, "index.html"))) {
  console.error(`flutter build web finished but ${join(buildDir, "index.html")} is missing.`);
  process.exit(1);
}

rmSync(targetDir, { recursive: true, force: true });
cpSync(buildDir, targetDir, { recursive: true });

// Stamp APP_NAME into the copied PWA metadata (index.html + manifest.json)
// without dirtying tracked mobile/web/ source files.
const customAppName = resolvedAppName;
if (customAppName) {
  const escHtml = (s) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const indexPath = join(targetDir, "index.html");
  if (existsSync(indexPath)) {
    let html = readFileSync(indexPath, "utf8");
    html = html.replace(/<title>[^<]*<\/title>/, `<title>${escHtml(customAppName)}</title>`);
    html = html.replace(
      /(<meta\s+name="apple-mobile-web-app-title"\s+content=")[^"]*(")/,
      `$1${escHtml(customAppName)}$2`
    );
    writeFileSync(indexPath, html, "utf8");
  }
  const manifestPath = join(targetDir, "manifest.json");
  if (existsSync(manifestPath)) {
    try {
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      manifest.name = customAppName;
      manifest.short_name = customAppName;
      writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 4)}\n`, "utf8");
    } catch {}
  }
}

console.log(`Copied ${buildDir} -> ${targetDir}`);
