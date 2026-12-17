import type { KinbrainAgentResult } from "../ai/agent";
import type { KinbrainEnv } from "../env";

export type ChannelType = "telegram" | "sms" | "email";

export interface IncomingMedia {
  mediaId: string;
  mimeType?: string;
  filename?: string;
  caption?: string;
  kind: "image" | "document" | "audio" | "video";
}

export interface IncomingButtonReply {
  id: string;
  title: string;
  /** Original channel message ID holding the inline buttons (for in-place edit/cleanup). */
  sourceMessageId?: string;
}

export interface IncomingMessage {
  channel: ChannelType;
  messageId: string;
  /** Channel-native chat/sender identifier used for replies (e.g. chat_id on Telegram). */
  senderId: string;
  /** Optional individual human actor ID (Telegram `from.id`), distinct from `senderId` in group chats. */
  actorId?: string;
  /** Routing key used in USER_ROUTING KV, e.g. `telegram:9119595557`. */
  routingKey: string;
  senderName: string;
  timestamp: string;
  text?: string;
  media?: IncomingMedia;
  buttonReply?: IncomingButtonReply;
  /** An emoji reaction to an earlier message; empty emoji = reaction removed. */
  reaction?: { emoji: string; messageId: string };
  /** Optional channel-native ID of the message being directly replied to. */
  replyToMessageId?: string;
  /** Optional forum/topic thread identifier (e.g. Telegram message_thread_id). */
  threadId?: string;
  /** True when the message originated in a multi-user group/supergroup chat. */
  isGroup?: boolean;
}

export interface InteractiveButton {
  id: string;
  title: string;
}

export interface DownloadedMedia {
  data: ArrayBuffer;
  mimeType: string;
  filename?: string;
}

export interface MessagingAdapter {
  readonly channel: ChannelType;
  verifyHandshake?(request: Request, env: KinbrainEnv): Promise<Response>;
  verifySignature(request: Request, rawBody: string, env: KinbrainEnv): Promise<boolean>;
  parseIncoming(rawBody: string): IncomingMessage[];
  downloadMedia?(mediaId: string, env: KinbrainEnv): Promise<DownloadedMedia | null>;
  /** Resolves to the channel's id for the sent message when the channel reports one. */
  sendText(recipientId: string, body: string, env: KinbrainEnv): Promise<string | void>;
  sendInteractiveButtons(
    recipientId: string,
    body: string,
    buttons: InteractiveButton[],
    env: KinbrainEnv
  ): Promise<void>;
  /** Optional: edits an interactive button message in place (replacing or clearing its buttons). */
  updateButtonMessage?(
    recipientId: string,
    sourceMessageId: string,
    newBody: string,
    env: KinbrainEnv,
    buttons?: InteractiveButton[]
  ): Promise<void>;
  /** Optional: sends a transient "typing..." indicator (and read receipt where supported) while the agent works. */
  sendTyping?(
    recipientId: string,
    env: KinbrainEnv,
    messageId?: string
  ): Promise<void>;
  /** Optional: sends a temporary status message (e.g. "Checking your Kinbrain...") and returns its message ID for in-place edit or cleanup. */
  sendInterimStatus?(
    recipientId: string,
    body: string,
    env: KinbrainEnv
  ): Promise<string | undefined>;
  /** Optional: deletes a previously sent temporary status message. */
  deleteMessage?(
    recipientId: string,
    messageId: string,
    env: KinbrainEnv
  ): Promise<void>;
  /** Optional: receives the raw agent result (incl. trace) for each agent turn (used by dev-only evals). */
  onAgentResult?(
    message: IncomingMessage,
    result: KinbrainAgentResult,
    env: KinbrainEnv
  ): Promise<void>;
}
