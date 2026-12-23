import { resolveAppName } from "../brand";
import type { MessagingAdapter } from "../adapters/types";
import { telegramAdapter } from "../adapters/telegram";
import {
  ListRemindersInputSchema,
  ListShoppingInputSchema,
  ListTodosInputSchema,
  ManageRemindersInputSchema,
  ManageShoppingInputSchema,
  ManageTodosInputSchema,
  buildGraphShellTools,
  type AgentToolState,
} from "../ai/tools";
import { CALENDAR_KINDS } from "../calendar/types";
import type { KinbrainEnv } from "../env";
import { EDGE_RELATIONS, NODE_TYPES } from "../graph/types";
import { CONFIRM_PREFIX, IGNORE_PREFIX, deliverTodoHeadsUps } from "../interceptor";
import { SHOPPING_CATEGORIES } from "../shopping/types";
import { resolveMcpToken, type McpTokenRecord } from "./tokens";
import { redactSnapshotFor } from "../graph/projects";
import { getPortalUser } from "../security/routing";

const MCP_PROTOCOL_VERSION = "2025-03-26";
const SERVER_INFO = {
  name: "kinbrain",
  version: "1.0.0",
};

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

interface McpToolDescriptor {
  name: string;
  description: string;
  writeRequired?: boolean;
  inputSchema: Record<string, unknown>;
}

