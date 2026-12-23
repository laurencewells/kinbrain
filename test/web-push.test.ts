import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { KinbrainEnv } from "../src/env";
import { selectReminderRecipients } from "../src/KinbrainDO";
import { createApp } from "../src/index";
import type { EmailSender, OtpEmailParams } from "../src/email/resend";
import { putPortalUser } from "../src/security/routing";
import {
  base64UrlDecode,
  base64UrlEncode,
  buildVapidAuthHeader,
  encryptWebPushPayload,
  isAllowedPushEndpoint,
  sendWebPush,
  validatePushSubscriptionInput,
} from "../src/security/webPush";

class CaptureEmailSender implements EmailSender {
  lastCode = "";
  async sendOtp(params: OtpEmailParams): Promise<void> {
    this.lastCode = params.code;
  }
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

async function generateTestVapidKeys(): Promise<{
  publicKey: string;
  privateKey: string;
  cryptoPublicKey: CryptoKey;
}> {
  const kp = (await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"]
  )) as CryptoKeyPair;
  const pubRaw = new Uint8Array(
    (await crypto.subtle.exportKey("raw", kp.publicKey)) as ArrayBuffer
  );
  const jwk = (await crypto.subtle.exportKey("jwk", kp.privateKey)) as JsonWebKey;
  return {
    publicKey: base64UrlEncode(pubRaw),
    privateKey: jwk.d!,
    cryptoPublicKey: kp.publicKey,
  };
}

async function generateTestSubscriber(): Promise<{
  p256dh: string;
  auth: string;
  uaPrivateKey: CryptoKey;
  uaPublicBytes: Uint8Array;
  authBytes: Uint8Array;
}> {
  const kp = (await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"]
  )) as CryptoKeyPair;
  const uaPublicBytes = new Uint8Array(
    (await crypto.subtle.exportKey("raw", kp.publicKey)) as ArrayBuffer
  );
  const authBytes = crypto.getRandomValues(new Uint8Array(16));
  return {
    p256dh: base64UrlEncode(uaPublicBytes),
    auth: base64UrlEncode(authBytes),
    uaPrivateKey: kp.privateKey,
    uaPublicBytes,
    authBytes,
  };
}

/**
 * Independently decrypts an RFC 8291 (`aes128gcm`) payload as a browser UA would.
 */
async function decryptAes128GcmAsUserAgent(params: {
  body: Uint8Array;
  uaPrivateKey: CryptoKey;
  uaPublicBytes: Uint8Array;
  authBytes: Uint8Array;
}): Promise<string> {
  const { body, uaPrivateKey, uaPublicBytes, authBytes } = params;
  const salt = body.subarray(0, 16);
  const rs = new DataView(body.buffer, body.byteOffset + 16, 4).getUint32(0, false);
  expect(rs).toBe(4096);
  const idlen = body[20]!;
  expect(idlen).toBe(65);
  const asPublicBytes = body.subarray(21, 21 + idlen);
  const ciphertext = body.subarray(21 + idlen);

  const asPublicKey = await crypto.subtle.importKey(
    "raw",
    toArrayBuffer(asPublicBytes),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    []
  );
  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "ECDH", public: asPublicKey } as unknown as SubtleCryptoDeriveKeyAlgorithm,
      uaPrivateKey,
      256
    )
  );

  const enc = new TextEncoder();
  const keyInfoPrefix = enc.encode("WebPush: info\0");
  const keyInfo = new Uint8Array(keyInfoPrefix.length + uaPublicBytes.length + asPublicBytes.length);
  keyInfo.set(keyInfoPrefix, 0);
  keyInfo.set(uaPublicBytes, keyInfoPrefix.length);
  keyInfo.set(asPublicBytes, keyInfoPrefix.length + uaPublicBytes.length);

  const ecdhHkdf = await crypto.subtle.importKey("raw", toArrayBuffer(ecdhSecret), "HKDF", false, [
    "deriveBits",
  ]);
  const ikm = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt: toArrayBuffer(authBytes), info: toArrayBuffer(keyInfo) },
      ecdhHkdf,
      256
    )
  );

  const ikmHkdf = await crypto.subtle.importKey("raw", toArrayBuffer(ikm), "HKDF", false, [
    "deriveBits",
  ]);
  const cek = new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: toArrayBuffer(salt),
        info: toArrayBuffer(enc.encode("Content-Encoding: aes128gcm\0")),
      },
      ikmHkdf,
      128
    )
  );
  const nonce = new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: toArrayBuffer(salt),
        info: toArrayBuffer(enc.encode("Content-Encoding: nonce\0")),
      },
      ikmHkdf,
      96
    )
  );

  const aesKey = await crypto.subtle.importKey("raw", toArrayBuffer(cek), { name: "AES-GCM" }, false, [
    "decrypt",
  ]);
  const decrypted = new Uint8Array(
    await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: toArrayBuffer(nonce) },
      aesKey,
      toArrayBuffer(ciphertext)
    )
  );
  // Strip trailing 0x02 delimiter (RFC 8188).
  let end = decrypted.length - 1;
  while (end >= 0 && decrypted[end] === 0x00) end--;
  expect(decrypted[end]).toBe(0x02);
  return new TextDecoder().decode(decrypted.subarray(0, end));
}

