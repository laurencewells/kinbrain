import {
  ALLOWANCE_WARNING,
  DAILY_LIMIT_REPLY_CHAT,
  PAUSED_REPLY,
  parseAllowance,
  withAllowanceWarning,
} from "./guard/allowance";
import { handleChatMistake, isThumbsDownReaction, parseThumbsDown } from "./feedback/chat";
import { describeTidyQueueForChat } from "./graph/tidyQueue";
import type { IncomingMessage, MessagingAdapter } from "./adapters/types";
import { emailDeliveryTargets } from "./email/delivery";
import { telegramAdapter } from "./adapters/telegram";
import {
  defaultKinbrainAgent,
  type KinbrainAgent,
} from "./ai/agent";
import {
  buildSandboxedEmailPrompt,
  type QueuedInboundEmailPayload,
} from "./email/ingest";
import {
  type GraphExtractor,
  type MediaReference,
} from "./ai/extractor";
import {
  defaultConversationSummarizer,
  type ConversationSummarizer,
} from "./ai/memory";
import { resolveAppName } from "./brand";
import type { KinbrainEnv } from "./env";
import { DEFAULT_EPISODE_IDLE_GAP_MS } from "./KinbrainDO";
import {
  HIGH_STAKES_EDGE_RELATIONS,
  HIGH_STAKES_NODE_TYPES,
  attributesToRecord,
  normalizeCanonicalNodeId,
  type ApprovalMode,
  type Episode,
  type ExtractionResult,
  type GraphNode,
  type MemorySummary,
  type PreInterceptContext,
  type StagedAction,
  type StagedActionPayload,
} from "./graph/types";
import {
  TODO_DEL_PREFIX,
  TODO_DONE_PREFIX,
  TODO_LIST_PREFIX,
  formatTodoDoneMessage,
  formatTodoHeadsUpMessage,
  formatTodoListMessage,
  type TodoListViewCode,
} from "./todos/format";
import {
  type TodoHeadsUpEvent,
  type TodoProposalOp,
  type TodoWithLinks,
} from "./todos/types";
import { formatShoppingListMessage } from "./shopping/format";
import {
  REMINDER_DONE_PREFIX,
  REMINDER_SNOOZE_1H_PREFIX,
  REMINDER_SNOOZE_TOMORROW_PREFIX,
} from "./reminders/types";
import { parseQuickRemindArgs } from "./reminders/schedule";
import {
  formatReminderList,
  formatReminderWhen,
} from "./reminders/format";
import {
  assertFamilyR2Key,
  redeemInviteCode,
  resolveRoutingMembership,
  type MemberRole,
} from "./security/routing";
import {
  getEncryptedHouseholdObject,
  putEncryptedHouseholdObject,
} from "./security/r2Vault";
import {
  DEFAULT_FILE_SKILLS,
  normalizeMimeType,
  parseFileWithSkills,
  type FileParserSkill,
  type ParsedFileResult,
} from "./skills";
import {
  maybeExtractPdfTextOnEdge,
  maybeTranscribeAudioOnEdge,
} from "./skills/multimodalMedia";
import {
  activeTurnKey,
  shouldSuppressSupersededReply,
  shouldTrackSupersede,
} from "./debounce";

export const CONFIRM_PREFIX = "confirm:";
export const IGNORE_PREFIX = "ignore:";
export const UNDO_PREFIX = "undo:";
export const PAIR_APPROVE_ADMIN_PREFIX = "pair_adm:";
export const PAIR_APPROVE_MEMBER_PREFIX = "pair_mem:";
export const PAIR_REJECT_PREFIX = "pair_rej:";
export const DEFAULT_MEMORY_CONSOLIDATION_THRESHOLD = 12;

export interface ChannelAdapterOverrides {
  telegram?: MessagingAdapter;
}

/**
 * Delivers cross-person DM heads-up notifications with inline `✓ Done` / `✕ Remove`
 * buttons whenever someone adds or reassigns a TODO to another household member.
 * Exported so MCP (Task 7) can reuse it with `actorRecipientId = undefined`.
 */
export async function deliverTodoHeadsUps(
  stub: DurableObjectStub<import("./KinbrainDO").KinbrainDO>,
  headsUps: TodoHeadsUpEvent[] | undefined,
  actorRecipientId: string | undefined,
  env: KinbrainEnv,
  adapters?: ChannelAdapterOverrides
): Promise<void> {
  if (!headsUps || headsUps.length === 0) return;

  const tg = adapters?.telegram ?? telegramAdapter;

  for (const event of headsUps) {
    try {
      const recipient = await stub.resolveRecipientForPerson(
        event.assigneePersonId
      );
      if (!recipient) continue;
      if (
        actorRecipientId !== undefined &&
        recipient.recipientId === actorRecipientId
      ) {
        continue;
      }

      const outbound = recipient.channel === "telegram" ? tg : undefined;
      if (!outbound) continue;

      const formatted = formatTodoHeadsUpMessage(event);
      await outbound.sendInteractiveButtons(
        recipient.recipientId,
        formatted.body,
        formatted.buttons,
        env
      );
    } catch (error) {
      console.error(
        JSON.stringify({
          message: "failed to deliver TODO DM heads-up",
          todoId: event.todoId,
          assigneePersonId: event.assigneePersonId,
          error: error instanceof Error ? error.message : String(error),
        })
      );
    }
  }
}

function channelAdaptersFor(
  channel: IncomingMessage["channel"],
  adapter: MessagingAdapter
): ChannelAdapterOverrides {
  if (channel === "telegram") return { telegram: adapter };
  return {};
}

function getLocalYmd(nowIso: string, timezone: string): string {
  const ms = Date.parse(nowIso);
  if (!Number.isFinite(ms)) return nowIso.slice(0, 10);
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone || "Europe/London",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date(ms));
    const map: Record<string, string> = {};
    for (const p of parts) {
      if (p.type !== "literal") map[p.type] = p.value;
    }
    if (map.year && map.month && map.day) {
      return `${map.year}-${map.month}-${map.day}`;
    }
  } catch {
    // Fallback to UTC prefix
  }
  return new Date(ms).toISOString().slice(0, 10);
}

async function resolveActorPerson(
  stub: DurableObjectStub<import("./KinbrainDO").KinbrainDO>,
  senderId: string,
  senderName: string
): Promise<GraphNode | null> {
  const config = await stub.getHouseholdConfig();
  const recipient = config.recipients.find((r) => r.recipientId === senderId);
  if (recipient?.personId) {
    const byId = await stub.resolvePersonByNameOrId({
      personId: recipient.personId,
    });
    if (byId) return byId;
  }
  return stub.resolvePersonByNameOrId({ name: senderName });
}

async function buildTodoListView(
  stub: DurableObjectStub<import("./KinbrainDO").KinbrainDO>,
  viewCode: TodoListViewCode,
  actorPerson: GraphNode | null,
  todayLocal: string
): Promise<{ body: string; buttons: import("./adapters/types").InteractiveButton[] }> {
  if (viewCode === "s") {
    const sharedTodos = await stub.listTodos({ scope: "shared", status: "open" });
    return formatTodoListMessage({
      viewCode: "s",
      heading: "Shared Household TODOs",
      todayLocal,
      sections: [{ title: "Shared Household TODOs", items: sharedTodos }],
      emptyText: "No open shared household TODOs.",
    });
  }

  if (viewCode === "a") {
    const allTodos = await stub.listTodos({ scope: "all", status: "open" });
    const byPerson = new Map<
      string,
      { label: string; items: TodoWithLinks[] }
    >();
    const shared: TodoWithLinks[] = [];

    for (const item of allTodos) {
      if (!item.assignee_person_id) {
        shared.push(item);
        continue;
      }
      const key = item.assignee_person_id;
      const entry = byPerson.get(key) ?? {
        label: item.assignee_label ?? key,
        items: [],
      };
      entry.items.push(item);
      byPerson.set(key, entry);
    }

    const sortedPeople = [...byPerson.values()].sort((a, b) =>
      a.label.localeCompare(b.label)
    );
    const sections = [
      ...sortedPeople.map((p) => ({
        title: `${p.label}'s TODOs`,
        items: p.items,
      })),
      { title: "Shared Household TODOs", items: shared },
    ];

    return formatTodoListMessage({
      viewCode: "a",
      heading: "All Household TODOs",
      todayLocal,
      sections,
      emptyText: "No open household TODOs.",
    });
  }

  // Default "m": sender's personal TODOs + Shared Household TODOs
  const [myTodos, sharedTodos] = await Promise.all([
    actorPerson
      ? stub.listTodos({
          scope: "person",
          assigneePersonId: actorPerson.id,
          status: "open",
        })
      : Promise.resolve([]),
    stub.listTodos({ scope: "shared", status: "open" }),
  ]);

  return formatTodoListMessage({
    viewCode: "m",
    heading: actorPerson
      ? `${actorPerson.label.split(" ")[0]}'s & Shared TODOs`
      : "Household TODOs",
    todayLocal,
    sections: [
      { title: "Your TODOs", items: myTodos },
      { title: "Shared Household TODOs", items: sharedTodos },
    ],
    emptyText: "All caught up! No open TODOs for you or the household.",
  });
}

const HIGH_STAKES_TEXT_PATTERN =
  /\b(calendar|schedule|reschedule|cancel|cancelled|canceled|moved|pickup|pick up|drop off|school|daycare|babysitter|kids?|child|doctor|dentist|pediatrician|tuition|rent|mortgage|bill|invoice|pay|paid|payment|budget|\$\d+|£\d+|€\d+|flight|hotel)\b/i;

export interface InterceptOptions {
  adapter: MessagingAdapter;
  /** Default agentic Graph Shell runner (used unless legacy `extractor` is explicitly passed). */
  agent?: KinbrainAgent;
  /** Optional legacy single-shot structured extractor (preserved for backwards compatibility & tests). */
  extractor?: GraphExtractor;
  fileSkills?: readonly FileParserSkill[];
  summarizer?: ConversationSummarizer;
  memoryConsolidationThreshold?: number;
  episodeIdleGapMs?: number;
  publicBaseUrl?: string;
  /** Delay in ms before sending an interim status message on slow AI turns (default 5000ms; 0 disables). */
  interimDelayMs?: number;
  /** Wall-clock timeout budget in ms for the agent loop (default 22000ms for waitUntil, 75000ms in Queue consumer). */
  agentTimeoutMs?: number;
}

/**
 * Deterministic safety net on top of the LLM's stakes classification.
 * Guarantees calendar events, new documents, assets, supersedes edges, or
 * kids/money/schedule keywords always require explicit human approval.
 *
 * Enrichments to an already auto-archived Document node (`archivedDocumentId`)
 * or edges linking it solely to low-stakes Item nodes do not force high stakes.
 */
export function resolveEffectiveStakes(
  extraction: ExtractionResult,
  messageText?: string,
  archivedDocumentId?: string
): "low" | "high" {
  if (extraction.stakes === "high") {
    return "high";
  }

  const hasHighStakesNode = extraction.nodes.some(
    (node) =>
      HIGH_STAKES_NODE_TYPES.has(node.type) &&
      !(node.type === "Document" && node.id === archivedDocumentId)
  );
  if (hasHighStakesNode) {
    return "high";
  }

  const itemNodeIds = new Set(
    extraction.nodes.filter((n) => n.type === "Item").map((n) => n.id)
  );

  const hasHighStakesEdge = extraction.edges.some(
    (edge) =>
      HIGH_STAKES_EDGE_RELATIONS.has(edge.relation) ||
      (edge.relation === "PROVES" &&
        !(
          archivedDocumentId &&
          edge.source_id === archivedDocumentId &&
          itemNodeIds.has(edge.target_id)
        ))
  );
  if (hasHighStakesEdge) {
    return "high";
  }

  if (messageText && HIGH_STAKES_TEXT_PATTERN.test(messageText)) {
    return "high";
  }

  return "low";
}