const MCP_TOOLS: McpToolDescriptor[] = [
  {
    name: "get_daily_briefing",
    description:
      "Get the household's zero-AI-token daily briefing (next 7 days schedule, 14-day renewals/deadlines, expiring warranties, overdue & open tasks, shopping list).",
    inputSchema: {
      type: "object",
      properties: {
        personName: {
          type: "string",
          description: "Optional household member name to personalize the schedule",
        },
      },
    },
  },
  {
    name: "list_calendar",
    description:
      "Query expanded household calendar occurrences (events, routines, deadlines) over a date range.",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: "Start date (YYYY-MM-DD)" },
        to: { type: "string", description: "End date (YYYY-MM-DD)" },
        kinds: {
          type: "array",
          items: { type: "string", enum: [...CALENDAR_KINDS] },
        },
        personId: { type: "string", description: "Optional person:<id> filter" },
      },
      required: ["from", "to"],
    },
  },
  {
    name: "check_availability",
    description:
      "Check whether a proposed ISO datetime window overlaps any confirmed household calendar event or recurring routine.",
    inputSchema: {
      type: "object",
      properties: {
        startAt: { type: "string", description: "ISO 8601 start datetime" },
        endAt: { type: "string", description: "ISO 8601 end datetime" },
        personId: { type: "string" },
      },
      required: ["startAt", "endAt"],
    },
  },
  {
    name: "search_brain",
    description:
      "Full-text search (SQLite FTS5 + substring fallback) across household graph nodes, calendar entries, household TODOs, past conversation episodes, and messages.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        scopes: {
          type: "array",
          items: {
            type: "string",
            enum: ["node", "calendar", "todo", "episode", "message"],
          },
        },
        limit: { type: "integer", minimum: 1, maximum: 25 },
      },
      required: ["query"],
    },
  },
  {
    name: "list_todos",
    description:
      "List household TODOs (personal or shared tasks, errands, chores, recurring chores) with hydrated links, assignee names, and overdue / days_overdue metadata.",
    inputSchema: {
      type: "object",
      properties: {
        scope: {
          type: "string",
          enum: ["mine", "shared", "person", "all"],
          description:
            "'shared' for unassigned household TODOs, 'person' for a specific personId, 'mine' for current actor, or 'all' (default).",
        },
        personId: {
          type: "string",
          description: "Canonical Person ID (e.g. 'person:poppy') or member name when scope is 'person'",
        },
        status: {
          type: "string",
          enum: ["open", "done", "cancelled", "all"],
          description: "Filter by TODO status (defaults to 'open')",
        },
        dueBefore: {
          type: "string",
          description: "Optional YYYY-MM-DD upper bound on due_date",
        },
        overdueOnly: {
          type: "boolean",
          description: "When true, return only open TODOs whose due_date is before today",
        },
        limit: { type: "integer", minimum: 1, maximum: 100 },
      },
    },
  },
  {
    name: "list_shopping",
    description:
      "List items on the shared household shopping list (open items sorted by supermarket aisle, bought items sorted by most recently bought).",
    inputSchema: {
      type: "object",
      properties: {
        status: {
          type: "string",
          enum: ["open", "bought", "all"],
          description: "Filter by shopping item status (defaults to 'open')",
        },
      },
    },
  },
  {
    name: "list_reminders",
    description:
      "List timed and recurring household reminders (defaults to 'upcoming': fired + scheduled).",
    inputSchema: {
      type: "object",
      properties: {
        status: {
          type: "string",
          enum: ["upcoming", "scheduled", "fired", "done", "all"],
          description: "Filter by reminder status (defaults to 'upcoming')",
        },
        recipient: {
          type: "string",
          description: "Optional filter: 'all', 'mine', 'household', or a person:* ID",
        },
      },
    },
  },
  {
    name: "get_neighbors",
    description:
      "Inspect a specific entity node and its 1-hop knowledge graph relationships and linked calendar entries.",
    inputSchema: {
      type: "object",
      properties: {
        nodeId: { type: "string", description: "Canonical node ID (e.g. person:leo, vehicle:golf)" },
      },
      required: ["nodeId"],
    },
  },
  {
    name: "list_nodes",
    description: "List household knowledge graph nodes, optionally filtered by type.",
    inputSchema: {
      type: "object",
      properties: {
        type: { type: "string", enum: [...NODE_TYPES] },
        limit: { type: "integer", minimum: 1, maximum: 100 },
      },
    },
  },
  {
    name: "list_episodes",
    description: "List recent archived household conversation episodes and summaries.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 25 },
      },
    },
  },
  {
    name: "list_mistake_reports",
    description:
      "Read-only: list the household's 👎 mistake reports (newest first), each with its reason, comment and a frozen snapshot of the conversation, briefing and calendar entries involved.",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["open", "reviewed"] },
        since: { type: "string", description: "Only reports created at or after this ISO timestamp" },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "Default 10; each report carries its snapshot" },
      },
    },
  },
  {
    name: "get_profiles",
    description: "Read the household's curated living profiles (household overview & member profiles).",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "search_playbooks",
    description: "Search saved household procedural playbooks and checklists.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
      },
      required: ["query"],
    },
  },
  {
    name: "query_sql",
    description:
      "Run a strictly read-only SQLite SELECT/WITH query against this household's isolated SQLite database (max 50 rows).",
    inputSchema: {
      type: "object",
      properties: {
        sql: { type: "string", description: "Read-only SELECT or WITH SQLite query" },
      },
      required: ["sql"],
    },
  },
  {
    name: "read_document",
    description:
      "Read an archived household document from private R2 storage by its Document node ID (doc:...).",
    inputSchema: {
      type: "object",
      properties: {
        docId: { type: "string", description: "Canonical Document node ID (doc:...)" },
        question: {
          type: "string",
          description: "Optional: a specific detail to look for inside a PDF, image or audio file",
        },
      },
      required: ["docId"],
    },
  },
  {
    name: "preview_hygiene",
    description:
      "Run a read-only Automated Graph Hygiene scan (duplicate nodes, duplicate calendar events, expired legacy events, overdue tasks, expiring warranties).",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "commit_low_stakes",
    description:
      "Commit low-stakes household updates (durable Place/Person/Asset bio notes). Shopping list updates belong in manage_shopping; TODOs belong in manage_todos. High-stakes Event/Routine/Account mutations are rejected — use propose_calendar_change or propose_high_stakes.",
    writeRequired: true,
    inputSchema: {
      type: "object",
      properties: {
        summary: { type: "string" },
        nodes: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              type: { type: "string", enum: [...NODE_TYPES] },
              label: { type: "string" },
              attributes: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    key: { type: "string" },
                    value: { type: "string" },
                  },
                  required: ["key", "value"],
                },
              },
            },
            required: ["id", "type", "label"],
          },
        },
        edges: {
          type: "array",
          items: {
            type: "object",
            properties: {
              source_id: { type: "string" },
              target_id: { type: "string" },
              relation: { type: "string", enum: [...EDGE_RELATIONS] },
            },
            required: ["source_id", "target_id", "relation"],
          },
        },
      },
      required: ["summary"],
    },
  },
  {
    name: "propose_calendar_change",
    description:
      "Propose creating, updating, rescheduling, skipping, or cancelling a household Calendar entry. Automatically checks for existing duplicates and sends a 1-tap Confirm/Ignore approval card to household admins on Telegram.",
    writeRequired: true,
    inputSchema: {
      type: "object",
      properties: {
        summary: { type: "string" },
        reason: { type: "string" },
        operations: {
          type: "array",
          items: { type: "object" },
          minItems: 1,
        },
        nodes: { type: "array", items: { type: "object" } },
        edges: { type: "array", items: { type: "object" } },
      },
      required: ["summary", "reason", "operations"],
    },
  },
  {
    name: "propose_high_stakes",
    description:
      "Stage a high-stakes household graph update (e.g. Account/financial/medical/school changes) and send a 1-tap Confirm/Ignore approval card to household admins on Telegram.",
    writeRequired: true,
    inputSchema: {
      type: "object",
      properties: {
        summary: { type: "string" },
        reason: { type: "string" },
        nodes: { type: "array", items: { type: "object" } },
        edges: { type: "array", items: { type: "object" } },
      },
      required: ["summary", "reason"],
    },
  },
  {
    name: "manage_todos",
    description:
      "Create, update, complete, reopen, skip (recurring), or cancel household TODOs. Explicit pure TODO ops commit immediately in 'smart' mode (with cross-person DM heads-ups); suggested TODOs, bulk cancels (>3), or bundled high-stakes graph nodes/edges stage Confirm/Ignore approval cards to household admins on Telegram.",
    writeRequired: true,
    inputSchema: {
      type: "object",
      properties: {
        summary: { type: "string" },
        reason: { type: "string" },
        origin: {
          type: "string",
          enum: ["explicit", "suggested"],
          description:
            "'explicit' when directly requested by the user; 'suggested' when inferred (always stages Confirm/Ignore).",
        },
        operations: {
          type: "array",
          items: { type: "object" },
          minItems: 1,
        },
        nodes: { type: "array", items: { type: "object" } },
        edges: { type: "array", items: { type: "object" } },
      },
      required: ["summary", "reason", "origin", "operations"],
    },
  },
  {
    name: "manage_shopping",
    description:
      "Update the shared household shopping list (add, buy, unbuy, update, remove, clear_bought, record_history). Auto-commits in smart/relaxed mode and stages Confirm/Ignore in strict mode.",
    writeRequired: true,
    inputSchema: {
      type: "object",
      properties: {
        ops: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            properties: {
              op: {
                type: "string",
                enum: [
                  "add",
                  "buy",
                  "unbuy",
                  "update",
                  "remove",
                  "clear_bought",
                  "record_history",
                ],
              },
              id: { type: "string" },
              name: { type: "string" },
              quantity: { type: ["string", "null"] },
              category: { type: "string", enum: [...SHOPPING_CATEGORIES] },
              notes: { type: ["string", "null"] },
            },
            required: ["op"],
          },
        },
        summary: { type: "string" },
      },
      required: ["ops"],
    },
  },
  {
    name: "manage_reminders",
    description:
      "Create, update, complete, snooze, or cancel timed & recurring household reminders. Auto-commits in smart/relaxed mode and stages Confirm/Ignore in strict mode.",
    writeRequired: true,
    inputSchema: {
      type: "object",
      properties: {
        ops: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            properties: {
              op: {
                type: "string",
                enum: ["add", "update", "done", "snooze", "cancel"],
              },
              id: { type: "string" },
              title: { type: "string" },
              in_minutes: { type: "integer", minimum: 1 },
              local_date: { type: "string" },
              local_time: { type: "string" },
              fire_at: { type: "string" },
              rrule: { type: ["string", "null"] },
              recipient_person_id: { type: ["string", "null"] },
              notes: { type: ["string", "null"] },
              minutes: { type: "integer", minimum: 1 },
              until_tomorrow: { type: "boolean" },
            },
            required: ["op"],
          },
        },
        summary: { type: "string" },
      },
      required: ["ops"],
    },
  },
];

