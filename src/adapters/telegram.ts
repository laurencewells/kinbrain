import { resolveSecret, type KinbrainEnv } from "../env";
import { timingSafeStringEqual } from "../utils/crypto";
import {
  chunkTelegramText,
  formatTelegramHtml,
} from "../utils/telegramFormat";
import type {
  DownloadedMedia,
  IncomingMedia,
  IncomingMessage,
  InteractiveButton,
  MessagingAdapter,
} from "./types";

const TELEGRAM_API_BASE = "https://api.telegram.org";
const SECRET_HEADER = "x-telegram-bot-api-secret-token";

/** Canonical Telegram `/` bot command menu registered via `setMyCommands`. */
export const TELEGRAM_BOT_COMMANDS: ReadonlyArray<{
  command: string;
  description: string;
}> = [
  { command: "today", description: "Personalized daily briefing & agenda" },
  { command: "todo", description: "View & check off personal and shared TODOs" },
  { command: "remind", description: "Set, view & manage timed reminders" },
  { command: "shop", description: "View & update the household shopping list" },
  { command: "calendar", description: "View your next 7 days schedule" },
  { command: "new", description: "Archive current chat episode & start fresh" },
  { command: "pending", description: "Answer anything waiting for your OK" },
  { command: "profile", description: "View living household & member profiles" },
  { command: "playbooks", description: "List saved household playbooks & checklists" },
  { command: "help", description: "Show available commands" },
];

/** Routing key used in USER_ROUTING KV. Private chats: chat id === user id. */
export function telegramRoutingKey(chatId: string | number): string {
  return `telegram:${chatId}`;
}

interface TelegramUser {
  id: number;
  first_name?: string;
  last_name?: string;
  username?: string;
}

interface TelegramFile {
  file_id: string;
  file_name?: string;
  mime_type?: string;
}

interface TelegramMessage {
  message_id: number;
  message_thread_id?: number;
  reply_to_message?: { message_id?: number };
  from?: TelegramUser;
  chat: { id: number; type?: string; title?: string };
  date?: number;
  text?: string;
  caption?: string;
  photo?: TelegramFile[];
  document?: TelegramFile;
  voice?: TelegramFile;
  audio?: TelegramFile;
  video?: TelegramFile;
}

interface TelegramUpdate {
  update_id?: number;
  message?: TelegramMessage;
  callback_query?: {
    id: string;
    from: TelegramUser;
    message?: TelegramMessage;
    data?: string;
  };
}

const EXTENSION_MIME: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  heic: "image/heic",
  pdf: "application/pdf",
  oga: "audio/ogg",
  ogg: "audio/ogg",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  wav: "audio/wav",
  flac: "audio/flac",
  aac: "audio/aac",
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  ics: "text/calendar",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  json: "application/json",
  xml: "application/xml",
  html: "text/html",
  htm: "text/html",
  yaml: "application/yaml",
  yml: "application/yaml",
  vcf: "text/vcard",
};

function displayName(user?: TelegramUser): string {
  if (!user) return "Family Member";
  const full = [user.first_name, user.last_name].filter(Boolean).join(" ").trim();
  return full || user.username || "Family Member";
}

function toIso(dateSec?: number): string {
  return typeof dateSec === "number" && Number.isFinite(dateSec)
    ? new Date(dateSec * 1000).toISOString()
    : new Date().toISOString();
}

interface TelegramInlineButton {
  text: string;
  callback_data: string;
}

/**
 * Formats interactive buttons into Telegram's `reply_markup` shape.
 * Clears the keyboard when empty; wraps `/todo` checklist or longer labels
 * 1-per-row so titles stay readable on mobile, and keeps <=2 compact buttons
 * on a single row (matching Confirm/Ignore and Undo cards).
 */
