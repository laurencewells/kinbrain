import type { IncomingMessage } from "./adapters/types";
import type { KinbrainAgentResult } from "./ai/agent";

/**
 * Zero-lag mid-flight turn supersede (Principle P1: Carry the Mental Load).
 *
 * People on Telegram often hit Enter after half a thought and send a
 * second message 1–4 seconds later ("Swimming is moved" -> "to Thursdays 5pm").
 * Instead of adding a stock delay to every reply, Message 1 starts immediately
 * and registers itself as the active turn for that sender/thread. If Message 2
 * arrives while Message 1 is still thinking — and Message 1 hasn't committed
 * or staged any mutations — Message 1 silently drops its stale reply and lets
 * Message 2 (which already sees Message 1 in the episode) send one clean answer.
 */

/** Track plain conversational text turns; never supersede commands, buttons, or media. */
export function shouldTrackSupersede(message: IncomingMessage): boolean {
  if (message.buttonReply) return false;
  if (message.media) return false;
  const trimmed = message.text?.trim() ?? "";
  if (!trimmed) return false;
  if (trimmed.startsWith("/")) return false;
  return true;
}

/** Isolates active turns by channel, sender/chat, actor (in groups), and thread. */
export function activeTurnKey(message: IncomingMessage): string {
  const actor = message.actorId ? `:${message.actorId}` : "";
  const thread = message.threadId ? `:${message.threadId}` : "";
  return `${message.channel}:${message.senderId}${actor}${thread}`;
}

/**
 * Only suppress a superseded turn when it made no committed or staged state
 * changes, so Kinbrain never silently mutates household data without telling you.
 */
export function shouldSuppressSupersededReply(
  result: Pick<KinbrainAgentResult, "committedLowStakes" | "stagedProposals">
): boolean {
  return (
    result.committedLowStakes.length === 0 &&
    result.stagedProposals.length === 0
  );
}