async function signInMobile(
  app: ReturnType<typeof createApp>,
  testEnv: KinbrainEnv,
  emailSender: CaptureEmailSender,
  email: string
): Promise<string> {
  await app.fetch(
    new Request("https://kinbrain.example.com/api/mobile/auth/request-code", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email }),
    }),
    testEnv
  );
  const verify = await app.fetch(
    new Request("https://kinbrain.example.com/api/mobile/auth/verify-code", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, code: emailSender.lastCode }),
    }),
    testEnv
  );
  const body = (await verify.json()) as { token: string };
  return body.token;
}

describe("Web Push crypto, VAPID, and endpoint validation", () => {
  it("encrypts RFC 8291 aes128gcm payloads that decrypt byte-for-byte on the UA", async () => {
    const sub = await generateTestSubscriber();
    const payload = {
      title: "Kinbrain",
      body: "Your morning briefing is ready.",
      url: "/app/",
      tag: "briefing-2037-12-15",
    };

    const encrypted = await encryptWebPushPayload({
      payload,
      p256dh: sub.p256dh,
      auth: sub.auth,
    });

    const decrypted = await decryptAes128GcmAsUserAgent({
      body: encrypted,
      uaPrivateKey: sub.uaPrivateKey,
      uaPublicBytes: sub.uaPublicBytes,
      authBytes: sub.authBytes,
    });
    expect(JSON.parse(decrypted)).toEqual(payload);
  });

  it("produces verifiable RFC 8292 ES256 VAPID Authorization headers", async () => {
    const vapid = await generateTestVapidKeys();
    const header = await buildVapidAuthHeader({
      endpoint: "https://web.push.apple.com/QBS123456",
      subject: "https://kinbrain.example.com",
      publicKey: vapid.publicKey,
      privateKey: vapid.privateKey,
      nowSec: 2_112_155_200,
    });

    const match = /^vapid t=([^,]+), k=([^\s]+)$/.exec(header);
    expect(match).not.toBeNull();
    const jwt = match![1]!;
    const keyParam = match![2]!;
    expect(keyParam).toBe(vapid.publicKey);

    const [hB64, pB64, sB64] = jwt.split(".");
    const hdr = JSON.parse(new TextDecoder().decode(base64UrlDecode(hB64!)!)) as {
      typ: string;
      alg: string;
    };
    const claims = JSON.parse(new TextDecoder().decode(base64UrlDecode(pB64!)!)) as {
      aud: string;
      exp: number;
      sub: string;
    };
    expect(hdr).toEqual({ typ: "JWT", alg: "ES256" });
    expect(claims.aud).toBe("https://web.push.apple.com");
    expect(claims.sub).toBe("https://kinbrain.example.com");
    expect(claims.exp).toBe(2_112_155_200 + 12 * 3600);

    const sigBytes = base64UrlDecode(sB64!)!;
    const ok = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      vapid.cryptoPublicKey,
      toArrayBuffer(sigBytes),
      new TextEncoder().encode(`${hB64}.${pB64}`)
    );
    expect(ok).toBe(true);
  });

  it("enforces strict push endpoint allowlist and subscription key lengths", async () => {
    const sub = await generateTestSubscriber();

    expect(isAllowedPushEndpoint("https://fcm.googleapis.com/fcm/send/abc")).toBe(true);
    expect(
      isAllowedPushEndpoint("https://updates.push.services.mozilla.com/wpush/v2/abc")
    ).toBe(true);
    expect(isAllowedPushEndpoint("https://web.push.apple.com/QBSabc")).toBe(true);
    expect(isAllowedPushEndpoint("https://wns2-bl2p.notify.windows.com/w/?token=1")).toBe(true);

    expect(isAllowedPushEndpoint("http://fcm.googleapis.com/fcm/send/abc")).toBe(false);
    expect(isAllowedPushEndpoint("https://localhost/push")).toBe(false);
    expect(isAllowedPushEndpoint("https://127.0.0.1/push")).toBe(false);
    expect(isAllowedPushEndpoint("https://evil.example.com/push")).toBe(false);
    expect(isAllowedPushEndpoint("https://push.apple.com/abc")).toBe(false);

    expect(
      validatePushSubscriptionInput({
        endpoint: "https://web.push.apple.com/QBS1",
        p256dh: sub.p256dh,
        auth: sub.auth,
      }).ok
    ).toBe(true);
    expect(
      validatePushSubscriptionInput({
        endpoint: "https://web.push.apple.com/QBS1",
        p256dh: "too-short",
        auth: sub.auth,
      }).ok
    ).toBe(false);
    expect(
      validatePushSubscriptionInput({
        endpoint: "https://web.push.apple.com/QBS1",
        p256dh: sub.p256dh,
        auth: "short",
      }).ok
    ).toBe(false);
  });

  it("maps HTTP 201, 404/410, and 500 responses and sets required headers", async () => {
    const vapid = await generateTestVapidKeys();
    const sub = await generateTestSubscriber();
    const pushEnv: KinbrainEnv = {
      ...env,
      VAPID_PUBLIC_KEY: vapid.publicKey,
      VAPID_PRIVATE_KEY: vapid.privateKey,
      PUBLIC_BASE_URL: "https://kinbrain.example.com",
    };

    const captured: Array<{ headers: Headers; bodyLen: number }> = [];
    const okRes = await sendWebPush({
      subscription: {
        endpoint: "https://web.push.apple.com/QBS123",
        p256dh: sub.p256dh,
        auth: sub.auth,
      },
      payload: { title: "Kinbrain", body: "You have a reminder.", url: "/app/" },
      env: pushEnv,
      fetchFn: async (_url, init) => {
        captured.push({
          headers: new Headers(init?.headers),
          bodyLen: (init?.body as ArrayBuffer).byteLength,
        });
        return new Response(null, { status: 201 });
      },
    });
    expect(okRes.status).toBe("delivered");
    expect(captured[0]!.headers.get("content-encoding")).toBe("aes128gcm");
    expect(captured[0]!.headers.get("ttl")).toBe("86400");
    expect(captured[0]!.headers.get("authorization")).toMatch(/^vapid t=.+, k=.+$/);
    expect(captured[0]!.bodyLen).toBeGreaterThan(86);

    const goneRes = await sendWebPush({
      subscription: {
        endpoint: "https://updates.push.services.mozilla.com/wpush/v2/expired",
        p256dh: sub.p256dh,
        auth: sub.auth,
      },
      payload: { title: "Kinbrain", body: "Test" },
      env: pushEnv,
      fetchFn: async () => new Response("Gone", { status: 410 }),
    });
    expect(goneRes.status).toBe("gone");

    const failRes = await sendWebPush({
      subscription: {
        endpoint: "https://fcm.googleapis.com/fcm/send/err",
        p256dh: sub.p256dh,
        auth: sub.auth,
      },
      payload: { title: "Kinbrain", body: "Test" },
      env: pushEnv,
      fetchFn: async () => new Response("Internal error", { status: 500 }),
    });
    expect(failRes.status).toBe("failed");
  });
});

