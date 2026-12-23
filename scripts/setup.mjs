#!/usr/bin/env node
/**
 * Turnkey self-host setup for Kinbrain on Cloudflare Workers.
 *
 * Prompts for your domain, app name, admin email, AI API key, and Resend API key,
 * then creates the Cloudflare resources (KV, R2, Queue), writes `wrangler.local.jsonc`,
 * uploads secrets, builds the PWA (`/app/`), deploys the Worker, and provisions your
 * first household admin so you can sign in straight away.
 *
 * Usage: npm run setup
 */

import { spawnSync } from "node:child_process";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const isWin = process.platform === "win32";
let selectedAccountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim() || "";

function childEnv(extra = {}) {
  return {
    ...process.env,
    ...(selectedAccountId ? { CLOUDFLARE_ACCOUNT_ID: selectedAccountId } : {}),
    ...extra,
  };
}

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    cwd: root,
    encoding: "utf8",
    shell: isWin,
    env: childEnv(opts.env),
    stdio: opts.capture ? ["pipe", "pipe", "pipe"] : "inherit",
    input: opts.stdin,
  });
  return res;
}

function parseWhoamiAccounts(text) {
  const accounts = [];
  const seen = new Set();
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/│\s*(.+?)\s*│\s*([a-f0-9]{32})\s*│/i);
    if (m && !seen.has(m[2])) {
      seen.add(m[2]);
      accounts.push({ name: m[1].trim(), id: m[2].trim() });
    }
  }
  return accounts;
}

function runCapture(cmd, args, stdin) {
  return run(cmd, args, { capture: true, stdin });
}

function cleanDomain(raw) {
  return raw
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/.*$/, "")
    .toLowerCase();
}

function cleanSlug(raw, fallback) {
  const s = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return s || fallback;
}

function parseKvId(text) {
  const m =
    text.match(/"id"\s*:\s*"([a-f0-9]{32})"/i) ??
    text.match(/\bid\s*=\s*"([a-f0-9]{32})"/i) ??
    text.match(/\b([a-f0-9]{32})\b/i);
  return m?.[1] ?? null;
}

function ensureKvNamespace(title) {
  const created = runCapture("npx", ["wrangler", "kv", "namespace", "create", title]);
  const combined = `${created.stdout ?? ""}\n${created.stderr ?? ""}`;
  const createdId = parseKvId(combined);
  if (created.status === 0 && createdId) {
    console.log(`  Created KV namespace "${title}" (${createdId})`);
    return createdId;
  }
  const listed = runCapture("npx", ["wrangler", "kv", "namespace", "list"]);
  if (listed.status === 0) {
    try {
      const items = JSON.parse(listed.stdout || "[]");
      const found = items.find(
        (x) => x.title === title || String(x.title || "").endsWith(`-${title}`)
      );
      if (found?.id) {
        console.log(`  Reusing existing KV namespace "${found.title}" (${found.id})`);
        return found.id;
      }
    } catch {}
  }
  throw new Error(`Could not create or find KV namespace "${title}":\n${combined}`);
}

function ensureR2Bucket(name) {
  const res = runCapture("npx", ["wrangler", "r2", "bucket", "create", name]);
  const out = `${res.stdout ?? ""}\n${res.stderr ?? ""}`;
  if (res.status === 0) {
    console.log(`  Created R2 bucket "${name}"`);
    return;
  }
  if (/already exists/i.test(out)) {
    console.log(`  Reusing existing R2 bucket "${name}"`);
    return;
  }
  throw new Error(`Could not create R2 bucket "${name}":\n${out}`);
}

function ensureQueue(name) {
  const res = runCapture("npx", ["wrangler", "queues", "create", name]);
  const out = `${res.stdout ?? ""}\n${res.stderr ?? ""}`;
  if (res.status === 0) {
    console.log(`  Created Queue "${name}"`);
    return;
  }
  if (/already exists|already taken/i.test(out)) {
    console.log(`  Reusing existing Queue "${name}"`);
    return;
  }
  throw new Error(`Could not create Queue "${name}":\n${out}`);
}

function generateVapidKeyPair() {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = privateKey.export({ format: "jwk" });
  const x = Buffer.from(jwk.x, "base64url");
  const y = Buffer.from(jwk.y, "base64url");
  const d = Buffer.from(jwk.d, "base64url");
  const publicKey = Buffer.concat([Buffer.from([0x04]), x, y]).toString("base64url");
  return { publicKey, privateKey: d.toString("base64url") };
}

function putSecret(name, value, configPath) {
  const res = runCapture(
    "npx",
    ["wrangler", "secret", "put", name, "-c", configPath, "--env="],
    `${value}\n`
  );
  if (res.status !== 0) {
    throw new Error(`Failed to set secret ${name}:\n${res.stderr || res.stdout}`);
  }
  console.log(`  Set secret ${name}`);
}

