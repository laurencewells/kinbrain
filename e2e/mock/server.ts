/**
 * Mock Kinbrain backend for the Playwright suite: serves the Flutter web build
 * (public/app/) at /app/ and fakes /api/mobile/* from in-memory seed data.
 *
 *   npx tsx e2e/mock/server.ts        (Playwright's webServer starts it)
 *
 * Test control routes:
 *   GET  /__test/health                    -> { ok: true }
 *   POST /__test/reset  { seed }           -> fresh state for "member" | "admin"
 *   GET  /__test/calls                     -> [{ method, path, body }] since the last reset
 *   POST /__test/fail   { path, status, error?, method? }
 *        The next request to `path` fails once with `status` and { error }.
 *        status 0 destroys the socket instead (the app sees a network error).
 *        `path` is the request path without the query; "me" and "/me" are
 *        shorthand for "/api/mobile/me".
 *
 * Node built-ins only.
 */

import { createReadStream, existsSync, readdirSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ADMIN_ONLY,
  CHAT_COMMITTED_SUMMARY,
  CHAT_REPLY,
  CHAT_UNDO_ID,
  BRIEFING_PREVIEW,
  LOGIN_CODE,
  SEEDS,
  createState,
  labelForNode,
  nextId,
  nodeIdFor,
  nowIso,
  slugify,
  tokenFor,
  wipe,
  type CalendarEventRow,
  type CalendarLink,
  type MockState,
  type SeedName,
  type TodoRow,
} from "./state";

const PORT = Number(process.env.E2E_PORT ?? 8790);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const appDir = join(root, "public", "app");
const indexHtml = join(appDir, "index.html");

if (!existsSync(indexHtml)) {
  console.error(
    `[mock] ${indexHtml} is missing. The suite runs against the web build: run npm run build:web`,
  );
  process.exit(1);
}

// Warn if the Dart sources changed after the web build was made.
{
  const builtAt = statSync(join(appDir, "main.dart.js"), { throwIfNoEntry: false })?.mtimeMs ?? 0;
  const newest = (dir: string): number =>
    readdirSync(dir, { withFileTypes: true }).reduce(
      (m, e) => Math.max(m, e.isDirectory() ? newest(join(dir, e.name)) : statSync(join(dir, e.name)).mtimeMs),
      0,
    );
  if (newest(join(root, "mobile", "lib")) > builtAt) {
    console.warn("[mock] web build looks stale: run npm run build:web");
  }
}

// ---- State ----

let state: MockState = createState("member");
let callLog: Array<{ method: string; path: string; body: unknown }> = [];
const failures = new Map<string, { status: number; error?: string; method?: string }>();

// ---- HTTP plumbing ----

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

interface Ctx {
  req: IncomingMessage;
  res: ServerResponse;
  method: string;
  path: string;
  query: URLSearchParams;
  body: any;
  params: Record<string, string>;
  origin: string;
}

type Handler = (ctx: Ctx) => unknown | Promise<unknown>;

/** A response with a non-200 status; handlers return plain objects for 200. */
class Reply {
  constructor(
    readonly status: number,
    readonly json: unknown,
  ) {}
}

function reply(status: number, json: unknown): Reply {
  return new Reply(status, json);
}

function sendJson(res: ServerResponse, status: number, json: unknown): void {
  const text = JSON.stringify(json ?? {});
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(text);
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

/** Text fields and file metadata from a multipart/form-data body. */
function parseMultipart(raw: Buffer, contentType: string): Record<string, unknown> {
  const boundary = /boundary="?([^";]+)"?/i.exec(contentType)?.[1];
  if (!boundary) return {};
  const out: Record<string, unknown> = {};
  const text = raw.toString("latin1");
  for (const part of text.split(`--${boundary}`)) {
    const headerEnd = part.indexOf("\r\n\r\n");
    if (headerEnd < 0) continue;
    const headers = part.slice(0, headerEnd);
    let content = part.slice(headerEnd + 4);
    if (content.endsWith("\r\n")) content = content.slice(0, -2);
    const name = /name="([^"]*)"/i.exec(headers)?.[1];
    if (!name) continue;
    const filename = /filename="([^"]*)"/i.exec(headers)?.[1];
    if (filename !== undefined) {
      const mimeType = /content-type:\s*([^\r\n]+)/i.exec(headers)?.[1]?.trim() ?? "";
      out[name] = { filename, mimeType, size: Buffer.byteLength(content, "latin1") };
    } else {
      out[name] = Buffer.from(content, "latin1").toString("utf8");
    }
  }
  return out;
}

async function parseBody(req: IncomingMessage): Promise<unknown> {
  const raw = await readBody(req);
  if (raw.length === 0) return null;
  const type = req.headers["content-type"] ?? "";
  if (type.includes("multipart/form-data")) return parseMultipart(raw, type);
  const text = raw.toString("utf8");
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** "me", "/me" and "/api/mobile/me" all mean "/api/mobile/me". */
function normalizeFailPath(p: string): string {
  const withSlash = p.startsWith("/") ? p : `/${p}`;
  if (withSlash.startsWith("/api/") || withSlash.startsWith("/app") || withSlash.startsWith("/__test")) {
    return withSlash;
  }
  return `/api/mobile${withSlash}`;
}

// ---- Router ----

const routes: Array<{ method: string; pattern: RegExp; keys: string[]; handler: Handler }> = [];

function route(method: string, path: string, handler: Handler): void {
  const keys: string[] = [];
  const source = path
    .split("/")
    .map((seg) => {
      if (seg.startsWith(":")) {
        keys.push(seg.slice(1));
        return "([^/]+)";
      }
      return seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    })
    .join("/");
  routes.push({ method, pattern: new RegExp(`^/api/mobile${source}$`), keys, handler });
}

// ---- Auth helpers ----

function requireSession(ctx: Ctx): void {
  const header = String(ctx.req.headers.authorization ?? "");
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token) throw new HttpError(401, "Sign in required.");
  if (!state.liveTokens.has(token)) {
    throw new HttpError(401, "Session expired or invalid. Please sign in again.");
  }
}

function requireAdmin(ctx: Ctx): void {
  requireSession(ctx);
  if (state.role !== "admin") throw new HttpError(403, ADMIN_ONLY);
}

