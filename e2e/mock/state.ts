/**
 * Seed data and in-memory state for the mock Kinbrain API used by the Playwright
 * suite. The household mirrors the app's demo household (mobile/lib/net/demo_api.dart):
 * Tessa, Viv, Ella, Grandma Jean, Biscuit the dog, in family `hartley`.
 *
 * Pure data + mutators, Node built-ins only. The server (server.ts) owns HTTP.
 */

export type SeedName = "member" | "admin";
export const SEEDS: readonly SeedName[] = ["member", "admin"];

export const FAMILY_ID = "hartley";
export const DEFAULT_EMAIL = "tessa@example.com";
export const LOGIN_CODE = "123456";
export const ADMIN_ONLY = "Only a household admin can do that.";

/** The Bearer token the mock hands out (and accepts) for a seed. */
export function tokenFor(seed: SeedName): string {
  return `e2e-token-${seed}`;
}

/** The first message in Chat after sign-in. */
export const GREETING =
  "Hi Tessa, I'm Kinbrain. Tell me anything about the household and I'll remember it.";
/** The reply to any chat message the app sends. */
export const CHAT_REPLY = "Added oat milk to the shopping list.";
export const CHAT_UNDO_ID = "mut_e2e_1";
export const CHAT_COMMITTED_SUMMARY = "Added oat milk";
export const STAGED_ACTION_ID = "act_1";
export const STAGED_ACTION_SUMMARY =
  "Year 4 trip to the Science Museum on Friday. Packed lunch, and the consent form back by Monday. Add both?";
export const BRIEFING_PREVIEW = `Good morning Tessa.

Today: Ella's swimming at 17:00 (goggles!).
Tomorrow: Viv's dentist at 09:30.

To-dos: return the library books (overdue), book the Golf's MOT.
Heads-up: car insurance renews in 9 days.`;

// ---- Shapes (as the server sends them) ----

export interface ChatMessageRow {
  id: string;
  channel: "app";
  sender_id: string;
  sender_name: string;
  role: "user" | "assistant";
  text: string;
  created_at: string;
}

export interface StagedActionRow {
  id: string;
  proposed_by: string;
  status: string;
  created_at: string;
  payload: { summary: string; calendarProposals?: unknown[]; todoProposals?: unknown[] };
}

export interface CalendarLink {
  node_id: string;
  relation: string;
  label?: string;
}

export interface CalendarEventRow {
  id: string;
  event_id: string;
  kind: "event" | "routine" | "deadline";
  title: string;
  start_at: string;
  end_at: string | null;
  all_day: boolean;
  location: string | null;
  notes: string | null;
  rrule: string | null;
  status: string;
  links: CalendarLink[];
  instanceDate?: string;
  isRecurringInstance?: boolean;
}

export interface TodoRow {
  id: string;
  title: string;
  notes: string | null;
  assignee_person_id: string | null;
  priority: "normal" | "high";
  status: "open" | "done" | "cancelled";
  due_date: string | null;
  rrule: string | null;
}

export interface NodeRow {
  id: string;
  type: string;
  label: string;
  props: Record<string, unknown>;
  updated_at: string;
}

export interface MemberRow {
  key: string;
  record: {
    familyId: string;
    role: string;
    status: "active" | "revoked";
    label?: string;
    personId?: string;
    email?: string;
    pairedAt: string;
  };
}

export interface InviteRow {
  code: string;
  familyId: string;
  role: string;
  createdAt: string;
  createdBy: string;
}

export interface PortalUserRow {
  email: string;
  familyId: string;
  role: string;
  status: string;
  label?: string;
  personId?: string;
}

export interface McpTokenRow {
  tokenHash: string;
  tokenPrefix: string;
  familyId: string;
  label: string;
  scope: "read" | "read-write";
  createdBy: string;
  createdAt: string;
  revoked: boolean;
}

export interface FeedRow {
  token: string;
  familyId: string;
  label: string;
  personId: string | null;
  kinds: string[] | null;
  createdBy: string;
  createdAt: string;
}

export interface AiConfigRow {
  provider: string;
  model: string;
  hasCustomKey: boolean;
  keyHint?: string;
  baseUrl?: string;
  headerNames?: string[];
}

export interface AllowlistRow {
  pattern: string;
  label?: string;
  addedBy: string;
  createdAt: string;
}

export interface HygieneReport {
  duplicateMerges: unknown[];
  duplicateCalendarEvents: unknown[];
  duplicateTodos: unknown[];
  expiredEvents: unknown[];
  overdueTasks: unknown[];
  expiringWarranties: unknown[];
}

