import {
  createExecutionContext,
  reset,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  TELEGRAM_BOT_COMMANDS,
  TelegramAdapter,
  telegramRoutingKey,
} from "../src/adapters/telegram";
import type { InteractiveButton } from "../src/adapters/types";
import type { KinbrainEnv } from "../src/env";
import { createApp } from "../src/index";
import {
  verifyAdminRequest,
  verifyCloudflareAccessJwt,
} from "../src/security/cfAccess";
import {
  createInviteCode,
  putRoutingMembership,
  resolveRoutingMembership,
} from "../src/security/routing";

const testEnv: KinbrainEnv = env;
const SECRET = "test-telegram-secret";

class RecordingTelegramAdapter extends TelegramAdapter {
  readonly sentTexts: Array<{ recipientId: string; body: string }> = [];
  readonly sentButtons: Array<{
    recipientId: string;
    body: string;
    buttons: InteractiveButton[];
  }> = [];

  override async sendText(recipientId: string, body: string): Promise<void> {
    this.sentTexts.push({ recipientId, body });
  }
  override async sendInteractiveButtons(
    recipientId: string,
    body: string,
    buttons: InteractiveButton[]
  ): Promise<void> {
    this.sentButtons.push({ recipientId, body, buttons });
  }
  override async acknowledgeCallback(): Promise<void> {}
  override async sendTyping(): Promise<void> {}
}

function postTg(payload: unknown) {
  return new Request("https://kinbrain.test/webhook/telegram", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-telegram-bot-api-secret-token": SECRET,
    },
    body: JSON.stringify(payload),
  });
}

function base64UrlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function signEs256Jwt(
  headerObj: Record<string, unknown>,
  payloadObj: Record<string, unknown>
): Promise<{ jwt: string; pubJwk: JsonWebKey & { kid?: string } }> {
  const keyPair = (await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"]
  )) as CryptoKeyPair;
  const pubJwk = (await crypto.subtle.exportKey(
    "jwk",
    keyPair.publicKey
  )) as JsonWebKey & { kid?: string };
  pubJwk.kid = String(headerObj.kid ?? "kid-1");

  const header = base64UrlEncode(
    new TextEncoder().encode(JSON.stringify(headerObj))
  );
  const payload = base64UrlEncode(
    new TextEncoder().encode(JSON.stringify(payloadObj))
  );
  const sigBuf = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    keyPair.privateKey,
    new TextEncoder().encode(`${header}.${payload}`)
  );
  return {
    jwt: `${header}.${payload}.${base64UrlEncode(new Uint8Array(sigBuf))}`,
    pubJwk,
  };
}

beforeEach(async () => {});

afterEach(async () => {
  await reset();
});