function buildInlineKeyboard(
  buttons?: InteractiveButton[]
): { inline_keyboard: TelegramInlineButton[][] } {
  if (!buttons || buttons.length === 0) {
    return { inline_keyboard: [] };
  }
  // Telegram limits callback_data to 64 bytes.
  const mapped: TelegramInlineButton[] = buttons.map((b) => ({
    text: b.title,
    callback_data: b.id.slice(0, 64),
  }));
  const hasListButton = buttons.some((b) => b.id.startsWith("td_l:"));
  const allCompact = buttons.every((b) => b.title.length <= 20);
  if (!hasListButton && buttons.length <= 2 && allCompact) {
    return { inline_keyboard: [mapped] };
  }
  if (!hasListButton && buttons.every((b) => b.title.length <= 14)) {
    const rows: TelegramInlineButton[][] = [];
    for (let i = 0; i < mapped.length; i += 2) {
      rows.push(mapped.slice(i, i + 2));
    }
    return { inline_keyboard: rows };
  }
  return { inline_keyboard: mapped.map((btn) => [btn]) };
}

function extractMedia(msg: TelegramMessage): IncomingMedia | undefined {
  const caption = msg.caption;
  const largest = msg.photo?.[msg.photo.length - 1];
  if (largest) {
    // Telegram sends multiple sizes; the last entry is the largest.
    return { mediaId: largest.file_id, mimeType: "image/jpeg", caption, kind: "image" };
  }
  if (msg.document) {
    return {
      mediaId: msg.document.file_id,
      mimeType: msg.document.mime_type,
      filename: msg.document.file_name,
      caption,
      kind: "document",
    };
  }
  const audio = msg.voice ?? msg.audio;
  if (audio) {
    return { mediaId: audio.file_id, mimeType: audio.mime_type, filename: audio.file_name, kind: "audio" };
  }
  if (msg.video) {
    return {
      mediaId: msg.video.file_id,
      mimeType: msg.video.mime_type,
      filename: msg.video.file_name,
      caption,
      kind: "video",
    };
  }
  return undefined;
}

export class TelegramAdapter implements MessagingAdapter {
  readonly channel = "telegram" as const;

  /** Validates the `X-Telegram-Bot-Api-Secret-Token` header set via `setWebhook`. */
  async verifySignature(request: Request, _rawBody: string, env: KinbrainEnv): Promise<boolean> {
    const expected = await resolveSecret(env.TELEGRAM_WEBHOOK_SECRET);
    const provided = request.headers.get(SECRET_HEADER);
    if (!expected || !provided) return false;
    return timingSafeStringEqual(provided, expected);
  }

  parseIncoming(rawBody: string): IncomingMessage[] {
    let update: TelegramUpdate;
    try {
      update = JSON.parse(rawBody) as TelegramUpdate;
    } catch {
      return [];
    }

    const cb = update.callback_query;
    if (cb?.data && cb.message) {
      const chatId = String(cb.message.chat.id);
      return [
        {
          channel: "telegram",
          messageId: `cb:${cb.id}`,
          senderId: chatId,
          actorId: String(cb.from.id),
          routingKey: telegramRoutingKey(chatId),
          senderName: displayName(cb.from),
          timestamp: new Date().toISOString(),
          buttonReply: {
            id: cb.data,
            title: cb.data,
            sourceMessageId: String(cb.message.message_id),
          },
        },
      ];
    }

    const msg = update.message;
    if (!msg?.chat) return [];

    const chatId = String(msg.chat.id);
    const isGroup =
      msg.chat.type === "group" ||
      msg.chat.type === "supergroup" ||
      msg.chat.id < 0;
    const media = extractMedia(msg);
    const text = msg.text ?? msg.caption;
    if (!text && !media) return [];

    return [
      {
        channel: "telegram",
        messageId: String(msg.message_id),
        senderId: chatId,
        ...(msg.from?.id !== undefined ? { actorId: String(msg.from.id) } : {}),
        routingKey: telegramRoutingKey(chatId),
        senderName: displayName(msg.from),
        timestamp: toIso(msg.date),
        ...(isGroup ? { isGroup: true } : {}),
        ...(text ? { text } : {}),
        ...(media ? { media } : {}),
        ...(msg.reply_to_message?.message_id !== undefined
          ? { replyToMessageId: String(msg.reply_to_message.message_id) }
          : {}),
        ...(msg.message_thread_id !== undefined
          ? { threadId: String(msg.message_thread_id) }
          : {}),
      },
    ];
  }