function sessionEmail(): string {
  return state.portalUsers[0]?.email ?? "tessa@example.com";
}

function displayName(email: string): string {
  const local = (email.split("@")[0] ?? "Family").replace(/[._-]+/g, " ").trim();
  return local ? local.charAt(0).toUpperCase() + local.slice(1) : "Family";
}

// ---- Auth ----

let signedInEmail = "tessa@example.com";

route("POST", "/auth/request-code", (ctx) => {
  const email = String(ctx.body?.email ?? "").trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    throw new HttpError(400, "Enter a valid email address.");
  }
  return { ok: true };
});

route("POST", "/auth/verify-code", (ctx) => {
  const email = String(ctx.body?.email ?? "").trim().toLowerCase();
  const code = String(ctx.body?.code ?? "").trim();
  if (!/^\d{6}$/.test(code)) throw new HttpError(400, "Enter the 6-digit code from your email.");
  if (code !== LOGIN_CODE) throw new HttpError(401, "Incorrect code. Check the email and try again.");
  if (state.wiped) throw new HttpError(403, "No active household is assigned to this email.");
  const token = tokenFor(state.seed);
  state.liveTokens.add(token);
  signedInEmail = email;
  return { token, user: { email, familyId: state.familyId, role: state.role } };
});

route("POST", "/auth/logout", (ctx) => {
  const header = String(ctx.req.headers.authorization ?? "");
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  state.liveTokens.delete(token);
  return { ok: true };
});

// ---- Me & settings ----

route("GET", "/me", (ctx) => {
  requireSession(ctx);
  return {
    email: signedInEmail,
    familyId: state.familyId,
    role: state.role,
    authMethod: "mobile-bearer",
    timezone: state.config.timezone,
    briefingHour: state.config.briefingHour,
    briefingMinute: state.config.briefingMinute,
    briefingPrefs: state.config.briefingPrefs,
    approvalMode: state.config.approvalMode,
    aiConfig: state.aiConfig,
  };
});

route("POST", "/settings/mode", (ctx) => {
  requireAdmin(ctx);
  const mode = String(ctx.body?.mode ?? "").toLowerCase();
  if (mode !== "strict" && mode !== "smart" && mode !== "relaxed") {
    throw new HttpError(400, "Invalid mode. Use strict | smart | relaxed.");
  }
  state.config.approvalMode = mode;
  return { ok: true, approval_mode: mode };
});

route("POST", "/settings/briefing", (ctx) => {
  requireSession(ctx);
  const b = ctx.body ?? {};
  if (typeof b.timezone === "string" && b.timezone) state.config.timezone = b.timezone;
  if (typeof b.briefingHour === "number") state.config.briefingHour = b.briefingHour;
  if (typeof b.briefingMinute === "number") state.config.briefingMinute = b.briefingMinute;
  if (b.briefingPrefs && typeof b.briefingPrefs === "object") {
    state.config.briefingPrefs = { ...state.config.briefingPrefs, ...b.briefingPrefs };
  }
  return { ok: true, config: state.config };
});

route("GET", "/briefing/preview", (ctx) => {
  requireSession(ctx);
  return { ok: true, preview: BRIEFING_PREVIEW };
});

// ---- Chat ----

route("GET", "/chat/history", (ctx) => {
  requireSession(ctx);
  const limit = Math.max(1, Math.min(200, Number(ctx.query.get("limit") ?? 50) || 50));
  const before = ctx.query.get("before") ?? undefined;
  const older = before ? state.messages.filter((m) => m.created_at < before) : state.messages;
  const page = older.slice(Math.max(0, older.length - limit));
  return {
    familyId: state.familyId,
    messages: page,
    hasMore: older.length > limit,
    stagedActions: before ? [] : state.stagedActions.filter((a) => a.status === "pending"),
  };
});

route("POST", "/chat/clear", (ctx) => {
  requireSession(ctx);
  state.messages = [];
  return { ok: true, clearedAt: nowIso() };
});

route("POST", "/chat/message", (ctx) => {
  requireSession(ctx);
  const body = (ctx.body ?? {}) as { text?: unknown; file?: { filename: string } };
  const text = typeof body.text === "string" ? body.text.trim() : "";
  const file = body.file && typeof body.file === "object" ? body.file : null;
  if (!text && !file) throw new HttpError(400, "Message text or file attachment is required.");
  const shown = file
    ? text
      ? `${text} [Attached: ${file.filename}]`
      : `[Attached: ${file.filename}]`
    : text;
  const userMessage = {
    id: nextId(state, "mob:"),
    channel: "app" as const,
    sender_id: `mobile:${signedInEmail}`,
    sender_name: displayName(signedInEmail),
    role: "user" as const,
    text: shown,
    created_at: nowIso(),
  };
  const assistantMessage = {
    id: nextId(state, "mob_reply:"),
    channel: "app" as const,
    sender_id: "kinbrain",
    sender_name: "Kinbrain",
    role: "assistant" as const,
    text: CHAT_REPLY,
    created_at: new Date(Date.now() + 1).toISOString(),
  };
  state.messages.push(userMessage, assistantMessage);
  state.undoable.set(CHAT_UNDO_ID, CHAT_COMMITTED_SUMMARY);
  return {
    reply: CHAT_REPLY,
    userMessage,
    assistantMessage,
    stagedActions: [],
    undoMutationId: CHAT_UNDO_ID,
    committedSummary: CHAT_COMMITTED_SUMMARY,
  };
});

route("POST", "/chat/actions/:id/confirm", (ctx) => {
  requireSession(ctx);
  const action = state.stagedActions.find((a) => a.id === ctx.params.id);
  if (!action) throw new HttpError(404, "Pending action not found.");
  const already = action.status !== "pending";
  if (!already) action.status = "confirmed";
  return { ok: true, status: action.status, summary: action.payload.summary };
});

route("POST", "/chat/actions/:id/ignore", (ctx) => {
  requireSession(ctx);
  const action = state.stagedActions.find((a) => a.id === ctx.params.id);
  if (!action) throw new HttpError(404, "Pending action not found.");
  if (action.status === "pending") action.status = "ignored";
  return { ok: true, status: action.status };
});

