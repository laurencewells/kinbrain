import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { KinbrainEnv } from "../src/env";
import { createApp } from "../src/index";
import { putPortalUser, putRoutingMembership } from "../src/security/routing";
import { mobileSessionHeaders } from "./helpers/mobileSession";

const testEnv: KinbrainEnv = env;

beforeEach(async () => {});

afterEach(async () => {
  await reset();
});

describe("GET /api/mobile/members/assignable", () => {
  it("lists only household members with an active account linked to a Person, for any member", async () => {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName("fam-m"));
    await stub.commitMutationWithUndo(
      {
        nodes: [
          { id: "person:sarah", type: "Person", label: "Sarah", props: {} },
          { id: "person:sam", type: "Person", label: "Sam", props: {} },
          { id: "person:ella", type: "Person", label: "Ella", props: {} },
          { id: "person:grandma-jean", type: "Person", label: "Grandma Jean", props: {} },
          { id: "person:old-nanny", type: "Person", label: "Old Nanny", props: {} },
        ],
        edges: [],
      },
      "seed",
      "test"
    );
    await putPortalUser(testEnv, {
      email: "sarah@example.com",
      familyId: "fam-m",
      role: "admin",
      status: "active",
      label: "Sarah",
      personId: "person:sarah",
    });
    // A non-admin member signs in too: the list must not be admin-only.
    await putPortalUser(testEnv, {
      email: "sam@example.com",
      familyId: "fam-m",
      role: "member",
      status: "active",
      label: "Sam",
      personId: "person:sam",
    });
    await putRoutingMembership(testEnv, "telegram:555", {
      familyId: "fam-m",
      role: "member",
      status: "revoked",
      label: "Old Nanny",
      personId: "person:old-nanny",
    });
    // Another household's member never leaks in.
    await putRoutingMembership(testEnv, "telegram:777", {
      familyId: "fam-other",
      role: "member",
      status: "active",
      label: "Stranger",
      personId: "person:ella",
    });

    const app = createApp();
    const sam = await mobileSessionHeaders(testEnv, "sam@example.com");
    const res = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/members/assignable", { headers: sam }),
      testEnv
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      members: Array<{ personId: string; label: string }>;
      me: string | null;
    };
    expect(body.members).toEqual([
      { personId: "person:sam", label: "Sam" },
      { personId: "person:sarah", label: "Sarah" },
    ]);
    expect(body.me).toBe("person:sam");
  });
});