const WRITE_TOOL_NAMES = new Set(
  MCP_TOOLS.filter((t) => t.writeRequired).map((t) => t.name)
);

function jsonRpcOk(id: string | number | null, result: unknown): Response {
  return new Response(
    JSON.stringify({ jsonrpc: "2.0", id, result }),
    {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }
  );
}

function jsonRpcError(
  id: string | number | null,
  code: number,
  message: string,
  httpStatus = 200
): Response {
  return new Response(
    JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }),
    {
      status: httpStatus,
      headers: { "Content-Type": "application/json" },
    }
  );
}

function toolTextResult(payload: unknown, isError = false) {
  const text =
    typeof payload === "string" ? payload : JSON.stringify(payload, null, 2);
  return {
    content: [{ type: "text", text }],
    ...(isError ? { isError: true } : {}),
  };
}

function normalizeIncomingNodeArgs(
  rawNodes: unknown
): Array<{
  id: string;
  type: string;
  label: string;
  attributes: Array<{ key: string; value: string }>;
}> {
  if (!Array.isArray(rawNodes)) return [];
  return rawNodes.map((n) => {
    const obj = (n ?? {}) as Record<string, unknown>;
    const attrs: Array<{ key: string; value: string }> = Array.isArray(
      obj.attributes
    )
      ? (obj.attributes as Array<{ key: string; value: string }>)
      : obj.props && typeof obj.props === "object"
        ? Object.entries(obj.props as Record<string, unknown>).map(([k, v]) => ({
            key: k,
            value: String(v ?? ""),
          }))
        : [];
    return {
      id: String(obj.id ?? ""),
      type: String(obj.type ?? "Asset"),
      label: String(obj.label ?? ""),
      attributes: attrs,
    };
  });
}