route("POST", "/chat/undo/:id", (ctx) => {
  requireSession(ctx);
  const summary = state.undoable.get(ctx.params.id!);
  if (summary === undefined) throw new HttpError(404, "Mutation not found.");
  state.undoable.delete(ctx.params.id!);
  return { ok: true, undone: true, status: "undone", summary: `Undid: ${summary}` };
});

// ---- Calendar ----

const DAY_MS = 24 * 60 * 60 * 1000;
const exdates = new Map<string, Set<string>>();

function localDateKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Event start as an instant (all-day dates are local midnight). */
function startInstant(e: CalendarEventRow): Date {
  if (e.all_day && /^\d{4}-\d{2}-\d{2}$/.test(e.start_at)) {
    const [y, m, d] = e.start_at.split("-").map(Number) as [number, number, number];
    return new Date(y, m - 1, d);
  }
  return new Date(e.start_at);
}

function publicEvent(e: CalendarEventRow): Omit<CalendarEventRow, "instanceDate" | "isRecurringInstance"> {
  const { instanceDate: _i, isRecurringInstance: _r, ...rest } = e;
  return rest;
}

/** Occurrences in [from, to]; weekly/daily repeats are expanded. */
function occurrences(from: Date, to: Date): unknown[] {
  const out: unknown[] = [];
  for (const e of state.events) {
    if (e.status === "cancelled") continue;
    const base = startInstant(e);
    const step = /FREQ=DAILY/i.test(e.rrule ?? "") ? 1 : /FREQ=WEEKLY/i.test(e.rrule ?? "") ? 7 : 0;
    if (!step) {
      if (base >= from && base <= to) out.push(publicEvent(e));
      continue;
    }
    const skipped = exdates.get(e.id) ?? new Set<string>();
    for (let i = 0; i < 400; i++) {
      const when = new Date(base.getTime());
      when.setDate(when.getDate() + i * step);
      if (when > to) break;
      if (when < from) continue;
      const key = localDateKey(when);
      if (skipped.has(key)) continue;
      const endShift = e.end_at ? new Date(new Date(e.end_at).getTime() + (when.getTime() - base.getTime())) : null;
      out.push({
        ...publicEvent(e),
        start_at: e.all_day ? key : when.toISOString(),
        end_at: endShift ? endShift.toISOString() : null,
        instanceDate: key,
        isRecurringInstance: true,
      });
    }
  }
  return out.sort((a: any, b: any) => String(a.start_at).localeCompare(String(b.start_at)));
}

function linksFromBody(raw: unknown): CalendarLink[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((l): l is { node_id: string; relation?: string } => !!l && typeof l.node_id === "string")
    .map((l) => ({ node_id: l.node_id, relation: l.relation ?? "ATTENDS", label: labelForNode(state, l.node_id) }));
}

route("GET", "/calendar", (ctx) => {
  requireSession(ctx);
  const now = Date.now();
  const from = new Date(ctx.query.get("from") ?? new Date(now - DAY_MS).toISOString());
  const to = new Date(ctx.query.get("to") ?? new Date(now + 30 * DAY_MS).toISOString());
  return {
    familyId: state.familyId,
    timezone: state.config.timezone,
    from: from.toISOString(),
    to: to.toISOString(),
    occurrences: occurrences(from, to),
    items: state.events.map(publicEvent),
  };
});

route("POST", "/calendar", (ctx) => {
  requireSession(ctx);
  const b = ctx.body ?? {};
  if (typeof b.title !== "string" || !b.title.trim() || typeof b.start_at !== "string") {
    throw new HttpError(400, "Invalid calendar event payload");
  }
  const id = `${slugify(b.title)}-${b.start_at.slice(0, 10)}-${nextId(state, "e")}`;
  const row: CalendarEventRow = {
    id,
    event_id: id,
    kind: b.kind === "routine" || b.kind === "deadline" ? b.kind : "event",
    title: b.title.trim(),
    start_at: b.start_at,
    end_at: typeof b.end_at === "string" ? b.end_at : null,
    all_day: b.all_day === true,
    location: typeof b.location === "string" ? b.location : null,
    notes: typeof b.notes === "string" ? b.notes : null,
    rrule: typeof b.rrule === "string" && b.rrule ? b.rrule : null,
    status: "confirmed",
    links: linksFromBody(b.links),
  };
  state.events.push(row);
  return reply(201, { ok: true, event: publicEvent(row) });
});

function feedJson(ctx: Ctx, f: MockState["feeds"][number]) {
  return { ...f, subscribeUrl: `${ctx.origin}/calendar/${f.token}.ics` };
}

route("GET", "/calendar/feeds", (ctx) => {
  requireSession(ctx);
  return { familyId: state.familyId, feeds: state.feeds.map((f) => feedJson(ctx, f)) };
});

route("POST", "/calendar/feeds", (ctx) => {
  requireSession(ctx);
  const b = ctx.body ?? {};
  const feed = {
    token: nextId(state, "feed_e2e_"),
    familyId: state.familyId,
    label: typeof b.label === "string" && b.label.trim() ? b.label.trim() : `${state.familyId} Family`,
    personId: typeof b.personId === "string" ? b.personId : null,
    kinds: Array.isArray(b.kinds) ? b.kinds : null,
    createdBy: sessionEmail(),
    createdAt: nowIso(),
  };
  state.feeds.push(feed);
  const subscribeUrl = `${ctx.origin}/calendar/${feed.token}.ics`;
  return reply(201, { ok: true, feed, subscribeUrl });
});

route("DELETE", "/calendar/feeds", (ctx) => {
  requireSession(ctx);
  const token = String(ctx.body?.token ?? ctx.query.get("token") ?? "").trim();
  if (!token) throw new HttpError(400, "Missing required field: token");
  const before = state.feeds.length;
  state.feeds = state.feeds.filter((f) => f.token !== token);
  const revoked = state.feeds.length < before;
  return reply(revoked ? 200 : 404, { ok: true, revoked });
});