  /** Stops the loading spinner on inline buttons. Safe to call for any update. */
  async acknowledgeCallback(rawBody: string, env: KinbrainEnv): Promise<void> {
    let update: TelegramUpdate;
    try {
      update = JSON.parse(rawBody) as TelegramUpdate;
    } catch {
      return;
    }
    const id = update.callback_query?.id;
    if (!id) return;
    await this.call("answerCallbackQuery", { callback_query_id: id }, env).catch(() => undefined);
  }

  async downloadMedia(mediaId: string, env: KinbrainEnv): Promise<DownloadedMedia | null> {
    const token = await resolveSecret(env.TELEGRAM_BOT_TOKEN);
    if (!token) return null;

    const metaRes = await fetch(
      `${TELEGRAM_API_BASE}/bot${token}/getFile?file_id=${encodeURIComponent(mediaId)}`
    );
    if (!metaRes.ok) {
      console.error(JSON.stringify({ message: "telegram getFile failed", status: metaRes.status }));
      return null;
    }
    const meta = (await metaRes.json()) as { ok?: boolean; result?: { file_path?: string } };
    const filePath = meta.result?.file_path;
    if (!meta.ok || !filePath) return null;

    const fileRes = await fetch(`${TELEGRAM_API_BASE}/file/bot${token}/${filePath}`);
    if (!fileRes.ok) {
      console.error(JSON.stringify({ message: "telegram file download failed", status: fileRes.status }));
      return null;
    }

    const filename = filePath.split("/").pop();
    const ext = filename?.split(".").pop()?.toLowerCase() ?? "";
    const headerType = fileRes.headers.get("content-type");
    const mimeType =
      EXTENSION_MIME[ext] ??
      (headerType && headerType !== "application/octet-stream" ? headerType : "application/octet-stream");

    return { data: await fileRes.arrayBuffer(), mimeType, filename };
  }

  async sendTyping(recipientId: string, env: KinbrainEnv): Promise<void> {
    await this.call(
      "sendChatAction",
      { chat_id: recipientId, action: "typing" },
      env
    ).catch(() => undefined);
  }

  /**
   * Sends a lightweight temporary progress message and returns its Telegram
   * `message_id` so the interceptor can replace it in place with the final answer.
   */
  async sendInterimStatus(
    recipientId: string,
    body: string,
    env: KinbrainEnv
  ): Promise<string | undefined> {
    try {
      const res = await this.call(
        "sendMessage",
        {
          chat_id: recipientId,
          text: body,
          disable_notification: true,
        },
        env
      );
      const msgId = (res as { message_id?: number } | undefined)?.message_id;
      return typeof msgId === "number" ? String(msgId) : undefined;
    } catch {
      return undefined;
    }
  }

  async deleteMessage(
    recipientId: string,
    messageId: string,
    env: KinbrainEnv
  ): Promise<void> {
    const numericId = Number(messageId);
    if (!Number.isFinite(numericId)) return;
    await this.call(
      "deleteMessage",
      { chat_id: recipientId, message_id: numericId },
      env
    ).catch(() => undefined);
  }

  async sendText(recipientId: string, body: string, env: KinbrainEnv): Promise<string | void> {
    const chunks = chunkTelegramText(body);
    let firstId: string | undefined;
    for (const chunk of chunks) {
      const id = await this.sendFormattedMessage(recipientId, chunk, undefined, env);
      firstId ??= id;
    }
    return firstId;
  }

