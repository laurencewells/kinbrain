import {
  createExecutionContext,
  reset,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  TELEGRAM_BOT_COMMANDS,
  TelegramAdapter,
  telegramAdapter,
  telegramRoutingKey,
} from "../src/adapters/telegram";
import type { InteractiveButton } from "../src/adapters/types";
import type { GraphExtractor } from "../src/ai/extractor";
import type { KinbrainEnv } from "../src/env";
import { createApp } from "../src/index";

const testEnv: KinbrainEnv = env;
const SECRET = "test-telegram-secret";

class RecordingTelegramAdapter extends TelegramAdapter {
  readonly sentTexts: Array<{ recipientId: string; body: string }> = [];
  readonly sentButtons: Array<{ recipientId: string; body: string; buttons: InteractiveButton[] }> = [];
  acked = 0;

  override async sendText(recipientId: string, body: string): Promise<void> {
    this.sentTexts.push({ recipientId, body });
  }
  override async sendInteractiveButtons(
    recipientId: string,
    body: string,
    buttons: InteractiveButton[]
  ): Promise<void> {
    this.sentButtons.push({ recipientId, body, buttons });
  }
  override async acknowledgeCallback(rawBody: string): Promise<void> {
    if (JSON.parse(rawBody).callback_query) this.acked++;
  }
  override async sendTyping(): Promise<void> {}
}

function post(body: unknown, secret?: string) {
  return new Request("https://kinbrain.test/webhook/telegram", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(secret ? { "x-telegram-bot-api-secret-token": secret } : {}),
    },
    body: JSON.stringify(body),
  });
}

beforeEach(async () => {});

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

