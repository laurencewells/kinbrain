import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import type { KinbrainEnv } from "../src/env";

const testEnv: KinbrainEnv = env;
afterEach(async () => {
  await reset();
});

const stubFor = (name: string) => testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(name));
const nadia = { mention: "Nadia", ids: ["person:nadia-rowan", "person:nadia-smith"], kind: "person" as const };

describe("open questions", () => {
  it("remembered questions come back within 30 minutes", async () => {
    const stub = stubFor("oq-back");
    await stub.rememberOpenQuestions("u-1", [nadia], "2037-12-06T10:00:00Z");
    expect(await stub.openQuestions("u-1", "2037-12-06T10:10:00Z")).toEqual([{ ...nadia, askedAt: "2037-12-06T10:00:00Z" }]);
  });

  it("expire after 30 minutes", async () => {
    const stub = stubFor("oq-expire");
    await stub.rememberOpenQuestions("u-1", [nadia], "2037-12-06T10:00:00Z");
    expect(await stub.openQuestions("u-1", "2037-12-06T10:29:00Z")).toHaveLength(1);
    expect(await stub.openQuestions("u-1", "2037-12-06T10:31:00Z")).toHaveLength(0);
  });

  it("clear removes them", async () => {
    const stub = stubFor("oq-clear");
    await stub.rememberOpenQuestions("u-1", [nadia], "2037-12-06T10:00:00Z");
    await stub.clearOpenQuestions("u-1");
    expect(await stub.openQuestions("u-1", "2037-12-06T10:01:00Z")).toHaveLength(0);
  });

  it("are per actor", async () => {
    const stub = stubFor("oq-actor");
    await stub.rememberOpenQuestions("u-1", [nadia], "2037-12-06T10:00:00Z");
    expect(await stub.openQuestions("u-2", "2037-12-06T10:01:00Z")).toHaveLength(0);
  });
});
