import type { IncomingMessage, MessagingAdapter } from "../adapters/types";
import type { KinbrainEnv } from "../env";
import type { KinbrainDO } from "../KinbrainDO";

const THUMBS_DOWN = /^\u{1F44E}[\u{1F3FB}-\u{1F3FF}]?️?/u;

export const MISTAKE_ACK = "Thanks — noted for review.";
export const MISTAKE_RATE_LIMITED = "You've sent a lot of reports this hour — I'll take more later.";

/** A message that starts with 👎 is a mistake report; the rest is the comment. */
export function parseThumbsDown(text: string | undefined): { comment: string | null } | null {
  const trimmed = text?.trim() ?? "";
  const match = THUMBS_DOWN.exec(trimmed);
  if (!match) return null;
  const comment = trimmed.slice(match[0].length).trim();
  return { comment: comment || null };
}

/** True for a 👎 reaction (any skin tone); false for other emoji and removals. */
export function isThumbsDownReaction(emoji: string): boolean {
  return parseThumbsDown(emoji) !== null;
}

/**
 * Records a chat 👎 as a mistake report and acknowledges it. The 👎 never
 * reaches the agent and changes nothing else. Targets the last briefing if it
 * was sent after Kinbrain's last chat reply, else the recent conversation.
 */
export async function handleChatMistake(
  message: IncomingMessage,
  comment: string | null,
  stub: DurableObjectStub<KinbrainDO>,
  adapter: MessagingAdapter,
  env: KinbrainEnv
): Promise<void> {
  const quoted = message.reaction?.messageId ?? message.replyToMessageId ?? null;
  let briefingIsLatest: boolean;
  if (quoted && (await stub.sentBriefingByChannelId(message.senderId, quoted))) {
    briefingIsLatest = true;
  } else if (quoted && (await stub.latestSentBriefingHasChannelId(message.senderId))) {
    // We know the briefing's id and this isn't it: it's about a chat reply.
    briefingIsLatest = false;
  } else {
    // No quote, or a briefing sent without a known id: go by what came last.
    const [briefing, lastReplyAt] = await Promise.all([
      stub.latestSentBriefing(message.senderId),
      stub.lastAssistantReplyAt(message.channel, message.senderId),
    ]);
    briefingIsLatest = !!briefing && (!lastReplyAt || briefing.sentAt > lastReplyAt);
  }
  const res = await stub.createMistakeReport({
    reporterId: message.actorId ? `${message.channel}:${message.actorId}` : message.routingKey,
    reporterName: message.senderName,
    source: briefingIsLatest ? "briefing" : "chat",
    targetKind: briefingIsLatest ? "briefing" : null,
    comment,
    channelMsgId: message.reaction?.messageId ?? message.replyToMessageId ?? null,
    channel: message.channel,
    senderId: message.senderId,
  });
  console.log(JSON.stringify({ message: "mistake report", ok: res.ok, id: res.ok ? res.report.id : null }));
  await adapter.sendText(message.senderId, res.ok ? MISTAKE_ACK : MISTAKE_RATE_LIMITED, env);
}