function normalizeIncomingEdgeArgs(
  rawEdges: unknown
): Array<{
  source_id: string;
  target_id: string;
  relation: string;
  attributes: Array<{ key: string; value: string }>;
}> {
  if (!Array.isArray(rawEdges)) return [];
  return rawEdges.map((e) => {
    const obj = (e ?? {}) as Record<string, unknown>;
    return {
      source_id: String(obj.source_id ?? ""),
      target_id: String(obj.target_id ?? ""),
      relation: String(obj.relation ?? "RELATED_TO"),
      attributes: Array.isArray(obj.attributes)
        ? (obj.attributes as Array<{ key: string; value: string }>)
        : [],
    };
  });
}

function normalizeIncomingTodoOps(rawOps: unknown): unknown[] {
  if (!Array.isArray(rawOps)) return [];
  return rawOps.map((op) => {
    if (!op || typeof op !== "object") return op;
    const obj = { ...(op as Record<string, unknown>) };
    if (Array.isArray(obj.links)) {
      obj.links = obj.links.map((l) => {
        if (!l || typeof l !== "object") return l;
        const linkObj = l as Record<string, unknown>;
        if (
          !Array.isArray(linkObj.attributes) &&
          linkObj.props &&
          typeof linkObj.props === "object"
        ) {
          return {
            node_id: linkObj.node_id,
            relation: linkObj.relation,
            attributes: Object.entries(
              linkObj.props as Record<string, unknown>
            ).map(([key, value]) => ({
              key,
              value: String(value ?? ""),
            })),
          };
        }
        return linkObj;
      });
    }
    return obj;
  });
}