describe("Telegram attack-surface reduction", () => {
  it("exposes only everyday family commands in TELEGRAM_BOT_COMMANDS", () => {
    const names = TELEGRAM_BOT_COMMANDS.map((c) => c.command);
    expect(names).toEqual([
      "today",
      "todo",
      "remind",
      "shop",
      "calendar",
      "new",
      "pending",
      "profile",
      "playbooks",
      "help",
    ]);
    for (const retired of [
      "mcp",
      "email",
      "mode",
      "invite",
      "approve_pair",
      "ai",
      "hygiene",
    ]) {
      expect(names).not.toContain(retired);
    }
  });

  it("blocks retired control-plane commands in Telegram without calling the LLM or mutating state", async () => {
    const familyId = "tg-hardened-fam";
    await putRoutingMembership(testEnv, telegramRoutingKey(6101), {
      familyId,
      role: "admin",
      status: "active",
      label: "Robin",
    });

    let agentCalled = 0;
    const adapter = new RecordingTelegramAdapter();
    const app = createApp({
      telegramAdapter: adapter,
      agent: {
        run: async () => {
          agentCalled++;
          return {
            replyText: "should not run",
            stagedProposals: [],
            committedLowStakes: [],
            toolCallsUsed: [],
          };
        },
      },
    });

    const retiredCommands = [
      "/mcp mint read-write Laptop",
      "/email allow @evil.com",
      "/mode relaxed",
      "/invite admin",
      "/approve_pair KINBRAIN-123456 admin",
      "/ai reset",
      "/hygiene",
      "/calendar link all",
      "/calendar revoke",
    ];

    let msgId = 1;
    for (const text of retiredCommands) {
      const ctx = createExecutionContext();
      await app.fetch(
        postTg({
          message: {
            message_id: msgId++,
            from: { id: 6101, first_name: "Robin" },
            chat: { id: 6101 },
            date: 1796250000 + msgId,
            text,
          },
        }),
        testEnv,
        ctx
      );
      await waitOnExecutionContext(ctx);
    }

    expect(agentCalled).toBe(0);
    expect(adapter.sentTexts.length).toBe(retiredCommands.length);
    for (const sent of adapter.sentTexts) {
      expect(sent.body.toLowerCase()).toContain("admin");
    }

    // Verify no state was mutated by any retired command.
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(familyId));
    expect((await stub.getHouseholdConfig()).approvalMode ?? "smart").toBe("smart");
    expect((await stub.listEmailAllowlist()).length).toBe(0);
    expect((await stub.listMcpTokens(true)).length).toBe(0);
    expect((await stub.listCalendarFeedTokens(true)).length).toBe(0);

    // Read-only `/calendar` still works cleanly!
    const ctxCal = createExecutionContext();
    await app.fetch(
      postTg({
        message: {
          message_id: 99,
          from: { id: 6101, first_name: "Robin" },
          chat: { id: 6101 },
          date: 1796250200,
          text: "/calendar",
        },
      }),
      testEnv,
      ctxCal
    );
    await waitOnExecutionContext(ctxCal);
    const calReply = adapter.sentTexts[adapter.sentTexts.length - 1]?.body ?? "";
    expect(calReply).toContain("Kinbrain Calendar");
    expect(calReply).not.toContain("/calendar link");
  });

  it("silently ignores unrouted /pair requests while still allowing /join with webapp-minted invite codes", async () => {
    const familyId = "tg-onboard-fam";
    await putRoutingMembership(testEnv, telegramRoutingKey(6201), {
      familyId,
      role: "admin",
      status: "active",
      label: "Robin",
    });

    const adapter = new RecordingTelegramAdapter();
    const app = createApp({ telegramAdapter: adapter });

    // Stranger sends /pair -> silently dropped (no reply, no admin spam).
    const ctxPair = createExecutionContext();
    await app.fetch(
      postTg({
        message: {
          message_id: 1,
          from: { id: 6299, first_name: "Stranger" },
          chat: { id: 6299 },
          date: 1796250000,
          text: `/pair ${familyId}`,
        },
      }),
      testEnv,
      ctxPair
    );
    await waitOnExecutionContext(ctxPair);
    expect(adapter.sentTexts.length).toBe(0);
    expect(adapter.sentButtons.length).toBe(0);

    // Admin mints invite via webapp/routing helper -> invited member redeems /join.
    const invite = await createInviteCode(testEnv, {
      familyId,
      role: "member",
      createdBy: "admin@example.com",
    });
    const ctxJoin = createExecutionContext();
    await app.fetch(
      postTg({
        message: {
          message_id: 2,
          from: { id: 6202, first_name: "Nadia" },
          chat: { id: 6202 },
          date: 1796250010,
          text: `/join ${invite.code}`,
        },
      }),
      testEnv,
      ctxJoin
    );
    await waitOnExecutionContext(ctxJoin);
    expect(adapter.sentTexts[0]?.body).toContain(`Welcome to Kinbrain, household "${familyId}" (member)`);
    const nadia = await resolveRoutingMembership(testEnv, telegramRoutingKey(6202));
    expect(nadia.allowed).toBe(true);
  });
});