route("PATCH", "/calendar/:id", (ctx) => {
  requireSession(ctx);
  const e = state.events.find((x) => x.id === ctx.params.id);
  if (!e) throw new HttpError(404, `Calendar event "${ctx.params.id}" not found`);
  const b = ctx.body ?? {};
  if (Array.isArray(b.attendees)) {
    for (const id of b.attendees) {
      const n = state.nodes.find((x) => x.id === id);
      if (!n || n.type !== "Person") throw new HttpError(400, `"${id}" is not a person`);
    }
  }
  if (Array.isArray(b.involves)) {
    for (const id of b.involves) {
      if (!state.nodes.some((x) => x.id === id)) throw new HttpError(400, `"${id}" isn't saved`);
    }
  }
  const nextLinks =
    Array.isArray(b.attendees) || Array.isArray(b.involves)
      ? [
          ...e.links
            .filter((l) => !(Array.isArray(b.attendees) && l.relation === "ATTENDS" && l.node_id.startsWith("person:")))
            .filter((l) => !(Array.isArray(b.involves) && l.relation === "ABOUT")),
          ...[...new Set<string>(Array.isArray(b.attendees) ? b.attendees : [])].map((id) => ({
            node_id: id,
            relation: "ATTENDS",
            label: labelForNode(state, id),
          })),
          ...[...new Set<string>(Array.isArray(b.involves) ? b.involves : [])].map((id) => ({
            node_id: id,
            relation: "ABOUT",
            label: labelForNode(state, id),
          })),
        ]
      : e.links;
  if (b.kind === "event" || b.kind === "routine" || b.kind === "deadline") e.kind = b.kind;
  if (typeof b.recurrenceInstanceDate === "string") {
    if (typeof b.start_at !== "string") {
      throw new HttpError(400, "start_at is required when rescheduling a recurrenceInstanceDate");
    }
    // One occurrence moves: skip it on the series and add a one-off copy.
    const skipped = exdates.get(e.id) ?? new Set<string>();
    skipped.add(b.recurrenceInstanceDate);
    exdates.set(e.id, skipped);
    const id = `${e.id}-${b.recurrenceInstanceDate}`;
    const copy: CalendarEventRow = {
      ...publicEvent(e),
      id,
      event_id: id,
      rrule: null,
      title: typeof b.title === "string" ? b.title : e.title,
      start_at: b.start_at,
      end_at: typeof b.end_at === "string" ? b.end_at : null,
      location: b.location !== undefined ? b.location : e.location,
      notes: b.notes !== undefined ? b.notes : e.notes,
      links: nextLinks,
    };
    state.events.push(copy);
    return { ok: true, event: publicEvent(copy) };
  }
  if (typeof b.title === "string") e.title = b.title;
  if (typeof b.start_at === "string") e.start_at = b.start_at;
  if (b.end_at !== undefined) e.end_at = b.end_at;
  if (typeof b.all_day === "boolean") e.all_day = b.all_day;
  if (b.location !== undefined) e.location = b.location;
  if (b.notes !== undefined) e.notes = b.notes;
  if (b.rrule !== undefined) e.rrule = b.rrule || null;
  if (typeof b.status === "string") e.status = b.status;
  e.links = nextLinks;
  return { ok: true, event: publicEvent(e) };
});

route("DELETE", "/calendar/:id", (ctx) => {
  requireSession(ctx);
  const instanceDate = ctx.query.get("instanceDate")?.trim();
  if (instanceDate) {
    const skipped = exdates.get(ctx.params.id!) ?? new Set<string>();
    skipped.add(instanceDate);
    exdates.set(ctx.params.id!, skipped);
    return { ok: true, skipped: true };
  }
  const before = state.events.length;
  state.events = state.events.filter((e) => e.id !== ctx.params.id);
  const deleted = state.events.length < before;
  return reply(deleted ? 200 : 404, { ok: true, deleted });
});

// ---- Mistake reports (👎) ----

const MISTAKE_REASONS = ["wrong_date", "wrong_person", "duplicate", "shouldnt_exist", "other"];

route("POST", "/mistakes", (ctx) => {
  requireSession(ctx);
  const b = ctx.body ?? {};
  if (!["app_chat", "app_event", "app_todo"].includes(String(b.source))) throw new HttpError(400, "Unknown source.");
  if (b.reason != null && !MISTAKE_REASONS.includes(String(b.reason))) throw new HttpError(400, "Unknown reason.");
  const target = b.targetKind === "event" ? state.events.find((e) => e.id === b.targetId) : undefined;
  const id = `mr_${state.mistakes.length + 1}`;
  state.mistakes.unshift({
    id,
    createdAt: new Date().toISOString(),
    reporterId: `portal:${sessionEmail()}`,
    reporterName: sessionEmail().split("@")[0],
    source: b.source,
    reason: b.reason ?? null,
    comment: typeof b.comment === "string" && b.comment.trim() ? b.comment.trim() : null,
    targetKind: b.targetKind ?? null,
    targetId: b.targetId ?? null,
    channelMsgId: null,
    status: "open",
    snapshot: {
      messages: [],
      briefing: null,
      todos: [],
      events: target
        ? [{ id: target.id, title: target.title, start_at: target.start_at, all_day: !!target.all_day, forPeople: [], role: "target" }]
        : [],
    },
  });
  return reply(201, { id });
});

route("GET", "/mistakes", (ctx) => {
  requireAdmin(ctx);
  const status = ctx.query.get("status");
  return { reports: state.mistakes.filter((m) => !status || m.status === status) };
});

route("POST", "/mistakes/:id/reviewed", (ctx) => {
  requireAdmin(ctx);
  const m = state.mistakes.find((x) => x.id === ctx.params.id);
  if (!m) throw new HttpError(404, "Not found.");
  m.status = "reviewed";
  return { ok: true };
});

route("DELETE", "/mistakes/:id", (ctx) => {
  requireAdmin(ctx);
  const before = state.mistakes.length;
  state.mistakes = state.mistakes.filter((x) => x.id !== ctx.params.id);
  if (state.mistakes.length === before) throw new HttpError(404, "Not found.");
  return { ok: true };
});

// ---- To-dos ----

function findTodo(id: string): TodoRow {
  const t = state.todos.find((x) => x.id === id);
  if (!t) throw new HttpError(404, `TODO "${id}" not found`);
  return t;
}

