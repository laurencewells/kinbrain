import type {
  DownloadedMedia,
  InteractiveButton,
  MessagingAdapter,
} from "../adapters/types";
import type { KinbrainEnv } from "../env";
import {
  EVAL_UPLOAD_PREFIX,
  isEvalFamilyId,
  parseEvalRecipient,
} from "./guard";

const EXTENSION_MIME: Record<string, string> = {
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  json: "application/json",
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  ics: "text/calendar",
};

function evalStub(recipientId: string, env: KinbrainEnv) {
  const parsed = parseEvalRecipient(recipientId);
  if (!parsed) {
    throw new Error("eval adapter: recipient is not an eval recipient");
  }
  return env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName(parsed.familyId));
}

/**
 * Telegram-shaped adapter for dev-only evals. Records outbound messages into the
 * eval family's Durable Object instead of calling the Telegram API.
 */
export function createEvalAdapter(): MessagingAdapter {
  return {
    channel: "telegram",

    async verifySignature() {
      return false;
    },

    parseIncoming() {
      return [];
    },

    async downloadMedia(mediaId, env): Promise<DownloadedMedia | null> {
      if (mediaId.includes("..")) return null;
      const [familyId, prefix] = mediaId.split("/");
      if (!familyId || !isEvalFamilyId(familyId)) return null;
      if (prefix !== EVAL_UPLOAD_PREFIX) return null;
      if (!mediaId.startsWith(`${familyId}/${EVAL_UPLOAD_PREFIX}/`)) return null;

      const object = await env.MEDIA_BUCKET.get(mediaId);
      if (!object) return null;
      const base = mediaId.slice(mediaId.lastIndexOf("/") + 1);
      const dash = base.indexOf("-");
      const filename = dash >= 0 ? base.slice(dash + 1) : base;
      const ext = filename.split(".").pop()?.toLowerCase() ?? "";
      const mimeType =
        object.httpMetadata?.contentType ??
        EXTENSION_MIME[ext] ??
        "application/octet-stream";
      return { data: await object.arrayBuffer(), mimeType, filename };
    },

    async sendText(recipientId, body, env) {
      await evalStub(recipientId, env).evalAppendOutbox({
        kind: "text",
        recipientId,
        body,
      });
    },

    async sendInteractiveButtons(
      recipientId: string,
      body: string,
      buttons: InteractiveButton[],
      env: KinbrainEnv
    ) {
      await evalStub(recipientId, env).evalAppendOutbox({
        kind: "buttons",
        recipientId,
        body,
        buttons,
      });
    },

    async updateButtonMessage(recipientId, _sourceMessageId, newBody, env, buttons) {
      await evalStub(recipientId, env).evalAppendOutbox({
        kind: "edit",
        recipientId,
        body: newBody,
        ...(buttons && buttons.length > 0 ? { buttons } : {}),
      });
    },

    async sendTyping() {},

    async sendInterimStatus(recipientId, body, env) {
      await evalStub(recipientId, env).evalAppendOutbox({
        kind: "interim",
        recipientId,
        body,
      });
      return `interim-${crypto.randomUUID()}`;
    },

    async deleteMessage(recipientId, messageId, env) {
      await evalStub(recipientId, env).evalAppendOutbox({
        kind: "delete",
        recipientId,
        body: messageId,
      });
    },

    async onAgentResult(message, result, env) {
      if (!result.trace) return;
      await evalStub(message.senderId, env).evalRecordAgentResult(message.messageId, {
        ...result.trace,
        stagedSummaries: result.stagedProposals.map((p) => p.summary),
        committedSummaries: result.committedLowStakes.map((c) => c.summary),
      });
    },
  };
}
