import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { KinbrainEnv } from "../src/env";
import type { EvalSeed, EvalSnapshot } from "../src/eval/types";
import { createApp } from "../src/index";

const TOKEN = "eval-admin-token";
const baseEnv: KinbrainEnv = env;

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

function makeEnv(extra: Partial<KinbrainEnv> = {}) {
  const send = vi.fn(async () => {});
  const e = {
    ...baseEnv,
    ADMIN_API_TOKEN: TOKEN,
    INCOMING_QUEUE: { send },
    ...extra,
  } as unknown as KinbrainEnv;
  return { e, send };
}

async function call(
  e: KinbrainEnv,
  method: string,
  path: string,
  body?: unknown,
  auth = true
) {
  const app = createApp({ disableQueue: true });
  const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
  return app.fetch(
    new Request(`https://kinbrain.test${path}`, {
      method,
      headers: {
        ...(auth ? { Authorization: `Bearer ${TOKEN}` } : {}),
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    e,
    ctx
  );
}

const seed = (familyId: string): EvalSeed => ({
  familyId,
  members: [
    { key: "robin", name: "Robin", personId: "person:robin", role: "admin" },
    { key: "poppy", name: "Poppy", personId: "person:poppy", role: "member" },
  ],
  approvalMode: "strict",
  householdProfile: "A fictional test family.",
  calendar: [
    { kind: "event", title: "Book fair", start_at: "2041-01-10T09:00:00Z" },
  ],
  todos: [{ title: "Buy PE kit" }],
});

const routes: Array<[string, string, unknown?]> = [
  ["POST", "/admin/api/eval/families", { familyId: "eval-s1", members: [] }],
  ["POST", "/admin/api/eval/families/eval-s1/messages", { from: "robin", text: "hi" }],
  ["POST", "/admin/api/eval/families/eval-s1/actions", { from: "robin", stagedActionId: "x", decision: "confirm" }],
  ["GET", "/admin/api/eval/families/eval-s1/turn/m1"],
  ["GET", "/admin/api/eval/families/eval-s1/snapshot"],
  ["DELETE", "/admin/api/eval/families/eval-s1"],
  ["DELETE", "/admin/api/eval/families?prefix=eval-"],
  ["GET", "/admin/api/eval/families/eval-s1/tidy/cards"],
  ["POST", "/admin/api/eval/families/eval-s1/tidy/cards/x/answer", { answer: "yes" }],
];

describe("eval admin routes", () => {
  it('returns 404 when EVAL_MODE is not "1"', async () => {
    const { e } = makeEnv({ EVAL_MODE: undefined });
    for (const [m, p, b] of routes) {
      expect((await call(e, m, p, b)).status, `${m} ${p}`).toBe(404);
    }
  });

  it("returns 401 without admin token", async () => {
    const { e } = makeEnv();
    for (const [m, p, b] of routes) {
      expect((await call(e, m, p, b, false)).status, `${m} ${p}`).toBe(401);
    }
  });

  it('returns 400 for familyId "fam-1"', async () => {
    const { e } = makeEnv();
    expect((await call(e, "POST", "/admin/api/eval/families", { ...seed("fam-1") })).status).toBe(400);
    for (const [m, p, b] of routes.slice(1, 6)) {
      const res = await call(e, m, p.replace("eval-s1", "fam-1"), b);
      expect(res.status, `${m} ${p}`).toBe(400);
    }
  });

  it("seeds family", async () => {
    const { e } = makeEnv();
    const res = await call(e, "POST", "/admin/api/eval/families", seed("eval-s1"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, familyId: "eval-s1" });
    const snap = (await (
      await call(e, "GET", "/admin/api/eval/families/eval-s1/snapshot")
    ).json()) as EvalSnapshot;
    expect(snap.calendar).toHaveLength(1);
    expect(snap.todos).toHaveLength(1);
    const ids = (snap.nodes as Array<{ id: string }>).map((n) => n.id);
    expect(ids).toContain("person:robin");
    expect(ids).toContain("person:poppy");
    expect(await baseEnv.USER_ROUTING.get("telegram:eval-s1~robin")).not.toBeNull();
  });

  it("seeds past chats as closed episodes, with senders resolved from member keys", async () => {
    const { e } = makeEnv();
    const body = {
      ...seed("eval-ep1"),
      episodes: [
        {
          messages: [
            { from: "robin", text: "Poppy's piano teacher is Mrs Okafor", at: "2037-11-20T18:00:00Z" },
            { from: "kinbrain", text: "Noted.", at: "2037-11-20T18:00:04Z" },
          ],
        },
      ],
    };
    const res = await call(e, "POST", "/admin/api/eval/families", body);
    expect(res.status).toBe(200);
    const stub = baseEnv.KINBRAIN_DO.get(baseEnv.KINBRAIN_DO.idFromName("eval-ep1"));
    const msgs = await stub.listRecentConversationMessages(10);
    expect(msgs.map((m) => [m.sender_name, m.role, m.sender_id])).toEqual([
      ["Robin", "user", "eval-ep1~robin"],
      ["Kinbrain", "assistant", "kinbrain"],
    ]);
    expect((await stub.listEpisodes(5))[0]!.status).toBe("closed");
  });

  it("rejects episode messages from unknown members", async () => {
    const { e } = makeEnv();
    const body = { ...seed("eval-ep2"), episodes: [{ messages: [{ from: "nobody", text: "hi", at: "2037-11-20T18:00:00Z" }] }] };
    expect((await call(e, "POST", "/admin/api/eval/families", body)).status).toBe(400);
  });

  it("seed.ai sets an Anthropic model using the dev-only EVAL_ANTHROPIC_API_KEY", async () => {
    const { e } = makeEnv({ EVAL_ANTHROPIC_API_KEY: "sk-ant-test-123456", BYOK_ENCRYPTION_KEY: "test-byok-master-key-0123456789abcdef" } as Partial<KinbrainEnv>);
    const res = await call(e, "POST", "/admin/api/eval/families", { ...seed("eval-ai1"), ai: { provider: "anthropic", model: "claude-haiku-5-5" } });
    expect(res.status).toBe(200);
    const stub = baseEnv.KINBRAIN_DO.get(baseEnv.KINBRAIN_DO.idFromName("eval-ai1"));
    const cfg = await stub.getPublicAiConfig();
    expect(cfg).toMatchObject({ provider: "anthropic", model: "claude-haiku-5-5", hasCustomKey: true });
  });

  it("seed.ai with anthropic is rejected when EVAL_ANTHROPIC_API_KEY is missing", async () => {
    const { e } = makeEnv();
    const res = await call(e, "POST", "/admin/api/eval/families", { ...seed("eval-ai2"), ai: { provider: "anthropic", model: "claude-haiku-5-5" } });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/EVAL_ANTHROPIC_API_KEY/);
  });

  it("seed.ai sets a custom OpenAI-compatible endpoint from EVAL_OPENAI_API_KEY + EVAL_OPENAI_BASE_URL", async () => {
    const { e } = makeEnv({
      EVAL_OPENAI_API_KEY: "dapi-test-123456",
      EVAL_OPENAI_BASE_URL: "https://dbc.example.com/serving-endpoints",
      BYOK_ENCRYPTION_KEY: "test-byok-master-key-0123456789abcdef",
    } as Partial<KinbrainEnv>);
    const res = await call(e, "POST", "/admin/api/eval/families", { ...seed("eval-ai3"), ai: { provider: "openai", model: "databricks-qwen35-122b-a10b" } });
    expect(res.status).toBe(200);
    const stub = baseEnv.KINBRAIN_DO.get(baseEnv.KINBRAIN_DO.idFromName("eval-ai3"));
    expect(await stub.getPublicAiConfig()).toMatchObject({
      provider: "openai",
      model: "databricks-qwen35-122b-a10b",
      hasCustomKey: true,
      baseUrl: "https://dbc.example.com/serving-endpoints",
    });
  });

  it("seed.ai with openai is rejected unless both EVAL_OPENAI secrets are set", async () => {
    const { e } = makeEnv({ EVAL_OPENAI_API_KEY: "dapi-test-123456" } as Partial<KinbrainEnv>);
    const res = await call(e, "POST", "/admin/api/eval/families", { ...seed("eval-ai4"), ai: { provider: "openai", model: "m" } });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/EVAL_OPENAI_BASE_URL/);
  });

  it("seed.ai forwards optional EVAL_OPENAI_HEADERS to the household AI config", async () => {
    const { e } = makeEnv({
      EVAL_OPENAI_API_KEY: "dapi-test-123456",
      EVAL_OPENAI_BASE_URL: "https://dbc.example.com/ai-gateway/mlflow/v1",
      EVAL_OPENAI_HEADERS: JSON.stringify({ "X-Databricks-Org-Id": "1234567890123456" }),
      BYOK_ENCRYPTION_KEY: "test-byok-master-key-0123456789abcdef",
    } as Partial<KinbrainEnv>);
    const res = await call(e, "POST", "/admin/api/eval/families", { ...seed("eval-ai5"), ai: { provider: "openai", model: "system.ai.llama-4-maverick" } });
    expect(res.status).toBe(200);
    const stub = baseEnv.KINBRAIN_DO.get(baseEnv.KINBRAIN_DO.idFromName("eval-ai5"));
    expect(await stub.getPublicAiConfig()).toMatchObject({
      provider: "openai",
      model: "system.ai.llama-4-maverick",
      hasCustomKey: true,
      baseUrl: "https://dbc.example.com/ai-gateway/mlflow/v1",
      headerNames: ["X-Databricks-Org-Id"],
    });
  });

  it("seed.ai rejects malformed EVAL_OPENAI_HEADERS with 400", async () => {
    const { e } = makeEnv({
      EVAL_OPENAI_API_KEY: "dapi-test-123456",
      EVAL_OPENAI_BASE_URL: "https://dbc.example.com/ai-gateway/mlflow/v1",
      EVAL_OPENAI_HEADERS: "not-json",
    } as Partial<KinbrainEnv>);
    const res = await call(e, "POST", "/admin/api/eval/families", { ...seed("eval-ai6"), ai: { provider: "openai", model: "m" } });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/EVAL_OPENAI_HEADERS/);
  });

  it("skips KV routing for members marked routable: false but keeps their Person node", async () => {
    const { e } = makeEnv();
    const body = seed("eval-s9") as { members: Array<Record<string, unknown>> };
    body.members = body.members.map((m) => (m.key === "robin" ? m : { ...m, routable: false }));
    const res = await call(e, "POST", "/admin/api/eval/families", body);
    expect(res.status).toBe(200);
    expect(await baseEnv.USER_ROUTING.get("telegram:eval-s9~robin")).not.toBeNull();
    expect(await baseEnv.USER_ROUTING.get("telegram:eval-s9~poppy")).toBeNull();
    const snap = (await (
      await call(e, "GET", "/admin/api/eval/families/eval-s9/snapshot")
    ).json()) as EvalSnapshot;
    expect((snap.nodes as Array<{ id: string }>).map((n) => n.id)).toContain("person:poppy");
  });

  it("message with file stashes upload and enqueues eval payload", async () => {
    const { e, send } = makeEnv();
    const res = await call(e, "POST", "/admin/api/eval/families/eval-s1/messages", {
      from: "robin",
      text: "see file",
      file: { filename: "note.txt", mimeType: "text/plain", base64: "aGVsbG8=" },
    });
    expect(res.status).toBe(200);
    const { messageId } = (await res.json()) as { messageId: string };
    expect(messageId).toBeTruthy();
    const listed = await baseEnv.MEDIA_BUCKET.list({ prefix: "eval-s1/_eval_uploads/" });
    expect(listed.objects).toHaveLength(1);
    const obj = await baseEnv.MEDIA_BUCKET.get(listed.objects[0]!.key);
    expect(await obj!.text()).toBe("hello");
    expect(send).toHaveBeenCalledTimes(1);
    const payload = (send.mock.calls[0] as unknown[])[0] as {
      eval: { familyId: string };
      messages: Array<{ messageId: string; media: { mediaId: string; kind: string } }>;
    };
    expect(payload.eval.familyId).toBe("eval-s1");
    expect(payload.messages[0]!.messageId).toBe(messageId);
    expect(payload.messages[0]!.media.mediaId).toBe(listed.objects[0]!.key);
    expect(payload.messages[0]!.media.kind).toBe("document");
  });

  it("lists and answers tidy cards; the snapshot shows the queue", async () => {
    const { e } = makeEnv();
    await call(e, "POST", "/admin/api/eval/families", seed("eval-s1"));
    for (const [m, p, b] of routes.slice(7)) {
      expect((await call(e, m, p.replace("eval-s1", "fam-1"), b)).status, `${m} ${p}`).toBe(400);
    }
    const stub = baseEnv.KINBRAIN_DO.get(baseEnv.KINBRAIN_DO.idFromName("eval-s1"));
    await stub.commitMutation({
      nodes: [
        { id: "person:viv", type: "Person", label: "Viv" },
        { id: "person:vivienne", type: "Person", label: "Vivienne Taylor" },
      ],
      edges: [],
    });
    await stub.enqueueTidyItems([
      { kind: "merge_person", duplicateId: "person:viv", duplicateLabel: "Viv", canonicalId: "person:vivienne",
        canonicalLabel: "Vivienne Taylor", nodeType: "Person" },
    ]);
    const listed = await call(e, "GET", "/admin/api/eval/families/eval-s1/tidy/cards");
    expect(listed.status).toBe(200);
    const { cards } = (await listed.json()) as { cards: Array<{ id: string; kind: string }> };
    expect(cards.map((c) => c.kind)).toEqual(["merge_person"]);
    const answered = await call(e, "POST", `/admin/api/eval/families/eval-s1/tidy/cards/${cards[0]!.id}/answer`, { answer: "yes" });
    expect(answered.status).toBe(200);
    expect(await answered.json()).toMatchObject({ ok: true });
    const bad = await call(e, "POST", `/admin/api/eval/families/eval-s1/tidy/cards/${cards[0]!.id}/answer`, { answer: "maybe" });
    expect(bad.status).toBe(400);
    const snap = (await (await call(e, "GET", "/admin/api/eval/families/eval-s1/snapshot")).json()) as EvalSnapshot;
    expect(snap.tidy).toEqual([
      expect.objectContaining({ kind: "merge_person", status: "yes", payload: expect.objectContaining({ duplicateId: "person:viv" }) }),
    ]);
  });

  it("actions enqueue a confirm button reply", async () => {
    const { e, send } = makeEnv();
    const res = await call(e, "POST", "/admin/api/eval/families/eval-s1/actions", {
      from: "robin",
      stagedActionId: "abc123",
      decision: "confirm",
    });
    expect(res.status).toBe(200);
    const payload = (send.mock.calls[0] as unknown[])[0] as {
      messages: Array<{ buttonReply: { id: string } }>;
    };
    expect(payload.messages[0]!.buttonReply.id).toBe("confirm:abc123");
  });

  it("delete wipes KV, R2 and DO", async () => {
    const { e } = makeEnv();
    await call(e, "POST", "/admin/api/eval/families", seed("eval-s1"));
    await baseEnv.MEDIA_BUCKET.put("eval-s1/_eval_uploads/u-x.txt", "x");
    const res = await call(e, "DELETE", "/admin/api/eval/families/eval-s1");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { deletedKeys: number; deletedObjects: number };
    expect(body.deletedKeys).toBe(2);
    expect(body.deletedObjects).toBe(1);
    expect(await baseEnv.USER_ROUTING.get("telegram:eval-s1~robin")).toBeNull();
    expect((await baseEnv.MEDIA_BUCKET.list({ prefix: "eval-s1/" })).objects).toHaveLength(0);
    // DO state is gone: re-init gives an empty family.
    await call(e, "POST", "/admin/api/eval/families", { familyId: "eval-s1", members: [] });
    const snap = (await (
      await call(e, "GET", "/admin/api/eval/families/eval-s1/snapshot")
    ).json()) as EvalSnapshot;
    expect(snap.todos).toHaveLength(0);
    expect(snap.calendar).toHaveLength(0);
  });

  it("sweep deletes all eval- families and their R2 objects", async () => {
    const { e } = makeEnv();
    await call(e, "POST", "/admin/api/eval/families", seed("eval-s1"));
    await call(e, "POST", "/admin/api/eval/families", seed("eval-s2"));
    await baseEnv.USER_ROUTING.put("telegram:999", "hartley");
    await baseEnv.MEDIA_BUCKET.put("eval-s2/_eval_uploads/u-x.txt", "x");
    await baseEnv.MEDIA_BUCKET.put("eval-s3/_eval_uploads/u-y.txt", "y");

    expect((await call(e, "DELETE", "/admin/api/eval/families?prefix=fam")).status).toBe(400);

    const res = await call(e, "DELETE", "/admin/api/eval/families?prefix=eval-");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { families: string[] };
    expect([...body.families].sort()).toEqual(["eval-s1", "eval-s2", "eval-s3"]);
    const keys = await baseEnv.USER_ROUTING.list({ prefix: "telegram:" });
    expect(keys.keys.map((k) => k.name)).toEqual(["telegram:999"]);
    expect((await baseEnv.MEDIA_BUCKET.list({ prefix: "eval-" })).objects).toHaveLength(0);
  });
});