describe("Mobile Web Push API & logout cleanup", () => {
  it("reports disabled without VAPID keys, stores/unsubscribes with keys, enforces 60s test cooldown, and removes subscription on logout", async () => {
    const familyId = `push_fam_${crypto.randomUUID().slice(0, 8)}`;
    const email = `${familyId}@example.com`;
    await putPortalUser(env, { email, familyId, role: "member", status: "active" });

    const emailSender = new CaptureEmailSender();
    const app = createApp({ mobileEmailSender: emailSender, disableQueue: true });

    // Without VAPID keys configured
    const unconfiguredEnv: KinbrainEnv = {
      ...env,
      VAPID_PUBLIC_KEY: undefined,
      VAPID_PRIVATE_KEY: undefined,
    };
    const token = await signInMobile(app, unconfiguredEnv, emailSender, email);

    const disabledRes = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/push/config", {
        headers: { authorization: `Bearer ${token}` },
      }),
      unconfiguredEnv
    );
    expect(disabledRes.status).toBe(200);
    expect(await disabledRes.json()).toEqual({
      enabled: false,
      vapidPublicKey: null,
      subscribedCount: 0,
    });

    // With VAPID keys configured
    const vapid = await generateTestVapidKeys();
    const sub = await generateTestSubscriber();
    const configuredEnv: KinbrainEnv = {
      ...env,
      VAPID_PUBLIC_KEY: vapid.publicKey,
      VAPID_PRIVATE_KEY: vapid.privateKey,
    };

    const cfgRes = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/push/config", {
        headers: { authorization: `Bearer ${token}` },
      }),
      configuredEnv
    );
    expect(cfgRes.status).toBe(200);
    expect(await cfgRes.json()).toEqual({
      enabled: true,
      vapidPublicKey: vapid.publicKey,
      subscribedCount: 0,
    });

    // Reject disallowed endpoint
    const badRes = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/push/subscribe", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          endpoint: "https://evil.example.com/hook",
          keys: { p256dh: sub.p256dh, auth: sub.auth },
        }),
      }),
      configuredEnv
    );
    expect(badRes.status).toBe(400);

    // Subscribe valid Apple push endpoint
    const endpoint = "https://web.push.apple.com/QBS-device-1";
    const subRes = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/push/subscribe", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          endpoint,
          keys: { p256dh: sub.p256dh, auth: sub.auth },
        }),
      }),
      configuredEnv
    );
    expect(subRes.status).toBe(200);
    expect(await subRes.json()).toEqual({ ok: true, subscribedCount: 1 });

    // Cooldown check directly on DO + second test push returns 429
    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName(familyId));
    const firstCool = await stub.checkAndRecordPushTestCooldown(`mobile:${email}`);
    expect(firstCool.allowed).toBe(true);
    const secondTest = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/push/test", {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
      }),
      configuredEnv
    );
    expect(secondTest.status).toBe(429);
    expect(Number(secondTest.headers.get("retry-after"))).toBeGreaterThan(0);

    // Logout with endpoint deletes the browser's push subscription
    const logoutRes = await app.fetch(
      new Request("https://kinbrain.example.com/api/mobile/auth/logout", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ endpoint }),
      }),
      configuredEnv
    );
    expect(logoutRes.status).toBe(200);
    expect(await stub.countPushSubscriptions(`mobile:${email}`)).toBe(0);
  });
});