export interface MockState {
  seed: SeedName;
  role: "member" | "admin";
  familyId: string;
  /** Tokens the mock accepts right now (sign-out, wipe and reset revoke). */
  liveTokens: Set<string>;
  /** Set by a successful wipe; the next sign-in sees an empty household. */
  wiped: boolean;
  config: {
    timezone: string;
    briefingHour: number;
    briefingMinute: number;
    briefingPrefs: {
      enabled: boolean;
      includeCalendar: boolean;
      includeTodos: boolean;
      includeDeadlines: boolean;
      includeWarranties: boolean;
      includeOverdueTasks: boolean;
    };
    approvalMode: "strict" | "smart" | "relaxed";
  };
  aiConfig: AiConfigRow;
  messages: ChatMessageRow[];
  stagedActions: StagedActionRow[];
  undoable: Map<string, string>;
  events: CalendarEventRow[];
  todos: TodoRow[];
  /** 👎 mistake reports, as the real API lists them. */
  mistakes: Array<Record<string, unknown>>;
  nodes: NodeRow[];
  edges: Array<{ source_id: string; target_id: string; relation: string; props: Record<string, unknown> }>;
  profiles: Array<{ key: string; content: string; updated_at: string }>;
  playbooks: Array<{ id: string; title: string; body: string }>;
  members: MemberRow[];
  invites: InviteRow[];
  portalUsers: PortalUserRow[];
  mcpTokens: McpTokenRow[];
  feeds: FeedRow[];
  emailRoutes: Array<{ address: string; label?: string }>;
  allowlist: AllowlistRow[];
  hygiene: HygieneReport;
  /** What POST hygiene/run reports as staged. */
  hygieneStagedCount: number;
  vault: {
    activeVersion: number;
    encryptedDocs: number;
    legacyUnencryptedDocs: number;
    shreddedDocs: number;
    shredCount: number;
  };
  counter: number;
}

// ---- Dates relative to today (local time, like the app's demo) ----

function today(): Date {
  const n = new Date();
  return new Date(n.getFullYear(), n.getMonth(), n.getDate());
}

/** ISO instant (UTC) for local today + days at hour:minute. */
export function at(days: number, hour: number, minute = 0): string {
  const d = today();
  d.setDate(d.getDate() + days);
  d.setHours(hour, minute, 0, 0);
  return d.toISOString();
}

/** Local date YYYY-MM-DD for today + days. */
export function day(days: number): string {
  const d = today();
  d.setDate(d.getDate() + days);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}

function nowIso(): string {
  return new Date().toISOString();
}

function event(
  id: string,
  fields: Partial<CalendarEventRow> & Pick<CalendarEventRow, "kind" | "title" | "start_at">,
): CalendarEventRow {
  return {
    id,
    event_id: id,
    end_at: null,
    all_day: false,
    location: null,
    notes: null,
    rrule: null,
    status: "confirmed",
    links: [],
    ...fields,
  };
}

function todo(id: string, fields: Partial<TodoRow> & Pick<TodoRow, "title">): TodoRow {
  return {
    id,
    notes: null,
    assignee_person_id: null,
    priority: "normal",
    status: "open",
    due_date: null,
    rrule: null,
    ...fields,
  };
}

function node(id: string, type: string, label: string, props: Record<string, unknown> = {}): NodeRow {
  return { id, type, label, props, updated_at: at(-2, 9) };
}

