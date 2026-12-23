import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { TELEGRAM_BOT_COMMANDS } from "../src/adapters/telegram";
import type {
  InteractiveButton,
  MessagingAdapter,
} from "../src/adapters/types";
import type { KinbrainEnv } from "../src/env";
import { createApp } from "../src/index";
import { createOpsApp } from "../src/ops/index";
import { CONFIRM_PREFIX, IGNORE_PREFIX } from "../src/interceptor";
import { mintMcpToken } from "../src/mcp/tokens";
import { TODO_DEL_PREFIX, TODO_DONE_PREFIX } from "../src/todos/format";

const testEnv: KinbrainEnv = env;
const AUTH_HEADER = { Authorization: "Bearer test-verify-token" };

beforeEach(async () => {});

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

function createRecordingTelegramAdapter() {
  const sentTexts: Array<{ to: string; body: string }> = [];
  const sentButtons: Array<{
    to: string;
    body: string;
    buttons: InteractiveButton[];
  }> = [];

  const adapter: MessagingAdapter = {
    channel: "telegram",
    async verifySignature() {
      return true;
    },
    parseIncoming() {
      return [];
    },
    async sendText(to, body) {
      sentTexts.push({ to, body });
    },
    async sendInteractiveButtons(to, body, buttons) {
      sentButtons.push({ to, body, buttons });
    },
  };

  return { adapter, sentTexts, sentButtons };
}

