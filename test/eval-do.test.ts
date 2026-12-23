import { reset, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import type { KinbrainEnv } from "../src/env";
import type { EvalSnapshot, EvalTurnRecord } from "../src/eval/types";
import { deleteRoutingMembership, putRoutingMembership } from "../src/security/routing";

const testEnv: KinbrainEnv = env;

function stubFor(name: string) {
  return testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(name));
}

afterEach(async () => {
  await reset();
});

describe("KinbrainDO eval support", () => {
  it("rejects eval methods on non-eval family", async () => {
    const stub = stubFor("eval-plain");
    await expect(
      runInDurableObject(stub, (inst) => inst.evalBeginTurn("t1"))
    ).rejects.toThrow(/eval mode not enabled/);
  });

  it("evalInit refuses non-eval id", async () => {
    const stub = stubFor("fam-1");
    await expect(
      runInDurableObject(stub, (inst) => inst.evalInit("fam-1"))
    ).rejects.toThrow(/invalid eval family id/);
  });

  it("records outbox entries per turn and hides interim", async () => {
    const stub = stubFor("eval-a");
    await stub.evalInit("eval-a");
    await stub.evalBeginTurn("t1");
    await stub.evalAppendOutbox({ kind: "text", recipientId: "eval-a~mum", body: "hi" });
    await stub.evalAppendOutbox({ kind: "interim", recipientId: "eval-a~mum", body: "⏳" });
    await stub.evalAppendOutbox({
      kind: "buttons",
      recipientId: "eval-a~mum",
      body: "Confirm?",
      buttons: [
        { id: "y", title: "Yes" },
        { id: "n", title: "No" },
      ],
    });
    await stub.evalFinishTurn("t1");
    const turn = (await stub.evalGetTurn("t1")) as EvalTurnRecord | null;
    expect(turn?.status).toBe("done");
    expect(turn?.replies.map((r) => r.kind)).toEqual(["text", "buttons"]);
    expect(turn?.replies[1]?.buttons).toHaveLength(2);
    expect(turn?.replies[0]?.turnId).toBe("t1");
  });

  it("finish with error", async () => {
    const stub = stubFor("eval-b");
    await stub.evalInit("eval-b");
    await stub.evalBeginTurn("t2");
    await stub.evalFinishTurn("t2", "boom");
    const turn = (await stub.evalGetTurn("t2")) as EvalTurnRecord | null;
    expect(turn?.error).toBe("boom");
    expect(turn?.status).toBe("done");
  });

  it("skips briefing and nightly tidy alarms for eval families", async () => {
    const stub = stubFor("eval-c");
    await stub.evalInit("eval-c");
    expect(await stub.scheduleNextBriefing()).toBe(-1);
    expect(await stub.scheduleNextTidyQueue()).toBe(-1);
    const alarm = await runInDurableObject(stub, async (_i, state) => state.storage.getAlarm());
    expect(alarm).toBeNull();
  });

  it("snapshot includes graph, shopping, staged actions and turns", async () => {
    const stub = stubFor("eval-d");
    await stub.evalInit("eval-d");
    await stub.upsertShoppingItem({ name: "Milk" });
    const eggs = await stub.upsertShoppingItem({ name: "Eggs" });
    await stub.updateShoppingItem(eggs.item.id, { status: "bought" });
    await stub.evalBeginTurn("t1");
    await stub.evalFinishTurn("t1");
    const snap = (await stub.evalSnapshot()) as EvalSnapshot;
    expect(snap.turns.map((t) => t.turnId)).toEqual(["t1"]);
    expect(snap.stagedActions).toEqual([]);
    expect(snap.nodes).toEqual([]);
    expect((snap.shopping.open as Array<{ name: string }>).map((i) => i.name)).toEqual(["Milk"]);
    expect((snap.shopping.bought as Array<{ name: string }>).map((i) => i.name)).toEqual(["Eggs"]);
  });

  it("evalWipe clears data but retains the eval flag", async () => {
    const stub = stubFor("eval-e");
    await stub.evalInit("eval-e");
    await stub.commitMutation({
      nodes: [{ id: "person:leo", type: "Person", label: "Leo" }],
      edges: [],
    });
    expect((await stub.getGraphSnapshot()).nodes.length).toBe(1);
    await stub.evalWipe();
    expect((await stub.getGraphSnapshot()).nodes).toEqual([]);
    // Flag is retained so a late in-flight turn can't create briefing alarms.
    await stub.evalBeginTurn("t1");
    expect(await stub.scheduleNextBriefing()).toBe(-1);
    expect(await stub.scheduleNextTidyQueue()).toBe(-1);
  });

  it("evalInit refuses when EVAL_MODE is not enabled", async () => {
    const stub = stubFor("eval-noflag");
    await expect(
      runInDurableObject(stub, (inst) => {
        (inst as unknown as { env: KinbrainEnv }).env = { ...testEnv, EVAL_MODE: "0" };
        return inst.evalInit("eval-noflag");
      })
    ).rejects.toThrow(/eval mode disabled/);
  });

  it("evalWipe refuses on a non-eval family and keeps data", async () => {
    const stub = stubFor("fam-prod");
    await stub.commitMutation({
      nodes: [{ id: "person:leo", type: "Person", label: "Leo" }],
      edges: [],
    });
    await expect(
      runInDurableObject(stub, (inst) => inst.evalWipe())
    ).rejects.toThrow(/eval mode not enabled/);
    expect((await stub.getGraphSnapshot()).nodes.length).toBe(1);
  });

  it("scheduleNextBriefing schedules normally on a non-eval family", async () => {
    const stub = stubFor("fam-prod-2");
    const next = await stub.scheduleNextBriefing();
    expect(next).toBeGreaterThan(0);
    const alarm = await runInDurableObject(stub, async (_i, state) => state.storage.getAlarm());
    expect(alarm).not.toBeNull();
  });

  it("deleteRoutingMembership removes KV key", async () => {
    await putRoutingMembership(testEnv, "telegram:eval-1", {
      familyId: "eval-x",
      role: "admin",
      status: "active",
    });
    expect(await testEnv.USER_ROUTING.get("telegram:eval-1")).not.toBeNull();
    await deleteRoutingMembership(testEnv, "telegram:eval-1");
    expect(await testEnv.USER_ROUTING.get("telegram:eval-1")).toBeNull();
  });

  it("evalLoadEpisodes loads past chats as wrapped-up episodes in time order", async () => {
    const stub = stubFor("eval-ep");
    await stub.evalInit("eval-ep");
    const msg = (text: string, at: string, role: "user" | "assistant" = "user") => ({
      senderId: role === "user" ? "eval-ep~viv" : "kinbrain",
      senderName: role === "user" ? "Viv" : "Kinbrain",
      role,
      text,
      at,
    });
    const loaded = await stub.evalLoadEpisodes(
      [
        [msg("Football has moved to Wednesdays", "2037-11-30T18:00:00Z"), msg("Got it.", "2037-11-30T18:00:05Z", "assistant")],
        [msg("Leo's football is on Tuesdays", "2037-11-20T18:00:00Z")],
      ],
      { tidy: false }
    );
    expect(loaded).toEqual({ episodes: 2, messages: 3 });
    const episodes = await stub.listEpisodes(10);
    expect(episodes).toHaveLength(2);
    expect(episodes.every((e) => e.status === "closed")).toBe(true);
    // Most recent first; each closed with its own chat.
    expect(episodes[0]!.started_at).toBe("2037-11-30T18:00:00Z");
    expect(episodes[1]!.message_count).toBe(1);
    const recent = await stub.listRecentConversationMessages(10);
    expect(recent.map((m) => m.text)).toEqual(["Leo's football is on Tuesdays", "Football has moved to Wednesdays", "Got it."]);
  });

  it("evalLoadEpisodes refuses a non-eval family", async () => {
    const stub = stubFor("plain-ep");
    await expect(runInDurableObject(stub, (inst) => inst.evalLoadEpisodes([], { tidy: false }))).rejects.toThrow(
      /eval mode not enabled/
    );
  });
});