function resolveBestMimeType(
  reported?: string,
  downloaded?: string
): string {
  const first = reported ? normalizeMimeType(reported) : undefined;
  const second = downloaded ? normalizeMimeType(downloaded) : undefined;
  if (first && first !== "application/octet-stream") {
    return first;
  }
  if (second && second !== "application/octet-stream") {
    return second;
  }
  return first ?? second ?? "application/octet-stream";
}

/**
 * Runs the Kinbrain interceptor pipeline for a batch of incoming messages.
 * Designed to run inside `ctx.waitUntil()` after returning `200 OK` immediately.
 */
export async function processIncomingMessages(
  messages: IncomingMessage[],
  env: KinbrainEnv,
  options: InterceptOptions
): Promise<void> {
  const agent = options.agent ?? defaultKinbrainAgent;
  const legacyExtractor = options.extractor;
  const fileSkills = options.fileSkills ?? DEFAULT_FILE_SKILLS;
  const summarizer = options.summarizer ?? defaultConversationSummarizer;
  const threshold =
    options.memoryConsolidationThreshold ??
    DEFAULT_MEMORY_CONSOLIDATION_THRESHOLD;
  const episodeIdleGapMs =
    options.episodeIdleGapMs ?? DEFAULT_EPISODE_IDLE_GAP_MS;
  const publicBaseUrl =
    options.publicBaseUrl?.replace(/\/+$/, "") ||
    env.PUBLIC_BASE_URL?.replace(/\/+$/, "") ||
    "http://localhost:8787";
  const interimDelayMs = options.interimDelayMs ?? 5_000;
  const agentTimeoutMs = options.agentTimeoutMs;

  for (const message of messages) {
    try {
      await processSingleMessage(
        message,
        env,
        options.adapter,
        agent,
        legacyExtractor,
        fileSkills,
        summarizer,
        threshold,
        episodeIdleGapMs,
        publicBaseUrl,
        interimDelayMs,
        agentTimeoutMs
      );
    } catch (error) {
      console.error(
        JSON.stringify({
          message: "interceptor pipeline failed for message",
          channel: message.channel,
          messageId: message.messageId,
          error: error instanceof Error ? error.message : String(error),
        })
      );
      // Avoid silent drops on unexpected errors for routed users.
      const routed = await env.USER_ROUTING.get(message.routingKey).catch(
        () => null
      );
      if (routed && !message.buttonReply) {
        await options.adapter
          .sendText(
            message.senderId,
            "Sorry, I hit a temporary snag processing that—could you try sending it again?",
            env
          )
          .catch(() => undefined);
      }
    }
  }
}