export interface McpRequestOptions {
  telegramAdapter?: MessagingAdapter;
}

async function notifyStagedProposalsCrossChannel(
  token: McpTokenRecord,
  stagedProposals: AgentToolState["stagedProposals"],
  env: KinbrainEnv,
  options: McpRequestOptions
): Promise<void> {
  if (stagedProposals.length === 0) return;

  const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName(token.familyId));
  const config = await stub.getHouseholdConfig();
  const adultRecipients = config.recipients.filter((r) => r.role !== "child");
  const targets =
    adultRecipients.length > 0 ? adultRecipients : config.recipients;

  const tg = options.telegramAdapter ?? telegramAdapter;

  for (const recipient of targets) {
    const outbound = recipient.channel === "telegram" ? tg : undefined;
    if (!outbound) continue;

    for (const proposal of stagedProposals) {
      try {
        await outbound.sendInteractiveButtons(
          recipient.recipientId,
          `🔌 **MCP Proposal (${token.label})**\n\n${proposal.summary}`,
          [
            { id: `${CONFIRM_PREFIX}${proposal.staged.id}`, title: "Confirm" },
            { id: `${IGNORE_PREFIX}${proposal.staged.id}`, title: "Ignore" },
          ],
          env
        );
      } catch (error) {
        console.error(
          JSON.stringify({
            message: "failed to deliver MCP proposal card cross-channel",
            familyId: token.familyId,
            channel: recipient.channel,
            error: error instanceof Error ? error.message : String(error),
          })
        );
      }
    }
  }
}

/**
 * Handles an authenticated MCP Streamable HTTP (`POST /mcp`) JSON-RPC 2.0 request.
 */
