import { reset, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { KinbrainDO } from "../src/KinbrainDO";

/** An alarm or email that runs again must not buzz the phone again for a message already in the chat. */
afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

const RECIPIENT = "mobile:viv@example.com";
const stubFor = (name: string) => env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName(name));

describe("a message already delivered is not pushed again", () => {
  it("morning briefing", async () => {
    await runInDurableObject(stubFor("push-briefing"), async (instance: KinbrainDO, state) => {
      const push = vi.spyOn(instance, "sendPushToRecipient").mockResolvedValue({ attempted: 1, delivered: 1, removed: 0 });
      const viv = { channel: "app", recipientId: RECIPIENT, name: "Viv" };
      await instance.deliverDailyBriefing(viv, "Morning Viv!");
      await instance.deliverDailyBriefing(viv, "Morning Viv, again!");
      expect(push).toHaveBeenCalledTimes(1);
      // What Viv actually saw is what a mistake report should freeze.
      expect((await instance.latestSentBriefing(RECIPIENT))?.text).toBe("Morning Viv!");
      expect(state.storage.sql.exec("SELECT id FROM sent_briefings").toArray()).toHaveLength(1);
    });
  });

  it("app notice, while a different notice still pushes", async () => {
    await runInDurableObject(stubFor("push-notice"), async (instance: KinbrainDO) => {
      const push = vi.spyOn(instance, "sendPushToRecipient").mockResolvedValue({ attempted: 1, delivered: 1, removed: 0 });
      const notice = (msgId: string) =>
        instance.deliverAppNotice({ recipientId: RECIPIENT, msgId, text: "Email from the school", pushBody: "New email", pushTag: msgId });
      await notice("email-reply:em1:viv");
      await notice("email-reply:em1:viv");
      expect(push).toHaveBeenCalledTimes(1);
      await notice("email-reply:em2:viv");
      expect(push).toHaveBeenCalledTimes(2);
    });
  });
});
