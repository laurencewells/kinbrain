#!/usr/bin/env node
/**
 * Run Kinbrain on your own machine, with no Cloudflare account and no email
 * service. Writes `wrangler.home.local.jsonc` and `.dev.home.vars` (both
 * gitignored) and adds your first household admin to local storage. Sign-in
 * codes are printed in the terminal running `npm run home`.
 *
 *   npm run home:setup                      # asks a few questions
 *   npm run home:setup -- --email you@example.com --name Viv --household home
 *   npm run home                            # start it: http://localhost:8787/app/
 *
 * Re-running keeps the existing secrets: replacing them would make stored
 * files and keys unreadable.
 */
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { stdin as input, stdout as output } from "node:process";
import { createInterface } from "node:readline/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
export const HOME_CONFIG = "wrangler.home.local.jsonc";
export const HOME_VARS = ".dev.home.vars";
export const HOME_DATA = ".kinbrain-home";

function flag(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
}

function cleanSlug(raw, fallback) {
  const slug = String(raw ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return slug || fallback;
}

/** Strips whole-line `//` comments, which is all the template uses. */
function readJsonc(path) {
  const text = readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n");
  return JSON.parse(text);
}

function generateVapidKeyPair() {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = privateKey.export({ format: "jwk" });
  const x = Buffer.from(jwk.x, "base64url");
  const y = Buffer.from(jwk.y, "base64url");
  const d = Buffer.from(jwk.d, "base64url");
  return {
    publicKey: Buffer.concat([Buffer.from([0x04]), x, y]).toString("base64url"),
    privateKey: d.toString("base64url"),
  };
}

function parseVars(text) {
  const out = {};
  for (const line of text.split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m) out[m[1]] = m[2];
  }
  return out;
}

/** The Worker config for a local install: no routes, no Cloudflare-only bindings. */
export function buildHomeConfig(template, { appName, publicUrl, vapidPublicKey }) {
  const config = { ...template };
  delete config.env;
  delete config.ai;
  config.name = "kinbrain-home";
  config.routes = [];
  config.vars = {
    ...template.vars,
    APP_NAME: appName,
    PUBLIC_BASE_URL: publicUrl,
    RESEND_FROM: `${appName} <login@localhost>`,
    VAPID_PUBLIC_KEY: vapidPublicKey,
    SIGNIN_CODE_DELIVERY: "console",
    LEGACY_ADMIN_ROUTES: "false",
    PUBLIC_LANDING: "false",
  };
  config.kv_namespaces = [{ binding: "USER_ROUTING", id: "kinbrain-home-routing" }];
  config.r2_buckets = [{ binding: "MEDIA_BUCKET", bucket_name: "kinbrain-home-media" }];
  return config;
}

async function main() {
  const rl = createInterface({ input, output });
  const ask = async (prompt, def = "") => {
    const ans = (await rl.question(`${prompt}${def ? ` [${def}]` : ""}: `)).trim();
    return ans || def;
  };
  try {
    console.log("\nKinbrain at home: local setup (no Cloudflare account, no email)\n");
    const adminEmail = (flag("email") ?? (await ask("Your email (used to sign in)"))).toLowerCase();
    if (!adminEmail.includes("@")) throw new Error("A valid email address is required.");
    const adminName = flag("name") ?? (await ask("Your first name", "Admin"));
    const familyId = cleanSlug(flag("household") ?? (await ask("Household ID", "home")), "home");
    const appName = flag("app-name") ?? "Kinbrain";
    const publicUrl = flag("url") ?? "http://localhost:8787";

    const varsPath = join(root, HOME_VARS);
    let vars;
    if (existsSync(varsPath)) {
      vars = parseVars(readFileSync(varsPath, "utf8"));
      console.log(`Keeping the existing secrets in ${HOME_VARS}.`);
    } else {
      const vapid = generateVapidKeyPair();
      vars = {
        BYOK_ENCRYPTION_KEY: randomBytes(32).toString("hex"),
        AUTH_PEPPER: randomBytes(32).toString("hex"),
        ADMIN_API_TOKEN: randomBytes(32).toString("hex"),
        VAPID_PRIVATE_KEY: vapid.privateKey,
        VAPID_PUBLIC_KEY: vapid.publicKey,
      };
      writeFileSync(
        varsPath,
        [
          "# Local Kinbrain secrets. Back this file up with .kinbrain-home/: without",
          "# BYOK_ENCRYPTION_KEY the stored files and AI keys cannot be read.",
          ...Object.entries(vars).map(([k, v]) => `${k}=${v}`),
          "",
        ].join("\n"),
        { mode: 0o600 }
      );
      console.log(`Wrote ${HOME_VARS} (gitignored).`);
    }

    const template = readJsonc(join(root, "wrangler.jsonc"));
    const config = buildHomeConfig(template, {
      appName,
      publicUrl,
      vapidPublicKey: vars.VAPID_PUBLIC_KEY,
    });
    writeFileSync(join(root, HOME_CONFIG), `${JSON.stringify(config, null, 2)}\n`);
    console.log(`Wrote ${HOME_CONFIG} (gitignored).`);

    const record = JSON.stringify({
      email: adminEmail,
      familyId,
      role: "admin",
      status: "active",
      label: adminName,
      personId: `person:${cleanSlug(adminName, "admin")}`,
      createdAt: new Date().toISOString(),
    });
    const put = spawnSync(
      "npx",
      [
        "wrangler", "kv", "key", "put", "--local",
        "--persist-to", HOME_DATA,
        "-c", HOME_CONFIG,
        "--binding", "USER_ROUTING",
        `portal:${adminEmail}`, record,
      ],
      { cwd: root, encoding: "utf8", shell: process.platform === "win32" }
    );
    if (put.status !== 0) throw new Error(`Could not add the first admin:\n${put.stderr || put.stdout}`);
    console.log(`Added ${adminEmail} as admin of household "${familyId}".`);

    console.log(`
Next:
  1. npm run build:web        (once, and after app updates; needs Flutter)
  2. npm run home             (leave it running)
  3. Open ${publicUrl}/app/ and sign in with ${adminEmail}.
     The sign-in code appears in the terminal running "npm run home".
  4. Add an AI provider in Household -> AI key (Ollama works fully offline).

Your data lives in ${HOME_DATA}/. Back it up together with ${HOME_VARS}.`);
  } finally {
    rl.close();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(`\n${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
