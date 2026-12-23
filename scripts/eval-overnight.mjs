#!/usr/bin/env node
// Runs one or more models sequentially through Kinbrain's slow local eval suite
// against fresh `wrangler dev --env dev --local` instances in chunks of 20
// scenarios (rotating ports) so local Miniflare never stalls.
// Secrets are passed from environment variables (never hardcoded or written to disk).
//
// Usage:
//   EVAL_OPENAI_API_KEY=dapi... \
//   EVAL_OPENAI_BASE_URL=https://<ws>.cloud.databricks.com/ai-gateway/mlflow/v1 \
//   EVAL_OPENAI_HEADERS='{"X-Databricks-Org-Id":"..."}' \
//   EVAL_VISION_MODEL=system.ai.gemma-3-12b \
//   EVAL_BACKGROUND_MODEL=system.ai.gemma-3-12b \
//   node scripts/eval-overnight.mjs openai:system.ai.qwen35-122b-a10b openai:system.ai.gpt-oss-120b

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const models = process.argv.slice(2);
if (models.length === 0) {
  console.error("Usage: node scripts/eval-overnight.mjs <provider:model> [<provider:model> ...]");
  process.exit(1);
}

const basePort = Number(process.env.EVAL_LOCAL_PORT || "8790");
const chunkSize = Number(process.env.EVAL_CHUNK_SIZE || "15");
const paceMs = process.env.EVAL_PACE_MS || "3000";
const maxRetries = process.env.EVAL_MAX_RETRIES || "1";
const backoffMs = process.env.EVAL_BACKOFF_MS || "8000";
const adminToken = process.env.KINBRAIN_DEV_ADMIN_TOKEN || "local-eval-overnight-token";
const byokKey = process.env.BYOK_ENCRYPTION_KEY || "local-eval-byok-key-0123456789abcdef";

const wranglerBin = path.resolve("node_modules/wrangler/bin/wrangler.js");
const tsxBin = path.resolve("node_modules/tsx/dist/cli.mjs");
const resultsRoot = path.resolve("evals/results");

function latestRunDir() {
  if (!fs.existsSync(resultsRoot)) return "";
  return fs.readdirSync(resultsRoot).sort().reverse()[0] || "";
}

let activeChild = null;
const cleanup = () => {
  try { activeChild?.kill(); } catch { /* ignore */ }
};
process.once("SIGINT", () => { cleanup(); process.exit(130); });
process.once("SIGTERM", () => { cleanup(); process.exit(143); });

let portOffset = 0;

