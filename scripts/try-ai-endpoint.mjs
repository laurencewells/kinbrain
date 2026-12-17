#!/usr/bin/env node
// Try an OpenAI-compatible AI endpoint (e.g. Databricks AI Gateway) before
// pointing a household at it. Checks chat completions with a tool call, then
// the Responses API. Never prints the API key or header values.
//
//   AI_BASE_URL=https://<workspace>.cloud.databricks.com/ai-gateway/mlflow/v1 \
//   AI_API_KEY=dapi... AI_MODEL=custom-ai-qwen35-122b-a10b \
//   AI_HEADERS='{"X-Databricks-Org-Id":"<org id>"}' \
//   node scripts/try-ai-endpoint.mjs

const { AI_BASE_URL, AI_API_KEY, AI_MODEL, AI_HEADERS } = process.env;

if (!AI_BASE_URL || !AI_API_KEY || !AI_MODEL) {
  console.error(
    "usage: AI_BASE_URL=... AI_API_KEY=... AI_MODEL=... [AI_HEADERS='{\"Name\":\"value\"}'] node scripts/try-ai-endpoint.mjs",
  );
  process.exit(1);
}

let extraHeaders = {};
if (AI_HEADERS) {
  try {
    extraHeaders = JSON.parse(AI_HEADERS);
  } catch {
    console.error("AI_HEADERS must be a JSON object");
    process.exit(1);
  }
}

const base = AI_BASE_URL.replace(/\/+$/, "");
const headers = {
  "content-type": "application/json",
  authorization: `Bearer ${AI_API_KEY}`,
  ...extraHeaders,
};

// Keep secrets out of anything we echo back from the server.
const secrets = [AI_API_KEY, ...Object.values(extraHeaders).map(String)].filter(Boolean);
function scrub(text) {
  let out = text.slice(0, 300);
  for (const s of secrets) out = out.split(s).join("***");
  return out.replace(/\s+/g, " ");
}

async function post(path, body) {
  const res = await fetch(`${base}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: res.status, text, json };
}

async function tryChat() {
  try {
    const r = await post("/chat/completions", {
      model: AI_MODEL,
      messages: [{ role: "user", content: "What is 2+2? Use the add tool." }],
      tools: [
        {
          type: "function",
          function: {
            name: "add",
            description: "Add two numbers",
            parameters: {
              type: "object",
              properties: { a: { type: "number" }, b: { type: "number" } },
              required: ["a", "b"],
            },
          },
        },
      ],
    });
    if (r.status !== 200) return `chat/completions ${r.status} error ${scrub(r.text)}`;
    const calls = r.json?.choices?.[0]?.message?.tool_calls ?? [];
    const used = calls.some((c) => c?.function?.name === "add");
    return `chat/completions ${r.status} tool_call=${used ? "yes" : "no"}`;
  } catch (e) {
    return `chat/completions failed ${scrub(String(e))}`;
  }
}

async function tryResponses() {
  try {
    const r = await post("/responses", { model: AI_MODEL, input: "Say OK" });
    if (r.status !== 200) return `responses ${r.status} error ${scrub(r.text)}`;
    return `responses ${r.status} ok`;
  } catch (e) {
    return `responses failed ${scrub(String(e))}`;
  }
}

console.log(await tryChat());
console.log(await tryResponses());