  /** Registers the canonical slash command menu via Telegram Bot API `setMyCommands`. */
  async syncBotCommands(env: KinbrainEnv): Promise<{ ok: boolean; count: number }> {
    const token = await resolveSecret(env.TELEGRAM_BOT_TOKEN);
    if (!token) {
      console.log(
        JSON.stringify({
          message: "telegram token missing; skipping outbound call",
          method: "setMyCommands",
        })
      );
      return { ok: false, count: 0 };
    }
    await this.call("setMyCommands", { commands: TELEGRAM_BOT_COMMANDS }, env);
    return { ok: true, count: TELEGRAM_BOT_COMMANDS.length };
  }

  async sendInteractiveButtons(
    recipientId: string,
    body: string,
    buttons: InteractiveButton[],
    env: KinbrainEnv
  ): Promise<void> {
    const replyMarkup = buildInlineKeyboard(buttons);
    const chunks = chunkTelegramText(body);
    for (let i = 0; i < chunks.length; i++) {
      const isLast = i === chunks.length - 1;
      await this.sendFormattedMessage(
        recipientId,
        chunks[i]!,
        isLast ? replyMarkup : undefined,
        env
      );
    }
  }

  /**
   * Edits an interactive message in place and updates (or clears, when
   * `buttons` is omitted/empty) its inline keyboard.
   */
  async updateButtonMessage(
    recipientId: string,
    sourceMessageId: string,
    newBody: string,
    env: KinbrainEnv,
    buttons?: InteractiveButton[]
  ): Promise<void> {
    const sendFallback = async (text: string) => {
      if (buttons && buttons.length > 0) {
        await this.sendInteractiveButtons(recipientId, text, buttons, env);
      } else {
        await this.sendText(recipientId, text, env);
      }
    };

    const numericId = Number(sourceMessageId);
    if (!Number.isFinite(numericId)) {
      await sendFallback(newBody);
      return;
    }
    const truncated = newBody.slice(0, 3950);
    const replyMarkup = buildInlineKeyboard(buttons);
    try {
      await this.call(
        "editMessageText",
        {
          chat_id: recipientId,
          message_id: numericId,
          text: formatTelegramHtml(truncated),
          parse_mode: "HTML",
          reply_markup: replyMarkup,
        },
        env
      );
    } catch {
      try {
        await this.call(
          "editMessageText",
          {
            chat_id: recipientId,
            message_id: numericId,
            text: truncated,
            reply_markup: replyMarkup,
          },
          env
        );
      } catch {
        await sendFallback(truncated);
      }
    }
  }

  private async sendFormattedMessage(
    recipientId: string,
    chunk: string,
    replyMarkup: Record<string, unknown> | undefined,
    env: KinbrainEnv
  ): Promise<string | undefined> {
    const idOf = (result: unknown) => {
      const id = (result as { message_id?: unknown } | undefined)?.message_id;
      return typeof id === "number" || typeof id === "string" ? String(id) : undefined;
    };
    try {
      return idOf(await this.call(
        "sendMessage",
        {
          chat_id: recipientId,
          text: formatTelegramHtml(chunk),
          parse_mode: "HTML",
          ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
        },
        env
      ));
    } catch {
      // Safe fallback to plain text if Telegram rejects HTML entities/tags.
      return idOf(await this.call(
        "sendMessage",
        {
          chat_id: recipientId,
          text: chunk,
          ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
        },
        env
      ));
    }
  }

  private async call(
    method: string,
    payload: Record<string, unknown>,
    env: KinbrainEnv
  ): Promise<unknown> {
    const token = await resolveSecret(env.TELEGRAM_BOT_TOKEN);
    if (!token) {
      console.log(JSON.stringify({ message: "telegram token missing; skipping outbound call", method }));
      return undefined;
    }

    const response = await fetch(`${TELEGRAM_API_BASE}/bot${token}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const errorBody = await response.text();
      console.error(
        JSON.stringify({ message: "telegram call failed", method, status: response.status, errorBody: errorBody.slice(0, 500) })
      );
      throw new Error(`Telegram API error (${response.status})`);
    }

    const parsed = (await response.json().catch(() => null)) as
      | { ok?: boolean; result?: unknown }
      | null;
    return parsed?.result;
  }
}

export const telegramAdapter = new TelegramAdapter();
