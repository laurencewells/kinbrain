import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { MemoryConsolidationResultSchema } from "../src/ai/memory";
import { buildGraphShellTools, type AgentToolState } from "../src/ai/tools";
import { buildSandboxedEmailPrompt } from "../src/email/ingest";
import type { KinbrainEnv } from "../src/env";
import type { TodoHeadsUpEvent, TodoWithLinks } from "../src/todos/types";

const testEnv: KinbrainEnv = env;

function makeState(): AgentToolState {
  return {
    stagedProposals: [],
    committedLowStakes: [],
    todoHeadsUps: [],
    toolCallsUsed: [],
    multimodalDocReads: 0,
  };
}

const TOOL_CTX = { toolCallId: "tc-test", messages: [], context: {} };

afterEach(async () => {
  await reset();
});

describe("TODO agent tools (list_todos, manage_todos), approval guardrails, memory & email", () => {
  it("list_todos supports scope mine/shared/person/all and hydrates overdue & days_overdue metadata", async () => {
    const stub = testEnv.KINBRAIN_DO.get(
      testEnv.KINBRAIN_DO.idFromName("todo-agent-list")
    );
    await stub.commitMutation({
      nodes: [
        { id: "person:robin", type: "Person", label: "Robin Hartley" },
        { id: "person:poppy", type: "Person", label: "Poppy Hartley" },
      ],
      edges: [],
    });

    await stub.applyTodoOps(
      [
        {
          op: "upsert",
          id: "todo:call-plumber",
          title: "Call plumber",
          assignee_person_id: "person:robin",
          due_date: "2037-11-30", // 3 days overdue relative to 2037-12-03
          priority: "high",
        },
        {
          op: "upsert",
          id: "todo:book-dentist",
          title: "Book dentist",
          assignee_person_id: "person:poppy",
          due_date: "2037-12-05", // upcoming
        },
        {
          op: "upsert",
          id: "todo:buy-batteries",
          title: "Buy AA batteries",
          assignee_person_id: null, // shared
          due_date: "2037-12-01", // 2 days overdue
        },
      ],
      { actorName: "Robin", nowIso: "2037-12-03T09:00:00Z" }
    );

    const state = makeState();
    const tools = buildGraphShellTools({
      familyId: "todo-agent-list",
      stub,
      env: testEnv,
      messageId: "m-list-1",
      senderId: "u-robin",
      senderName: "Robin",
      timestamp: "2037-12-03T10:00:00Z",
      approvalMode: "smart",
      state,
    });

    type HydratedTodo = TodoWithLinks & {
      overdue: boolean;
      days_overdue: number;
    };
    type ListTodosRes = {
      count: number;
      scope: string;
      today: string;
      todos: Array<{ id: string; overdue_days?: number }>;
    };

    const mine = (await tools.list_todos.execute!(
      { scope: "mine" },
      TOOL_CTX
    )) as unknown as ListTodosRes;
    expect(mine.count).toBe(1);
    expect(mine.todos[0]?.id).toBe("todo:call-plumber");
    expect(mine.todos[0]?.overdue_days).toBe(3);

    const shared = (await tools.list_todos.execute!(
      { scope: "shared" },
      TOOL_CTX
    )) as unknown as ListTodosRes;
    expect(shared.count).toBe(1);
    expect(shared.todos[0]?.id).toBe("todo:buy-batteries");
    expect(shared.todos[0]?.overdue_days).toBe(2);

    const poppy = (await tools.list_todos.execute!(
      { scope: "person", personId: "person:poppy" },
      TOOL_CTX
    )) as unknown as ListTodosRes;
    expect(poppy.count).toBe(1);
    expect(poppy.todos[0]?.id).toBe("todo:book-dentist");
    expect(poppy.todos[0]?.overdue_days).toBeUndefined();

    const all = (await tools.list_todos.execute!(
      { scope: "all" },
      TOOL_CTX
    )) as unknown as ListTodosRes;
    expect(all.count).toBe(3);
    expect(all.today).toBe("2037-12-03");
  });

  it("manage_todos auto-commits explicit pure TODOs in smart mode with Undo + cross-person headsUp, and deduplicates repeats", async () => {
    const stub = testEnv.KINBRAIN_DO.get(
      testEnv.KINBRAIN_DO.idFromName("todo-agent-explicit")
    );
    await stub.commitMutation({
      nodes: [
        { id: "person:robin", type: "Person", label: "Robin" },
        { id: "person:poppy", type: "Person", label: "Poppy" },
      ],
      edges: [],
    });

    const state = makeState();
    const tools = buildGraphShellTools({
      familyId: "todo-agent-explicit",
      stub,
      env: testEnv,
      messageId: "m-exp-1",
      senderId: "u-robin",
      senderName: "Robin",
      timestamp: "2037-12-03T10:00:00Z",
      approvalMode: "smart",
      state,
    });

    const res = (await tools.manage_todos.execute!(
      {
        summary: "Added TODO for Poppy to sign permission slip",
        reason: "User explicitly asked to add a TODO for Poppy",
        origin: "explicit",
        operations: [
          {
            op: "upsert",
            title: "Sign school permission slip",
            assignee_person_id: "person:poppy",
            due_date: "2037-12-06",
          },
        ],
      },
      TOOL_CTX
    )) as {
      ok: boolean;
      status: string;
      mutationId?: string;
      headsUps?: TodoHeadsUpEvent[];
    };

    expect(res.ok).toBe(true);
    expect(res.status).toBe("committed");
    expect(res.mutationId).toBeTruthy();
    expect(state.stagedProposals).toHaveLength(0);
    expect(state.committedLowStakes).toHaveLength(1);
    expect(state.committedLowStakes[0]?.mutationId).toBe(res.mutationId);
    expect(state.todoHeadsUps).toHaveLength(1);
    expect(state.todoHeadsUps?.[0]?.assigneePersonId).toBe("person:poppy");
    expect(state.todoHeadsUps?.[0]?.actorName).toBe("Robin");

    // Re-adding identical open TODO returns already_exists (deduplicate: true)
    const dupRes = (await tools.manage_todos.execute!(
      {
        summary: "Added TODO for Poppy to sign permission slip",
        reason: "Duplicate attempt",
        origin: "explicit",
        operations: [
          {
            op: "upsert",
            title: "Sign school permission slip",
            assignee_person_id: "person:poppy",
            due_date: "2037-12-06",
          },
        ],
      },
      TOOL_CTX
    )) as { ok: boolean; status: string };
    expect(dupRes.ok).toBe(true);
    expect(dupRes.status).toBe("already_exists");

    // Self-assigned explicit TODO does NOT trigger a cross-person headsUp
    const selfRes = (await tools.manage_todos.execute!(
      {
        summary: "Added TODO for Robin to order coffee beans",
        reason: "Explicit user request",
        origin: "explicit",
        operations: [
          {
            op: "upsert",
            title: "Order coffee beans",
            assignee_person_id: "person:robin",
          },
        ],
      },
      TOOL_CTX
    )) as { ok: boolean; status: string };
    expect(selfRes.ok).toBe(true);
    expect(selfRes.status).toBe("committed");
    expect(state.todoHeadsUps).toHaveLength(1);

    // Undo reverses the first commit cleanly
    const undone = await stub.undoMutation(res.mutationId!, "Robin");
    expect(undone.status).toBe("undone");
    expect(await stub.getTodoById("todo:sign-school-permission-slip")).toBeNull();
  });

  it("manage_todos stages suggested TODOs in smart mode without committing or firing headsUps until Confirm", async () => {
    const stub = testEnv.KINBRAIN_DO.get(
      testEnv.KINBRAIN_DO.idFromName("todo-agent-suggested")
    );
    await stub.commitMutation({
      nodes: [
        { id: "person:robin", type: "Person", label: "Robin" },
        { id: "person:poppy", type: "Person", label: "Poppy" },
      ],
      edges: [],
    });

    const state = makeState();
    const tools = buildGraphShellTools({
      familyId: "todo-agent-suggested",
      stub,
      env: testEnv,
      messageId: "m-sug-1",
      senderId: "u-robin",
      senderName: "Robin",
      timestamp: "2037-12-03T10:00:00Z",
      approvalMode: "smart",
      state,
    });

    const res = (await tools.manage_todos.execute!(
      {
        summary: "Suggest TODO for Poppy: return library books",
        reason: "Mentioned casually in chat",
        origin: "suggested",
        operations: [
          {
            op: "upsert",
            title: "Return library books",
            assignee_person_id: "person:poppy",
            due_date: "2037-12-08",
          },
        ],
      },
      TOOL_CTX
    )) as { ok: boolean; status: string; actionId?: string };

    expect(res.ok).toBe(true);
    expect(res.status).toBe("pending_confirmation");
    expect(res.actionId).toBeTruthy();
    expect(state.stagedProposals).toHaveLength(1);
    expect(state.stagedProposals[0]?.staged.payload.todoProposals).toHaveLength(1);
    expect(state.committedLowStakes).toHaveLength(0);
    expect(state.todoHeadsUps).toHaveLength(0);
    expect(await stub.listTodos({ status: "all" })).toHaveLength(0);

    // Confirming commits it and emits headsUps
    const confirmed = await stub.confirmStagedAction(res.actionId!);
    expect(confirmed.status).toBe("confirmed");
    expect(confirmed.todoHeadsUps).toHaveLength(1);
    expect(await stub.listTodos({ status: "open" })).toHaveLength(1);
  });

  it("manage_todos enforces strict mode, forceTodoSuggested (email), bulk cancellations (>3), and bundled high-stakes graph guardrails", async () => {
    const stub = testEnv.KINBRAIN_DO.get(
      testEnv.KINBRAIN_DO.idFromName("todo-agent-matrix")
    );
    await stub.commitMutation({
      nodes: [
        { id: "person:robin", type: "Person", label: "Robin" },
        { id: "person:poppy", type: "Person", label: "Poppy" },
      ],
      edges: [],
    });

    // 1. strict + explicit -> stages Confirm/Ignore
    const strictState = makeState();
    const strictTools = buildGraphShellTools({
      familyId: "todo-agent-matrix",
      stub,
      env: testEnv,
      messageId: "m-strict",
      senderId: "u-robin",
      senderName: "Robin",
      timestamp: "2037-12-03T10:00:00Z",
      approvalMode: "strict",
      state: strictState,
    });
    const strictRes = (await strictTools.manage_todos.execute!(
      {
        summary: "Add TODO: buy milk",
        reason: "Explicit request in strict mode",
        origin: "explicit",
        operations: [{ op: "upsert", title: "Buy milk" }],
      },
      TOOL_CTX
    )) as { ok: boolean; status: string };
    expect(strictRes.ok).toBe(true);
    expect(strictRes.status).toBe("pending_confirmation");
    expect(strictState.stagedProposals).toHaveLength(1);
    expect(await stub.listTodos({ status: "all" })).toHaveLength(0);

    // 2. smart + explicit: bundled Place / Project are remembered silently with the TODO; Account still stages
    const smartState = makeState();
    const smartTools = buildGraphShellTools({
      familyId: "todo-agent-matrix",
      stub,
      env: testEnv,
      messageId: "m-smart-hs",
      senderId: "u-robin",
      senderName: "Robin",
      timestamp: "2037-12-03T10:00:00Z",
      approvalMode: "smart",
      state: smartState,
    });
    const expected: Record<string, string> = { Place: "committed", Project: "committed", Account: "pending_confirmation" };
    for (const highStakesNode of [
      { id: "place:hardware-store", type: "Place" as const, label: "Hardware Store", attributes: [] },
      { id: "project:loft-conversion", type: "Project" as const, label: "Loft Conversion", attributes: [] },
      { id: "account:british-gas", type: "Account" as const, label: "British Gas", attributes: [] },
    ]) {
      const hsRes = (await smartTools.manage_todos.execute!(
        {
          summary: `Add TODO linked to ${highStakesNode.label}`,
          reason: "Explicit with bundled node",
          origin: "explicit",
          operations: [{ op: "upsert", title: `Check ${highStakesNode.label}` }],
          nodes: [highStakesNode],
        },
        TOOL_CTX
      )) as { ok: boolean; status: string };
      expect(hsRes.ok).toBe(true);
      expect(hsRes.status).toBe(expected[highStakesNode.type]);
    }
    expect(smartState.stagedProposals).toHaveLength(1);
    expect((await stub.getNodeById("place:hardware-store"))?.label).toBe("Hardware Store");
    expect(await stub.getNodeById("account:british-gas")).toBeNull();

    // 3. relaxed + explicit + bundled Account / financial props / SUPERSEDES -> still forces staging
    const relaxedState = makeState();
    const relaxedTools = buildGraphShellTools({
      familyId: "todo-agent-matrix",
      stub,
      env: testEnv,
      messageId: "m-rel-hs",
      senderId: "u-robin",
      senderName: "Robin",
      timestamp: "2037-12-03T10:00:00Z",
      approvalMode: "relaxed",
      state: relaxedState,
    });

    const relAccount = (await relaxedTools.manage_todos.execute!(
      {
        summary: "Pay utility bill",
        reason: "Bundled Account",
        origin: "explicit",
        operations: [{ op: "upsert", title: "Pay utility bill" }],
        nodes: [
          {
            id: "account:water",
            type: "Account",
            label: "Thames Water",
            attributes: [],
          },
        ],
      },
      TOOL_CTX
    )) as { ok: boolean; status: string };
    expect(relAccount.status).toBe("pending_confirmation");

    const relFinancial = (await relaxedTools.manage_todos.execute!(
      {
        summary: "Send deposit",
        reason: "Bundled financial prop",
        origin: "explicit",
        operations: [{ op: "upsert", title: "Send deposit" }],
        nodes: [
          {
            id: "org:builder",
            type: "Organization",
            label: "Acme Builders",
            attributes: [{ key: "amount", value: "£1200" }],
          },
        ],
      },
      TOOL_CTX
    )) as { ok: boolean; status: string };
    expect(relFinancial.status).toBe("pending_confirmation");

    const relSupersedes = (await relaxedTools.manage_todos.execute!(
      {
        summary: "Replace policy",
        reason: "Bundled SUPERSEDES edge",
        origin: "explicit",
        operations: [{ op: "upsert", title: "File new policy" }],
        edges: [
          {
            source_id: "doc:new-policy",
            target_id: "doc:old-policy",
            relation: "SUPERSEDES",
            attributes: [],
          },
        ],
      },
      TOOL_CTX
    )) as { ok: boolean; status: string };
    expect(relSupersedes.status).toBe("pending_confirmation");
    expect(relaxedState.stagedProposals).toHaveLength(3);

    // 4. smart + explicit cancelling 4 TODOs in one call (> 3) -> forces staging; <= 3 auto-commits
    await stub.applyTodoOps(
      [
        { op: "upsert", id: "todo:c1", title: "Chore 1" },
        { op: "upsert", id: "todo:c2", title: "Chore 2" },
        { op: "upsert", id: "todo:c3", title: "Chore 3" },
        { op: "upsert", id: "todo:c4", title: "Chore 4" },
      ],
      { actorName: "Robin", nowIso: "2037-12-03T10:00:00Z" }
    );
    const bulkCancelRes = (await smartTools.manage_todos.execute!(
      {
        summary: "Cancel 4 chores",
        reason: "User asked to clear 4 chores",
        origin: "explicit",
        operations: [
          { op: "cancel", id: "todo:c1" },
          { op: "cancel", id: "todo:c2" },
          { op: "cancel", id: "todo:c3" },
          { op: "cancel", id: "todo:c4" },
        ],
      },
      TOOL_CTX
    )) as { ok: boolean; status: string };
    expect(bulkCancelRes.ok).toBe(true);
    expect(bulkCancelRes.status).toBe("pending_confirmation");
    expect((await stub.listTodos({ status: "open" })).length).toBe(6); // 4 to cancel + the 2 committed in step 2

    // Cancelling 3 TODOs (<= 3) in smart mode auto-commits cleanly
    const threeCancelRes = (await smartTools.manage_todos.execute!(
      {
        summary: "Cancel 3 chores",
        reason: "User asked to clear 3 chores",
        origin: "explicit",
        operations: [
          { op: "cancel", id: "todo:c1" },
          { op: "cancel", id: "todo:c2" },
          { op: "cancel", id: "todo:c3" },
        ],
      },
      TOOL_CTX
    )) as { ok: boolean; status: string };
    expect(threeCancelRes.ok).toBe(true);
    expect(threeCancelRes.status).toBe("committed");
    expect((await stub.listTodos({ status: "open" })).length).toBe(3); // c4 + the 2 from step 2

    // Bundled low-stakes Asset kit node in smart mode auto-commits cleanly
    const assetBundleRes = (await smartTools.manage_todos.execute!(
      {
        summary: "Add TODO and kit asset",
        reason: "Explicit with durable Asset kit",
        origin: "explicit",
        operations: [
          {
            op: "upsert",
            title: "Replace kitchen bulb",
            links: [{ node_id: "asset:led-bulb", relation: "REQUIRES" }],
          },
        ],
        nodes: [
          { id: "asset:led-bulb", type: "Asset", label: "LED Bulb", attributes: [] },
        ],
      },
      TOOL_CTX
    )) as { ok: boolean; status: string };
    expect(assetBundleRes.ok).toBe(true);
    expect(assetBundleRes.status).toBe("committed");
    expect(await stub.getNodeById("asset:led-bulb")).not.toBeNull();

    // 5. forceTodoSuggested: true (email path) + origin: "explicit" -> forced to stage
    const emailState = makeState();
    const emailTools = buildGraphShellTools({
      familyId: "todo-agent-matrix",
      stub,
      env: testEnv,
      messageId: "m-email-1",
      senderId: "office@stmarys.example",
      senderName: "Email (office@stmarys.example)",
      timestamp: "2037-12-03T10:00:00Z",
      approvalMode: "smart",
      forceTodoSuggested: true,
      state: emailState,
    });
    const emailRes = (await emailTools.manage_todos.execute!(
      {
        summary: "Return school trip consent form",
        reason: "Extracted from school email",
        origin: "explicit",
        operations: [{ op: "upsert", title: "Return school trip consent form" }],
      },
      TOOL_CTX
    )) as { ok: boolean; status: string };
    expect(emailRes.ok).toBe(true);
    expect(emailRes.status).toBe("pending_confirmation");
    expect(emailState.stagedProposals).toHaveLength(1);
    expect(emailState.committedLowStakes).toHaveLength(0);

    // 6. Bundled stray Event/Routine/Task nodes in manage_todos are rejected
    const strayTaskRes = (await smartTools.manage_todos.execute!(
      {
        summary: "Bad bundled task",
        reason: "Test",
        origin: "explicit",
        operations: [{ op: "upsert", title: "Buy paint" }],
        nodes: [
          { id: "task:paint-wall", type: "Task", label: "Paint wall", attributes: [] },
        ],
      },
      TOOL_CTX
    )) as { ok: boolean; error?: string };
    expect(strayTaskRes.ok).toBe(false);
    expect(strayTaskRes.error).toContain("manage_todos");

    const strayEventRes = (await smartTools.manage_todos.execute!(
      {
        summary: "Bad bundled event",
        reason: "Test",
        origin: "explicit",
        operations: [{ op: "upsert", title: "Pack bag" }],
        nodes: [
          { id: "event:school-trip", type: "Event", label: "School Trip", attributes: [] },
        ],
      },
      TOOL_CTX
    )) as { ok: boolean; error?: string };
    expect(strayEventRes.ok).toBe(false);
    expect(strayEventRes.error).toContain("propose_calendar_change");

    // 7. list_todos and manage_todos Zod schemas are Gemini-safe (no propertyNames or const)
    const listSchemaJson = JSON.stringify(
      z.toJSONSchema(smartTools.list_todos.inputSchema as z.ZodType)
    );
    const manageSchemaJson = JSON.stringify(
      z.toJSONSchema(smartTools.manage_todos.inputSchema as z.ZodType)
    );
    expect(listSchemaJson).not.toContain('"propertyNames"');
    expect(listSchemaJson).not.toContain('"const"');
    expect(manageSchemaJson).not.toContain('"propertyNames"');
    expect(manageSchemaJson).not.toContain('"const"');
  });

  it("commit_low_stakes and propose_high_stakes reject stray Task nodes and direct to manage_todos", async () => {
    const stub = testEnv.KINBRAIN_DO.get(
      testEnv.KINBRAIN_DO.idFromName("todo-agent-task-guard")
    );
    const state = makeState();
    const tools = buildGraphShellTools({
      familyId: "todo-agent-task-guard",
      stub,
      env: testEnv,
      messageId: "m-guard-1",
      senderId: "u-robin",
      senderName: "Robin",
      timestamp: "2037-12-03T10:00:00Z",
      approvalMode: "smart",
      state,
    });

    const lowRes = (await tools.commit_low_stakes.execute!(
      {
        summary: "Add task to fix gate",
        nodes: [
          { id: "task:fix-gate", type: "Task", label: "Fix garden gate", attributes: [] },
        ],
        edges: [],
      },
      TOOL_CTX
    )) as { ok: boolean; error?: string };
    expect(lowRes.ok).toBe(false);
    expect(lowRes.error).toContain("manage_todos");

    const highRes = (await tools.propose_high_stakes.execute!(
      {
        summary: "Stage task to fix gate",
        reason: "Errand",
        nodes: [
          { id: "task:fix-gate", type: "Task", label: "Fix garden gate", attributes: [] },
        ],
        edges: [],
      },
      TOOL_CTX
    )) as { ok: boolean; error?: string };
    expect(highRes.ok).toBe(false);
    expect(highRes.error).toContain("manage_todos");
    expect(state.stagedProposals).toHaveLength(0);
    expect(state.committedLowStakes).toHaveLength(0);
  });

  it("MemoryConsolidationResultSchema parses missedTodoItems and remains Gemini-safe", () => {
    const parsed = MemoryConsolidationResultSchema.parse({
      title: "Weekend errands",
      topics: ["chores", "school"],
      summary: "Family agreed to return the permission slip and replace smoke alarm batteries.",
      durableFacts: [],
      edges: [],
      missedTodoItems: [
        {
          op: "upsert",
          title: "Return school permission slip",
          assignee_person_id: "person:poppy",
          due_date: "2037-12-08",
          priority: "high",
          links: [
            {
              node_id: "doc:school-letter",
              relation: "PROVES",
              attributes: [{ key: "page", value: "1" }],
            },
          ],
        },
      ],
    });

    expect(parsed.missedTodoItems).toHaveLength(1);
    expect(parsed.missedTodoItems?.[0]?.title).toBe("Return school permission slip");

    const jsonSchema = JSON.stringify(z.toJSONSchema(MemoryConsolidationResultSchema));
    expect(jsonSchema).not.toContain('"propertyNames"');
    expect(jsonSchema).not.toContain('"const"');
  });

  it("search_brain supports scopes: ['todo'] and buildSandboxedEmailPrompt instructs extracting suggested TODOs", async () => {
    const stub = testEnv.KINBRAIN_DO.get(
      testEnv.KINBRAIN_DO.idFromName("todo-agent-search")
    );
    await stub.applyTodoOps(
      [{ op: "upsert", title: "Return year 4 permission slip", due_date: "2037-12-10" }],
      { actorName: "Robin", nowIso: "2037-12-03T10:00:00Z" }
    );

    const state = makeState();
    const tools = buildGraphShellTools({
      familyId: "todo-agent-search",
      stub,
      env: testEnv,
      messageId: "m-search-1",
      senderId: "u-robin",
      senderName: "Robin",
      timestamp: "2037-12-03T10:00:00Z",
      approvalMode: "smart",
      state,
    });

    const searchRes = (await tools.search_brain.execute!(
      { query: "permission slip", scopes: ["todo"] },
      TOOL_CTX
    )) as { count: number; hits: Array<{ scope: string; title: string }> };
    expect(searchRes.count).toBe(1);
    expect(searchRes.hits[0]?.scope).toBe("todo");
    expect(searchRes.hits[0]?.title).toContain("permission slip");

    const emailPrompt = buildSandboxedEmailPrompt({
      from: "office@stmarys.example",
      to: "hartley@kinbrain.example.com",
      subject: "Trip permission slip",
      receivedAt: "2037-12-03T08:00:00Z",
      bodyText: "Please sign and return the museum trip permission slip by Friday.",
      emailDocId: "doc:email-trip",
      attachmentSummaries: [],
    });
    expect(emailPrompt).toMatch(/manage_todos/i);
    expect(emailPrompt).toMatch(/suggested/i);
  });

  it("manage_todos rejects empty operations, unsupported op, and invalid upsert fields before staging broken Confirm cards", async () => {
    const stub = testEnv.KINBRAIN_DO.get(
      testEnv.KINBRAIN_DO.idFromName("todo-agent-prestage-validation")
    );
    await stub.commitMutation({
      nodes: [{ id: "person:poppy", type: "Person", label: "Poppy" }],
      edges: [],
    });

    const state = makeState();
    const tools = buildGraphShellTools({
      familyId: "todo-agent-prestage-validation",
      stub,
      env: testEnv,
      messageId: "m-val-1",
      senderId: "u-poppy",
      senderName: "Poppy",
      timestamp: "2037-12-03T10:00:00Z",
      approvalMode: "strict",
      state,
    });

    // 1. Empty operations array rejected cleanly
    const emptyRes = (await tools.manage_todos.execute!(
      {
        summary: "Nothing",
        reason: "Empty test",
        origin: "suggested",
        operations: [],
      },
      TOOL_CTX
    )) as { ok: boolean; error?: string };
    expect(emptyRes.ok).toBe(false);
    expect(emptyRes.error).toContain("non-empty array");

    // 2. Unsupported op rejected cleanly
    const badOpRes = (await tools.manage_todos.execute!(
      {
        summary: "Bad op",
        reason: "Invalid op test",
        origin: "suggested",
        operations: [{ op: "explode" as never, id: "todo:x" }],
      },
      TOOL_CTX
    )) as { ok: boolean; error?: string };
    expect(badOpRes.ok).toBe(false);
    expect(badOpRes.error).toContain("Unsupported TODO operation");

    // 3. Invalid assignee_person_id rejected before staging
    const badAssigneeRes = (await tools.manage_todos.execute!(
      {
        summary: "Assign ghost",
        reason: "Pre-staging validation",
        origin: "suggested",
        operations: [
          {
            op: "upsert",
            title: "Feed unicorn",
            assignee_person_id: "person:ghost",
          },
        ],
      },
      TOOL_CTX
    )) as { ok: boolean; error?: string };
    expect(badAssigneeRes.ok).toBe(false);
    expect(badAssigneeRes.error).toContain("person:ghost");

    // 4. Invalid rrule rejected before staging
    const badRruleRes = (await tools.manage_todos.execute!(
      {
        summary: "Bad rrule",
        reason: "Pre-staging validation",
        origin: "suggested",
        operations: [
          {
            op: "upsert",
            title: "Impossible cadence",
            rrule: "FREQ=SECONDLY",
          },
        ],
      },
      TOOL_CTX
    )) as { ok: boolean; error?: string };
    expect(badRruleRes.ok).toBe(false);
    expect(badRruleRes.error).toMatch(/RRULE/i);

    // 5. Invalid due_date rejected before staging
    const badDueRes = (await tools.manage_todos.execute!(
      {
        summary: "Bad due date",
        reason: "Pre-staging validation",
        origin: "suggested",
        operations: [
          {
            op: "upsert",
            title: "Fake calendar day",
            due_date: "2037-02-30",
          },
        ],
      },
      TOOL_CTX
    )) as { ok: boolean; error?: string };
    expect(badDueRes.ok).toBe(false);
    expect(badDueRes.error).toMatch(/due_date/i);

    // 6. Unknown calendar_event_id rejected before staging
    const badCalRes = (await tools.manage_todos.execute!(
      {
        summary: "Bad calendar link",
        reason: "Pre-staging validation",
        origin: "suggested",
        operations: [
          {
            op: "upsert",
            title: "Bring tickets",
            calendar_event_id: "cal:nonexistent",
          },
        ],
      },
      TOOL_CTX
    )) as { ok: boolean; error?: string };
    expect(badCalRes.ok).toBe(false);
    expect(badCalRes.error).toContain("cal:nonexistent");

    // 7. Unknown linked node rejected before staging
    const badLinkRes = (await tools.manage_todos.execute!(
      {
        summary: "Bad node link",
        reason: "Pre-staging validation",
        origin: "suggested",
        operations: [
          {
            op: "upsert",
            title: "Service ghost car",
            links: [{ node_id: "vehicle:ghost-car", relation: "ABOUT" }],
          },
        ],
      },
      TOOL_CTX
    )) as { ok: boolean; error?: string };
    expect(badLinkRes.ok).toBe(false);
    expect(badLinkRes.error).toContain("vehicle:ghost-car");

    // Zero broken Confirm cards staged so far
    expect(state.stagedProposals).toHaveLength(0);

    // 8. Link pointing to a node bundled in `nodes` IS allowed to stage
    const bundledOkRes = (await tools.manage_todos.execute!(
      {
        summary: "Service new car",
        reason: "Valid bundled node link",
        origin: "suggested",
        operations: [
          {
            op: "upsert",
            title: "Book service",
            assignee_person_id: "person:poppy",
            due_date: "2037-12-10",
            links: [{ node_id: "vehicle:new-panda", relation: "ABOUT" }],
          },
        ],
        nodes: [
          {
            id: "vehicle:new-panda",
            type: "Vehicle",
            label: "Fiat Panda",
            attributes: [],
          },
        ],
      },
      TOOL_CTX
    )) as { ok: boolean; status?: string };
    expect(bundledOkRes.ok).toBe(true);
    expect(bundledOkRes.status).toBe("pending_confirmation");
    expect(state.stagedProposals).toHaveLength(1);
  });
});