async function runChunk(model, resumeId) {
  const port = String(basePort + (portOffset++ % 10));
  const persistDir = fs.mkdtempSync(path.join(os.tmpdir(), "kinbrain-eval-wrangler-"));
  const wranglerArgs = [
    wranglerBin, "dev", "--env", "dev", "--local", "--port", port,
    "--persist-to", persistDir,
    "--var", `ADMIN_API_TOKEN:${adminToken}`,
    "--var", `BYOK_ENCRYPTION_KEY:${byokKey}`,
  ];
  if (process.env.GOOGLE_GENERATIVE_AI_API_KEY) {
    wranglerArgs.push("--var", `GOOGLE_GENERATIVE_AI_API_KEY:${process.env.GOOGLE_GENERATIVE_AI_API_KEY}`);
  }
  if (process.env.EVAL_OPENAI_API_KEY) {
    wranglerArgs.push("--var", `EVAL_OPENAI_API_KEY:${process.env.EVAL_OPENAI_API_KEY}`);
  }
  if (process.env.EVAL_OPENAI_BASE_URL) {
    wranglerArgs.push("--var", `EVAL_OPENAI_BASE_URL:${process.env.EVAL_OPENAI_BASE_URL}`);
  }
  if (process.env.EVAL_OPENAI_HEADERS) {
    wranglerArgs.push("--var", `EVAL_OPENAI_HEADERS:${process.env.EVAL_OPENAI_HEADERS}`);
  }
  if (process.env.EVAL_ANTHROPIC_API_KEY) {
    wranglerArgs.push("--var", `EVAL_ANTHROPIC_API_KEY:${process.env.EVAL_ANTHROPIC_API_KEY}`);
  }

  const child = spawn(process.execPath, wranglerArgs, { stdio: ["ignore", "pipe", "pipe"] });
  activeChild = child;
  let bootLogs = "";
  const onData = (d) => { bootLogs = (bootLogs + d.toString()).slice(-1500); };
  child.stdout.on("data", onData);
  child.stderr.on("data", onData);

  try {
    let ok = false;
    for (let i = 0; i < 90; i++) {
      if (child.exitCode !== null) {
        throw new Error(`wrangler dev exited early (${child.exitCode}):\n${bootLogs}`);
      }
      try {
        const res = await fetch(`http://127.0.0.1:${port}/health`);
        if (res.status < 500) { ok = true; break; }
      } catch { /* not ready yet */ }
      await new Promise((r) => setTimeout(r, 500));
    }
    if (!ok) throw new Error(`wrangler dev did not become ready on ${port}:\n${bootLogs}`);

    const beforeDir = latestRunDir();
    const runArgs = [
      tsxBin, "evals/run.ts",
      "--slow",
      "--pace-ms", paceMs,
      "--max-retries", maxRetries,
      "--backoff-ms", backoffMs,
      "--max-consecutive-infra", "2",
      "--limit", String(chunkSize),
      "--model", model,
    ];
    if (resumeId) runArgs.push("--resume", resumeId);
    // Vision/background overrides apply to custom OpenAI-compatible models unless explicitly forced.
    if (model.startsWith("openai:") && process.env.EVAL_VISION_MODEL) {
      runArgs.push("--vision-model", process.env.EVAL_VISION_MODEL);
    }
    if (model.startsWith("openai:") && process.env.EVAL_BACKGROUND_MODEL) {
      runArgs.push("--background-model", process.env.EVAL_BACKGROUND_MODEL);
    }

    const env = {
      ...process.env,
      KINBRAIN_DEV_URL: `http://127.0.0.1:${port}`,
      KINBRAIN_DEV_ADMIN_TOKEN: adminToken,
    };
    const res = spawnSync(process.execPath, runArgs, { env, stdio: "inherit" });
    const nextRunId = resumeId || (latestRunDir() !== beforeDir ? latestRunDir() : "");
    return { status: res.status ?? 1, runId: nextRunId };
  } finally {
    try { child.kill(); } catch { /* ignore */ }
    activeChild = null;
    await new Promise((r) => setTimeout(r, 1500));
    try { fs.rmSync(persistDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

const resumeMap = new Map();
for (const entry of (process.env.EVAL_RESUME_MAP || "").split(",").filter(Boolean)) {
  const idx = entry.indexOf("=");
  if (idx > 0) resumeMap.set(entry.slice(0, idx), entry.slice(idx + 1));
}

for (const model of models) {
  console.log(`\n========================================`);
  console.log(`[overnight] Starting chunked (limit=${chunkSize}) eval for ${model} (${new Date().toISOString()})`);
  console.log(`========================================`);
  let resumeId = resumeMap.get(model) || "";
  for (let chunk = 1; chunk <= 10; chunk++) {
    const { status, runId } = await runChunk(model, resumeId);
    if (runId) resumeId = runId;
    console.log(`[overnight] ${model} chunk ${chunk} exited ${status} (runId=${resumeId})`);
    if (status === 0) break;
    if (status === 3 || status === 2) continue; // chunk limit or circuit breaker -> fresh wrangler + resume
    console.error(`[overnight] ${model} aborted with status ${status}`);
    break;
  }
  console.log(`[overnight] Completed ${model} -> runId=${resumeId} (${new Date().toISOString()})`);
}