function shiftDate(date: string | null, days: number): string | null {
  if (!date) return date;
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return localDateKey(new Date(y, m - 1, d + days));
}

route("GET", "/todos", (ctx) => {
  requireSession(ctx);
  const status = ctx.query.get("status")?.trim() || "open";
  if (!["open", "done", "cancelled", "all"].includes(status)) {
    throw new HttpError(400, `Invalid status "${status}".`);
  }
  const todos = state.todos.filter((t) => status === "all" || t.status === status);
  return { familyId: state.familyId, todos };
});

route("POST", "/todos", (ctx) => {
  requireSession(ctx);
  const b = ctx.body ?? {};
  if (typeof b.title !== "string" || !b.title.trim()) throw new HttpError(400, "Invalid TODO payload");
  const row: TodoRow = {
    id: nextId(state, "todo:e2e-"),
    title: b.title.trim(),
    notes: typeof b.notes === "string" ? b.notes : null,
    assignee_person_id: typeof b.assignee_person_id === "string" ? b.assignee_person_id : null,
    priority: b.priority === "high" ? "high" : "normal",
    status: "open",
    due_date: typeof b.due_date === "string" ? b.due_date : null,
    rrule: typeof b.rrule === "string" ? b.rrule : null,
  };
  state.todos.push(row);
  return reply(201, { ok: true, todo: row });
});

route("PATCH", "/todos/:id", (ctx) => {
  requireSession(ctx);
  const t = findTodo(ctx.params.id!);
  const b = ctx.body ?? {};
  if (typeof b.title === "string") t.title = b.title;
  if (b.notes !== undefined) t.notes = b.notes;
  if (b.due_date !== undefined) t.due_date = b.due_date;
  if (b.priority === "high" || b.priority === "normal") t.priority = b.priority;
  if (b.assignee_person_id !== undefined) t.assignee_person_id = b.assignee_person_id;
  return { ok: true, todo: t };
});

route("POST", "/todos/:id/complete", (ctx) => {
  requireSession(ctx);
  const t = findTodo(ctx.params.id!);
  if (t.rrule) t.due_date = shiftDate(t.due_date, 7);
  else t.status = "done";
  return { ok: true, todo: t };
});

route("POST", "/todos/:id/reopen", (ctx) => {
  requireSession(ctx);
  const t = findTodo(ctx.params.id!);
  t.status = "open";
  return { ok: true, todo: t };
});

route("POST", "/todos/:id/skip", (ctx) => {
  requireSession(ctx);
  const t = findTodo(ctx.params.id!);
  if (!t.rrule) throw new HttpError(400, "Only a repeating to-do can be skipped.");
  t.due_date = shiftDate(t.due_date, 7);
  return { ok: true, todo: t };
});

route("DELETE", "/todos/:id", (ctx) => {
  requireSession(ctx);
  const before = state.todos.length;
  state.todos = state.todos.filter((t) => t.id !== ctx.params.id);
  if (state.todos.length === before) throw new HttpError(404, `TODO "${ctx.params.id}" not found`);
  return { ok: true, deleted: true, hard: ctx.query.get("hard") === "true" };
});

// ---- Family Brain ----

route("GET", "/graph", (ctx) => {
  requireSession(ctx);
  return {
    familyId: state.familyId,
    nodes: state.nodes,
    edges: state.edges.filter(
      (e) => state.nodes.some((n) => n.id === e.source_id) && state.nodes.some((n) => n.id === e.target_id)
    ),
    profiles: state.profiles,
    playbooks: state.playbooks,
  };
});

route("POST", "/node", (ctx) => {
  requireSession(ctx);
  const b = ctx.body ?? {};
  const type = typeof b.type === "string" ? b.type.trim() : "";
  const label = typeof b.label === "string" ? b.label.trim() : "";
  if (!type || !label) throw new HttpError(400, "Give a type and a name.");
  const id = nodeIdFor(type, label);
  const existing = state.nodes.find((n) => n.id === id);
  if (existing) return reply(409, { error: `${existing.label} is already saved.`, node: existing });
  const node = {
    id,
    type,
    label,
    props: typeof b.notes === "string" && b.notes ? { notes: b.notes } : {},
    updated_at: nowIso(),
  };
  state.nodes.push(node);
  return reply(201, { ok: true, node });
});

route("PATCH", "/node/:id", (ctx) => {
  requireSession(ctx);
  const node = state.nodes.find((n) => n.id === ctx.params.id);
  if (!node) throw new HttpError(404, `Node "${ctx.params.id}" not found`);
  const b = ctx.body ?? {};
  if (typeof b.label === "string") node.label = b.label;
  const patch: Record<string, unknown> = { ...(b.props ?? {}) };
  if (b.notes !== undefined) patch.notes = b.notes;
  for (const [k, v] of Object.entries(patch)) {
    if (v === null || v === "") delete node.props[k];
    else node.props = { ...node.props, [k]: v };
  }
  node.updated_at = nowIso();
  return { ok: true, node };
});

/** The files for the two documents in the mock household. */
const DOCUMENT_FILES: Record<string, Buffer> = {
  "doc:ferry-ticket": Buffer.from("%PDF-1.4 made-up ferry ticket"),
  "doc:beach-photo": Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5E" +
      "rkJggg==",
    "base64",
  ),
};

route("GET", "/node/:id/file", (ctx) => {
  requireSession(ctx);
  const node = state.nodes.find((n) => n.id === ctx.params.id);
  const file = DOCUMENT_FILES[ctx.params.id ?? ""];
  if (!node || !file) throw new HttpError(404, "Not found.");
  ctx.res.writeHead(200, {
    "Content-Type": String(node.props.mime_type),
    "Content-Disposition": `attachment; filename="${String(node.props.filename)}"`,
    "Cache-Control": "private, no-store",
  });
  ctx.res.end(file);
});

route("DELETE", "/node/:id", (ctx) => {
  requireSession(ctx);
  const before = state.nodes.length;
  state.nodes = state.nodes.filter((n) => n.id !== ctx.params.id);
  const deleted = state.nodes.length < before;
  return reply(deleted ? 200 : 404, { deleted });
});