export function createState(seed: SeedName): MockState {
  const role = seed === "admin" ? "admin" : "member";
  const created = at(-7, 9);
  return {
    seed,
    role,
    familyId: FAMILY_ID,
    liveTokens: new Set([tokenFor(seed)]),
    wiped: false,
    config: {
      timezone: "Europe/London",
      briefingHour: 7,
      briefingMinute: 30,
      briefingPrefs: {
        enabled: true,
        includeCalendar: true,
        includeTodos: true,
        includeDeadlines: true,
        includeWarranties: true,
        includeOverdueTasks: true,
      },
      approvalMode: "smart",
    },
    aiConfig: {
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      hasCustomKey: true,
      keyHint: "…a1b2",
    },
    messages: [
      {
        id: "m0",
        channel: "app",
        sender_id: "kinbrain",
        sender_name: "Kinbrain",
        role: "assistant",
        text: GREETING,
        created_at: at(-2, 9),
      },
      {
        id: "m1",
        channel: "app",
        sender_id: `mobile:${DEFAULT_EMAIL}`,
        sender_name: "Tessa",
        role: "user",
        text: "Swimming for Ella moved to Thursdays 5pm from next week",
        created_at: at(-1, 19, 2),
      },
      {
        id: "m2",
        channel: "app",
        sender_id: "kinbrain",
        sender_name: "Kinbrain",
        role: "assistant",
        text: "Moved Ella's **swimming** to Thursdays at 5pm, starting next Thursday. It was on Tuesdays.",
        created_at: at(-1, 19, 3),
      },
    ],
    stagedActions: [
      {
        id: STAGED_ACTION_ID,
        proposed_by: "Kinbrain",
        status: "pending",
        created_at: at(0, 7, 45),
        payload: {
          summary: STAGED_ACTION_SUMMARY,
          calendarProposals: [{ op: "upsert", kind: "event", title: "Science Museum trip", start_at: day(2), all_day: true }],
          todoProposals: [{ op: "upsert", title: "Return the consent form", due_date: day(4) }],
        },
      },
    ],
    undoable: new Map(),
    events: [
      event("cal:swim", {
        kind: "routine",
        title: "Ella's swimming",
        start_at: at(0, 17),
        end_at: at(0, 18),
        location: "Leisure Centre",
        rrule: "FREQ=WEEKLY",
        links: [{ node_id: "person:ella", relation: "ATTENDS", label: "Ella" }],
      }),
      event("cal:dentist", {
        kind: "event",
        title: "Dentist: Viv",
        start_at: at(1, 9, 30),
        location: "Smile Dental",
        links: [{ node_id: "person:viv", relation: "ATTENDS", label: "Viv" }],
      }),
      event("cal:football", {
        kind: "event",
        title: "Ella's football",
        start_at: at(3, 10),
        location: "Millbrook Rec",
        notes: "Shin pads. Viv driving.",
      }),
      event("cal:tea", {
        kind: "event",
        title: "Grandma Jean's birthday tea",
        start_at: at(3, 15),
      }),
      event("cal:insurance", {
        kind: "deadline",
        title: "Car insurance renews",
        start_at: day(9),
        all_day: true,
      }),
    ],
    mistakes: [],
    todos: [
      todo("todo:1", { title: "Book MOT for the Golf", priority: "high", due_date: day(6) }),
      todo("todo:2", { title: "Return library books", due_date: day(-1) }),
      todo("todo:3", {
        title: "Buy a birthday present for Grandma Jean",
        assignee_person_id: "person:tessa",
        due_date: day(2),
      }),
      todo("todo:4", { title: "Water the plants", rrule: "FREQ=WEEKLY", due_date: day(1) }),
      todo("todo:5", { title: "Renew passports", status: "done", due_date: day(-5) }),
    ],
    nodes: [
      node("person:tessa", "Person", "Tessa", { role: "admin", email: DEFAULT_EMAIL }),
      node("person:viv", "Person", "Viv", { notes: "Does the Saturday football run." }),
      node("person:ella", "Person", "Ella", { notes: "Year 4 at St Mary's. Swimming on Thursdays." }),
      node("person:grandma-jean", "Person", "Grandma Jean", { notes: "Birthday this Saturday." }),
      node("pet:biscuit", "Pet", "Biscuit", { notes: "Cockapoo. Vaccinations due in March." }),
      node("org:st-marys", "Organization", "St Mary's Primary"),
      node("place:leisure-centre", "Place", "Leisure Centre"),
      node("vehicle:golf", "Vehicle", "VW Golf", { registration: "AB19 XYZ", mot_due: "next week" }),
      node("asset:boiler", "Asset", "Boiler", { notes: "Service due in January." }),
      node("account:car-insurance", "Account", "Car insurance", { renews: "in 9 days" }),
      node("doc:ferry-ticket", "Document", "ferry ticket", {
        r2_key: "demo/mobile/1/ferry-ticket.pdf",
        mime_type: "application/pdf",
        kind: "document",
        filename: "ferry-ticket.pdf",
      }),
      node("doc:beach-photo", "Document", "beach photo", {
        r2_key: "demo/mobile/2/beach.png",
        mime_type: "image/png",
        kind: "image",
        filename: "beach.png",
      }),
    ],
    edges: [
      { source_id: "person:ella", target_id: "org:st-marys", relation: "ATTENDS", props: {} },
      { source_id: "person:ella", target_id: "place:leisure-centre", relation: "ATTENDS", props: {} },
      { source_id: "person:tessa", target_id: "person:ella", relation: "PARENT_OF", props: {} },
      { source_id: "person:viv", target_id: "person:ella", relation: "PARENT_OF", props: {} },
      { source_id: "person:viv", target_id: "vehicle:golf", relation: "OWNS", props: {} },
      { source_id: "account:car-insurance", target_id: "vehicle:golf", relation: "COVERS", props: {} },
      { source_id: "person:tessa", target_id: "pet:biscuit", relation: "OWNS", props: {} },
    ],
    profiles: [
      {
        key: "household",
        content:
          "Tessa, Viv and Ella (9) live in Millbrook with Biscuit the dog. School run at 08:20; Grandma Jean helps on Wednesdays.",
        updated_at: created,
      },
    ],
    playbooks: [
      {
        id: "pb:holiday",
        title: "Holiday packing",
        body: "Passports, chargers, Ella's inhaler, snacks for the car.",
      },
    ],
    members: [
      {
        key: "telegram:111111",
        record: {
          familyId: FAMILY_ID,
          role: "admin",
          status: "active",
          label: "Tessa",
          personId: "person:tessa",
          email: DEFAULT_EMAIL,
          pairedAt: created,
        },
      },
      {
        key: "telegram:333333",
        record: {
          familyId: FAMILY_ID,
          role: "member",
          status: "active",
          label: "Viv",
          personId: "person:viv",
          email: "viv@example.com",
          pairedAt: created,
        },
      },
      {
        key: "telegram:222222",
        record: {
          familyId: FAMILY_ID,
          role: "child",
          status: "active",
          label: "Ella",
          personId: "person:ella",
          pairedAt: created,
        },
      },
    ],
    invites: [
      { code: "JOIN-7KQ2XD", familyId: FAMILY_ID, role: "member", createdAt: at(-1, 12), createdBy: DEFAULT_EMAIL },
    ],
    portalUsers: [
      { email: DEFAULT_EMAIL, familyId: FAMILY_ID, role: role, status: "active", label: "Tessa", personId: "person:tessa" },
      { email: "viv@example.com", familyId: FAMILY_ID, role: "member", status: "active", label: "Viv", personId: "person:viv" },
      { email: "jean@example.com", familyId: FAMILY_ID, role: "member", status: "active", label: "Jean" },
    ],
    mcpTokens: [
      {
        tokenHash: "hash_claude_desktop",
        tokenPrefix: "fmcp_9f3a",
        familyId: FAMILY_ID,
        label: "Claude Desktop",
        scope: "read",
        createdBy: DEFAULT_EMAIL,
        createdAt: created,
        revoked: false,
      },
    ],
    feeds: [
      {
        token: "feed_family_1",
        familyId: FAMILY_ID,
        label: "Family calendar",
        personId: null,
        kinds: null,
        createdBy: DEFAULT_EMAIL,
        createdAt: created,
      },
    ],
    emailRoutes: [{ address: "hartley@in.example.com", label: "Household inbox" }],
    allowlist: [{ pattern: DEFAULT_EMAIL, label: "Tessa", addedBy: DEFAULT_EMAIL, createdAt: created }],
    hygiene: {
      duplicateMerges: [{ duplicateId: "person:jean", canonicalId: "person:grandma-jean" }],
      duplicateCalendarEvents: [],
      duplicateTodos: [],
      expiredEvents: [],
      overdueTasks: [{ id: "todo:2", title: "Return library books" }],
      expiringWarranties: [{ id: "asset:boiler", label: "Boiler" }],
    },
    hygieneStagedCount: 3,
    vault: {
      activeVersion: 2,
      encryptedDocs: 14,
      legacyUnencryptedDocs: 3,
      shreddedDocs: 0,
      shredCount: 0,
    },
    counter: 0,
  };
}

