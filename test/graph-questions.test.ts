import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import type { KinbrainEnv } from "../src/env";
import {
  formatGentleQuestionsMessage,
  normalizeQuestionKey,
  selectQuestionsToAsk,
  type GraphQuestionRecord,
} from "../src/graph/questions";
import { buildWorkingMemoryPrompt } from "../src/ai/agent";
import { buildGraphShellTools, type AgentToolState } from "../src/ai/tools";
import { emptyUsage } from "../src/ai/usage";

const testEnv: KinbrainEnv = env;

afterEach(async () => {
  await reset();
});

function makeQuestion(id: string, question: string, created_at: string): GraphQuestionRecord {
  return {
    id,
    dedupe_key: normalizeQuestionKey(question),
    question,
    status: "pending",
    asked_to: null,
    asked_at: null,
    resolved_at: null,
    created_at,
  };
}

describe("gentle gap-filling questions (pure helpers)", () => {
  it("normalises punctuation, case, and whitespace for deduplication", () => {
    expect(normalizeQuestionKey("What is the dentist practice called?")).toBe(
      "what is the dentist practice called"
    );
    expect(normalizeQuestionKey("  what   is the DENTIST practice called!! ")).toBe(
      "what is the dentist practice called"
    );
  });

  it("enforces the weekly anti-nagging budget and FIFO ordering", () => {
    const pending = [
      makeQuestion("q2", "Second question?", "2037-12-02T09:00:00Z"),
      makeQuestion("q1", "First question?", "2037-12-01T09:00:00Z"),
      makeQuestion("q3", "Third question?", "2037-12-03T09:00:00Z"),
    ];
    expect(selectQuestionsToAsk(pending, 0).map((q) => q.id)).toEqual(["q1", "q2"]);
    expect(selectQuestionsToAsk(pending, 1).map((q) => q.id)).toEqual(["q1"]);
    expect(selectQuestionsToAsk(pending, 2)).toEqual([]);
  });

  it("formats 1 or 2 questions calmly without technical jargon", () => {
    const one = formatGentleQuestionsMessage([{ question: "Which garage do you use?" }]);
    expect(one).toContain("Which garage do you use?");
    expect(one).toContain("won't ask again");
    expect(one).not.toMatch(/graph|node|edge|database/i);

    const two = formatGentleQuestionsMessage([
      { question: "Which garage do you use?" },
      { question: "Who drives Ella on Thursdays?" },
    ]);
    expect(two).toContain("Which garage do you use?");
    expect(two).toContain("Who drives Ella on Thursdays?");
    expect(formatGentleQuestionsMessage([])).toBeNull();
  });
});