describe("Task 7: MCP TODO Tools, Flutter-Ready TODO JSON API, Telegram Menu Sync & Admin UI", () => {
  describe("MCP tools/list and search_brain schema", () => {
    it("exposes list_todos (14 read tools) to read tokens, adds manage_todos (4 write tools) to read-write tokens, and adds 'todo' to search_brain scopes", async () => {
      const familyId = "family-mcp-todo-list";
      const readToken = await mintMcpToken(testEnv, {
        familyId,
        label: "Cursor Read",
        scope: "read",
        createdBy: "Rob",
      });
      const rwToken = await mintMcpToken(testEnv, {
        familyId,
        label: "Antigravity RW",
        scope: "read-write",
        createdBy: "Rob",
      });

      const app = createApp();
      const mcpPost = (token: string, body: unknown) =>
        app.fetch(
          new Request("https://kinbrain.test/mcp", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify(body),
          }),
          testEnv
        );

      const readRes = await mcpPost(readToken.token, {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
      });
      expect(readRes.status).toBe(200);
      const readJson = (await readRes.json()) as {
        result: {
          tools: Array<{
            name: string;
            inputSchema: {
              properties?: {
                scopes?: { items?: { enum?: string[] } };
              };
            };
          }>;
        };
      };
      const readNames = readJson.result.tools.map((t) => t.name);
      expect(readNames).toHaveLength(16);
      expect(readNames).toContain("list_todos");
      expect(readNames).toContain("list_shopping");
      expect(readNames).toContain("list_reminders");
      expect(readNames).not.toContain("manage_todos");
      expect(readNames).not.toContain("manage_shopping");
      expect(readNames).not.toContain("manage_reminders");

      const searchTool = readJson.result.tools.find((t) => t.name === "search_brain");
      expect(searchTool?.inputSchema.properties?.scopes?.items?.enum).toContain("todo");

      const rwRes = await mcpPost(rwToken.token, {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
      });
      expect(rwRes.status).toBe(200);
      const rwJson = (await rwRes.json()) as {
        result: { tools: Array<{ name: string }> };
      };
      const rwNames = rwJson.result.tools.map((t) => t.name);
      expect(rwNames).toHaveLength(22);
      expect(rwNames).toContain("list_todos");
      expect(rwNames).toContain("list_shopping");
      expect(rwNames).toContain("list_reminders");
      expect(rwNames).toContain("manage_todos");
      expect(rwNames).toContain("manage_shopping");
      expect(rwNames).toContain("manage_reminders");

      // Calling manage_todos with read-only token must fail with -32003
      const deniedRes = await mcpPost(readToken.token, {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "manage_todos",
          arguments: {
            summary: "Add task",
            reason: "Test",
            origin: "explicit",
            operations: [{ op: "upsert", title: "Buy batteries" }],
          },
        },
      });
      const deniedJson = (await deniedRes.json()) as {
        error?: { code: number; message: string };
      };
      expect(deniedJson.error?.code).toBe(-32003);
    });
  });

  describe("MCP tools/call for list_todos & manage_todos", () => {
    it("lists TODOs, commits explicit pure TODOs with DM heads-ups to assignee, stages Confirm/Ignore for bundled Account nodes, and remembers bundled Places without asking", async () => {
      const familyId = "family-mcp-todo-ops";
      const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(familyId));

      await stub.commitMutation({
        nodes: [
          { id: "person:rob", type: "Person", label: "Rob", props: {} },
          { id: "person:poppy", type: "Person", label: "Poppy", props: {} },
          { id: "person:leo", type: "Person", label: "Leo", props: {} },
        ],
        edges: [],
      });
      await stub.registerRecipient(
        {
          channel: "telegram",
          recipientId: "9101",
          name: "Rob",
          role: "admin",
          personId: "person:rob",
        },
        "Europe/London"
      );
      await stub.registerRecipient(
        {
          channel: "telegram",
          recipientId: "9102",
          name: "Poppy",
          role: "member",
          personId: "person:poppy",
        },
        "Europe/London"
      );
      await stub.registerRecipient(
        {
          channel: "telegram",
          recipientId: "9103",
          name: "Leo",
          role: "child",
          personId: "person:leo",
        },
        "Europe/London"
      );
      // Even when household is in relaxed mode, MCP must cap at 'smart'
      await stub.setApprovalMode("relaxed", "Rob");

      // Seed one shared TODO before calling list_todos
      await stub.applyTodoOps(
        [
          {
            op: "upsert",
            id: "todo:take-bottles-out",
            title: "Take the bottles out",
            due_date: "2037-12-10",
            priority: "normal",
          },
        ],
        { actorName: "Rob" }
      );

      const rwToken = await mintMcpToken(testEnv, {
        familyId,
        label: "Antigravity RW",
        scope: "read-write",
        createdBy: "Rob",
      });

      const tg = createRecordingTelegramAdapter();
      const app = createApp({ telegramAdapter: tg.adapter });

      const mcpPost = (body: unknown) =>
        app.fetch(
          new Request("https://kinbrain.test/mcp", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${rwToken.token}`,
            },
            body: JSON.stringify(body),
          }),
          testEnv
        );

      // 1. list_todos returns household TODOs
      const listRes = await mcpPost({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "list_todos",
          arguments: { scope: "all", status: "open" },
        },
      });
      const listJson = (await listRes.json()) as {
        result: { content: Array<{ text: string }>; isError?: boolean };
      };
      expect(listJson.result.isError).not.toBe(true);
      const listPayload = JSON.parse(listJson.result.content[0]!.text) as {
        count: number;
        todos: Array<{ id: string; title: string }>;
      };
      expect(listPayload.count).toBe(1);
      expect(listPayload.todos[0]!.id).toBe("todo:take-bottles-out");

      // 2. manage_todos (origin: "explicit", pure TODO op targeting person:poppy)
      // commits immediately in smart mode and fires Poppy's DM heads-up!
      const createRes = await mcpPost({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "manage_todos",
          arguments: {
            summary: "Assign Poppy to call the vet",
            reason: "User explicitly asked via MCP",
            origin: "explicit",
            operations: [
              {
                op: "upsert",
                id: "todo:call-vet",
                title: "Call the vet",
                assignee_person_id: "person:poppy",
                due_date: "2037-12-12",
                priority: "high",
              },
            ],
          },
        },
      });
      const createJson = (await createRes.json()) as {
        result: { content: Array<{ text: string }>; isError?: boolean };
      };
      expect(createJson.result.isError).not.toBe(true);
      const createPayload = JSON.parse(createJson.result.content[0]!.text) as {
        ok: boolean;
        status: string;
        todos: Array<{ id: string; assignee_person_id: string | null }>;
      };
      expect(createPayload.ok).toBe(true);
      expect(createPayload.status).toBe("committed");
      expect(createPayload.todos[0]!.id).toBe("todo:call-vet");
      expect(createPayload.todos[0]!.assignee_person_id).toBe("person:poppy");

      // Poppy (9102) must have received the DM heads-up with Done / Remove buttons
      const poppyHeadsUp = tg.sentButtons.find((m) => m.to === "9102");
      expect(poppyHeadsUp).toBeDefined();
      expect(poppyHeadsUp!.body).toContain("Call the vet");
      expect(
        poppyHeadsUp!.buttons.some((b) => b.id.startsWith(TODO_DONE_PREFIX))
      ).toBe(true);
      expect(
        poppyHeadsUp!.buttons.some((b) => b.id.startsWith(TODO_DEL_PREFIX))
      ).toBe(true);

      // Clear recorded messages before high-stakes test
      tg.sentButtons.length = 0;

      // 3. manage_todos (origin: "explicit" + bundled Account node) must respect MCP's
      // 'smart' cap (even though household mode is 'relaxed') and stage Confirm/Ignore
      // cross-channel to adult recipients (Rob 9101 & Poppy 9102), NOT child Leo (9103).
      const highStakesRes = await mcpPost({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "manage_todos",
          arguments: {
            summary: "Switch broadband & add renewal TODO",
            reason: "Bundled Account node with TODO",
            origin: "explicit",
            operations: [
              {
                op: "upsert",
                title: "Cancel old broadband contract",
                due_date: "2037-12-20",
              },
            ],
            nodes: [
              {
                id: "account:broadband",
                type: "Account",
                label: "Hyperoptic Broadband",
                attributes: [{ key: "provider", value: "Hyperoptic" }],
              },
            ],
          },
        },
      });
      const highStakesJson = (await highStakesRes.json()) as {
        result: { content: Array<{ text: string }>; isError?: boolean };
      };
      expect(highStakesJson.result.isError).not.toBe(true);
      const highStakesPayload = JSON.parse(
        highStakesJson.result.content[0]!.text
      ) as { ok: boolean; status: string; actionId: string };
      expect(highStakesPayload.ok).toBe(true);
      expect(highStakesPayload.status).toBe("pending_confirmation");
      expect(highStakesPayload.actionId).toBeTruthy();

      // Confirm/Ignore cards delivered to adults (9101, 9102), NOT child (9103)
      expect(tg.sentButtons.some((b) => b.to === "9101")).toBe(true);
      expect(tg.sentButtons.some((b) => b.to === "9102")).toBe(true);
      expect(tg.sentButtons.some((b) => b.to === "9103")).toBe(false);
      expect(
        tg.sentButtons[0]!.buttons.some((b) =>
          b.id.startsWith(CONFIRM_PREFIX)
        )
      ).toBe(true);
      expect(
        tg.sentButtons[0]!.buttons.some((b) =>
          b.id.startsWith(IGNORE_PREFIX)
        )
      ).toBe(true);

      // 4. manage_todos (origin: "explicit" + bundled Place node) specifically proves MCP's
      // 'smart' cap, but a Place is just something Kinbrain remembers: it commits with the TODO, no card.
      tg.sentButtons.length = 0;
      const placeStakesRes = await mcpPost({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "manage_todos",
          arguments: {
            summary: "Drop off donation at charity shop",
            reason: "Bundled Place node with TODO",
            origin: "explicit",
            operations: [
              {
                op: "upsert",
                title: "Drop off coats at charity shop",
              },
            ],
            nodes: [
              {
                id: "place:oxfam-high-st",
                type: "Place",
                label: "Oxfam High Street",
              },
            ],
          },
        },
      });
      const placeStakesJson = (await placeStakesRes.json()) as {
        result: { content: Array<{ text: string }>; isError?: boolean };
      };
      expect(placeStakesJson.result.isError).not.toBe(true);
      const placeStakesPayload = JSON.parse(
        placeStakesJson.result.content[0]!.text
      ) as { ok: boolean; status: string };
      expect(placeStakesPayload.ok).toBe(true);
      expect(placeStakesPayload.status).toBe("committed");
      expect(tg.sentButtons).toHaveLength(0);

      // 5. manage_todos (origin: "suggested") always stages Confirm/Ignore
      tg.sentButtons.length = 0;
      const suggestedRes = await mcpPost({
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: {
          name: "manage_todos",
          arguments: {
            summary: "Suggested: order printer ink",
            reason: "Inferred from notes",
            origin: "suggested",
            operations: [{ op: "upsert", title: "Order printer ink" }],
          },
        },
      });
      const suggestedJson = (await suggestedRes.json()) as {
        result: { content: Array<{ text: string }> };
      };
      expect(suggestedJson.result.content[0]!.text).toContain(
        "pending_confirmation"
      );
      expect(tg.sentButtons.some((b) => b.to === "9101")).toBe(true);

      // 6. Malformed MCP payloads (operations: [], invalid op, invalid link relation, invalid list_todos scope)
      //    return clean structured { ok: false, error } (isError: true) instead of -32603 crashes or empty proposals.
      const malformedCases = [
        {
          id: 6,
          name: "manage_todos",
          arguments: {
            summary: "Empty ops",
            reason: "Test",
            origin: "explicit",
            operations: [],
          },
        },
        {
          id: 7,
          name: "manage_todos",
          arguments: {
            summary: "Bad op",
            reason: "Test",
            origin: "explicit",
            operations: [{ op: "explode", id: "todo:1" }],
          },
        },
        {
          id: 8,
          name: "manage_todos",
          arguments: {
            summary: "Bad link relation",
            reason: "Test",
            origin: "explicit",
            operations: [
              {
                op: "upsert",
                title: "Bad link",
                links: [{ node_id: "person:poppy", relation: "NOT_A_RELATION" }],
              },
            ],
          },
        },
        {
          id: 9,
          name: "list_todos",
          arguments: { scope: "invalid-scope" },
        },
      ];

      for (const tc of malformedCases) {
        const res = await mcpPost({
          jsonrpc: "2.0",
          id: tc.id,
          method: "tools/call",
          params: { name: tc.name, arguments: tc.arguments },
        });
        expect(res.status).toBe(200);
        const json = (await res.json()) as {
          error?: { code: number; message: string };
          result?: { content: Array<{ text: string }>; isError?: boolean };
        };
        expect(json.error).toBeUndefined();
        expect(json.result?.isError).toBe(true);
        const payload = JSON.parse(json.result!.content[0]!.text) as {
          ok: boolean;
          error: string;
        };
        expect(payload.ok).toBe(false);
        expect(payload.error.length).toBeGreaterThan(0);
      }
    });
  });

  describe("Flutter-ready TODO JSON API (/admin/api/household/:familyId/todos*)", () => {
    it("enforces admin authentication (401) on all /todos* routes and /admin/api/telegram/sync-commands", async () => {
      const app = createApp();
      const unauthChecks: Array<[string, string]> = [
        ["GET", "https://kinbrain.test/admin/api/household/todofam/todos"],
        ["POST", "https://kinbrain.test/admin/api/household/todofam/todos"],
        ["PATCH", "https://kinbrain.test/admin/api/household/todofam/todos/todo:x"],
        [
          "POST",
          "https://kinbrain.test/admin/api/household/todofam/todos/todo:x/complete",
        ],
        [
          "POST",
          "https://kinbrain.test/admin/api/household/todofam/todos/todo:x/reopen",
        ],
        [
          "POST",
          "https://kinbrain.test/admin/api/household/todofam/todos/todo:x/skip",
        ],
        [
          "DELETE",
          "https://kinbrain.test/admin/api/household/todofam/todos/todo:x",
        ],
        ["POST", "https://kinbrain.test/admin/api/telegram/sync-commands"],
      ];

      for (const [method, url] of unauthChecks) {
        const res = await app.fetch(new Request(url, { method }), testEnv);
        expect(res.status, `${method} ${url}`).toBe(401);
      }
    });

    it("supports full CRUD, assignee/status filtering, recurring complete/skip, one-off reopen, and soft/hard delete", async () => {
      // Recurring "done" advances to the next date after *today*; pin the clock
      // to the seeded due date so these expectations don't age out.
      vi.useFakeTimers({ toFake: ["Date"], now: new Date("2037-12-03T08:00:00Z") });
      onTestFinished(() => {
        vi.useRealTimers();
      });
      const familyId = "todofam";
      const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(familyId));
      await stub.commitMutation({
        nodes: [{ id: "person:poppy", type: "Person", label: "Poppy", props: {} }],
        edges: [],
      });
      await stub.registerRecipient(
        {
          channel: "telegram",
          recipientId: "9202",
          name: "Poppy",
          role: "member",
          personId: "person:poppy",
        },
        "Europe/London"
      );

      const tg = createRecordingTelegramAdapter();
      const app = createApp({ telegramAdapter: tg.adapter });
      const baseUrl = `https://kinbrain.test/admin/api/household/${familyId}/todos`;

      // 1. POST creates a recurring shared TODO
      const createRecurringRes = await app.fetch(
        new Request(baseUrl, {
          method: "POST",
          headers: { ...AUTH_HEADER, "Content-Type": "application/json" },
          body: JSON.stringify({
            id: "todo:water-plants",
            title: "Water indoor plants",
            due_date: "2037-12-03",
            rrule: "FREQ=WEEKLY;BYDAY=TH",
            priority: "normal",
          }),
        }),
        testEnv
      );
      expect(createRecurringRes.status).toBe(201);
      const createdRecurring = (await createRecurringRes.json()) as {
        ok: boolean;
        todo: {
          id: string;
          title: string;
          due_date: string | null;
          rrule: string | null;
          status: string;
        };
      };
      expect(createdRecurring.ok).toBe(true);
      expect(createdRecurring.todo.id).toBe("todo:water-plants");
      expect(createdRecurring.todo.due_date).toBe("2037-12-03");
      expect(createdRecurring.todo.rrule).toBe("FREQ=WEEKLY;BYDAY=TH");

      // 2. POST creates a one-off personal TODO assigned to person:poppy (triggers DM heads-up)
      const createPersonalRes = await app.fetch(
        new Request(baseUrl, {
          method: "POST",
          headers: { ...AUTH_HEADER, "Content-Type": "application/json" },
          body: JSON.stringify({
            id: "todo:renew-passport",
            title: "Renew Poppy passport",
            assignee_person_id: "person:poppy",
            due_date: "2037-12-15",
            priority: "normal",
          }),
        }),
        testEnv
      );
      expect(createPersonalRes.status).toBe(201);
      expect(tg.sentButtons.some((m) => m.to === "9202")).toBe(true);

      // 3. GET filters by ?assignee=shared and ?assignee=person:poppy
      const sharedRes = await app.fetch(
        new Request(`${baseUrl}?assignee=shared&status=open`, {
          headers: AUTH_HEADER,
        }),
        testEnv
      );
      expect(sharedRes.status).toBe(200);
      const sharedJson = (await sharedRes.json()) as {
        todos: Array<{ id: string }>;
      };
      expect(sharedJson.todos.map((t) => t.id)).toEqual(["todo:water-plants"]);

      const tillyRes = await app.fetch(
        new Request(`${baseUrl}?assignee=person:poppy&status=open`, {
          headers: AUTH_HEADER,
        }),
        testEnv
      );
      expect(tillyRes.status).toBe(200);
      const tillyJson = (await tillyRes.json()) as {
        todos: Array<{ id: string }>;
      };
      expect(tillyJson.todos.map((t) => t.id)).toEqual(["todo:renew-passport"]);

      // 4. PATCH updates priority & notes
      const patchRes = await app.fetch(
        new Request(`${baseUrl}/${encodeURIComponent("todo:water-plants")}`, {
          method: "PATCH",
          headers: { ...AUTH_HEADER, "Content-Type": "application/json" },
          body: JSON.stringify({
            priority: "high",
            notes: "Include the fern upstairs",
          }),
        }),
        testEnv
      );
      expect(patchRes.status).toBe(200);
      const patched = (await patchRes.json()) as {
        ok: boolean;
        todo: { priority: string; notes: string | null };
      };
      expect(patched.ok).toBe(true);
      expect(patched.todo.priority).toBe("high");
      expect(patched.todo.notes).toBe("Include the fern upstairs");

      // PATCH on nonexistent TODO returns 404
      const patch404 = await app.fetch(
        new Request(`${baseUrl}/todo:does-not-exist`, {
          method: "PATCH",
          headers: { ...AUTH_HEADER, "Content-Type": "application/json" },
          body: JSON.stringify({ priority: "high" }),
        }),
        testEnv
      );
      expect(patch404.status).toBe(404);

      // 5. POST .../complete advances recurring due_date while keeping status='open'
      const completeRecRes = await app.fetch(
        new Request(
          `${baseUrl}/${encodeURIComponent("todo:water-plants")}/complete`,
          { method: "POST", headers: AUTH_HEADER }
        ),
        testEnv
      );
      expect(completeRecRes.status).toBe(200);
      const completedRec = (await completeRecRes.json()) as {
        ok: boolean;
        todo: { status: string; due_date: string | null };
      };
      expect(completedRec.ok).toBe(true);
      expect(completedRec.todo.status).toBe("open");
      expect(completedRec.todo.due_date).toBe("2037-12-10");

      // 6. POST .../skip skips one occurrence and advances due_date again
      const skipRes = await app.fetch(
        new Request(
          `${baseUrl}/${encodeURIComponent("todo:water-plants")}/skip`,
          { method: "POST", headers: AUTH_HEADER }
        ),
        testEnv
      );
      expect(skipRes.status).toBe(200);
      const skipped = (await skipRes.json()) as {
        ok: boolean;
        todo: { status: string; due_date: string | null };
      };
      expect(skipped.ok).toBe(true);
      expect(skipped.todo.status).toBe("open");
      expect(skipped.todo.due_date).toBe("2037-12-17");

      // 7. Complete one-off TODO -> status='done', shows under ?status=done, then reopen -> status='open'
      const completeOneOffRes = await app.fetch(
        new Request(
          `${baseUrl}/${encodeURIComponent("todo:renew-passport")}/complete`,
          { method: "POST", headers: AUTH_HEADER }
        ),
        testEnv
      );
      expect(completeOneOffRes.status).toBe(200);
      const doneListRes = await app.fetch(
        new Request(`${baseUrl}?status=done`, { headers: AUTH_HEADER }),
        testEnv
      );
      const doneListJson = (await doneListRes.json()) as {
        todos: Array<{ id: string; status: string }>;
      };
      expect(doneListJson.todos.map((t) => t.id)).toContain(
        "todo:renew-passport"
      );

      const reopenRes = await app.fetch(
        new Request(
          `${baseUrl}/${encodeURIComponent("todo:renew-passport")}/reopen`,
          { method: "POST", headers: AUTH_HEADER }
        ),
        testEnv
      );
      expect(reopenRes.status).toBe(200);
      const reopened = (await reopenRes.json()) as {
        ok: boolean;
        todo: { status: string };
      };
      expect(reopened.ok).toBe(true);
      expect(reopened.todo.status).toBe("open");

      // Skipping a non-recurring TODO returns 400
      const skipNonRecRes = await app.fetch(
        new Request(
          `${baseUrl}/${encodeURIComponent("todo:renew-passport")}/skip`,
          { method: "POST", headers: AUTH_HEADER }
        ),
        testEnv
      );
      expect(skipNonRecRes.status).toBe(400);

      // 8. DELETE cancels (soft delete) and ?hard=true removes permanently
      const softDelRes = await app.fetch(
        new Request(`${baseUrl}/${encodeURIComponent("todo:renew-passport")}`, {
          method: "DELETE",
          headers: AUTH_HEADER,
        }),
        testEnv
      );
      expect(softDelRes.status).toBe(200);
      const softDel = (await softDelRes.json()) as {
        ok: boolean;
        deleted: boolean;
        hard: boolean;
      };
      expect(softDel).toEqual({ ok: true, deleted: true, hard: false });
      const afterSoft = await stub.getTodoById("todo:renew-passport");
      expect(afterSoft?.status).toBe("cancelled");

      const hardDelRes = await app.fetch(
        new Request(
          `${baseUrl}/${encodeURIComponent("todo:renew-passport")}?hard=true`,
          {
            method: "DELETE",
            headers: AUTH_HEADER,
          }
        ),
        testEnv
      );
      expect(hardDelRes.status).toBe(200);
      const hardDel = (await hardDelRes.json()) as {
        ok: boolean;
        deleted: boolean;
        hard: boolean;
      };
      expect(hardDel).toEqual({ ok: true, deleted: true, hard: true });
      expect(await stub.getTodoById("todo:renew-passport")).toBeNull();

      // Deleting again returns 404
      const del404 = await app.fetch(
        new Request(`${baseUrl}/${encodeURIComponent("todo:renew-passport")}`, {
          method: "DELETE",
          headers: AUTH_HEADER,
        }),
        testEnv
      );
      expect(del404.status).toBe(404);

      // 9. Validation errors return 400 and missing IDs on action routes return 404
      const badCreateRes = await app.fetch(
        new Request(baseUrl, {
          method: "POST",
          headers: { ...AUTH_HEADER, "Content-Type": "application/json" },
          body: JSON.stringify({
            title: "Broken recurrence",
            rrule: "FREQ=SECONDLY",
          }),
        }),
        testEnv
      );
      expect(badCreateRes.status).toBe(400);

      for (const action of ["complete", "reopen", "skip"]) {
        const res404 = await app.fetch(
          new Request(`${baseUrl}/todo:missing-id/${action}`, {
            method: "POST",
            headers: AUTH_HEADER,
          }),
          testEnv
        );
        expect(res404.status, `POST .../missing/${action}`).toBe(404);
      }

      // 10. PATCH reassigning to person:poppy triggers DM heads-up; missing TELEGRAM_BOT_TOKEN on default app does not fail
      tg.sentButtons.length = 0;
      const reassignRes = await app.fetch(
        new Request(`${baseUrl}/${encodeURIComponent("todo:water-plants")}`, {
          method: "PATCH",
          headers: { ...AUTH_HEADER, "Content-Type": "application/json" },
          body: JSON.stringify({ assignee_person_id: "person:poppy" }),
        }),
        testEnv
      );
      expect(reassignRes.status).toBe(200);
      expect(tg.sentButtons.some((m) => m.to === "9202")).toBe(true);

      const defaultApp = createApp();
      const envWithoutTgToken: KinbrainEnv = {
        ...testEnv,
        TELEGRAM_BOT_TOKEN: "",
      };
      const noTokenCreateRes = await defaultApp.fetch(
        new Request(baseUrl, {
          method: "POST",
          headers: { ...AUTH_HEADER, "Content-Type": "application/json" },
          body: JSON.stringify({
            title: "Clean without telegram token",
            assignee_person_id: "person:poppy",
          }),
        }),
        envWithoutTgToken
      );
      expect(noTokenCreateRes.status).toBe(201);

      // 11. Malformed percent-encoding in :todoId returns 400 (never 500) across all 5 :todoId routes
      const badEncoded = "%E0%A4%A";
      const badEncodingChecks: Array<[string, string, string?]> = [
        ["PATCH", `${baseUrl}/${badEncoded}`, JSON.stringify({ priority: "high" })],
        ["POST", `${baseUrl}/${badEncoded}/complete`],
        ["POST", `${baseUrl}/${badEncoded}/reopen`],
        ["POST", `${baseUrl}/${badEncoded}/skip`],
        ["DELETE", `${baseUrl}/${badEncoded}`],
      ];
      for (const [method, url, body] of badEncodingChecks) {
        const badRes = await app.fetch(
          new Request(url, {
            method,
            headers: body
              ? { ...AUTH_HEADER, "Content-Type": "application/json" }
              : AUTH_HEADER,
            ...(body ? { body } : {}),
          }),
          testEnv
        );
        expect(badRes.status, `${method} ${url}`).toBe(400);
        const badJson = (await badRes.json()) as { error: string };
        expect(badJson.error).toContain("Invalid todoId encoding");
      }
    });
  });

  describe("Telegram menu sync endpoint & Admin Console UI", () => {
    it("POST /admin/api/telegram/sync-commands calls setMyCommands and returns { ok: true, count: 8 }", async () => {
      const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        const url = String(input);
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<
          string,
          unknown
        >;
        calls.push({ url, body });
        return new Response(JSON.stringify({ ok: true, result: true }), {
          status: 200,
        });
      });

      const runEnv: KinbrainEnv = {
        ...testEnv,
        TELEGRAM_BOT_TOKEN: "123456:fake-bot-token",
      };
      const app = createApp();

      const res = await app.fetch(
        new Request("https://kinbrain.test/admin/api/telegram/sync-commands", {
          method: "POST",
          headers: AUTH_HEADER,
        }),
        runEnv
      );
      expect(res.status).toBe(200);
      const json = (await res.json()) as { ok: boolean; count: number };
      expect(json).toEqual({ ok: true, count: 10 });
      expect(calls).toHaveLength(1);
      expect(calls[0]!.url).toContain("/setMyCommands");
      expect(calls[0]!.body.commands).toEqual(TELEGRAM_BOT_COMMANDS);
    });

    it("kinbrain-ops includes Sync Telegram menu button", async () => {
      const opsApp = createOpsApp();
      const opsRes = await opsApp.fetch(
        new Request("https://ops.kinbrain.example.com/"),
        testEnv
      );
      expect(opsRes.status).toBe(200);
      const opsHtml = await opsRes.text();
      expect(opsHtml).toContain("Sync Telegram menu");
      expect(opsHtml).toContain("/ops/api/telegram/sync-commands");
    });
  });
});