route("POST", "/profile", (ctx) => {
  requireSession(ctx);
  const key = String(ctx.body?.key ?? "").trim() || "household";
  const content = String(ctx.body?.content ?? "").trim();
  const profile = { key, content, updated_at: nowIso() };
  state.profiles = [...state.profiles.filter((p) => p.key !== key), profile];
  return { ok: true, profile };
});

route("POST", "/merge", (ctx) => {
  requireSession(ctx);
  const { duplicateId, canonicalId } = (ctx.body ?? {}) as { duplicateId?: string; canonicalId?: string };
  if (!duplicateId || !canonicalId) throw new HttpError(400, "Missing duplicateId or canonicalId");
  if (duplicateId === canonicalId) {
    return reply(400, { merged: false, error: "Can't merge a record into itself." });
  }
  const dup = state.nodes.find((n) => n.id === duplicateId);
  const keep = state.nodes.find((n) => n.id === canonicalId);
  if (!dup || !keep) return reply(400, { merged: false, error: "Record not found." });
  state.nodes = state.nodes.filter((n) => n.id !== duplicateId);
  return { merged: true, repointedEdges: 2 };
});

route("GET", "/hygiene", (ctx) => {
  requireSession(ctx);
  return { familyId: state.familyId, report: state.hygiene };
});

route("POST", "/hygiene/run", (ctx) => {
  requireSession(ctx);
  return {
    ok: true,
    familyId: state.familyId,
    stagedCount: state.hygieneStagedCount,
    report: state.hygiene,
  };
});

// ---- People & access ----

route("GET", "/members/assignable", (ctx) => {
  requireSession(ctx);
  const ids = new Set(
    state.members.filter((m) => m.record.status === "active" && m.record.personId).map((m) => m.record.personId!)
  );
  const members = state.nodes
    .filter((n) => n.type === "Person" && ids.has(n.id))
    .map((n) => ({ personId: n.id, label: n.label }))
    .sort((a, b) => a.label.localeCompare(b.label));
  return { members, me: ids.has("person:tessa") ? "person:tessa" : null };
});

route("GET", "/people", (ctx) => {
  requireSession(ctx);
  return {
    familyId: state.familyId,
    members: state.members,
    invites: state.invites,
    portalUsers: state.portalUsers,
    peopleNodes: state.nodes.filter((n) => n.type === "Person"),
  };
});

function makeInvite(role: string) {
  const invite = {
    code: `JOIN-${String(100000 + state.counter + 1).slice(-6)}`,
    familyId: state.familyId,
    role,
    createdAt: nowIso(),
    createdBy: sessionEmail(),
  };
  state.counter += 1;
  state.invites.push(invite);
  return invite;
}

function memberRole(raw: unknown): string {
  return raw === "admin" || raw === "child" ? raw : "member";
}

route("POST", "/members/add", (ctx) => {
  requireAdmin(ctx);
  const b = ctx.body ?? {};
  const name = typeof b.name === "string" ? b.name.trim() : "";
  if (!name) throw new HttpError(400, "Name is required.");
  const role = memberRole(b.role);
  const email = typeof b.email === "string" && b.email.trim() ? b.email.trim().toLowerCase() : null;
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    throw new HttpError(400, "Invalid email address format.");
  }
  const personId = `person:${slugify(name)}`;
  if (!state.nodes.some((n) => n.id === personId)) {
    state.nodes.push({ id: personId, type: "Person", label: name, props: { role }, updated_at: nowIso() });
  }
  let emailAllowlisted = false;
  if (email && !state.allowlist.some((a) => a.pattern === email)) {
    state.allowlist.push({ pattern: email, label: name, addedBy: sessionEmail(), createdAt: nowIso() });
    emailAllowlisted = true;
  }
  const invite = b.generateTelegramInvite === true ? makeInvite(role) : undefined;
  return {
    ok: true,
    personId,
    name,
    role,
    emailAllowlisted,
    ...(invite ? { invite } : {}),
  };
});

function findMember(key: string) {
  if (!key || key.startsWith("email:") || key.startsWith("portal:")) {
    throw new HttpError(400, "Invalid member routingKey.");
  }
  const m = state.members.find((x) => x.key === key);
  if (!m) throw new HttpError(404, "Member not found.");
  return m;
}

route("POST", "/members/status", (ctx) => {
  requireAdmin(ctx);
  const m = findMember(String(ctx.body?.routingKey ?? "").trim());
  m.record.status = ctx.body?.status === "revoked" ? "revoked" : "active";
  return { ok: true, routingKey: m.key, status: m.record.status };
});

route("PATCH", "/members/:key", (ctx) => {
  requireAdmin(ctx);
  const m = findMember(ctx.params.key!);
  const b = ctx.body ?? {};
  if (typeof b.label === "string" && b.label.trim()) m.record.label = b.label.trim();
  if (b.role === "admin" || b.role === "member" || b.role === "child") m.record.role = b.role;
  if (b.status === "active" || b.status === "revoked") m.record.status = b.status;
  return { ok: true, routingKey: m.key, record: m.record };
});

route("DELETE", "/members/:key", (ctx) => {
  requireAdmin(ctx);
  const m = findMember(ctx.params.key!);
  state.members = state.members.filter((x) => x !== m);
  return { ok: true, deleted: true, routingKey: m.key };
});

route("POST", "/invites", (ctx) => {
  requireAdmin(ctx);
  return { ok: true, invite: makeInvite(memberRole(ctx.body?.role)) };
});

route("DELETE", "/invites/:code", (ctx) => {
  requireAdmin(ctx);
  const before = state.invites.length;
  state.invites = state.invites.filter((i) => i.code !== ctx.params.code);
  const deleted = state.invites.length < before;
  return reply(deleted ? 200 : 404, { ok: true, deleted });
});

// ---- MCP tokens ----

function mcpPublic(t: MockState["mcpTokens"][number]) {
  return t;
}

route("GET", "/mcp/tokens", (ctx) => {
  requireAdmin(ctx);
  return {
    familyId: state.familyId,
    endpointUrl: `${ctx.origin}/mcp`,
    tokens: state.mcpTokens.filter((t) => !t.revoked).map(mcpPublic),
  };
});