export async function handleMcpHttpRequest(
  request: Request,
  env: KinbrainEnv,
  options: McpRequestOptions = {}
): Promise<Response> {
  const authHeader = request.headers.get("Authorization") ?? "";
  const rawToken = authHeader.startsWith("Bearer ")
    ? authHeader.slice(7).trim()
    : "";

  const token = rawToken ? await resolveMcpToken(env, rawToken) : null;
  if (!token) {
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32001, message: "Unauthorized: valid Bearer kinbrain_mcp_ token required" },
      }),
      {
        status: 401,
        headers: {
          "Content-Type": "application/json",
          "WWW-Authenticate": 'Bearer realm="kinbrain-mcp"',
        },
      }
    );
  }

  let body: JsonRpcRequest;
  try {
    body = (await request.json()) as JsonRpcRequest;
  } catch {
    return jsonRpcError(null, -32700, "Parse error: invalid JSON body", 400);
  }

  const id = body.id ?? null;
  const method = body.method;
  const params = body.params ?? {};

  if (!method || typeof method !== "string") {
    return jsonRpcError(id, -32600, "Invalid Request: missing method", 400);
  }

  // Notifications have no id and return 202 Accepted per MCP Streamable HTTP spec.
  if (method === "notifications/initialized" || method.startsWith("notifications/")) {
    return new Response(null, { status: 202 });
  }

  if (method === "initialize") {
    return jsonRpcOk(id, {
      protocolVersion: MCP_PROTOCOL_VERSION,
      serverInfo: SERVER_INFO,
      capabilities: {
        tools: {},
      },
      instructions: `Connected to ${resolveAppName(env)} household "${token.familyId}" (scope: ${token.scope}). Calendar and high-stakes writes stage Confirm/Ignore approval cards to the household chat.`,
    });
  }

  if (method === "ping") {
    return jsonRpcOk(id, {});
  }

  if (method === "tools/list") {
    const allowedTools = MCP_TOOLS.filter(
      (t) => !t.writeRequired || token.scope === "read-write"
    ).map(({ writeRequired: _w, ...descriptor }) => descriptor);
    return jsonRpcOk(id, { tools: allowedTools });
  }

  if (method === "tools/call") {
    const toolName = typeof params.name === "string" ? params.name : "";
    const args = (
      params.arguments && typeof params.arguments === "object"
        ? params.arguments
        : {}
    ) as Record<string, unknown>;

    const descriptor = MCP_TOOLS.find((t) => t.name === toolName);
    if (!descriptor) {
      return jsonRpcError(id, -32602, `Unknown tool: ${toolName}`);
    }

    if (WRITE_TOOL_NAMES.has(toolName) && token.scope !== "read-write") {
      return jsonRpcError(
        id,
        -32003,
        `Insufficient scope: tool "${toolName}" requires a read-write MCP token.`
      );
    }

    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName(token.familyId));
    const nowIso = new Date().toISOString();
    const actor = `mcp:${token.label}`;

    // Cap MCP writes to at most 'smart' approval mode so external MCP clients
    // always go through Confirm/Ignore for high-stakes calendar/graph writes.
    const cfg = await stub.getHouseholdConfig();
    const safeMode = cfg.approvalMode === "strict" ? "strict" : "smart";

    const state: AgentToolState = {
      stagedProposals: [],
      committedLowStakes: [],
      todoHeadsUps: [],
      toolCallsUsed: [],
      multimodalDocReads: 0,
    };

    // The token's person (older tokens: the portal user who minted it) sees
    // their own personal projects; nobody else's ever reach MCP.
    const viewerPersonId =
      token.personId ??
      (await getPortalUser(env, token.createdBy).catch(() => null))?.personId ??
      null;

    const shellTools = buildGraphShellTools({
      familyId: token.familyId,
      viewerPersonId,
      stub,
      env,
      messageId: `mcp:${crypto.randomUUID().slice(0, 12)}`,
      senderId: token.tokenPrefix,
      senderName: actor,
      timestamp: nowIso,
      approvalMode: safeMode,
      state,
    });

    const execCtx = { toolCallId: `mcp-${Date.now()}`, messages: [], context: {} };

    try {
      let result: unknown;

      switch (toolName) {
        case "get_daily_briefing": {
          const personName =
            typeof args.personName === "string" ? args.personName : undefined;
          // Agents get exact ISO dates; people get humanised ones.
          result = await stub.buildDailyBriefing(
            nowIso,
            personName
              ? { name: personName }
              : viewerPersonId
                ? { personId: viewerPersonId }
                : undefined,
            { dates: "iso", viewerPersonId }
          );
          break;
        }
        case "list_mistake_reports": {
          result = await stub.listMistakeReports({
            status: args.status === "open" || args.status === "reviewed" ? args.status : undefined,
            since: typeof args.since === "string" ? args.since : undefined,
            limit: typeof args.limit === "number" ? args.limit : undefined,
          });
          break;
        }
        case "get_profiles": {
          const snapshot = await stub.getGraphSnapshot();
          result = snapshot.profiles ?? [];
          break;
        }
        case "preview_hygiene": {
          const report = await stub.previewGraphHygiene(nowIso);
          const hidden = await stub.listHiddenNodes(viewerPersonId);
          result = redactSnapshotFor(
            report as typeof report & { staged_actions?: unknown[] },
            { ids: new Set(hidden.ids), labels: new Set(hidden.labels) },
            viewerPersonId
          );
          break;
        }
        case "list_calendar": {
          result = await shellTools.list_calendar.execute!(
            args as Parameters<NonNullable<typeof shellTools.list_calendar.execute>>[0],
            execCtx
          );
          break;
        }
        case "check_availability": {
          result = await shellTools.check_availability.execute!(
            args as Parameters<NonNullable<typeof shellTools.check_availability.execute>>[0],
            execCtx
          );
          break;
        }
        case "search_brain": {
          result = await shellTools.search_brain.execute!(
            args as Parameters<NonNullable<typeof shellTools.search_brain.execute>>[0],
            execCtx
          );
          break;
        }
        case "list_todos": {
          const parsed = ListTodosInputSchema.safeParse(args);
          if (!parsed.success) {
            result = {
              ok: false,
              error: `Invalid list_todos arguments: ${parsed.error.issues
                .map((i) => `${i.path.join(".") || "arguments"}: ${i.message}`)
                .join("; ")}`,
            };
            break;
          }
          result = await shellTools.list_todos.execute!(parsed.data, execCtx);
          break;
        }
        case "list_shopping": {
          const parsed = ListShoppingInputSchema.safeParse(args);
          if (!parsed.success) {
            result = {
              ok: false,
              error: `Invalid list_shopping arguments: ${parsed.error.issues
                .map((i) => `${i.path.join(".") || "arguments"}: ${i.message}`)
                .join("; ")}`,
            };
            break;
          }
          result = await shellTools.list_shopping.execute!(parsed.data, execCtx);
          break;
        }
        case "list_reminders": {
          const parsed = ListRemindersInputSchema.safeParse(args);
          if (!parsed.success) {
            result = {
              ok: false,
              error: `Invalid list_reminders arguments: ${parsed.error.issues
                .map((i) => `${i.path.join(".") || "arguments"}: ${i.message}`)
                .join("; ")}`,
            };
            break;
          }
          result = await shellTools.list_reminders.execute!(parsed.data, execCtx);
          break;
        }
        case "get_neighbors": {
          result = await shellTools.get_neighbors.execute!(
            args as Parameters<NonNullable<typeof shellTools.get_neighbors.execute>>[0],
            execCtx
          );
          break;
        }
        case "list_nodes": {
          result = await shellTools.list_nodes.execute!(
            args as Parameters<NonNullable<typeof shellTools.list_nodes.execute>>[0],
            execCtx
          );
          break;
        }
        case "list_episodes": {
          result = await shellTools.list_episodes.execute!(
            args as Parameters<NonNullable<typeof shellTools.list_episodes.execute>>[0],
            execCtx
          );
          break;
        }
        case "search_playbooks": {
          result = await shellTools.search_playbooks.execute!(
            args as Parameters<NonNullable<typeof shellTools.search_playbooks.execute>>[0],
            execCtx
          );
          break;
        }
        case "query_sql": {
          result = await shellTools.query_sql.execute!(
            args as Parameters<NonNullable<typeof shellTools.query_sql.execute>>[0],
            execCtx
          );
          break;
        }
        case "read_document": {
          // Older clients cached the schema when it advertised "documentId".
          const docId = String(args.docId ?? args.documentId ?? "");
          result = await shellTools.read_document.execute!(
            { ...args, docId } as Parameters<NonNullable<typeof shellTools.read_document.execute>>[0],
            execCtx
          );
          break;
        }
        case "commit_low_stakes": {
          result = await shellTools.commit_low_stakes.execute!(
            {
              summary: String(args.summary ?? "MCP update"),
              nodes: normalizeIncomingNodeArgs(args.nodes) as never,
              edges: normalizeIncomingEdgeArgs(args.edges) as never,
            },
            execCtx
          );
          break;
        }
        case "propose_calendar_change": {
          result = await shellTools.propose_calendar_change.execute!(
            {
              summary: String(args.summary ?? "MCP calendar proposal"),
              reason: String(args.reason ?? "Proposed via MCP client"),
              operations: (Array.isArray(args.operations) ? args.operations : []) as never,
              nodes: normalizeIncomingNodeArgs(args.nodes) as never,
              edges: normalizeIncomingEdgeArgs(args.edges) as never,
            },
            execCtx
          );
          await notifyStagedProposalsCrossChannel(
            token,
            state.stagedProposals,
            env,
            options
          );
          break;
        }
        case "propose_high_stakes": {
          result = await shellTools.propose_high_stakes.execute!(
            {
              summary: String(args.summary ?? "MCP high-stakes proposal"),
              reason: String(args.reason ?? "Proposed via MCP client"),
              nodes: normalizeIncomingNodeArgs(args.nodes) as never,
              edges: normalizeIncomingEdgeArgs(args.edges) as never,
            },
            execCtx
          );
          await notifyStagedProposalsCrossChannel(
            token,
            state.stagedProposals,
            env,
            options
          );
          break;
        }
        case "manage_todos": {
          const candidate = {
            summary:
              args.summary !== undefined ? args.summary : "MCP TODO update",
            reason:
              args.reason !== undefined
                ? args.reason
                : "Requested via MCP client",
            origin: args.origin !== undefined ? args.origin : "suggested",
            operations: Array.isArray(args.operations)
              ? normalizeIncomingTodoOps(args.operations)
              : args.operations,
            ...(args.nodes !== undefined
              ? { nodes: normalizeIncomingNodeArgs(args.nodes) }
              : {}),
            ...(args.edges !== undefined
              ? { edges: normalizeIncomingEdgeArgs(args.edges) }
              : {}),
          };
          const parsed = ManageTodosInputSchema.safeParse(candidate);
          if (!parsed.success) {
            result = {
              ok: false,
              error: `Invalid manage_todos arguments: ${parsed.error.issues
                .map((i) => `${i.path.join(".") || "arguments"}: ${i.message}`)
                .join("; ")}`,
            };
            break;
          }
          result = await shellTools.manage_todos.execute!(parsed.data, execCtx);
          await notifyStagedProposalsCrossChannel(
            token,
            state.stagedProposals,
            env,
            options
          );
          await deliverTodoHeadsUps(
            stub,
            state.todoHeadsUps ?? [],
            undefined,
            env,
            {
              telegram: options.telegramAdapter,
            }
          );
          break;
        }
        case "manage_shopping": {
          const parsed = ManageShoppingInputSchema.safeParse(args);
          if (!parsed.success) {
            result = {
              ok: false,
              error: `Invalid manage_shopping arguments: ${parsed.error.issues
                .map((i) => `${i.path.join(".") || "arguments"}: ${i.message}`)
                .join("; ")}`,
            };
            break;
          }
          result = await shellTools.manage_shopping.execute!(parsed.data, execCtx);
          await notifyStagedProposalsCrossChannel(
            token,
            state.stagedProposals,
            env,
            options
          );
          break;
        }
        case "manage_reminders": {
          const parsed = ManageRemindersInputSchema.safeParse(args);
          if (!parsed.success) {
            result = {
              ok: false,
              error: `Invalid manage_reminders arguments: ${parsed.error.issues
                .map((i) => `${i.path.join(".") || "arguments"}: ${i.message}`)
                .join("; ")}`,
            };
            break;
          }
          result = await shellTools.manage_reminders.execute!(parsed.data, execCtx);
          await notifyStagedProposalsCrossChannel(
            token,
            state.stagedProposals,
            env,
            options
          );
          break;
        }
        default:
          return jsonRpcError(id, -32602, `Unhandled tool: ${toolName}`);
      }

      await stub
        .recordAudit(actor, `mcp_${toolName}`, token.tokenPrefix)
        .catch(() => undefined);

      const isErr =
        typeof result === "object" &&
        result !== null &&
        "ok" in result &&
        (result as { ok?: unknown }).ok === false;

      return jsonRpcOk(id, toolTextResult(result, isErr));
    } catch (error) {
      return jsonRpcOk(
        id,
        toolTextResult(
          {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          },
          true
        )
      );
    }
  }

  return jsonRpcError(id, -32601, `Method not found: ${method}`);
}