/** A short unique suffix for ids the mock mints. */
export function nextId(state: MockState, prefix: string): string {
  state.counter += 1;
  return `${prefix}${state.counter}`;
}

export function slugify(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "item"
  );
}

const NODE_PREFIX: Record<string, string> = {
  Person: "person",
  Pet: "pet",
  Place: "place",
  Organization: "org",
  Vehicle: "vehicle",
  Asset: "asset",
  Account: "account",
  Document: "doc",
};

export function nodeIdFor(type: string, label: string): string {
  return `${NODE_PREFIX[type] ?? type.toLowerCase()}:${slugify(label)}`;
}

export function labelForNode(state: MockState, id: string): string | undefined {
  return state.nodes.find((n) => n.id === id)?.label;
}

/** Empties the household, as POST security/wipe-household does. */
export function wipe(state: MockState): void {
  state.wiped = true;
  state.liveTokens.clear();
  state.messages = [];
  state.stagedActions = [];
  state.events = [];
  state.todos = [];
  state.nodes = [];
  state.edges = [];
  state.profiles = [];
  state.playbooks = [];
  state.members = [];
  state.invites = [];
  state.mcpTokens = [];
  state.feeds = [];
  state.allowlist = [];
  state.vault = { activeVersion: 1, encryptedDocs: 0, legacyUnencryptedDocs: 0, shreddedDocs: 0, shredCount: 0 };
}

export { nowIso };