route("POST", "/mcp/tokens", (ctx) => {
  requireAdmin(ctx);
  const n = nextId(state, "");
  const token = `fmcp_e2e${n}_${"x".repeat(8)}secretpart${n}`;
  const record = {
    tokenHash: `hash_e2e_${n}`,
    tokenPrefix: token.slice(0, 10),
    familyId: state.familyId,
    label: typeof ctx.body?.label === "string" && ctx.body.label.trim() ? ctx.body.label.trim() : "MCP Client",
    scope: ctx.body?.scope === "read-write" ? ("read-write" as const) : ("read" as const),
    createdBy: sessionEmail(),
    createdAt: nowIso(),
    revoked: false,
  };
  state.mcpTokens.unshift(record);
  return { ok: true, token, record, endpointUrl: `${ctx.origin}/mcp` };
});

route("DELETE", "/mcp/tokens", (ctx) => {
  requireAdmin(ctx);
  const target = String(ctx.body?.tokenHash ?? ctx.body?.tokenPrefix ?? "").trim();
  if (!target) throw new HttpError(400, "Missing tokenHash or tokenPrefix");
  const t = state.mcpTokens.find((x) => !x.revoked && (x.tokenHash === target || x.tokenPrefix === target));
  if (t) t.revoked = true;
  return reply(t ? 200 : 404, { ok: true, revoked: Boolean(t) });
});

// ---- AI key ----

const AI_PROVIDERS = ["google", "anthropic", "openai", "openrouter", "ollama"];
const DEFAULT_MODEL: Record<string, string> = {
  google: "gemini-2.5-flash",
  anthropic: "claude-sonnet-4-5",
  openai: "gpt-4.1-mini",
  openrouter: "openrouter/auto",
  ollama: "llama3.1",
};

route("POST", "/ai-config", (ctx) => {
  requireAdmin(ctx);
  const b = ctx.body ?? {};
  const provider = String(b.provider ?? "").toLowerCase();
  if (!AI_PROVIDERS.includes(provider)) throw new HttpError(400, "Invalid provider.");
  const apiKey = typeof b.apiKey === "string" ? b.apiKey.trim() : "";
  const baseUrl = typeof b.baseUrl === "string" && b.baseUrl ? b.baseUrl : undefined;
  // Like the Worker: an empty key keeps the saved one for the same provider; omitted
  // headers are kept (same provider, still a custom endpoint); {} clears them.
  const prev = state.aiConfig;
  const same = prev.provider === provider;
  const custom = provider === "openrouter" || provider === "ollama" || (provider === "openai" && Boolean(baseUrl));
  let headerNames = same && custom ? prev.headerNames : undefined;
  if (b.headers !== undefined) {
    const names = Object.keys(b.headers as Record<string, string>);
    if (names.length && !custom) {
      throw new HttpError(400, "Extra headers only work with a custom endpoint (a base URL, OpenRouter or Ollama).");
    }
    headerNames = names.length ? names : undefined;
  }
  state.aiConfig = {
    provider,
    model: typeof b.model === "string" && b.model ? b.model : DEFAULT_MODEL[provider]!,
    hasCustomKey: Boolean(apiKey) || (same && prev.hasCustomKey),
    ...(apiKey ? { keyHint: `…${apiKey.slice(-4)}` } : same && prev.keyHint ? { keyHint: prev.keyHint } : {}),
    ...(baseUrl ? { baseUrl } : {}),
    ...(headerNames?.length ? { headerNames } : {}),
  };
  return { ok: true, config: state.aiConfig };
});

route("DELETE", "/ai-config", (ctx) => {
  requireAdmin(ctx);
  state.aiConfig = { provider: "google", model: DEFAULT_MODEL.google!, hasCustomKey: false };
  return { ok: true, config: state.aiConfig };
});

// ---- Email ----

route("GET", "/email", (ctx) => {
  requireSession(ctx);
  return {
    familyId: state.familyId,
    routes: state.emailRoutes,
    allowlist: state.allowlist,
    recentEmails: [],
  };
});

route("POST", "/email/allowlist", (ctx) => {
  requireAdmin(ctx);
  const pattern = String(ctx.body?.pattern ?? "").trim().toLowerCase();
  if (!pattern.includes("@") || pattern.length < 3) {
    throw new HttpError(400, "Enter an email address or @domain.");
  }
  if (state.allowlist.some((a) => a.pattern === pattern)) {
    throw new HttpError(400, `${pattern} is already allowed.`);
  }
  const entry = {
    pattern,
    ...(typeof ctx.body?.label === "string" && ctx.body.label ? { label: ctx.body.label } : {}),
    addedBy: sessionEmail(),
    createdAt: nowIso(),
  };
  state.allowlist.push(entry);
  return { ok: true, entry };
});

route("DELETE", "/email/allowlist/:pattern", (ctx) => {
  requireAdmin(ctx);
  const before = state.allowlist.length;
  state.allowlist = state.allowlist.filter((a) => a.pattern !== ctx.params.pattern);
  const removed = state.allowlist.length < before;
  return reply(removed ? 200 : 404, { ok: true, removed });
});

// ---- Security ----

route("GET", "/security/vault", (ctx) => {
  requireAdmin(ctx);
  return { familyId: state.familyId, ...state.vault, keys: [] };
});

route("POST", "/security/rotate-key", (ctx) => {
  requireAdmin(ctx);
  const retired = state.vault.activeVersion;
  state.vault.activeVersion += 1;
  let reencryptedCount = 0;
  let migratedCount = 0;
  if (ctx.body?.reencryptExisting) {
    reencryptedCount = state.vault.encryptedDocs;
    migratedCount = state.vault.legacyUnencryptedDocs;
    state.vault.encryptedDocs += state.vault.legacyUnencryptedDocs;
    state.vault.legacyUnencryptedDocs = 0;
  }
  return {
    ok: true,
    familyId: state.familyId,
    activeVersion: state.vault.activeVersion,
    retiredVersions: [retired],
    fingerprint: `fp_v${state.vault.activeVersion}`,
    reencryptedCount,
    migratedCount,
    prunedVersions: [],
    vault: state.vault,
  };
});