describe("gentle gap-filling questions (KinbrainDO)", () => {
  it("persists gardener questions even when there are no merge or money cards", async () => {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("questions-standalone"));
    await stub.commitMutation({
      nodes: [{ id: "person:robin", type: "Person", label: "Robin" }],
      edges: [],
    });

    const res = await stub.applyGardenerOutput(
      {
        add_nodes: [],
        add_edges: [],
        merges: [],
        questions: [
          "What is the dentist practice called?",
          "Who takes Ella to swimming on Thursdays?",
        ],
      },
      { nowIso: "2037-12-06T09:00:00Z" }
    );

    expect(res.stagedActions).toHaveLength(0);
    const pending = await stub.listGraphQuestions("pending");
    expect(pending).toHaveLength(2);
    expect(pending.map((q) => q.question)).toContain("What is the dentist practice called?");

    const picked = await stub.pickGentleQuestionsToAsk("2037-12-06T09:05:00Z", {
      recipientId: "telegram:447700900001",
    });
    expect(picked).toHaveLength(2);
    expect((await stub.listGraphQuestions("pending"))).toHaveLength(0);
    expect((await stub.listGraphQuestions("asked"))).toHaveLength(2);
  });

  it("deduplicates questions across gardener runs and respects the 7-day cap", async () => {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("questions-cap"));
    await stub.recordGardenerQuestions(
      ["What is the dentist practice called?", "Which garage services the Volvo?"],
      "2037-12-06T09:00:00Z"
    );
    const firstBatch = await stub.pickGentleQuestionsToAsk("2037-12-06T09:00:00Z");
    expect(firstBatch).toHaveLength(2);

    // Re-recording the same question with different punctuation is ignored.
    const dupRes = await stub.recordGardenerQuestions(
      ["what is the dentist practice called", "Who is the plumber we used?"],
      "2037-12-07T09:00:00Z"
    );
    expect(dupRes.added).toHaveLength(1);
    expect(dupRes.skipped).toBe(1);

    // Still within 7 days of asking 2 questions -> budget is 0 (no nagging!).
    const tooSoon = await stub.pickGentleQuestionsToAsk("2037-12-08T09:00:00Z");
    expect(tooSoon).toHaveLength(0);

    // 8 days later -> budget resets and the 3rd question is surfaced.
    const nextWeek = await stub.pickGentleQuestionsToAsk("2037-12-14T10:00:00Z");
    expect(nextWeek).toHaveLength(1);
    expect(nextWeek[0]!.question).toBe("Who is the plumber we used?");
  });

  it("marks questions answered or dismissed cleanly", async () => {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("questions-resolve"));
    const { added } = await stub.recordGardenerQuestions(
      ["Which garage services the Volvo?"],
      "2037-12-06T09:00:00Z"
    );
    expect(added).toHaveLength(1);

    const resolved = await stub.resolveGraphQuestion(
      added[0]!.id,
      "answered",
      "2037-12-06T12:00:00Z"
    );
    expect(resolved).toBe(true);
    expect((await stub.listGraphQuestions("answered"))).toHaveLength(1);

    // Answered question is never re-queued.
    const again = await stub.recordGardenerQuestions(
      ["Which garage services the Volvo?"],
      "2037-12-15T09:00:00Z"
    );
    expect(again.added).toHaveLength(0);
    expect(again.skipped).toBe(1);
  });

  it("injects recently asked questions into working memory and closes the loop via resolve_question", async () => {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("questions-reply-loop"));
    const nowIso = new Date().toISOString();
    await stub.recordGardenerQuestions(["What is the dentist practice called?"], nowIso);
    const asked = await stub.pickGentleQuestionsToAsk(nowIso);
    expect(asked).toHaveLength(1);

    const { episode } = await stub.resolveEpisode({
      channel: "telegram",
      senderId: "447700900001",
      timestampIso: nowIso,
    });

    const wm = await stub.getWorkingMemoryContext(episode.id);
    expect(wm.openQuestions).toHaveLength(1);
    expect(wm.openQuestions![0]!.id).toBe(asked[0]!.id);

    const prompt = buildWorkingMemoryPrompt({
      familyId: "questions-reply-loop",
      stub,
      messageId: "m1",
      senderId: "+447700900001",
      senderName: "Nadia",
      timestamp: nowIso,
      text: "Millbrook Dental",
      workingMemory: wm,
    });
    expect(prompt).toContain("Open questions Kinbrain recently asked");
    expect(prompt).toContain(`[${asked[0]!.id}] What is the dentist practice called?`);

    const state: AgentToolState = {
      stagedProposals: [],
      committedLowStakes: [],
      todoHeadsUps: [],
      toolCallsUsed: [],
      multimodalDocReads: 0,
      usage: emptyUsage(),
    };
    const tools = buildGraphShellTools({
      familyId: "questions-reply-loop",
      stub,
      env: testEnv,
      messageId: "m1",
      senderId: "+447700900001",
      senderName: "Nadia",
      timestamp: nowIso,
      approvalMode: "smart",
      state,
    });
    const res = await tools.resolve_question.execute!(
      { id: asked[0]!.id, status: "answered" },
      { toolCallId: "tc1", messages: [], context: {} }
    );
    expect(res).toMatchObject({ ok: true, id: asked[0]!.id, status: "answered" });

    const wmAfter = await stub.getWorkingMemoryContext(episode.id);
    expect(wmAfter.openQuestions).toBeUndefined();
  });
});