describe("In-app proactive reminders routing & delivery", () => {
  it("defaults reminders to app when a member has an app sign-in, and keeps Telegram when explicitly selected", () => {
    const baseRecipients = [
      {
        channel: "telegram",
        recipientId: "tg-alice",
        name: "Alice",
        personId: "person:alice",
      },
      {
        channel: "app",
        recipientId: "mobile:alice@example.com",
        name: "Alice",
        personId: "person:alice",
      },
    ];

    // Default (unset primaryChannels) -> in-app
    const defaultPersonal = selectReminderRecipients(
      { recipients: baseRecipients },
      "person:alice"
    );
    expect(defaultPersonal).toHaveLength(1);
    expect(defaultPersonal[0]!.channel).toBe("app");

    const defaultHousehold = selectReminderRecipients({ recipients: baseRecipients }, null);
    expect(defaultHousehold).toHaveLength(1);
    expect(defaultHousehold[0]!.channel).toBe("app");

    // Explicit primaryChannels = "telegram" -> stays on Telegram
    const explicitTg = selectReminderRecipients(
      {
        recipients: baseRecipients,
        primaryChannels: { "person:alice": "telegram" },
      },
      "person:alice"
    );
    expect(explicitTg).toHaveLength(1);
    expect(explicitTg[0]!.channel).toBe("telegram");

    // Explicit primaryChannels = "none" -> muted
    const muted = selectReminderRecipients(
      {
        recipients: baseRecipients,
        primaryChannels: { "person:alice": "none" },
      },
      "person:alice"
    );
    expect(muted).toEqual([]);
  });

  it("delivers due reminders into the member's in-app Chat thread with reminder:<id> message id", async () => {
    const familyId = `rem_app_${crypto.randomUUID().slice(0, 8)}`;
    const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName(familyId));
    await stub.registerRecipient({
      channel: "app",
      recipientId: "mobile:alice@example.com",
      name: "Alice",
      personId: "person:alice",
    });

    const nowMs = Date.now();
    const fireAtMs = nowMs + 60_000;
    const created = await stub.createReminder({
      title: "Take bottles out",
      recipient_person_id: "person:alice",
      fire_at: new Date(fireAtMs).toISOString(),
      timezone: "Europe/London",
      actorName: "Alice",
      nowIso: new Date(nowMs).toISOString(),
    });
    expect(created.ok).toBe(true);
    const remId = created.ok ? created.reminder.id : "";

    const fired = await stub.fireDueReminders(fireAtMs + 1_000);
    expect(fired.firedCount).toBe(1);
    expect(fired.deliveredCount).toBe(1);

    const thread = await stub.listThreadMessages("app", "mobile:alice@example.com", 10);
    const remMsg = thread.messages.find((m) => m.id.startsWith(`reminder:${remId}:`));
    expect(remMsg).toBeDefined();
    expect(remMsg?.role).toBe("assistant");
    expect(remMsg?.text).toContain("Take bottles out");
  });
});