route("POST", "/security/migrate-r2", (ctx) => {
  requireAdmin(ctx);
  const migratedCount = state.vault.legacyUnencryptedDocs;
  state.vault.encryptedDocs += migratedCount;
  state.vault.legacyUnencryptedDocs = 0;
  return {
    ok: true,
    familyId: state.familyId,
    reencryptedCount: 0,
    migratedCount,
    prunedVersions: [],
    vault: state.vault,
  };
});

route("POST", "/security/shred-files", (ctx) => {
  requireAdmin(ctx);
  const expected = `SHRED ${state.familyId}`;
  if (String(ctx.body?.confirm ?? "").trim() !== expected) {
    throw new HttpError(400, `Confirmation mismatch. Pass { "confirm": "${expected}" }.`);
  }
  const affectedDocuments = state.vault.encryptedDocs + state.vault.legacyUnencryptedDocs;
  state.vault.shreddedDocs += affectedDocuments;
  state.vault.encryptedDocs = 0;
  state.vault.legacyUnencryptedDocs = 0;
  state.vault.shredCount += 1;
  return {
    ok: true,
    familyId: state.familyId,
    destroyedKeyVersions: [state.vault.activeVersion],
    deletedR2Objects: affectedDocuments,
    affectedDocuments,
    shreddedAt: nowIso(),
    vault: state.vault,
  };
});

route("POST", "/security/wipe-household", (ctx) => {
  requireAdmin(ctx);
  const expected = `WIPE ${state.familyId}`;
  if (String(ctx.body?.confirm ?? "").trim() !== expected) {
    throw new HttpError(400, `Confirmation mismatch. Pass { "confirm": "${expected}" }.`);
  }
  const destroyed = [state.vault.activeVersion];
  wipe(state);
  return {
    ok: true,
    familyId: state.familyId,
    destroyedKeyVersions: destroyed,
    tablesCleared: 12,
    deletedR2Objects: 17,
    deletedKvKeys: 9,
  };
});

// ---- Static web app ----

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
  ".otf": "font/otf",
  ".ttf": "font/ttf",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".frag": "text/plain",
  ".bin": "application/octet-stream",
};

function serveStatic(path: string, res: ServerResponse): void {
  let rel = decodeURIComponent(path.slice("/app/".length));
  if (!rel) rel = "index.html";
  const file = normalize(join(appDir, rel));
  const inside = file === appDir || file.startsWith(appDir + sep);
  const target = inside && existsSync(file) && statSync(file).isFile() ? file : indexHtml;
  res.writeHead(200, {
    "Content-Type": MIME[extname(target).toLowerCase()] ?? "application/octet-stream",
    "Cache-Control": "no-store",
  });
  createReadStream(target).pipe(res);
}

// ---- Server ----

async function handleTest(ctx: Ctx): Promise<void> {
  const { res, method, path } = ctx;
  if (method === "GET" && path === "/__test/health") return sendJson(res, 200, { ok: true });
  if (method === "GET" && path === "/__test/calls") return sendJson(res, 200, callLog);
  if (method === "POST" && path === "/__test/reset") {
    const seed = String(ctx.body?.seed ?? "member") as SeedName;
    if (!SEEDS.includes(seed)) return sendJson(res, 400, { error: `Unknown seed "${seed}".` });
    state = createState(seed);
    signedInEmail = "tessa@example.com";
    exdates.clear();
    callLog = [];
    failures.clear();
    return sendJson(res, 200, { ok: true, seed });
  }
  if (method === "POST" && path === "/__test/fail") {
    const target = String(ctx.body?.path ?? "");
    const status = Number(ctx.body?.status);
    if (!target || !Number.isInteger(status)) {
      return sendJson(res, 400, { error: "Give { path, status, error? }." });
    }
    failures.set(normalizeFailPath(target), {
      status,
      ...(typeof ctx.body?.method === "string" ? { method: ctx.body.method.toUpperCase() } : {}),
      ...(typeof ctx.body?.error === "string" ? { error: ctx.body.error } : {}),
    });
    return sendJson(res, 200, { ok: true });
  }
  return sendJson(res, 404, { error: "Not found" });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? `localhost:${PORT}`}`);
  const method = (req.method ?? "GET").toUpperCase();
  const path = url.pathname;
  try {
    if (path === "/" || path === "/app") {
      res.writeHead(302, { Location: "/app/" });
      res.end();
      return;
    }
    if (path.startsWith("/app/")) return serveStatic(path, res);

    const body = method === "GET" || method === "HEAD" ? null : await parseBody(req);
    const ctx: Ctx = {
      req,
      res,
      method,
      path,
      query: url.searchParams,
      body,
      params: {},
      origin: url.origin,
    };

    if (path.startsWith("/__test/")) return await handleTest(ctx);

    if (!path.startsWith("/api/")) return sendJson(res, 404, { error: "Not found" });

    callLog.push({ method, path, body });

    const failure = failures.get(path);
    if (failure && (!failure.method || failure.method === method)) {
      failures.delete(path);
      if (failure.status === 0) {
        // A bare socket close gets retried by Chrome on a reused keep-alive
        // connection (so the retry would succeed), and garbage is read as an
        // HTTP/0.9 body. Promise a body, then cut the connection mid-way: the
        // request fails with a network error and is not retried.
        req.socket.end(
          "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 4096\r\n\r\n{",
          () => req.socket.destroy(),
        );
        return;
      }
      return sendJson(res, failure.status, failure.error !== undefined ? { error: failure.error } : {});
    }

    for (const r of routes) {
      if (r.method !== method) continue;
      const m = r.pattern.exec(path);
      if (!m) continue;
      r.keys.forEach((k, i) => {
        ctx.params[k] = decodeURIComponent(m[i + 1]!);
      });
      const out = await r.handler(ctx);
      if (res.writableEnded) return; // The handler sent a file itself.
      if (out instanceof Reply) return sendJson(res, out.status, out.json);
      return sendJson(res, 200, out);
    }
    return sendJson(res, 404, { error: "Not found" });
  } catch (error) {
    if (error instanceof HttpError) return sendJson(res, error.status, { error: error.message });
    console.error("[mock] handler error", error);
    return sendJson(res, 500, { error: "Internal server error" });
  }
});

server.listen(PORT, () => {
  console.log(`[mock] Kinbrain mock API + web app on http://localhost:${PORT}/app/`);
});