async function main() {
  console.log("\nKinbrain — Turnkey Cloudflare Setup\n");
  console.log("Checking Cloudflare authentication...");
  const who = runCapture("npx", ["wrangler", "whoami"]);
  if (who.status !== 0) {
    console.error("You are not logged in to Wrangler. Run `npx wrangler login` first, then re-run `npm run setup`.");
    process.exit(1);
  }

  const rl = createInterface({ input, output });
  try {
    const ask = async (prompt, def = "") => {
      const suffix = def ? ` [${def}]` : "";
      const ans = (await rl.question(`${prompt}${suffix}: `)).trim();
      return ans || def;
    };

    const accounts = parseWhoamiAccounts(`${who.stdout ?? ""}\n${who.stderr ?? ""}`);
    if (!selectedAccountId && accounts.length > 1) {
      console.log("\nMultiple Cloudflare accounts detected:");
      accounts.forEach((a, i) => console.log(`  ${i + 1}) ${a.name} (${a.id})`));
      const pick = await ask("Select Cloudflare account number", "1");
      const idx = Number.parseInt(pick, 10) - 1;
      if (!Number.isFinite(idx) || idx < 0 || idx >= accounts.length) {
        console.error("Invalid account selection.");
        process.exit(1);
      }
      selectedAccountId = accounts[idx].id;
      console.log(`  Using account "${accounts[idx].name}" (${selectedAccountId})\n`);
    } else if (!selectedAccountId && accounts.length === 1) {
      selectedAccountId = accounts[0].id;
    }

    const domain = cleanDomain(await ask("Custom domain (must be in your Cloudflare account)", ""));
    if (!domain || !domain.includes(".")) {
      console.error("A valid domain (e.g. kinbrain.yourdomain.com) is required.");
      process.exit(1);
    }

    const appName = await ask("App display name", "Kinbrain");
    const workerName = cleanSlug(await ask("Cloudflare Worker name", cleanSlug(appName, "kinbrain")), "kinbrain");
    const timezone = await ask("Default household timezone (IANA)", "Europe/London");
    const familyId = cleanSlug(await ask("First household ID", "home"), "home");
    const adminName = await ask("Your first name", "Admin");
    const adminEmail = (await ask("Your email address (for sign-in codes)", "")).toLowerCase();
    if (!adminEmail.includes("@")) {
      console.error("A valid email address is required.");
      process.exit(1);
    }

    const resendFrom = await ask(
      "Outbound sign-in email sender (must match your verified Resend domain)",
      `${appName} <login@${domain}>`
    );
    const resendKey = await ask("Resend API key (re_... — leave blank to set later)", "");
    const geminiKey = await ask("Google AI Studio API key (leave blank to add any provider in-app later)", "");

    console.log("\n1. Provisioning Cloudflare resources...");
    const kvId = ensureKvNamespace(`${workerName}-routing`);
    const bucketName = `${workerName}-media`;
    const queueName = `${workerName}-incoming`;
    ensureR2Bucket(bucketName);
    ensureQueue(queueName);
    const jobsQueueName = `${workerName}-jobs`;
    const jobsDlqName = `${workerName}-jobs-dlq`;
    ensureQueue(jobsDlqName);
    ensureQueue(jobsQueueName);

    console.log("\n2. Writing wrangler.local.jsonc...");
    const vapid = generateVapidKeyPair();
    const localConfigPath = join(root, "wrangler.local.jsonc");
    const config = {
      $schema: "node_modules/wrangler/config-schema.json",
      name: workerName,
      ...(selectedAccountId ? { account_id: selectedAccountId } : {}),
      main: "src/index.ts",
      compatibility_date: "2026-12-02",
      compatibility_flags: ["nodejs_compat"],
      assets: {
        directory: "./public",
        binding: "ASSETS",
        run_worker_first: ["/app", "/app/*"],
      },
      observability: {
        enabled: true,
        logs: { enabled: true, head_sampling_rate: 1 },
        traces: { enabled: true, head_sampling_rate: 0.1 },
      },
      vars: {
        APP_NAME: appName,
        GOOGLE_AI_MODEL: "gemini-3.5-flash-lite",
        DEFAULT_TIMEZONE: timezone,
        PUBLIC_BASE_URL: `https://${domain}`,
        RESEND_FROM: resendFrom,
        VAPID_PUBLIC_KEY: vapid.publicKey,
        AI_DAILY_TOKEN_ALLOWANCE: "0",
        LEGACY_ADMIN_ROUTES: "false",
        PUBLIC_LANDING: "false",
      },
      routes: [{ pattern: domain, custom_domain: true }],
      durable_objects: {
        bindings: [{ name: "KINBRAIN_DO", class_name: "KinbrainDO" }],
      },
      migrations: [{ tag: "v1", new_sqlite_classes: ["KinbrainDO"] }],
      r2_buckets: [{ binding: "MEDIA_BUCKET", bucket_name: bucketName }],
      ai: { binding: "AI", remote: true },
      kv_namespaces: [{ binding: "USER_ROUTING", id: kvId }],
      queues: {
        producers: [
          { queue: queueName, binding: "INCOMING_QUEUE" },
          { queue: jobsQueueName, binding: "JOBS_QUEUE" },
        ],
        consumers: [
          {
            queue: queueName,
            max_batch_size: 5,
            max_batch_timeout: 1,
            max_retries: 2,
          },
          {
            queue: jobsQueueName,
            max_batch_size: 1,
            max_retries: 5,
            retry_delay: 30,
            dead_letter_queue: jobsDlqName,
          },
          { queue: jobsDlqName, max_retries: 0 },
        ],
      },
    };
    writeFileSync(localConfigPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
    console.log("  Wrote wrangler.local.jsonc (gitignored)");

    console.log("\n3. Building the web app (/app/)...");
    const buildEnv = { ...process.env, APP_NAME: appName };
    const buildRes = spawnSync("node", ["scripts/build-web.mjs"], {
      cwd: root,
      stdio: "inherit",
      env: buildEnv,
    });
    if (buildRes.status !== 0) {
      console.warn(
        "\nWarning: Flutter web build failed (is Flutter installed?). Continuing Worker deploy; run `npm run build:web && npm run deploy` once Flutter is available."
      );
    }

    console.log("\n4. Deploying Worker...");
    const dep = run("npx", ["wrangler", "deploy", "-c", "wrangler.local.jsonc", "--env="]);
    if (dep.status !== 0) {
      throw new Error("Worker deploy failed.");
    }

    console.log("\n5. Generating and uploading Worker secrets...");
    const byokKey = randomBytes(32).toString("hex");
    const authPepper = randomBytes(32).toString("hex");
    const adminToken = randomBytes(32).toString("hex");
    putSecret("BYOK_ENCRYPTION_KEY", byokKey, "wrangler.local.jsonc");
    putSecret("AUTH_PEPPER", authPepper, "wrangler.local.jsonc");
    putSecret("ADMIN_API_TOKEN", adminToken, "wrangler.local.jsonc");
    putSecret("VAPID_PRIVATE_KEY", vapid.privateKey, "wrangler.local.jsonc");
    console.log("  Generated VAPID keys for browser push notifications (no Firebase required)");
    if (resendKey) putSecret("RESEND_API_KEY", resendKey, "wrangler.local.jsonc");
    if (geminiKey) putSecret("GOOGLE_GENERATIVE_AI_API_KEY", geminiKey, "wrangler.local.jsonc");

    console.log("\n6. Provisioning your first household admin in KV...");
    const portalKey = `portal:${adminEmail}`;
    const adminPersonId = `person:${cleanSlug(adminName, "admin")}`;
    const portalRecord = JSON.stringify({
      email: adminEmail,
      familyId,
      role: "admin",
      status: "active",
      label: adminName,
      personId: adminPersonId,
      createdAt: new Date().toISOString(),
    });
    const kvPut = runCapture("npx", [
      "wrangler",
      "kv",
      "key",
      "put",
      "--remote",
      "--namespace-id",
      kvId,
      portalKey,
      portalRecord,
    ]);
    if (kvPut.status !== 0) {
      throw new Error(`Failed to seed first admin in KV:\n${kvPut.stderr || kvPut.stdout}`);
    }
    console.log(`  Seeded admin ${adminEmail} -> household "${familyId}"`);

    const inboxAddress = `${familyId}@${domain}`;
    const emailKey = `email:${inboxAddress}`;
    const emailRecord = JSON.stringify({
      familyId,
      role: "member",
      status: "active",
      label: `${appName} Inbox`,
      pairedAt: new Date().toISOString(),
      approvedBy: "setup",
    });
    const emailKvPut = runCapture("npx", [
      "wrangler",
      "kv",
      "key",
      "put",
      "--remote",
      "--namespace-id",
      kvId,
      emailKey,
      emailRecord,
    ]);
    if (emailKvPut.status !== 0) {
      console.warn(
        `  Warning: could not seed inbound inbox route ${emailKey} (you can add it later in KV).`
      );
    } else {
      console.log(`  Seeded inbound email inbox ${inboxAddress} -> household "${familyId}"`);
    }

    console.log("\nDone! Your instance is live:");
    console.log(`  Web App:  https://${domain}/app/  (Add to Home Screen on iOS/Android)`);
    console.log(`  Sign in:  ${adminEmail}`);
    console.log(`  Inbox:    ${inboxAddress}  (enable Cloudflare Email Routing -> Worker "${workerName}" to forward emails)`);
    if (!resendKey) {
      console.log("\nNext: add your Resend key so sign-in codes can be emailed:");
      console.log("  npx wrangler secret put RESEND_API_KEY -c wrangler.local.jsonc --env=");
    }
    if (!geminiKey) {
      console.log("\nNext: add your AI key in the app (Household -> AI key) or via:");
      console.log("  npx wrangler secret put GOOGLE_GENERATIVE_AI_API_KEY -c wrangler.local.jsonc --env=");
    }
    console.log(
      "\nOptional: to add Telegram later, see docs/telegram.md (note: Telegram bots are cloud-encrypted, not end-to-end encrypted)."
    );
  } finally {
    rl.close();
  }
}

main().catch((err) => {
  console.error(`\nSetup failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
