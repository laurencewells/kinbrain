import { reset, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { telegramAdapter } from "../src/adapters/telegram";
import { BRIEFING_FEEDBACK_FOOTER, withFeedbackFooter } from "../src/briefing/render";
import type { KinbrainDO } from "../src/KinbrainDO";

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

describe("briefing 👎 footer", () => {
  it("has the agreed copy", () => {
    expect(BRIEFING_FEEDBACK_FOOTER).toBe("Spot a mistake? Reply 👎 and tell me what's wrong.");
    expect(withFeedbackFooter("Morning!")).toBe("Morning!\n\nSpot a mistake? Reply 👎 and tell me what's wrong.");
  });

  it("ends a Telegram briefing with the footer and records what was sent", async () => {
    const sent: string[] = [];
    vi.spyOn(telegramAdapter, "sendText").mockImplementation(async (_to, body) => {
      sent.push(body);
      return "7001";
    });
    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName("footer-tg"));
    await runInDurableObject(stub, async (instance: KinbrainDO) => {
      await instance.deliverDailyBriefing({ channel: "telegram", recipientId: "chat-1", name: "Viv" }, "Morning Viv!");
    });
    expect(sent).toEqual([withFeedbackFooter("Morning Viv!")]);
    expect((await stub.latestSentBriefing("chat-1"))?.text).toBe(withFeedbackFooter("Morning Viv!"));
    expect(await stub.sentBriefingByChannelId("chat-1", "7001")).not.toBeNull();
  });
});