async function processSingleMessage(
  message: IncomingMessage,
  env: KinbrainEnv,
  adapter: MessagingAdapter,
  agent: KinbrainAgent,
  legacyExtractor: GraphExtractor | undefined,
  fileSkills: readonly FileParserSkill[],
  summarizer: ConversationSummarizer,
  memoryConsolidationThreshold: number,
  episodeIdleGapMs: number,
  publicBaseUrl: string,
  interimDelayMs: number,
  agentTimeoutMs?: number
): Promise<void> {
  const actorRoutingKey = message.actorId
    ? `${message.channel}:${message.actorId}`
    : undefined;
  const routing = await resolveRoutingMembership(
    env,
    message.routingKey,
    actorRoutingKey
  );

  if (!routing.allowed) {
    if (routing.reason === "revoked") {
      console.log(
        JSON.stringify({
          message: "revoked sender blocked",
          routingKey: message.routingKey,
          messageId: message.messageId,
        })
      );
      return;
    }

    // Unrouted user: ONLY allow one-time invite redemption (`/join <CODE>`) minted in the web admin console.
    const rawTrimmed = message.text?.trim() ?? "";
    if (!message.media && !message.buttonReply && rawTrimmed.startsWith("/")) {
      const [cmd, arg1] = rawTrimmed.split(/\s+/);
      const lowerCmd = cmd?.toLowerCase();

      if (lowerCmd === "/join") {
        const redeemed = await redeemInviteCode(env, arg1 ?? "", {
          routingKey: message.routingKey,
          senderName: message.senderName,
          actorId: message.actorId,
        });
        if (!redeemed.ok) {
          await adapter.sendText(message.senderId, redeemed.error, env);
          return;
        }
        const joinedStub = env.KINBRAIN_DO.get(
          env.KINBRAIN_DO.idFromName(redeemed.invite.familyId)
        );
        await joinedStub.registerRecipient({
          channel: message.channel,
          recipientId: message.senderId,
          name: message.senderName,
          role: redeemed.membership.role,
        });
        await joinedStub.recordAudit(
          message.senderName,
          "redeem_invite",
          message.routingKey,
          `role=${redeemed.membership.role} invitedBy=${redeemed.invite.createdBy}`
        );
        await adapter.sendText(
          message.senderId,
          `Welcome to ${resolveAppName(env)}, household "${redeemed.invite.familyId}" (${redeemed.membership.role})! You can now chat, ask questions, or drop files and voice notes here.`,
          env
        );
        return;
      }
    }

    console.log(
      JSON.stringify({
        message: "unrouted sender ignored",
        routingKey: message.routingKey,
        messageId: message.messageId,
      })
    );
    return;
  }

  const familyId = routing.record.familyId;
  const memberRole: MemberRole = routing.record.role;
  const actorRecipientId = message.actorId ?? message.senderId;
  const doId = env.KINBRAIN_DO.idFromName(familyId);
  const stub = env.KINBRAIN_DO.get(doId);

  // Keep recipient list & 07:30 AM daily briefing alarm fresh.
  await stub.registerRecipient({
    channel: message.channel,
    recipientId: message.senderId,
    name: message.senderName,
    role: memberRole,
  });

  // 0. 👎 mistake reports: recorded for review, never sent to the agent.
  if (message.reaction) {
    if (isThumbsDownReaction(message.reaction.emoji)) {
      await handleChatMistake(message, null, stub, adapter, env);
    }
    return;
  }
  // A caption counts too ("👎 see screenshot"); the attachment is not processed.
  const thumbsDown = !message.buttonReply ? parseThumbsDown(message.text ?? message.media?.caption) : null;
  if (thumbsDown) {
    await handleChatMistake(message, thumbsDown.comment, stub, adapter, env);
    return;
  }

  // 1. Handle interactive approval, undo, and pairing replies.
  if (message.buttonReply) {
    await handleButtonReply(
      message,
      stub,
      adapter,
      env,
      familyId,
      memberRole
    );
    return;
  }

  const rawText = message.text?.trim() ?? "";
  const [rawCmd, arg1, arg2] = rawText.split(/\s+/);
  const trimmedCmd = rawCmd?.toLowerCase();

  // 1a. Handle explicit slash commands (zero AI token cost).
  if (!message.media && trimmedCmd?.startsWith("/")) {
    if (trimmedCmd === "/new") {
      const resolved = await stub.resolveEpisode({
        channel: message.channel,
        senderId: message.senderId,
        threadId: message.threadId,
        timestampIso: message.timestamp,
        idleGapMs: episodeIdleGapMs,
        forceNew: true,
      });

      if (resolved.staleEpisodeId) {
        const { result: closed, interimMsgId } = await runWithInterimStatus(
          adapter,
          message.senderId,
          env,
          interimDelayMs,
          "⏳ Summarizing your chat...",
          () =>
            consolidateAndCloseEpisode(
              stub,
              resolved.staleEpisodeId!,
              summarizer,
              env,
              message.timestamp,
              message.senderName,
              actorRecipientId
            )
        );
        if (closed && closed.episode.summary) {
          await deliverTextOrReplaceInterim(
            adapter,
            message.senderId,
            `Started a fresh conversation. Archived previous episode "${closed.episode.title ?? "Prior chat"}" (${closed.factsLoaded} durable fact(s) loaded):\n\n${closed.episode.summary}`,
            env,
            interimMsgId
          );
          if (closed.stagedMissedSchedules) {
            await adapter.sendInteractiveButtons(
              message.senderId,
              closed.stagedMissedSchedules.payload.summary,
              [
                {
                  id: `${CONFIRM_PREFIX}${closed.stagedMissedSchedules.id}`,
                  title: "Confirm",
                },
                {
                  id: `${IGNORE_PREFIX}${closed.stagedMissedSchedules.id}`,
                  title: "Ignore",
                },
              ],
              env
            );
          }
          return;
        }
        if (interimMsgId) {
          await deliverTextOrReplaceInterim(
            adapter,
            message.senderId,
            "Started a fresh conversation episode. What's on your mind?",
            env,
            interimMsgId
          );
          return;
        }
      }

      await adapter.sendText(
        message.senderId,
        "Started a fresh conversation episode. What's on your mind?",
        env
      );
      return;
    }

    if (trimmedCmd === "/summarize" || trimmedCmd === "/memory") {
      const context = await stub.getPreInterceptContext(message.timestamp);
      const { result: consolidated, interimMsgId } = await runWithInterimStatus(
        adapter,
        message.senderId,
        env,
        interimDelayMs,
        "⏳ Summarizing your chat...",
        () =>
          consolidateConversationMemory(
            stub,
            summarizer,
            env,
            context,
            message.timestamp,
            message.senderName,
            actorRecipientId
          )
      );
      if (consolidated) {
        await deliverTextOrReplaceInterim(
          adapter,
          message.senderId,
          `Memory updated (${consolidated.summary.message_count} messages summarized, ${consolidated.factsLoaded} durable fact(s) loaded):\n\n${consolidated.summary.summary}`,
          env,
          interimMsgId
        );
        if (consolidated.stagedMissedSchedules) {
          await adapter.sendInteractiveButtons(
            message.senderId,
            consolidated.stagedMissedSchedules.payload.summary,
            [
              {
                id: `${CONFIRM_PREFIX}${consolidated.stagedMissedSchedules.id}`,
                title: "Confirm",
              },
              {
                id: `${IGNORE_PREFIX}${consolidated.stagedMissedSchedules.id}`,
                title: "Ignore",
              },
            ],
            env
          );
        }
        return;
      }

      const latest = (await stub.getMemorySummaries(1))[0];
      await deliverTextOrReplaceInterim(
        adapter,
        message.senderId,
        latest
          ? `No new messages to summarize yet. Latest memory:\n\n${latest.summary}`
          : "Nothing to summarize yet — chat with me first and I'll remember!",
        env,
        interimMsgId
      );
      return;
    }

    // Control-plane & security settings are disabled over chat to minimize attack surface.
    if (
      trimmedCmd === "/invite" ||
      trimmedCmd === "/pair" ||
      trimmedCmd === "/approve-pair" ||
      trimmedCmd === "/approve_pair" ||
      trimmedCmd === "/mode" ||
      trimmedCmd === "/hygiene" ||
      trimmedCmd === "/email" ||
      trimmedCmd === "/mcp" ||
      trimmedCmd === "/ai"
    ) {
      await adapter.sendText(
        message.senderId,
        `For security, \`${trimmedCmd}\` is disabled in chat. Manage household settings, invites, email rules, calendar feeds, MCP tokens, AI providers, and encryption keys in the web Admin Console (\`/admin\`).`,
        env
      );
      return;
    }

    if (trimmedCmd === "/profile") {
      const hh = await stub.getProfile("household");
      const mem = await stub.getProfile(`member:${message.senderId}`);
      const sections: string[] = [];
      if (hh?.content) {
        sections.push(`Household Profile (v${hh.version}):\n${hh.content}`);
      }
      if (mem?.content) {
        sections.push(`Your Profile (v${mem.version}):\n${mem.content}`);
      }
      await adapter.sendText(
        message.senderId,
        sections.length > 0
          ? sections.join("\n\n")
          : "No living household profile yet—it builds automatically as episodes close, or tell me facts you want remembered!",
        env
      );
      return;
    }

    if (trimmedCmd === "/playbooks") {
      const playbooks = await stub.listPlaybooks(20);
      if (playbooks.length === 0) {
        await adapter.sendText(
          message.senderId,
          "No saved household playbooks yet. Ask me to save a checklist anytime (e.g. 'Save a weekend dog-trip packing playbook').",
          env
        );
        return;
      }
      const list = playbooks
        .map(
          (p) =>
            `- ${p.title} (${p.slug}, v${p.version}, used ${p.use_count}x)`
        )
        .join("\n");
      await adapter.sendText(
        message.senderId,
        `Saved Household Playbooks:\n${list}`,
        env
      );
      return;
    }

    if (trimmedCmd === "/today") {
      const [cfg, todayGuard] = await Promise.all([
        stub.getHouseholdConfig(),
        stub.guardCheck({
          nowMs: Date.now(),
          defaultDailyAllowance: parseAllowance(env.AI_DAILY_TOKEN_ALLOWANCE),
        }),
      ]);
      const rec = cfg.recipients.find(
        (r) => r.recipientId === actorRecipientId
      );
      const briefing = await stub.buildDailyBriefing(
        message.timestamp,
        {
          name: message.senderName,
          ...(rec?.personId ? { personId: rec.personId } : {}),
        },
        { headsUp: todayGuard.decision === "allow" ? "ai" : "rules" }
      );
      await adapter.sendText(message.senderId, briefing, env);
      return;
    }

    if (trimmedCmd === "/todo") {
      const config = await stub.getHouseholdConfig();
      const tz = config.timezone || env.DEFAULT_TIMEZONE || "Europe/London";
      const todayLocal = getLocalYmd(message.timestamp, tz);
      const actorPerson = await resolveActorPerson(
        stub,
        actorRecipientId,
        message.senderName
      );
      const sub = arg1?.toLowerCase();

      if (!sub || sub === "mine") {
        const rendered = await buildTodoListView(
          stub,
          "m",
          actorPerson,
          todayLocal
        );
        if (rendered.buttons.length > 0) {
          await adapter.sendInteractiveButtons(
            message.senderId,
            rendered.body,
            rendered.buttons,
            env
          );
        } else {
          await adapter.sendText(message.senderId, rendered.body, env);
        }
        return;
      }

      if (sub === "shared") {
        const rendered = await buildTodoListView(
          stub,
          "s",
          actorPerson,
          todayLocal
        );
        if (rendered.buttons.length > 0) {
          await adapter.sendInteractiveButtons(
            message.senderId,
            rendered.body,
            rendered.buttons,
            env
          );
        } else {
          await adapter.sendText(message.senderId, rendered.body, env);
        }
        return;
      }

      if (sub === "all") {
        const rendered = await buildTodoListView(
          stub,
          "a",
          actorPerson,
          todayLocal
        );
        if (rendered.buttons.length > 0) {
          await adapter.sendInteractiveButtons(
            message.senderId,
            rendered.body,
            rendered.buttons,
            env
          );
        } else {
          await adapter.sendText(message.senderId, rendered.body, env);
        }
        return;
      }

      if (sub === "done") {
        const nowMs = Date.parse(message.timestamp) || Date.now();
        const sinceIso = new Date(
          nowMs - 14 * 24 * 60 * 60 * 1000
        ).toISOString();
        const completions = await stub.listTodoCompletions({
          sinceIso,
          limit: 30,
        });
        await adapter.sendText(
          message.senderId,
          formatTodoDoneMessage(completions, message.timestamp),
          env
        );
        return;
      }

      if (sub === "add") {
        const addBody = rawText.replace(/^\/todo\s+add\b/i, "").trim();
        if (!addBody) {
          await adapter.sendText(
            message.senderId,
            "Usage: `/todo add [shared | <name>:] <title>`\nExamples:\n- `/todo add Buy stamps`\n- `/todo add shared: Book window cleaner`\n- `/todo add Poppy: Call the dentist`",
            env
          );
          return;
        }

        let assigneePersonId: string | null = actorPerson?.id ?? null;
        let assigneeDisplay = actorPerson
          ? actorPerson.label.split(" ")[0]!
          : "Shared";
        let title = addBody;

        const sharedPrefixMatch = addBody.match(/^shared(?::|\s+)\s*(.+)$/i);
        const namedPrefixMatch = !sharedPrefixMatch
          ? addBody.match(/^(\p{L}[\p{L}\s'-]{0,30}):\s*(.+)$/u)
          : null;

        if (sharedPrefixMatch) {
          assigneePersonId = null;
          assigneeDisplay = "Shared";
          title = sharedPrefixMatch[1]!.trim();
        } else if (namedPrefixMatch) {
          const targetName = namedPrefixMatch[1]!.trim();
          const lowerTarget = targetName.toLowerCase();
          title = namedPrefixMatch[2]!.trim();

          if (lowerTarget === "shared" || lowerTarget === "household") {
            assigneePersonId = null;
            assigneeDisplay = "Shared";
          } else if (lowerTarget === "me" || lowerTarget === "mine") {
            assigneePersonId = actorPerson?.id ?? null;
            assigneeDisplay = actorPerson
              ? actorPerson.label.split(" ")[0]!
              : "Shared";
          } else {
            const targetPerson = await stub.resolvePersonByNameOrId({
              name: targetName,
            });
            if (!targetPerson) {
              await adapter.sendText(
                message.senderId,
                `I couldn't find a household member named "${targetName}". Try \`/todo add shared: ${title}\` or use an existing member's name.`,
                env
              );
              return;
            }
            assigneePersonId = targetPerson.id;
            assigneeDisplay = targetPerson.label.split(" ")[0] ?? targetPerson.label;
          }
        }

        if (!title) {
          await adapter.sendText(
            message.senderId,
            "Please include a TODO title, e.g. `/todo add Buy stamps`.",
            env
          );
          return;
        }

        const todoOp: TodoProposalOp = {
          op: "upsert",
          title,
          assignee_person_id: assigneePersonId,
        };
        const summaryText =
          assigneePersonId === null
            ? `Added shared TODO: "${title}"`
            : assigneePersonId === actorPerson?.id
              ? `Added to your TODOs: "${title}"`
              : `Added TODO for ${assigneeDisplay}: "${title}"`;

        const approvalMode = config.approvalMode ?? "smart";
        if (approvalMode === "strict") {
          const staged = await stub.stageAction(message.senderName, {
            summary: `Add TODO${assigneePersonId ? ` for ${assigneeDisplay}` : " (Shared)"}: "${title}"?`,
            stakes: "high",
            reason: "Strict approval mode requires confirmation for TODOs",
            nodes: [],
            edges: [],
            todoProposals: [todoOp],
            sourceMessageId: message.messageId,
            senderId: actorRecipientId,
            senderName: message.senderName,
          });
          await adapter.sendInteractiveButtons(
            message.senderId,
            staged.payload.summary,
            [
              { id: `${CONFIRM_PREFIX}${staged.id}`, title: "Confirm" },
              { id: `${IGNORE_PREFIX}${staged.id}`, title: "Ignore" },
            ],
            env
          );
          return;
        }

        const commitRes = await stub.commitTodosWithUndo({
          summary: summaryText,
          ops: [todoOp],
          actorName: message.senderName,
          actorPersonId: actorPerson?.id ?? null,
          sourceMsgId: message.messageId,
          nowIso: message.timestamp,
          deduplicate: true,
        });

        if (!commitRes.ok) {
          await adapter.sendText(
            message.senderId,
            commitRes.error ?? "Could not add that TODO.",
            env
          );
          return;
        }

        if (
          commitRes.todos.length === 0 &&
          commitRes.skippedDuplicates.length > 0
        ) {
          await adapter.sendText(
            message.senderId,
            `Already on the list: "${commitRes.skippedDuplicates[0]!.title}" (${commitRes.skippedDuplicates[0]!.reason}).`,
            env
          );
          return;
        }

        await adapter.sendInteractiveButtons(
          message.senderId,
          `✅ ${summaryText}`,
          [{ id: `${UNDO_PREFIX}${commitRes.mutationId}`, title: "Undo" }],
          env
        );

        await deliverTodoHeadsUps(
          stub,
          commitRes.headsUps,
          actorRecipientId,
          env,
          channelAdaptersFor(message.channel, adapter)
        );
        return;
      }

      // `/todo <name>` — view open TODOs for a specific household member
      const nameQuery = rawText.replace(/^\/todo\b/i, "").trim();
      const targetPerson = await stub.resolvePersonByNameOrId({
        name: nameQuery,
      });
      if (!targetPerson) {
        await adapter.sendText(
          message.senderId,
          `I couldn't find a household member matching "${nameQuery}". Try \`/todo\`, \`/todo all\`, \`/todo shared\`, \`/todo done\`, or \`/todo add ...\`.`,
          env
        );
        return;
      }
      const personTodos = await stub.listTodos({
        scope: "person",
        assigneePersonId: targetPerson.id,
        status: "open",
      });
      const rendered = formatTodoListMessage({
        heading: `${targetPerson.label}'s TODOs`,
        todayLocal,
        sections: [{ title: `${targetPerson.label}'s TODOs`, items: personTodos }],
        emptyText: `No open TODOs for ${targetPerson.label}.`,
      });
      await adapter.sendText(message.senderId, rendered.body, env);
      return;
    }

    if (trimmedCmd === "/shop") {
      const sub = arg1?.toLowerCase();

      if (!sub) {
        const { open } = await stub.listShopping({
          status: "open",
          historyLimit: 0,
        });
        await adapter.sendText(
          message.senderId,
          formatShoppingListMessage(open),
          env
        );
        return;
      }

      if (sub === "add") {
        const addBody = rawText.replace(/^\/shop\s+add\b/i, "").trim();
        const names = addBody
          .split(",")
          .map((s) => s.trim())
          .filter((s) => s.length > 0);
        if (names.length === 0) {
          await adapter.sendText(
            message.senderId,
            "Usage: `/shop add <item>[, <item2>...]`\nExamples:\n- `/shop add Whole milk`\n- `/shop add Whole milk, Apples, Bread`",
            env
          );
          return;
        }

        const batch = await stub.applyShoppingOps(
          names.map((name) => ({ op: "add" as const, name })),
          {
            actor: message.senderName,
            sourceMsgId: message.messageId,
            nowIso: message.timestamp,
          }
        );

        const addedNames = [...batch.added, ...batch.reopened].map(
          (i) => i.name
        );
        const updatedNames = batch.updated.map((i) => i.name);
        if (addedNames.length > 0 || updatedNames.length > 0) {
          await stub
            .recordAudit(
              message.senderName,
              "shop_add",
              null,
              [...addedNames, ...updatedNames].join(", ")
            )
            .catch(() => undefined);
        }

        const parts: string[] = [];
        if (addedNames.length > 0) {
          parts.push(`🛒 Added to shopping list: ${addedNames.join(", ")}`);
        }
        if (updatedNames.length > 0) {
          parts.push(`Already on list: ${updatedNames.join(", ")}`);
        }
        if (batch.notFound.length > 0) {
          parts.push(`Skipped invalid item(s): ${batch.notFound.join(", ")}`);
        }
        await adapter.sendText(
          message.senderId,
          parts.join("\n") || "Could not add any items.",
          env
        );
        return;
      }

      if (sub === "bought" || sub === "done") {
        const targetBody = rawText
          .replace(/^\/shop\s+(?:bought|done)\b/i, "")
          .trim();
        const names = targetBody
          .split(",")
          .map((s) => s.trim())
          .filter((s) => s.length > 0);
        if (names.length === 0) {
          await adapter.sendText(
            message.senderId,
            "Usage: `/shop bought <item>` (or `/shop done <item>`)",
            env
          );
          return;
        }

        const batch = await stub.applyShoppingOps(
          names.map((name) => ({ op: "buy" as const, name })),
          {
            actor: message.senderName,
            sourceMsgId: message.messageId,
            nowIso: message.timestamp,
          }
        );

        if (batch.bought.length > 0) {
          await stub
            .recordAudit(
              message.senderName,
              "shop_bought",
              null,
              batch.bought.map((i) => i.name).join(", ")
            )
            .catch(() => undefined);
        }

        const parts: string[] = [];
        if (batch.bought.length > 0) {
          parts.push(
            `✓ Checked off: ${batch.bought.map((i) => i.name).join(", ")}`
          );
        }
        if (batch.notFound.length > 0) {
          parts.push(
            `Not found on the open shopping list: ${batch.notFound.join(", ")}`
          );
        }
        await adapter.sendText(
          message.senderId,
          parts.join("\n") || "Nothing matched on the open shopping list.",
          env
        );
        return;
      }

      if (sub === "clear") {
        const { deletedCount } = await stub.clearBoughtShoppingItems();
        if (deletedCount === 0) {
          await adapter.sendText(
            message.senderId,
            "Nothing to clear — there are no bought items on the shopping list.",
            env
          );
          return;
        }
        await stub
          .recordAudit(
            message.senderName,
            "shop_clear",
            null,
            `Cleared ${deletedCount} bought item(s)`
          )
          .catch(() => undefined);
        await adapter.sendText(
          message.senderId,
          `🧹 Cleared ${deletedCount} bought item${deletedCount === 1 ? "" : "s"} from the shopping list.`,
          env
        );
        return;
      }

      await adapter.sendText(
        message.senderId,
        "Usage:\n- `/shop` — View the open shopping list\n- `/shop add <item>[, <item2>...]` — Add item(s)\n- `/shop bought <item>` (or `/shop done <item>`) — Tick off item(s)\n- `/shop clear` — Clear bought items",
        env
      );
      return;
    }

    if (trimmedCmd === "/remind") {
      const config = await stub.getHouseholdConfig();
      const tz = config.timezone || env.DEFAULT_TIMEZONE || "Europe/London";
      const nowMs = Date.parse(message.timestamp) || Date.now();
      const actorPerson = await resolveActorPerson(
        stub,
        actorRecipientId,
        message.senderName
      );
      const rawBody = rawText.replace(/^\/remind\b/i, "").trim();

      if (!rawBody) {
        const reminders = await stub.listReminders({ status: "upcoming" });
        const people = await stub.listNodes("Person");
        const labels = new Map(people.map((p) => [p.id, p.label]));
        const text = formatReminderList(
          reminders,
          tz,
          nowMs,
          (id) => labels.get(id) ?? id.replace(/^person:/, "")
        );
        await adapter.sendText(message.senderId, text, env);
        return;
      }

      const sub = arg1?.toLowerCase();
      if (sub === "done" || sub === "complete") {
        const query = rawBody.replace(/^(?:done|complete)\b/i, "").trim();
        if (!query) {
          await adapter.sendText(
            message.senderId,
            "Usage: `/remind done <title>`",
            env
          );
          return;
        }
        const res = await stub.applyReminderOps([{ op: "done", title: query }], {
          actorName: message.senderName,
          actorPersonId: actorPerson?.id ?? null,
          nowIso: message.timestamp,
        });
        const done = res.completed[0];
        if (!done) {
          await adapter.sendText(
            message.senderId,
            `Couldn't find an upcoming reminder matching "${query}".`,
            env
          );
          return;
        }
        const nextNote =
          done.rrule && done.status === "scheduled"
            ? ` (next: ${formatReminderWhen(done.fire_at_ms, done.timezone || tz, nowMs)})`
            : "";
        await adapter.sendText(
          message.senderId,
          `✅ Done: ${done.title}${nextNote}`,
          env
        );
        return;
      }

      if (sub === "cancel" || sub === "delete" || sub === "remove") {
        const query = rawBody.replace(/^(?:cancel|delete|remove)\b/i, "").trim();
        if (!query) {
          await adapter.sendText(
            message.senderId,
            "Usage: `/remind cancel <title>`",
            env
          );
          return;
        }
        const res = await stub.applyReminderOps(
          [{ op: "cancel", title: query }],
          {
            actorName: message.senderName,
            actorPersonId: actorPerson?.id ?? null,
            nowIso: message.timestamp,
          }
        );
        const cancelled = res.cancelled[0];
        if (!cancelled) {
          await adapter.sendText(
            message.senderId,
            `Couldn't find a reminder matching "${query}".`,
            env
          );
          return;
        }
        await adapter.sendText(
          message.senderId,
          `🗑️ Cancelled reminder: ${cancelled.title}`,
          env
        );
        return;
      }

      const parsed = parseQuickRemindArgs(rawBody, nowMs, tz);
      if (!parsed) {
        await adapter.sendText(
          message.senderId,
          "Usage:\n- `/remind` — View upcoming reminders\n- `/remind in 30m Check the oven` — Quick relative reminder\n- `/remind 20:00 Pay school trip` — Quick timed reminder\n- `/remind tomorrow 9am Call vet` — Reminder for tomorrow\n- `/remind done <title>` / `/remind cancel <title>`",
          env
        );
        return;
      }

      const created = await stub.createReminder({
        title: parsed.title,
        in_minutes: parsed.in_minutes,
        local_date: parsed.local_date,
        local_time: parsed.local_time,
        recipient_person_id: actorPerson?.id ?? null,
        actorName: message.senderName,
        actorPersonId: actorPerson?.id ?? null,
        nowIso: message.timestamp,
      });
      if (!created.ok) {
        await adapter.sendText(message.senderId, `⚠️ ${created.error}`, env);
        return;
      }
      const when = formatReminderWhen(
        created.reminder.fire_at_ms,
        created.reminder.timezone || tz,
        nowMs
      );
      await adapter.sendText(
        message.senderId,
        `⏰ Reminder set for ${when}: ${created.reminder.title}`,
        env
      );
      return;
    }

    if (trimmedCmd === "/calendar") {
      const sub = arg1?.toLowerCase();
      if (sub === "link" || sub === "revoke") {
        await adapter.sendText(
          message.senderId,
          "For security, minting or revoking `.ics` calendar subscription links is disabled in chat. Manage calendar feeds in the web Admin Console (`/admin`).",
          env
        );
        return;
      }

      // Read-only `/calendar`: next 7 days at a glance (0 AI tokens)
      const nowMs = Date.parse(message.timestamp) || Date.now();
      const fromDate = new Date(nowMs).toISOString().slice(0, 10);
      const toDate = new Date(nowMs + 7 * 24 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 10);
      const occs = await stub.listCalendarOccurrences({
        from: fromDate,
        to: toDate,
        includeCancelled: false,
      });

      const lines: string[] = [
        `**${resolveAppName(env)} Calendar (${fromDate} → ${toDate})**`,
      ];
      if (occs.length === 0) {
        lines.push("Nothing scheduled for the next 7 days.");
      } else {
        for (const occ of occs.slice(0, 15)) {
          const when = occ.all_day
            ? occ.end_at && occ.end_at !== occ.start_at
              ? `${occ.start_at}..${occ.end_at} (all-day)`
              : `${occ.start_at} (all-day)`
            : occ.start_at;
          const kindTag = occ.kind === "deadline" ? " [Deadline]" : occ.kind === "routine" ? " [Routine]" : "";
          const loc = occ.location ? ` @ ${occ.location}` : "";
          lines.push(`- ${occ.title}${kindTag} — ${when}${loc}`);
        }
      }
      await adapter.sendText(message.senderId, lines.join("\n"), env);
      return;
    }

    if (trimmedCmd === "/pending") {
      // Re-sends the cards still waiting for an answer, with their buttons.
      const pending = await stub.listPendingStagedActions(5);
      if (pending.length === 0) {
        await adapter.sendText(message.senderId, "Nothing's waiting for you.", env);
        return;
      }
      for (const staged of pending) {
        await adapter.sendInteractiveButtons(
          message.senderId,
          staged.payload.summary,
          [
            { id: `${CONFIRM_PREFIX}${staged.id}`, title: "Confirm" },
            { id: `${IGNORE_PREFIX}${staged.id}`, title: "Ignore" },
          ],
          env
        );
      }
      return;
    }

    if (trimmedCmd === "/tidy") {
      const rl = await stub.checkRateLimit(Date.now());
      if (!rl.allowed) {
        await adapter.sendText(message.senderId, "Too many requests this hour; try /tidy again shortly.", env);
        return;
      }
      try {
        await stub.tidyUp({
          nowIso: message.timestamp,
          mode: "queue",
          proposedBy: message.senderName ?? "tidy-up",
        });
        const { waiting } = await stub.tidySummary(message.timestamp);
        const base = env.PUBLIC_BASE_URL?.replace(/\/+$/, "") || "http://localhost:8787";
        await adapter.sendText(message.senderId, describeTidyQueueForChat(waiting, `${base}/app/`), env);
      } catch (error) {
        console.error(
          JSON.stringify({
            message: "graph gardener failed",
            error: error instanceof Error ? error.message : String(error),
          })
        );
        await adapter.sendText(message.senderId, "Sorry, I couldn't tidy up just now. Please try again later.", env);
      }
      return;
    }

    if (trimmedCmd === "/help" || trimmedCmd === "/start") {
      const helpLines = [
        `**${resolveAppName(env)} — Your Family Second Brain**`,
        "Send text, voice notes, photos, PDFs, `.ics` invites, or spreadsheets anytime.",
        "",
        "**Commands:**",
        "- `/today` — Your personalized daily briefing & agenda",
        "- `/todo [all | shared | <name> | done | add [shared|<name>:] <title>]` — View & check off personal or household TODOs",
        "- `/remind [in 30m <text> | 20:00 <text> | done <text> | cancel <text>]` — View & set timed reminders",
        "- `/shop [add <items> | bought <item> | clear]` — View & update the household shopping list",
        "- `/calendar` — Next 7 days household schedule (read-only)",
        "- `/new` — Archive current chat episode & start fresh",
        "- `/summarize` — Consolidate recent chat into long-term memory",
        "- `/profile` — View living household & member profiles",
        "- `/playbooks` — List saved household playbooks & checklists",
        `- \`/tidy\` — ${resolveAppName(env)} joins up the people, places & details it has picked up (it also does this on its own)`,
        "- `/pending` — Show anything still waiting for your Confirm",
        "- `/help` — Show this command reference",
        "",
        "Household security, invites, calendar feed links, email allowlists, MCP tokens, and encryption keys are managed exclusively in the web Admin Console (`/admin`).",
      ];
      await adapter.sendText(message.senderId, helpLines.join("\n"), env);
      return;
    }
  }

  // Per-household sliding-window rate limit (prevents runaway API spend).
  const rl = await stub.checkRateLimit(Date.now());
  if (!rl.allowed) {
    await adapter.sendText(
      message.senderId,
      `You've hit the hourly message limit (${rl.limit}/hr) for this household. Please try again shortly.`,
      env
    );
    return;
  }

  // Daily AI allowance and ops pause (guardrails). Commands above never reach here.
  const guard = await stub.guardCheck({
    nowMs: Date.now(),
    defaultDailyAllowance: parseAllowance(env.AI_DAILY_TOKEN_ALLOWANCE),
  });
  if (guard.decision !== "allow") {
    await adapter.sendText(
      message.senderId,
      guard.decision === "paused" ? PAUSED_REPLY : DAILY_LIMIT_REPLY_CHAT,
      env
    );
    return;
  }

  // Show typing indicator immediately while downloading media / thinking.
  await adapter.sendTyping?.(message.senderId, env, message.messageId);

  // 2. Persist incoming media attachments to R2, parse via file skills,
  //    and auto-archive the canonical Document node into the household graph.
  let mediaRef: MediaReference | undefined;
  let parsedFile: ParsedFileResult | undefined;
  if (message.media && adapter.downloadMedia) {
    const downloaded = await adapter.downloadMedia(message.media.mediaId, env);
    if (downloaded) {
      const originalFilename =
        message.media.filename ??
        downloaded.filename ??
        `${message.media.kind}-${message.media.mediaId}`;
      const safeName = sanitizeFilename(originalFilename);
      const mimeType = resolveBestMimeType(
        message.media.mimeType,
        downloaded.mimeType
      );
      const datePrefix = message.timestamp.slice(0, 10);
      const r2Key = `${familyId}/${datePrefix}/${message.messageId}-${safeName}`;

      const { dekVersion } = await putEncryptedHouseholdObject(env, {
        familyId,
        r2Key,
        data: downloaded.data,
        actor: message.senderName,
      });

      parsedFile = await parseFileWithSkills(
        {
          r2Key,
          data: downloaded.data,
          mimeType,
          filename: originalFilename,
          kind: message.media.kind,
          messageId: message.messageId,
          caption: message.media.caption ?? message.text,
          senderName: message.senderName,
          timestamp: message.timestamp,
        },
        fileSkills
      );

      if (parsedFile.skillName === "audio-transcribe" || parsedFile.skillName === "pdf-document") {
        const aiConfig = await stub.getPublicAiConfig();
        parsedFile = await maybeTranscribeAudioOnEdge(
          parsedFile,
          downloaded.data,
          aiConfig.provider,
          env
        );
        parsedFile = await maybeExtractPdfTextOnEdge(
          parsedFile,
          downloaded.data,
          aiConfig.provider,
          aiConfig.baseUrl
        );
      }

      // Hybrid commit: auto-archive the Document node immediately so the file
      // is always indexed in the second brain even if extracted events are ignored.
      await stub.commitMutation({
        nodes: [
          {
            id: parsedFile.documentNodeId,
            type: "Document",
            label: parsedFile.documentLabel,
            props: {
              ...parsedFile.documentProps,
              dek_version: dekVersion,
            },
            source_msg_id: message.messageId,
          },
        ],
        edges: [],
        sourceMsgId: message.messageId,
      });

      mediaRef = {
        r2Key,
        mimeType,
        filename: originalFilename,
        kind: message.media.kind,
      };
    }
  }

  if (!message.text?.trim() && !mediaRef) {
    return;
  }

  // 3. Resolve conversation episode (starts a new episode after idle gap &
  //    consolidates the previous idle episode cleanly).
  const episodeRes = await stub.resolveEpisode({
    channel: message.channel,
    senderId: message.senderId,
    threadId: message.threadId,
    replyToMessageId: message.replyToMessageId,
    timestampIso: message.timestamp,
    idleGapMs: episodeIdleGapMs,
  });
  const activeEpisodeId = episodeRes.episode.id;

  if (episodeRes.staleEpisodeId) {
    try {
      const wrapped = await consolidateAndCloseEpisode(
        stub,
        episodeRes.staleEpisodeId,
        summarizer,
        env,
        message.timestamp,
        message.senderName,
        actorRecipientId
      );
      if (wrapped?.stagedMissedSchedules) {
        await adapter.sendInteractiveButtons(
          message.senderId,
          wrapped.stagedMissedSchedules.payload.summary,
          [
            { id: `${CONFIRM_PREFIX}${wrapped.stagedMissedSchedules.id}`, title: "Confirm" },
            { id: `${IGNORE_PREFIX}${wrapped.stagedMissedSchedules.id}`, title: "Ignore" },
          ],
          env
        );
      }
    } catch (error) {
      console.error(
        JSON.stringify({
          message: "stale episode consolidation failed",
          staleEpisodeId: episodeRes.staleEpisodeId,
          error: error instanceof Error ? error.message : String(error),
        })
      );
    }
  }

  const nowMs = Date.parse(message.timestamp) || Date.now();
  await stub.scheduleEpisodeIdleCheck(nowMs + episodeIdleGapMs);

  // 3b. Default v2/v3 path: Agentic Graph Shell with lean working memory.
  if (!legacyExtractor) {
    const workingMemory = await stub.getWorkingMemoryContext(
      activeEpisodeId,
      message.replyToMessageId,
      actorRecipientId
    );

    const userTurnText = buildLoggedUserText(message.text, parsedFile);
    if (userTurnText) {
      await stub.recordMessage({
        id: message.messageId,
        channel: message.channel,
        senderId: message.senderId,
        senderName: message.senderName,
        role: "user",
        text: userTurnText,
        createdAt: message.timestamp,
        episodeId: activeEpisodeId,
        replyToMsgId: message.replyToMessageId ?? null,
      });
    }

    const trackSupersede = shouldTrackSupersede(message);
    const turnKey = trackSupersede ? activeTurnKey(message) : null;
    if (turnKey) {
      await stub.registerActiveTurn(turnKey, message.messageId);
    }

    // Send an interim progress status if the AI turn takes longer than `interimDelayMs`
    // (default 5s) and keep Telegram's typing indicator refreshed until the answer arrives.
    const { result: agentResult, interimMsgId } = await runWithInterimStatus(
      adapter,
      message.senderId,
      env,
      interimDelayMs,
      `⏳ Checking ${resolveAppName(env)}...`,
      () =>
        agent.run(
          {
            familyId,
            stub,
            messageId: message.messageId,
            senderId: message.senderId,
            actorId: actorRecipientId,
            senderName: message.senderName,
            timestamp: message.timestamp,
            text: message.text,
            mediaRef,
            parsedFile,
            workingMemory,
            fileSkills,
            ...(agentTimeoutMs !== undefined ? { agentTimeoutMs } : {}),
          },
          env
        ),
      false
    );

    if (agentResult.trace?.usage) {
      await stub
        .recordAiUsage({ source: message.channel, usage: agentResult.trace.usage, nowMs: Date.now() })
        .catch(() => undefined);
    }

    try {
      await adapter.onAgentResult?.(message, agentResult, env);
    } catch (error) {
      console.error(
        JSON.stringify({
          message: "onAgentResult hook failed",
          error: error instanceof Error ? error.message : String(error),
        })
      );
    }

    if (
      turnKey &&
      shouldSuppressSupersededReply(agentResult) &&
      (await stub.isTurnSuperseded(turnKey, message.messageId))
    ) {
      if (interimMsgId && adapter.deleteMessage) {
        await adapter
          .deleteMessage(message.senderId, interimMsgId, env)
          .catch(() => undefined);
      }
      console.log(
        JSON.stringify({
          message: "agent reply suppressed: superseded mid-flight by newer message",
          channel: message.channel,
          messageId: message.messageId,
          turnKey,
        })
      );
      return;
    }

    if (agentResult.stagedProposals.length > 0) {
      if (interimMsgId && adapter.deleteMessage) {
        await adapter
          .deleteMessage(message.senderId, interimMsgId, env)
          .catch(() => undefined);
      }
      const recordedTexts: string[] = [];
      for (let i = 0; i < agentResult.stagedProposals.length; i++) {
        const proposal = agentResult.stagedProposals[i]!;
        const baseProposal = proposal.summary.trim() || agentResult.replyText;
        const proposalText =
          i === 0 &&
          parsedFile &&
          !baseProposal.toLowerCase().includes("archived")
            ? `Archived "${parsedFile.documentProps.filename}" to ${resolveAppName(env)}.\n\n${baseProposal}`
            : baseProposal;

        await adapter.sendInteractiveButtons(
          message.senderId,
          proposalText,
          [
            { id: `${CONFIRM_PREFIX}${proposal.staged.id}`, title: "Confirm" },
            { id: `${IGNORE_PREFIX}${proposal.staged.id}`, title: "Ignore" },
          ],
          env
        );
        recordedTexts.push(proposalText);
      }
      if (guard.warn) {
        await adapter.sendText(message.senderId, ALLOWANCE_WARNING, env);
        await stub.markAllowanceWarned(guard.day).catch(() => undefined);
      }

      await recordAssistantTurn(
        stub,
        message,
        recordedTexts.join("\n\n"),
        activeEpisodeId,
        resolveAppName(env)
      );
      await deliverTodoHeadsUps(
        stub,
        agentResult.todoHeadsUps,
        actorRecipientId,
        env,
        channelAdaptersFor(message.channel, adapter)
      );
      return;
    }

    const replyText = withAllowanceWarning(
      agentResult.replyText ||
        agentResult.committedLowStakes.map((c) => c.summary).join(" ").trim() ||
        (parsedFile
          ? `Archived "${parsedFile.documentLabel}" to ${resolveAppName(env)}.`
          : "Sorry, I'm having trouble answering that right now—try rephrasing or asking something else."),
      guard
    );

    const latestUndoId = [...agentResult.committedLowStakes]
      .reverse()
      .find((c) => Boolean(c.mutationId))?.mutationId;

    if (latestUndoId) {
      if (interimMsgId && adapter.deleteMessage) {
        await adapter
          .deleteMessage(message.senderId, interimMsgId, env)
          .catch(() => undefined);
      }
      await adapter.sendInteractiveButtons(
        message.senderId,
        replyText,
        [{ id: `${UNDO_PREFIX}${latestUndoId}`, title: "Undo" }],
        env
      );
    } else if (replyText) {
      await deliverTextOrReplaceInterim(
        adapter,
        message.senderId,
        replyText,
        env,
        interimMsgId
      );
    }

    if (replyText) {
      await recordAssistantTurn(stub, message, replyText, activeEpisodeId, resolveAppName(env));
    }
    if (guard.warn && replyText) {
      await stub.markAllowanceWarned(guard.day).catch(() => undefined);
    }
    await deliverTodoHeadsUps(
      stub,
      agentResult.todoHeadsUps,
      actorRecipientId,
      env,
      channelAdaptersFor(message.channel, adapter)
    );
    return;
  }

  // Legacy single-shot extractor path (kept for backwards-compatible tests).
  const context = await stub.getPreInterceptContext(message.timestamp);

  // Record incoming user turn in household conversation memory.
  const userTurnText = buildLoggedUserText(message.text, parsedFile);
  if (userTurnText) {
    await stub.recordMessage({
      id: message.messageId,
      channel: message.channel,
      senderId: message.senderId,
      senderName: message.senderName,
      role: "user",
      text: userTurnText,
      createdAt: message.timestamp,
      episodeId: activeEpisodeId,
      replyToMsgId: message.replyToMessageId ?? null,
    });
  }

  // 4. Structured extraction & conversational reply via legacy extractor.
  const extraction = await legacyExtractor.extract(
    {
      senderName: message.senderName,
      timestamp: message.timestamp,
      text: message.text,
      mediaRef,
      parsedFile,
      context,
    },
    env
  );

  if (
    !extraction.actionable ||
    (extraction.nodes.length === 0 && extraction.edges.length === 0)
  ) {
    const conversationalReply = extraction.reply?.trim();
    if (parsedFile) {
      const replyText =
        conversationalReply || `Archived "${parsedFile.documentLabel}" to ${resolveAppName(env)}.`;
      await adapter.sendText(message.senderId, replyText, env);
      await recordAssistantTurn(stub, message, replyText, activeEpisodeId, resolveAppName(env));
      await maybeAutoConsolidateMemory(
        stub,
        summarizer,
        env,
        memoryConsolidationThreshold,
        context
      );
      return;
    }

    if (conversationalReply) {
      await adapter.sendText(message.senderId, conversationalReply, env);
      await recordAssistantTurn(stub, message, conversationalReply, activeEpisodeId, resolveAppName(env));
      await maybeAutoConsolidateMemory(
        stub,
        summarizer,
        env,
        memoryConsolidationThreshold,
        context
      );
      return;
    }

    console.log(
      JSON.stringify({
        message: "non-actionable message skipped",
        familyId,
        messageId: message.messageId,
      })
    );
    await maybeAutoConsolidateMemory(
      stub,
      summarizer,
      env,
      memoryConsolidationThreshold,
      context
    );
    return;
  }

  const normalizedNodes = extraction.nodes.map((node) => ({
    id: node.id,
    type: node.type,
    label: node.label,
    props: attributesToRecord(node.attributes),
    source_msg_id: message.messageId,
  }));

  const normalizedEdges = extraction.edges.map((edge) => ({
    source_id: edge.source_id,
    target_id: edge.target_id,
    relation: edge.relation,
    props: attributesToRecord(edge.attributes),
  }));

  const effectiveStakes = resolveEffectiveStakes(
    extraction,
    message.text,
    parsedFile?.documentNodeId
  );

  // 5a. Low-stakes items (e.g. shopping list): auto-commit & confirm.
  if (effectiveStakes === "low") {
    await stub.commitMutation({
      nodes: normalizedNodes,
      edges: normalizedEdges,
      sourceMsgId: message.messageId,
    });

    const confirmationText =
      extraction.summary.trim() ||
      `Added to ${resolveAppName(env)}: ${normalizedNodes.map((n) => n.label).join(", ")}`;

    await adapter.sendText(message.senderId, confirmationText, env);
    await recordAssistantTurn(stub, message, confirmationText, activeEpisodeId, resolveAppName(env));
    await maybeAutoConsolidateMemory(
      stub,
      summarizer,
      env,
      memoryConsolidationThreshold,
      context
    );
    return;
  }

  // 5b. High-stakes items: stage in `staged_actions` & request Confirm / Ignore.
  const payload: StagedActionPayload = {
    summary: extraction.summary,
    stakes: "high",
    reason: extraction.reason,
    nodes: normalizedNodes,
    edges: normalizedEdges,
    sourceMessageId: message.messageId,
    senderId: message.senderId,
    senderName: message.senderName,
  };

  const staged = await stub.stageAction(message.senderName, payload);

  const baseProposalText =
    extraction.summary.trim() ||
    `Proposed update from ${message.senderName}: ${normalizedNodes
      .map((n) => n.label)
      .join(", ")}`;

  const proposalText =
    parsedFile && !baseProposalText.toLowerCase().includes("archived")
      ? `Archived "${parsedFile.documentProps.filename}" to ${resolveAppName(env)}.\n\n${baseProposalText}`
      : baseProposalText;

  await adapter.sendInteractiveButtons(
    message.senderId,
    proposalText,
    [
      { id: `${CONFIRM_PREFIX}${staged.id}`, title: "Confirm" },
      { id: `${IGNORE_PREFIX}${staged.id}`, title: "Ignore" },
    ],
    env
  );
  await recordAssistantTurn(stub, message, proposalText, activeEpisodeId, resolveAppName(env));
  await maybeAutoConsolidateMemory(
    stub,
    summarizer,
    env,
    memoryConsolidationThreshold,
    context
  );
}

function buildLoggedUserText(
  text?: string,
  parsedFile?: ParsedFileResult
): string {
  const trimmed = text?.trim() ?? "";
  if (parsedFile) {
    const tag = `[file: ${parsedFile.documentProps.filename} (${parsedFile.skillName})]`;
    return trimmed ? `${tag} ${trimmed}` : tag;
  }
  return trimmed;
}

async function recordAssistantTurn(
  stub: DurableObjectStub<import("./KinbrainDO").KinbrainDO>,
  message: IncomingMessage,
  text: string,
  episodeId: string | undefined,
  appName: string
): Promise<void> {
  const userMs = Date.parse(message.timestamp);
  const replyIso = Number.isFinite(userMs)
    ? new Date(userMs + 1).toISOString()
    : new Date().toISOString();

  await stub.recordMessage({
    id: `${message.messageId}:reply`,
    channel: message.channel,
    senderId: message.senderId,
    senderName: appName,
    role: "assistant",
    text,
    createdAt: replyIso,
    episodeId: episodeId ?? null,
  });
}

/** What /tidy did, in the family's words (never "graph"). */
export function describeTidyUp(t: {
  linksAdded: number;
  archived: number;
  expired: number;
  learned: { nodes: number; edges: number };
  questions: string[];
  stagedActions: unknown[];
}): string {
  const done: string[] = [];
  const learned = t.learned.nodes + t.learned.edges;
  if (learned > 0) done.push("joined up the people, places and details I'd only seen mentioned");
  if (t.linksAdded > 0) {
    done.push(`connected ${t.linksAdded === 1 ? "an entry" : `${t.linksAdded} entries`} in your calendar and to-dos to the people and places they mention`);
  }
  if (t.archived > 0) done.push(`put away ${t.archived} old past ${t.archived === 1 ? "entry" : "entries"}`);
  if (t.expired > 0) done.push(`cleared ${t.expired} old suggestion${t.expired === 1 ? "" : "s"} nobody answered`);
  const head =
    done.length > 0
      ? `Done. I ${done.length === 1 ? done[0] : `${done.slice(0, -1).join(", ")} and ${done[done.length - 1]}`}.`
      : "Everything's already in order.";
  const questions = t.questions.length
    ? `\n\nA few things I don't know yet:\n${t.questions.map((q) => `• ${q}`).join("\n")}`
    : "";
  return `${head}${questions}${t.stagedActions.length > 0 ? "\n\nJust need you to check:" : ""}`;
}

export async function consolidateAndCloseEpisode(
  stub: DurableObjectStub<import("./KinbrainDO").KinbrainDO>,
  episodeId: string,
  summarizer: ConversationSummarizer,
  env: KinbrainEnv,
  timestampIso: string,
  senderName = resolveAppName(env),
  senderId?: string
): Promise<{
  episode: Episode;
  factsLoaded: number;
  stagedMissedSchedules?: StagedAction;
} | null> {
  const messages = await stub.getEpisodeMessages(episodeId, 60);
  if (messages.length === 0) {
    const emptyClosed = await stub.closeEpisode(episodeId, {
      title: "Empty Session",
      summary: "",
      topics: [],
    });
    return emptyClosed ? { episode: emptyClosed, factsLoaded: 0 } : null;
  }

  const guard = await stub.guardCheck({
    nowMs: Date.now(),
    defaultDailyAllowance: parseAllowance(env.AI_DAILY_TOKEN_ALLOWANCE),
  });
  if (guard.decision !== "allow") {
    const closed = await stub.closeEpisode(episodeId, {
      title: "Prior chat",
      summary: "",
      topics: [],
    });
    return closed ? { episode: closed, factsLoaded: 0 } : null;
  }

  const context = await stub.getPreInterceptContext(timestampIso);
  const existingSummaries = await stub.getMemorySummaries(5);
  const existingProfile = await stub.getProfile("household");
  const storedAiConfig = await stub.getStoredAiConfig();
  const consolidated = await summarizer.consolidate(
    {
      existingSummaries,
      messages,
      context,
      existingHouseholdProfile: existingProfile?.content,
      storedAiConfig,
    },
    env
  );

  const closed = await stub.closeEpisode(episodeId, {
    title: consolidated.title,
    summary: consolidated.summary,
    topics: consolidated.topics,
  });
  const wrapped = await stub.applyConsolidation(consolidated, {
    sourceId: episodeId,
    nowIso: timestampIso,
    proposedBy: senderName,
    ...(senderId ? { senderId } : {}),
    senderName,
  });

  return closed
    ? { episode: closed, factsLoaded: wrapped.factsSaved, ...(wrapped.staged ? { stagedMissedSchedules: wrapped.staged } : {}) }
    : null;
}

async function consolidateConversationMemory(
  stub: DurableObjectStub<import("./KinbrainDO").KinbrainDO>,
  summarizer: ConversationSummarizer,
  env: KinbrainEnv,
  context: PreInterceptContext,
  timestampIso = new Date().toISOString(),
  senderName = resolveAppName(env),
  senderId?: string
): Promise<{
  summary: MemorySummary;
  factsLoaded: number;
  stagedMissedSchedules?: StagedAction;
} | null> {
  const unsummarized = await stub.getUnsummarizedMessages(40);
  if (unsummarized.length === 0) {
    return null;
  }

  const existingSummaries = await stub.getMemorySummaries(5);
  const existingProfile = await stub.getProfile("household");
  const storedAiConfig = await stub.getStoredAiConfig();
  const consolidated = await summarizer.consolidate(
    {
      existingSummaries,
      messages: unsummarized,
      context,
      existingHouseholdProfile: existingProfile?.content,
      storedAiConfig,
    },
    env
  );

  const first = unsummarized[0]!;
  const last = unsummarized[unsummarized.length - 1]!;
  const saved = await stub.saveMemorySummary({
    summary: consolidated.summary.trim(),
    messageIds: unsummarized.map((m) => m.id),
    fromTs: first.created_at,
    toTs: last.created_at,
  });

  const wrapped = await stub.applyConsolidation(consolidated, {
    sourceId: saved.id,
    nowIso: timestampIso,
    proposedBy: "memory-consolidator",
    ...(senderId ? { senderId } : {}),
    senderName,
  });

  return {
    summary: saved,
    factsLoaded: wrapped.factsSaved,
    ...(wrapped.staged ? { stagedMissedSchedules: wrapped.staged } : {}),
  };
}

async function maybeAutoConsolidateMemory(
  stub: DurableObjectStub<import("./KinbrainDO").KinbrainDO>,
  summarizer: ConversationSummarizer,
  env: KinbrainEnv,
  threshold: number,
  context: PreInterceptContext
): Promise<void> {
  if (threshold <= 0) return;
  try {
    const unsummarized = await stub.getUnsummarizedMessages(threshold);
    if (unsummarized.length < threshold) {
      return;
    }
    await consolidateConversationMemory(stub, summarizer, env, context);
  } catch (error) {
    console.error(
      JSON.stringify({
        message: "automatic conversation memory consolidation failed",
        error: error instanceof Error ? error.message : String(error),
      })
    );
  }
}

async function handleButtonReply(
  message: IncomingMessage,
  stub: DurableObjectStub<import("./KinbrainDO").KinbrainDO>,
  adapter: MessagingAdapter,
  env: KinbrainEnv,
  familyId: string,
  memberRole: MemberRole
): Promise<void> {
  const replyId = message.buttonReply?.id ?? "";
  const sourceMessageId = message.buttonReply?.sourceMessageId;
  const actorRecipientId = message.actorId ?? message.senderId;

  const respond = async (text: string) => {
    if (sourceMessageId && adapter.updateButtonMessage) {
      await adapter.updateButtonMessage(
        message.senderId,
        sourceMessageId,
        text,
        env
      );
      return;
    }
    await adapter.sendText(message.senderId, text, env);
  };

  if (replyId.startsWith(UNDO_PREFIX)) {
    const mutationId = replyId.slice(UNDO_PREFIX.length);
    const result = await stub.undoMutation(mutationId, message.senderName);
    if (result.status === "undone") {
      await respond(
        `↩️ Undone by ${message.senderName}: ${result.summary ?? "reverted"}`
      );
    } else if (result.status === "already_undone") {
      await respond("That update was already undone.");
    } else {
      await respond("Sorry, I couldn't find that recent change to undo.");
    }
    return;
  }

  if (
    replyId.startsWith(PAIR_APPROVE_ADMIN_PREFIX) ||
    replyId.startsWith(PAIR_APPROVE_MEMBER_PREFIX) ||
    replyId.startsWith(PAIR_REJECT_PREFIX)
  ) {
    await respond(
      "For security, pairing approvals are disabled in chat. Manage memberships and invites in the web Admin Console (/admin)."
    );
    return;
  }

  if (replyId.startsWith(REMINDER_DONE_PREFIX)) {
    const remId = replyId.slice(REMINDER_DONE_PREFIX.length).trim();
    const actorPerson = await resolveActorPerson(
      stub,
      actorRecipientId,
      message.senderName
    );
    const config = await stub.getHouseholdConfig();
    const tz = config.timezone || env.DEFAULT_TIMEZONE || "Europe/London";
    const nowMs = Date.parse(message.timestamp) || Date.now();
    const res = await stub.completeReminder(remId, {
      actorName: message.senderName,
      actorPersonId: actorPerson?.id ?? null,
      nowIso: message.timestamp,
    });
    if (!res.ok) {
      await respond("Couldn't find that reminder (it may have been removed).");
      return;
    }
    const r = res.reminder;
    const nextNote =
      r.rrule && r.status === "scheduled"
        ? ` (next: ${formatReminderWhen(r.fire_at_ms, r.timezone || tz, nowMs)})`
        : "";
    await respond(`✅ Done: ${r.title}${nextNote}`);
    return;
  }

  if (
    replyId.startsWith(REMINDER_SNOOZE_1H_PREFIX) ||
    replyId.startsWith(REMINDER_SNOOZE_TOMORROW_PREFIX)
  ) {
    const untilTomorrow = replyId.startsWith(REMINDER_SNOOZE_TOMORROW_PREFIX);
    const prefix = untilTomorrow
      ? REMINDER_SNOOZE_TOMORROW_PREFIX
      : REMINDER_SNOOZE_1H_PREFIX;
    const remId = replyId.slice(prefix.length).trim();
    const actorPerson = await resolveActorPerson(
      stub,
      actorRecipientId,
      message.senderName
    );
    const config = await stub.getHouseholdConfig();
    const tz = config.timezone || env.DEFAULT_TIMEZONE || "Europe/London";
    const nowMs = Date.parse(message.timestamp) || Date.now();
    const res = await stub.snoozeReminder(remId, {
      minutes: untilTomorrow ? undefined : 60,
      untilTomorrow,
      actorName: message.senderName,
      actorPersonId: actorPerson?.id ?? null,
      nowIso: message.timestamp,
    });
    if (!res.ok) {
      await respond("Couldn't find that reminder (it may have been removed).");
      return;
    }
    const when = formatReminderWhen(
      res.reminder.fire_at_ms,
      res.reminder.timezone || tz,
      nowMs
    );
    await respond(`⏰ Snoozed "${res.reminder.title}" until ${when}.`);
    return;
  }

  if (replyId.startsWith(TODO_DONE_PREFIX)) {
    const todoId = replyId.slice(TODO_DONE_PREFIX.length).trim();
    const actorPerson = await resolveActorPerson(
      stub,
      actorRecipientId,
      message.senderName
    );
    const res = await stub.applyTodoOps([{ op: "complete", id: todoId }], {
      actorName: message.senderName,
      actorPersonId: actorPerson?.id ?? null,
      nowIso: message.timestamp,
    });
    if (!res.ok) {
      await respond(
        res.error ?? "Couldn't find that TODO (it may have been removed)."
      );
      return;
    }
    const summary =
      res.completedSummaries[0] ?? `Done: ${res.todos[0]?.title ?? todoId}`;
    await respond(`✅ ${summary} (by ${message.senderName})`);
    return;
  }

  if (replyId.startsWith(TODO_DEL_PREFIX)) {
    const todoId = replyId.slice(TODO_DEL_PREFIX.length).trim();
    const actorPerson = await resolveActorPerson(
      stub,
      actorRecipientId,
      message.senderName
    );
    const res = await stub.applyTodoOps(
      [
        {
          op: "cancel",
          id: todoId,
          reason: `Removed via chat button by ${message.senderName}`,
        },
      ],
      {
        actorName: message.senderName,
        actorPersonId: actorPerson?.id ?? null,
        nowIso: message.timestamp,
      }
    );
    if (!res.ok) {
      await respond(res.error ?? "Couldn't find that TODO.");
      return;
    }
    const title = res.todos[0]?.title ?? todoId;
    await respond(`🗑️ Removed TODO: ${title} (by ${message.senderName})`);
    return;
  }

  if (replyId.startsWith(TODO_LIST_PREFIX)) {
    const rest = replyId.slice(TODO_LIST_PREFIX.length);
    const colonIdx = rest.indexOf(":");
    const rawView = colonIdx > 0 ? rest.slice(0, colonIdx) : "";
    const todoId = colonIdx > 0 ? rest.slice(colonIdx + 1).trim() : "";
    if (
      (rawView !== "m" && rawView !== "s" && rawView !== "a") ||
      !todoId
    ) {
      await respond("Invalid TODO action.");
      return;
    }
    const viewCode: TodoListViewCode = rawView;
    const actorPerson = await resolveActorPerson(
      stub,
      actorRecipientId,
      message.senderName
    );
    const res = await stub.applyTodoOps([{ op: "complete", id: todoId }], {
      actorName: message.senderName,
      actorPersonId: actorPerson?.id ?? null,
      nowIso: message.timestamp,
    });
    const banner = res.ok
      ? `✓ ${res.completedSummaries[0] ?? `Done: ${res.todos[0]?.title ?? todoId}`}`
      : `⚠️ ${res.error ?? "Couldn't complete that TODO."}`;

    const config = await stub.getHouseholdConfig();
    const tz = config.timezone || env.DEFAULT_TIMEZONE || "Europe/London";
    const todayLocal = getLocalYmd(message.timestamp, tz);
    const refreshed = await buildTodoListView(
      stub,
      viewCode,
      actorPerson,
      todayLocal
    );
    const nextBody = `${banner}\n\n${refreshed.body}`;

    if (sourceMessageId && adapter.updateButtonMessage) {
      await adapter.updateButtonMessage(
        message.senderId,
        sourceMessageId,
        nextBody,
        env,
        refreshed.buttons
      );
      return;
    }
    if (refreshed.buttons.length > 0) {
      await adapter.sendInteractiveButtons(
        message.senderId,
        nextBody,
        refreshed.buttons,
        env
      );
    } else {
      await adapter.sendText(message.senderId, nextBody, env);
    }
    return;
  }

  if (replyId.startsWith(CONFIRM_PREFIX)) {
    const actionId = replyId.slice(CONFIRM_PREFIX.length);
    let result: Awaited<ReturnType<typeof stub.confirmStagedAction>>;
    try {
      result = await stub.confirmStagedAction(actionId);
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      await respond(`⚠️ Couldn't confirm that proposal: ${errMsg}`);
      return;
    }
    if (result.status === "confirmed") {
      const summary = result.action?.payload.summary || "Update";
      await respond(
        `✅ Confirmed by ${message.senderName} and saved to ${resolveAppName(env)}:\n${summary}`
      );
      if (result.todoHeadsUps && result.todoHeadsUps.length > 0) {
        await deliverTodoHeadsUps(
          stub,
          result.todoHeadsUps,
          actorRecipientId,
          env,
          channelAdaptersFor(message.channel, adapter)
        );
      }
    } else if (result.status === "already_resolved") {
      const summary = result.action?.payload.summary || "";
      await respond(
        `Already ${result.action?.status ?? "processed"}${summary ? `:\n${summary}` : "."}`
      );
    } else {
      await respond("Sorry, I couldn't find that pending proposal.");
    }
    return;
  }

  if (replyId.startsWith(IGNORE_PREFIX)) {
    const actionId = replyId.slice(IGNORE_PREFIX.length);
    const result = await stub.ignoreStagedAction(actionId);
    if (result.status === "ignored") {
      const summary = result.action?.payload.summary || "";
      await respond(
        `❌ Ignored by ${message.senderName} — nothing was changed.${summary ? `\n(${summary})` : ""}`
      );
    } else if (result.status === "already_resolved") {
      const summary = result.action?.payload.summary || "";
      await respond(
        `Already ${result.action?.status ?? "processed"}${summary ? `:\n${summary}` : "."}`
      );
    } else {
      await respond("Sorry, I couldn't find that pending proposal.");
    }
  }
}

function sanitizeFilename(input: string): string {
  return input.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120);
}

async function runWithInterimStatus<T>(
  adapter: MessagingAdapter,
  recipientId: string,
  env: KinbrainEnv,
  interimDelayMs: number,
  statusText: string,
  fn: () => Promise<T>,
  sendInitialTyping = true
): Promise<{ result: T; interimMsgId?: string }> {
  if (sendInitialTyping) {
    await adapter.sendTyping?.(recipientId, env);
  }
  const interimRef: { promise: Promise<string | undefined> | null } = {
    promise: null,
  };
  let interimTimer: ReturnType<typeof setTimeout> | undefined;
  let typingInterval: ReturnType<typeof setInterval> | undefined;

  if (interimDelayMs > 0 && adapter.sendInterimStatus) {
    interimTimer = setTimeout(() => {
      interimRef.promise = adapter
        .sendInterimStatus!(recipientId, statusText, env)
        .catch(() => undefined);
    }, interimDelayMs);
  }
  if (adapter.sendTyping) {
    typingInterval = setInterval(() => {
      void adapter.sendTyping?.(recipientId, env);
    }, 4_500);
  }

  let interimMsgId: string | undefined;
  try {
    const result = await fn();
    if (interimTimer !== undefined) clearTimeout(interimTimer);
    if (typingInterval !== undefined) clearInterval(typingInterval);
    if (interimRef.promise) {
      interimMsgId = await interimRef.promise.catch(() => undefined);
    }
    return { result, interimMsgId };
  } catch (error) {
    if (interimTimer !== undefined) clearTimeout(interimTimer);
    if (typingInterval !== undefined) clearInterval(typingInterval);
    if (interimRef.promise) {
      const id = await interimRef.promise.catch(() => undefined);
      if (id && adapter.deleteMessage) {
        await adapter.deleteMessage(recipientId, id, env).catch(() => undefined);
      }
    }
    throw error;
  }
}

async function deliverTextOrReplaceInterim(
  adapter: MessagingAdapter,
  recipientId: string,
  text: string,
  env: KinbrainEnv,
  interimMsgId?: string
): Promise<void> {
  if (interimMsgId && text.length <= 3900 && adapter.updateButtonMessage) {
    await adapter.updateButtonMessage(recipientId, interimMsgId, text, env);
    return;
  }
  if (interimMsgId && adapter.deleteMessage) {
    await adapter
      .deleteMessage(recipientId, interimMsgId, env)
      .catch(() => undefined);
  }
  await adapter.sendText(recipientId, text, env);
}

export interface InboundEmailProcessOptions {
  telegramAdapter?: MessagingAdapter;
  agent?: KinbrainAgent;
  fileSkills?: readonly FileParserSkill[];
  agentTimeoutMs?: number;
}

function inferAttachmentKind(
  mimeType: string
): "image" | "document" | "audio" | "video" {
  if (mimeType.startsWith("image/")) return "image";
  if (mimeType.startsWith("audio/")) return "audio";
  if (mimeType.startsWith("video/")) return "video";
  return "document";
}

/**
 * Queue consumer processor for approved One-Way Inbound Emails.
 * Runs asynchronously outside SMTP:
 * 1. Loads archived email body + attachments from R2 (strict family prefix check).
 * 2. Immediately commits `Document` nodes for the email + attachments (hybrid commit).
 * 3. Runs modular `FileParserSkill`s (.ics, PDF, images, CSV/txt) on attachments.
 * 4. Runs `KinbrainAgent` with XML sandboxing and approval mode capped to `smart`/`strict`.
 * 5. Delivers concise summary + 1-tap Confirm/Ignore cards to household
 *    adult recipients (`role !== 'child'`).
 */
export async function processInboundEmail(
  payload: QueuedInboundEmailPayload,
  env: KinbrainEnv,
  options: InboundEmailProcessOptions = {}
): Promise<void> {
  const { familyId, emailId } = payload;
  const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName(familyId));
  const agent = options.agent ?? defaultKinbrainAgent;
  const fileSkills = options.fileSkills ?? DEFAULT_FILE_SKILLS;
  const tg = options.telegramAdapter ?? telegramAdapter;

  try {
    // 1. Load archived email body from R2 (decrypting per-family vault envelope).
    let bodyText = payload.textPreview;
    let bodyDekVersion = payload.bodyDekVersion;
    if (assertFamilyR2Key(payload.bodyR2Key, familyId)) {
      const bodyObj = await getEncryptedHouseholdObject(env, {
        familyId,
        r2Key: payload.bodyR2Key,
      });
      if (bodyObj.status === "ok") {
        bodyText = new TextDecoder().decode(bodyObj.data);
        if (bodyObj.dekVersion) {
          bodyDekVersion = bodyObj.dekVersion;
        }
      }
    }

    // 2. Hybrid commit: archive the email itself as a canonical Document node immediately.
    const emailDocId = normalizeCanonicalNodeId(`email-${emailId}`, "Document");
    await stub.commitMutation({
      nodes: [
        {
          id: emailDocId,
          type: "Document",
          label: `Email: ${payload.subject}`.slice(0, 120),
          props: {
            source: "email",
            filename: `${emailId}-body.txt`,
            r2_key: payload.bodyR2Key,
            ...(bodyDekVersion ? { dek_version: bodyDekVersion } : {}),
            mime_type: "text/plain",
            sender: payload.from,
            recipient: payload.to,
            subject: payload.subject.slice(0, 200),
            received_at: payload.receivedAt,
            ...(payload.messageId ? { email_message_id: payload.messageId } : {}),
            attachment_count: payload.attachments.length,
          },
          source_msg_id: emailId,
        },
      ],
      edges: [],
      sourceMsgId: emailId,
    });

    // 3. Parse archived attachments via existing modular FileParserSkills.
    const attachmentSummaries: Array<{
      docId: string;
      filename: string;
      mimeType: string;
      extractedText?: string;
      note?: string;
    }> = [];
    let primaryMultimodalFile: ParsedFileResult | undefined;
    let primaryMediaRef: MediaReference | undefined;

    for (let i = 0; i < payload.attachments.length; i++) {
      const att = payload.attachments[i]!;
      if (!assertFamilyR2Key(att.r2Key, familyId)) continue;
      const obj = await getEncryptedHouseholdObject(env, {
        familyId,
        r2Key: att.r2Key,
      });
      if (obj.status !== "ok") continue;

      const data = obj.data.buffer.slice(
        obj.data.byteOffset,
        obj.data.byteOffset + obj.data.byteLength
      ) as ArrayBuffer;
      const attDekVersion = obj.dekVersion ?? att.dekVersion;
      const kind = inferAttachmentKind(att.mimeType);
      let parsed = await parseFileWithSkills(
        {
          r2Key: att.r2Key,
          data,
          mimeType: att.mimeType,
          filename: att.filename,
          kind,
          messageId: `${emailId}-att-${i}`,
          caption: payload.subject,
          senderName: `Email (${payload.from})`,
          timestamp: payload.receivedAt,
        },
        fileSkills
      );
      if (parsed.skillName === "audio-transcribe" || parsed.skillName === "pdf-document") {
        const aiConfig = await stub.getPublicAiConfig();
        parsed = await maybeTranscribeAudioOnEdge(
          parsed,
          data,
          aiConfig.provider,
          env
        );
        parsed = await maybeExtractPdfTextOnEdge(
          parsed,
          data,
          aiConfig.provider,
          aiConfig.baseUrl
        );
      }

      await stub.commitMutation({
        nodes: [
          {
            id: parsed.documentNodeId,
            type: "Document",
            label: parsed.documentLabel,
            props: {
              ...parsed.documentProps,
              ...(attDekVersion ? { dek_version: attDekVersion } : {}),
              source: "email_attachment",
              parent_email_doc: emailDocId,
            },
            source_msg_id: emailId,
          },
        ],
        edges: [
          {
            source_id: parsed.documentNodeId,
            target_id: emailDocId,
            relation: "PART_OF",
            props: {},
          },
        ],
        sourceMsgId: emailId,
      });

      if (!primaryMultimodalFile && parsed.multimodalAttachment) {
        primaryMultimodalFile = parsed;
        primaryMediaRef = {
          r2Key: att.r2Key,
          mimeType: att.mimeType,
          filename: att.filename,
          kind,
        };
      }

      attachmentSummaries.push({
        docId: parsed.documentNodeId,
        filename: att.filename,
        mimeType: att.mimeType,
        extractedText: parsed.extractedText,
        note: parsed.multimodalAttachment
          ? "Attached inline as multimodal media for inspection."
          : undefined,
      });
    }

    // 4. Resolve an isolated episode for inbound email + cap approval mode to 'smart'/'strict'
    //    so untrusted external emails NEVER silently auto-commit calendar entries.
    const episodeRes = await stub.resolveEpisode({
      channel: "email",
      senderId: payload.from,
      timestampIso: payload.receivedAt,
      idleGapMs: DEFAULT_EPISODE_IDLE_GAP_MS,
    });
    const rawWorkingMemory = await stub.getWorkingMemoryContext(
      episodeRes.episode.id,
      undefined,
      payload.from
    );
    const safeApprovalMode: ApprovalMode =
      rawWorkingMemory.approvalMode === "strict" ? "strict" : "smart";
    const workingMemory = {
      ...rawWorkingMemory,
      approvalMode: safeApprovalMode,
    };

    const sandboxedPrompt = buildSandboxedEmailPrompt({
      from: payload.from,
      to: payload.to,
      subject: payload.subject,
      receivedAt: payload.receivedAt,
      bodyText,
      emailDocId,
      attachmentSummaries,
    });

    await stub.recordMessage({
      id: emailId,
      channel: "email",
      senderId: payload.from,
      senderName: `Email (${payload.from})`,
      role: "user",
      text: `Email "${payload.subject}" from ${payload.from} (${payload.attachments.length} attachment(s))`,
      createdAt: payload.receivedAt,
      episodeId: episodeRes.episode.id,
    });

    // Guardrails: a paused household keeps the archived email but gets no AI pass.
    // Forwarded mail is not cut off by the daily allowance (it is the household's own
    // inbox), but its usage still counts towards the day.
    const emailGuard = await stub.getGuardSettings();
    if (emailGuard.paused) {
      return;
    }

    const agentResult = await agent.run(
      {
        familyId,
        stub,
        messageId: emailId,
        senderId: payload.from,
        senderName: `Email (${payload.from})`,
        timestamp: payload.receivedAt,
        text: sandboxedPrompt,
        mediaRef: primaryMediaRef,
        parsedFile: primaryMultimodalFile,
        workingMemory,
        fileSkills,
        forceTodoSuggested: true,
        agentTimeoutMs: options.agentTimeoutMs ?? 75_000,
      },
      env
    );

    if (agentResult.trace?.usage) {
      await stub
        .recordAiUsage({ source: "email", usage: agentResult.trace.usage, nowMs: Date.now() })
        .catch(() => undefined);
    }

    if (agentResult.todoHeadsUps && agentResult.todoHeadsUps.length > 0) {
      await deliverTodoHeadsUps(
        stub,
        agentResult.todoHeadsUps,
        undefined,
        env,
        { telegram: tg }
      );
    }

    // 5. Cross-channel delivery: send summary + 1-tap Confirm/Ignore cards to
    //    the member who sent the email only (see emailDeliveryTargets for fallbacks).
    const [config, people, allowlist] = await Promise.all([
      stub.getHouseholdConfig(),
      stub.listNodes("Person", 50),
      stub.listEmailAllowlist(),
    ]);
    const targets = emailDeliveryTargets(
      payload.from,
      config.recipients,
      people,
      allowlist,
      config.primaryChannels
    );

    const emailHeader = `📧 **Email from ${payload.from}**\nSubject: *${payload.subject}*`;

    for (const recipient of targets) {
      if (recipient.channel === "app") {
        // In-app chat: post the summary into the member's thread; any staged
        // proposals surface as Confirm/Ignore cards via the pending-actions list.
        const parts =
          agentResult.stagedProposals.length > 0
            ? agentResult.stagedProposals.map((p) => p.summary)
            : [agentResult.replyText.trim()].filter(Boolean);
        if (parts.length === 0) continue;
        try {
          await stub.deliverAppNotice({
            recipientId: recipient.recipientId,
            msgId: `email-reply:${emailId}:${recipient.recipientId}`,
            text: `${emailHeader}\n\n${parts.join("\n\n")}`,
            pushBody: `Email from ${payload.from}: ${payload.subject}`,
            pushTag: `email-${emailId}`,
            undoMutationId:
              agentResult.stagedProposals.length === 0
                ? (agentResult.committedLowStakes.at(-1)?.mutationId ?? null)
                : null,
          });
        } catch (error) {
          console.error(
            JSON.stringify({
              message: "failed to deliver inbound email summary to app",
              familyId,
              emailId,
              error: error instanceof Error ? error.message : String(error),
            })
          );
        }
        continue;
      }

      const outbound = recipient.channel === "telegram" ? tg : undefined;
      if (!outbound) continue;

      try {
        if (agentResult.stagedProposals.length > 0) {
          for (let i = 0; i < agentResult.stagedProposals.length; i++) {
            const proposal = agentResult.stagedProposals[i]!;
            const cardBody =
              i === 0
                ? `${emailHeader}\n\n${proposal.summary}`
                : proposal.summary;
            await outbound.sendInteractiveButtons(
              recipient.recipientId,
              cardBody,
              [
                { id: `${CONFIRM_PREFIX}${proposal.staged.id}`, title: "Confirm" },
                { id: `${IGNORE_PREFIX}${proposal.staged.id}`, title: "Ignore" },
              ],
              env
            );
          }
        } else if (agentResult.committedLowStakes.length > 0) {
          const latestUndo =
            agentResult.committedLowStakes[
              agentResult.committedLowStakes.length - 1
            ]!;
          const body = `${emailHeader}\n\n${agentResult.replyText}`;
          if (latestUndo.mutationId) {
            await outbound.sendInteractiveButtons(
              recipient.recipientId,
              body,
              [{ id: `${UNDO_PREFIX}${latestUndo.mutationId}`, title: "Undo" }],
              env
            );
          } else {
            await outbound.sendText(recipient.recipientId, body, env);
          }
        } else if (agentResult.replyText.trim()) {
          await outbound.sendText(
            recipient.recipientId,
            `${emailHeader}\n\n${agentResult.replyText}`,
            env
          );
        }
      } catch (error) {
        console.error(
          JSON.stringify({
            message: "failed to deliver inbound email summary cross-channel",
            familyId,
            emailId,
            channel: recipient.channel,
            error: error instanceof Error ? error.message : String(error),
          })
        );
      }
    }

    await stub.updateInboundEmailStatus(emailId, "processed");
    await stub.recordAudit(
      `email:${payload.from}`,
      "email_ingested",
      emailDocId,
      `subject="${payload.subject.slice(0, 80)}" staged=${agentResult.stagedProposals.length} attachments=${payload.attachments.length}`
    );
  } catch (error) {
    await stub.updateInboundEmailStatus(emailId, "failed").catch(() => undefined);
    throw error;
  }
}