describe("Cloudflare Access JWT & strict Access-only admin auth hardening", () => {
  it("rejects alg=none, missing exp, and mismatched iss in verifyCloudflareAccessJwt", async () => {
    const now = Math.floor(Date.now() / 1000);

    const { jwt: missingExpJwt, pubJwk: jwk1 } = await signEs256Jwt(
      { alg: "ES256", kid: "kid-1" },
      {
        aud: ["aud-1"],
        email: "admin@example.com",
        iss: "https://team.cloudflareaccess.com",
      }
    );
    expect(
      (
        await verifyCloudflareAccessJwt(
          missingExpJwt,
          "team.cloudflareaccess.com",
          "aud-1",
          [jwk1]
        )
      ).valid
    ).toBe(false);

    const { jwt: badIssJwt, pubJwk: jwk2 } = await signEs256Jwt(
      { alg: "ES256", kid: "kid-2" },
      {
        aud: ["aud-1"],
        email: "admin@example.com",
        exp: now + 600,
        iss: "https://evil.cloudflareaccess.com",
      }
    );
    expect(
      (
        await verifyCloudflareAccessJwt(
          badIssJwt,
          "team.cloudflareaccess.com",
          "aud-1",
          [jwk2]
        )
      ).valid
    ).toBe(false);

    const noneHeader = base64UrlEncode(
      new TextEncoder().encode(JSON.stringify({ alg: "none", kid: "kid-1" }))
    );
    const nonePayload = base64UrlEncode(
      new TextEncoder().encode(
        JSON.stringify({
          aud: ["aud-1"],
          email: "admin@example.com",
          exp: now + 600,
          iss: "https://team.cloudflareaccess.com",
        })
      )
    );
    expect(
      (
        await verifyCloudflareAccessJwt(
          `${noneHeader}.${nonePayload}.`,
          "team.cloudflareaccess.com",
          "aud-1",
          [jwk1]
        )
      ).valid
    ).toBe(false);
  });

  it("enforces Cloudflare Access strictly (disallowing static ADMIN_API_TOKEN bypass, leaving /app/* to the app's own sign-in and removing GET /admin) when CF Access is configured", async () => {
    const accessEnv: KinbrainEnv = {
      ...testEnv,
      CF_ACCESS_TEAM_DOMAIN: "myteam.cloudflareaccess.com",
      CF_ACCESS_AUD: "aud-prod-123",
      ADMIN_API_TOKEN: "test-verify-token",
    };

    // Static Bearer token MUST be rejected when CF Access is configured.
    const staticReq = new Request("https://kinbrain.test/admin/api/directory", {
      headers: { Authorization: "Bearer test-verify-token" },
    });
    const staticCheck = await verifyAdminRequest(staticReq, accessEnv);
    expect(staticCheck.ok).toBe(false);

    // The /app/* web app is NOT behind Access: it signs in with an emailed code against
    // /api/mobile, and Access is for the ops console only. Legacy /admin returns 404.
    const app = createApp();
    for (const path of ["/app/", "/app/index.html", "/app/main.dart.js"]) {
      const htmlRes = await app.fetch(new Request(`https://kinbrain.test${path}`), accessEnv);
      // Served by ASSETS: 200 once `npm run build:web` has run, 404 before; never 401.
      expect([200, 404], path).toContain(htmlRes.status);
    }

    const legacyAdminRes = await app.fetch(
      new Request("https://kinbrain.test/admin"),
      accessEnv
    );
    expect(legacyAdminRes.status).toBe(404);

    // Explicit opt-in break-glass allows static token when ALLOW_ADMIN_TOKEN_WITH_CF_ACCESS="true".
    const breakGlassEnv: KinbrainEnv = {
      ...accessEnv,
      ALLOW_ADMIN_TOKEN_WITH_CF_ACCESS: "true",
    };
    const breakGlassCheck = await verifyAdminRequest(staticReq, breakGlassEnv);
    expect(breakGlassCheck.ok).toBe(true);
  });
});