describe("Telegram adapter", () => {
  it("parses text, photo (largest size) and callback updates", () => {
    const adapter = new TelegramAdapter();

    const [text] = adapter.parseIncoming(
      JSON.stringify({
        message: { message_id: 7, from: { id: 42, first_name: "Robin", last_name: "W" }, chat: { id: 42 }, date: 2143402800, text: "hi" },
      })
    );
    expect(text).toMatchObject({ channel: "telegram", messageId: "7", senderId: "42", routingKey: "telegram:42", senderName: "Robin W", text: "hi" });

    const [photo] = adapter.parseIncoming(
      JSON.stringify({
        message: { message_id: 8, chat: { id: 42 }, caption: "flyer", photo: [{ file_id: "small" }, { file_id: "big" }] },
      })
    );
    expect(photo?.media).toMatchObject({ mediaId: "big", kind: "image", caption: "flyer" });
    expect(photo?.text).toBe("flyer");

    const [cb] = adapter.parseIncoming(
      JSON.stringify({
        callback_query: { id: "cbq1", from: { id: 42, first_name: "L" }, message: { message_id: 9, chat: { id: 42 } }, data: "confirm:abc" },
      })
    );
    expect(cb).toMatchObject({ messageId: "cb:cbq1", senderId: "42", buttonReply: { id: "confirm:abc" } });

    expect(adapter.parseIncoming("not json")).toEqual([]);
    expect(adapter.parseIncoming(JSON.stringify({ edited_message: {} }))).toEqual([]);
  });

  it("rejects requests with a missing or wrong secret token", async () => {
    const app = createApp({ telegramAdapter: new RecordingTelegramAdapter() });
    const update = { message: { message_id: 1, chat: { id: 1 }, text: "x" } };
    expect((await app.fetch(post(update), testEnv)).status).toBe(401);
    expect((await app.fetch(post(update, "wrong"), testEnv)).status).toBe(401);
  });

  it("routes a valid update through the interceptor and replies to the chat", async () => {
    await testEnv.USER_ROUTING.put(telegramRoutingKey(42), "family-tg");
    const adapter = new RecordingTelegramAdapter();
    const extractor: GraphExtractor = {
      async extract() {
        return {
          actionable: true,
          stakes: "low",
          reason: "shopping",
          summary: "Added Eggs to the shopping list.",
          nodes: [{ id: "item:eggs", type: "Item", label: "Eggs", attributes: [] }],
          edges: [],
        };
      },
    };
    const app = createApp({ telegramAdapter: adapter, extractor });

    const ctx = createExecutionContext();
    const res = await app.fetch(
      post({ message: { message_id: 3, from: { id: 42, first_name: "Robin" }, chat: { id: 42 }, date: 2143402800, text: "need eggs" } }, SECRET),
      testEnv,
      ctx
    );
    expect(res.status).toBe(200);
    await waitOnExecutionContext(ctx);

    expect(adapter.sentTexts).toEqual([{ recipientId: "42", body: "Added Eggs to the shopping list." }]);

    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("family-tg"));
    const snapshot = await stub.getGraphSnapshot();
    expect(snapshot.nodes.map((n: { id: string }) => n.id)).toContain("item:eggs");
  });

  it("acknowledges callback queries", async () => {
    const adapter = new RecordingTelegramAdapter();
    const app = createApp({ telegramAdapter: adapter });
    const ctx = createExecutionContext();
    await app.fetch(
      post({ callback_query: { id: "q", from: { id: 5 }, message: { message_id: 1, chat: { id: 5 } }, data: "ignore:x" } }, SECRET),
      testEnv,
      ctx
    );
    await waitOnExecutionContext(ctx);
    expect(adapter.acked).toBe(1);
  });

  it("defines valid, unique TELEGRAM_BOT_COMMANDS covering all 10 everyday commands", () => {
    expect(TELEGRAM_BOT_COMMANDS).toHaveLength(10);

    const names = TELEGRAM_BOT_COMMANDS.map((c) => c.command);
    expect(new Set(names).size).toBe(TELEGRAM_BOT_COMMANDS.length);

    for (const entry of TELEGRAM_BOT_COMMANDS) {
      expect(entry.command).toMatch(/^[a-z0-9_]{1,32}$/);
      expect(entry.description.length).toBeGreaterThanOrEqual(3);
      expect(entry.description.length).toBeLessThanOrEqual(256);
    }

    expect(names).toEqual([
      "today",
      "todo",
      "remind",
      "shop",
      "calendar",
      "new",
      "pending",
      "profile",
      "playbooks",
      "help",
    ]);
  });

  it("syncs Telegram bot commands via setMyCommands and handles missing token", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(JSON.stringify({ ok: true, result: true }), { status: 200 })
      );

    // Unset token returns cleanly without calling Telegram API
    const missingTokenResult = await telegramAdapter.syncBotCommands({
      ...testEnv,
      TELEGRAM_BOT_TOKEN: undefined,
    });
    expect(missingTokenResult).toEqual({ ok: false, count: 0 });
    expect(fetchSpy).not.toHaveBeenCalled();

    const result = await telegramAdapter.syncBotCommands({
      ...testEnv,
      TELEGRAM_BOT_TOKEN: "999:bot-secret",
    });
    expect(result).toEqual({ ok: true, count: TELEGRAM_BOT_COMMANDS.length });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(String(url)).toBe("https://api.telegram.org/bot999:bot-secret/setMyCommands");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({
      commands: TELEGRAM_BOT_COMMANDS,
    });
  });

  it("updates button messages with replacement keyboards, clears when omitted/empty, and preserves buttons on plain-text fallback", async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      calls.push({ url, body });

      if (url.endsWith("/editMessageText") && body.parse_mode === "HTML" && String(body.text).includes("FORCE_FALLBACK")) {
        return new Response("Bad Request: can't parse entities", { status: 400 });
      }
      return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
    });

    const runEnv: KinbrainEnv = {
      ...testEnv,
      TELEGRAM_BOT_TOKEN: "999:bot-secret",
    };

    // 1. Omitted buttons -> clears keyboard
    await telegramAdapter.updateButtonMessage("42", "101", "Confirmed!", runEnv);
    expect(calls[0]!.url).toContain("/editMessageText");
    expect(calls[0]!.body.reply_markup).toEqual({ inline_keyboard: [] });

    // 2. Empty buttons -> clears keyboard
    await telegramAdapter.updateButtonMessage("42", "102", "Cleared!", runEnv, []);
    expect(calls[1]!.body.reply_markup).toEqual({ inline_keyboard: [] });

    // 3. Non-empty replacement buttons -> 1 per row for checklist items, HTML + plain-text fallback
    const replacementButtons: InteractiveButton[] = [
      { id: "td_l:m:todo:bottles", title: "✓ Take the bottles out" },
      { id: "td_l:m:todo:dentist", title: "✓ Call the dentist" },
      { id: "td_l:m:todo:mot", title: "✓ Book MOT" },
    ];
    await telegramAdapter.updateButtonMessage(
      "42",
      "103",
      "FORCE_FALLBACK **checklist**",
      runEnv,
      replacementButtons
    );

    const expectedKeyboard = {
      inline_keyboard: [
        [{ text: "✓ Take the bottles out", callback_data: "td_l:m:todo:bottles" }],
        [{ text: "✓ Call the dentist", callback_data: "td_l:m:todo:dentist" }],
        [{ text: "✓ Book MOT", callback_data: "td_l:m:todo:mot" }],
      ],
    };

    // Primary HTML attempt included replacement keyboard
    expect(calls[2]!.url).toContain("/editMessageText");
    expect(calls[2]!.body.parse_mode).toBe("HTML");
    expect(calls[2]!.body.reply_markup).toEqual(expectedKeyboard);

    // Plain-text fallback also preserved replacement keyboard
    expect(calls[3]!.url).toContain("/editMessageText");
    expect(calls[3]!.body.parse_mode).toBeUndefined();
    expect(calls[3]!.body.text).toBe("FORCE_FALLBACK **checklist**");
    expect(calls[3]!.body.reply_markup).toEqual(expectedKeyboard);
  });
});
