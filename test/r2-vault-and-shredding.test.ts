import {
  reset,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TelegramAdapter } from "../src/adapters/telegram";
import type { InteractiveButton } from "../src/adapters/types";
import { buildGraphShellTools, type AgentToolState } from "../src/ai/tools";
import { calendarFeedTokenId, mintCalendarFeedToken, resolveCalendarFeedToken } from "../src/calendar/feeds";
import type { KinbrainEnv } from "../src/env";
import { createApp, handleInboundEmail } from "../src/index";
import { processIncomingMessages, processInboundEmail } from "../src/interceptor";
import { mintMcpToken, resolveMcpToken } from "../src/mcp/tokens";
import {
  createInviteCode,
  createPairingRequest,
  purgeFamilyKvEntries,
  putRoutingMembership,
} from "../src/security/routing";
import {
  decryptVaultEnvelope,
  encryptVaultEnvelope,
  getEncryptedHouseholdObject,
  isVaultEnvelope,
  parseVaultEnvelopeHeader,
  putEncryptedHouseholdObject,
} from "../src/security/r2Vault";

const testEnv: KinbrainEnv = env;
const ADMIN_AUTH_HEADERS = {
  authorization: "Bearer test-verify-token",
  "content-type": "application/json",
};

class StubTelegramAdapter extends TelegramAdapter {
  readonly sentTexts: Array<{ recipientId: string; body: string }> = [];
  private mediaPayload?: { data: ArrayBuffer; mimeType: string; filename: string };

  setNextMedia(text: string, mimeType = "text/plain", filename = "passport-notes.txt") {
    const encoded = new TextEncoder().encode(text);
    this.mediaPayload = {
      data: encoded.buffer.slice(
        encoded.byteOffset,
        encoded.byteOffset + encoded.byteLength
      ) as ArrayBuffer,
      mimeType,
      filename,
    };
  }

  override async downloadMedia() {
    return this.mediaPayload ?? null;
  }

  override async sendText(recipientId: string, body: string): Promise<void> {
    this.sentTexts.push({ recipientId, body });
  }
  override async sendInteractiveButtons(
    recipientId: string,
    body: string,
    _buttons: InteractiveButton[]
  ): Promise<void> {
    this.sentTexts.push({ recipientId, body });
  }
  override async acknowledgeCallback(): Promise<void> {}
  override async sendTyping(): Promise<void> {}
}

beforeEach(async () => {});

afterEach(async () => {
  await reset();
});

describe("R2 Vault envelope crypto primitives", () => {
  it("encrypts and decrypts round-trip with KNBR header and hides plaintext", async () => {
    const key = new Uint8Array(32);
    crypto.getRandomValues(key);
    const plaintext = new TextEncoder().encode("SUPER_SECRET_PASSPORT_NUMBER_998877");

    const envelope = await encryptVaultEnvelope({
      plaintext,
      rawKey: key,
      dekVersion: 3,
      familyId: "hartley",
      r2Key: "hartley/2037-12-04/doc.txt",
    });

    expect(isVaultEnvelope(envelope)).toBe(true);
    expect(parseVaultEnvelopeHeader(envelope)).toEqual({
      formatVersion: 1,
      dekVersion: 3,
    });

    const envelopeAsText = new TextDecoder("latin1").decode(envelope);
    expect(envelopeAsText).not.toContain("SUPER_SECRET_PASSPORT_NUMBER_998877");

    const decrypted = await decryptVaultEnvelope({
      envelope,
      rawKey: key,
      familyId: "hartley",
      r2Key: "hartley/2037-12-04/doc.txt",
    });
    expect(new TextDecoder().decode(decrypted)).toBe("SUPER_SECRET_PASSPORT_NUMBER_998877");
  });

  it("rejects cross-family swap, cross-key swap, tampered bytes, and wrong key", async () => {
    const keyA = new Uint8Array(32);
    const keyB = new Uint8Array(32);
    crypto.getRandomValues(keyA);
    crypto.getRandomValues(keyB);

    const envelope = await encryptVaultEnvelope({
      plaintext: new TextEncoder().encode("Top secret medical note"),
      rawKey: keyA,
      dekVersion: 1,
      familyId: "family-a",
      r2Key: "family-a/2037-12-04/note.txt",
    });

    // Wrong familyId (AAD mismatch)
    await expect(
      decryptVaultEnvelope({
        envelope,
        rawKey: keyA,
        familyId: "family-b",
        r2Key: "family-a/2037-12-04/note.txt",
      })
    ).rejects.toThrow();

    // Wrong r2Key (AAD mismatch)
    await expect(
      decryptVaultEnvelope({
        envelope,
        rawKey: keyA,
        familyId: "family-a",
        r2Key: "family-a/2037-12-04/other.txt",
      })
    ).rejects.toThrow();

    // Wrong key
    await expect(
      decryptVaultEnvelope({
        envelope,
        rawKey: keyB,
        familyId: "family-a",
        r2Key: "family-a/2037-12-04/note.txt",
      })
    ).rejects.toThrow();

    // Tampered ciphertext byte
    const tampered = new Uint8Array(envelope);
    tampered[tampered.length - 1] = tampered[tampered.length - 1]! ^ 0xff;
    await expect(
      decryptVaultEnvelope({
        envelope: tampered,
        rawKey: keyA,
        familyId: "family-a",
        r2Key: "family-a/2037-12-04/note.txt",
      })
    ).rejects.toThrow();
  });
});

describe("Per-family R2 encryption, rotation, crypto-shredding, and household wipe", () => {
  it("encrypts R2 objects per family, strips sensitive customMetadata, and renders objects unrecoverable when keys are shredded", async () => {
    const familyId = "vault-fam-a";
    const r2Key = `${familyId}/2037-12-04/passport.txt`;
    const secretText = "Passport GB-123456789 Robin Hartley";

    const putRes = await putEncryptedHouseholdObject(testEnv, {
      familyId,
      r2Key,
      data: new TextEncoder().encode(secretText),
      actor: "test",
    });
    expect(putRes.dekVersion).toBe(1);

    // Inspect raw R2 object directly — must be opaque ciphertext with sanitized metadata.
    const rawObj = await testEnv.MEDIA_BUCKET.get(r2Key);
    expect(rawObj).not.toBeNull();
    expect(rawObj!.httpMetadata?.contentType).toBe("application/octet-stream");
    expect(rawObj!.customMetadata).toEqual({
      familyId,
      dekVersion: "1",
      envelope: "v1",
    });
    const rawBytes = new Uint8Array(await rawObj!.arrayBuffer());
    expect(isVaultEnvelope(rawBytes)).toBe(true);
    expect(new TextDecoder("latin1").decode(rawBytes)).not.toContain("GB-123456789");

    // Owning family decrypts cleanly.
    const dec = await getEncryptedHouseholdObject(testEnv, { familyId, r2Key });
    expect(dec.status).toBe("ok");
    if (dec.status === "ok") {
      expect(dec.encrypted).toBe(true);
      expect(dec.dekVersion).toBe(1);
      expect(new TextDecoder().decode(dec.data)).toBe(secretText);
    }

    // Another family is denied even if they knew the r2Key.
    const crossFamily = await getEncryptedHouseholdObject(testEnv, {
      familyId: "vault-fam-b",
      r2Key,
    });
    expect(crossFamily.status).toBe("forbidden");

    // Destroy the family's DEK keyring WITHOUT deleting the R2 blob — blob is now permanent garbage!
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(familyId));
    const shredRes = await stub.shredHouseholdKeyring("admin-test");
    expect(shredRes.destroyedVersions).toEqual([1]);

    const afterShred = await getEncryptedHouseholdObject(testEnv, { familyId, r2Key });
    expect(afterShred.status).toBe("shredded");

    // Minting a new key after shred MUST advance to version 2 (never reuse shredded v1).
    const putAfter = await putEncryptedHouseholdObject(testEnv, {
      familyId,
      r2Key: `${familyId}/2037-12-04/fresh.txt`,
      data: new TextEncoder().encode("Fresh post-shred doc"),
      actor: "test",
    });
    expect(putAfter.dekVersion).toBe(2);
    // Old v1 blob is STILL shredded even after v2 exists!
    const oldStillShredded = await getEncryptedHouseholdObject(testEnv, { familyId, r2Key });
    expect(oldStillShredded.status).toBe("shredded");
  });

  it("reads legacy unencrypted R2 objects transparently and migrates them via /security/migrate-r2", async () => {
    const familyId = "legacy-fam";
    const legacyKey = `${familyId}/2037-11-01/old-letter.txt`;
    const legacyContent = "Old school letter stored before encryption";

    await testEnv.MEDIA_BUCKET.put(legacyKey, legacyContent, {
      httpMetadata: { contentType: "text/plain" },
      customMetadata: { familyId, senderName: "Alice" },
    });

    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(familyId));
    await stub.commitMutation({
      nodes: [
        {
          id: "doc:old-letter",
          type: "Document",
          label: "old-letter.txt",
          props: { r2_key: legacyKey, mime_type: "text/plain", filename: "old-letter.txt" },
        },
      ],
      edges: [],
    });

    // Legacy read still works transparently before migration.
    const before = await getEncryptedHouseholdObject(testEnv, { familyId, r2Key: legacyKey });
    expect(before.status).toBe("ok");
    if (before.status === "ok") {
      expect(before.encrypted).toBe(false);
      expect(new TextDecoder().decode(before.data)).toBe(legacyContent);
    }

    // Run migrate-r2 via admin API.
    const app = createApp();
    const migrateRes = await app.fetch(
      new Request(`https://kinbrain.test/admin/api/household/${familyId}/security/migrate-r2`, {
        method: "POST",
        headers: ADMIN_AUTH_HEADERS,
        body: JSON.stringify({}),
      }),
      testEnv
    );
    expect(migrateRes.status).toBe(200);
    const migrateBody = (await migrateRes.json()) as {
      ok: boolean;
      migratedCount: number;
      activeVersion: number;
    };
    expect(migrateBody.ok).toBe(true);
    expect(migrateBody.migratedCount).toBe(1);
    expect(migrateBody.activeVersion).toBe(1);

    // Raw R2 object is now encrypted & sanitized.
    const rawAfter = await testEnv.MEDIA_BUCKET.get(legacyKey);
    const rawAfterBytes = new Uint8Array(await rawAfter!.arrayBuffer());
    expect(isVaultEnvelope(rawAfterBytes)).toBe(true);
    expect(new TextDecoder("latin1").decode(rawAfterBytes)).not.toContain("Old school letter");
    expect(rawAfter!.customMetadata?.senderName).toBeUndefined();

    // Document node records dek_version = 1 and decrypts cleanly.
    const docNode = await stub.getNodeById("doc:old-letter");
    expect(docNode?.props.dek_version).toBe(1);
    const after = await getEncryptedHouseholdObject(testEnv, { familyId, r2Key: legacyKey });
    expect(after.status).toBe("ok");
    if (after.status === "ok") {
      expect(after.encrypted).toBe(true);
      expect(new TextDecoder().decode(after.data)).toBe(legacyContent);
    }
  });

  it("encrypts chat media and inbound emails end-to-end and cascades R2 delete on node deletion", async () => {
    const familyId = "e2e-vault-fam";
    await putRoutingMembership(testEnv, "telegram:55501", {
      familyId,
      role: "admin",
      status: "active",
      label: "Robin",
    });

    const adapter = new StubTelegramAdapter();
    adapter.setNextMedia("Bank sort code 11-22-33 account 44556677", "text/plain", "bank.txt");

    await processIncomingMessages(
      [
        {
          channel: "telegram",
          routingKey: "telegram:55501",
          senderId: "55501",
          senderName: "Robin",
          messageId: "msg-vault-1",
          timestamp: "2037-12-04T10:00:00.000Z",
          text: "Save this bank info",
          media: {
            kind: "document",
            mediaId: "file-1",
            filename: "bank.txt",
            mimeType: "text/plain",
          },
        },
      ],
      testEnv,
      {
        adapter,
        agent: {
          run: async () => ({
            replyText: "Archived bank.txt safely.",
            stagedProposals: [],
            committedLowStakes: [],
            toolCallsUsed: [],
          }),
        },
      }
    );

    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(familyId));
    const docs = await stub.listNodes("Document", 10);
    expect(docs.length).toBe(1);
    const doc = docs[0]!;
    const r2Key = String(doc.props.r2_key);
    expect(doc.props.dek_version).toBe(1);

    // Raw R2 blob must NOT contain plaintext.
    const rawBlob = await testEnv.MEDIA_BUCKET.get(r2Key);
    expect(rawBlob).not.toBeNull();
    expect(new TextDecoder("latin1").decode(await rawBlob!.arrayBuffer())).not.toContain("44556677");

    // read_document tool decrypts it transparently.
    const toolState: AgentToolState = {
      stagedProposals: [],
      committedLowStakes: [],
      toolCallsUsed: [],
      multimodalDocReads: 0,
    };
    const tools = buildGraphShellTools({
      familyId,
      stub,
      env: testEnv,
      messageId: "msg-read",
      senderId: "55501",
      senderName: "Robin",
      timestamp: "2037-12-04T10:05:00.000Z",
      state: toolState,
    });
    const readRes = (await tools.read_document.execute!(
      { docId: doc.id },
      { toolCallId: "tc-1", messages: [], context: {} }
    )) as { ok: boolean; content?: string };
    expect(readRes.ok).toBe(true);
    expect(readRes.content).toContain("44556677");

    // Deleting the Document node via admin API cascades R2 deletion.
    const app = createApp();
    const delRes = await app.fetch(
      new Request(
        `https://kinbrain.test/admin/api/household/${familyId}/node/${encodeURIComponent(doc.id)}`,
        {
          method: "DELETE",
          headers: ADMIN_AUTH_HEADERS,
        }
      ),
      testEnv
    );
    expect(delRes.status).toBe(200);
    const delBody = (await delRes.json()) as { deleted: boolean; r2Deleted?: boolean };
    expect(delBody.deleted).toBe(true);
    expect(delBody.r2Deleted).toBe(true);
    expect(await testEnv.MEDIA_BUCKET.get(r2Key)).toBeNull();
  });

  it("encrypts inbound email body and attachments in R2 without leaking subject/sender in customMetadata", async () => {
    const familyId = "email-vault-fam";
    await putRoutingMembership(testEnv, "email:vault@kinbrain.test", {
      familyId,
      role: "member",
      status: "active",
    });
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(familyId));
    await stub.addEmailAllowlistEntry("doctor@clinic.example", "admin");

    const rawMime = [
      "From: Dr Smith <doctor@clinic.example>",
      "To: vault@kinbrain.test",
      "Subject: Confidential Blood Test Results",
      "Message-ID: <med-123@clinic.example>",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Hemoglobin results are completely normal.",
    ].join("\r\n");

    const queued: unknown[] = [];
    const customEnv: KinbrainEnv = {
      ...testEnv,
      INCOMING_QUEUE: {
        send: async (msg: unknown) => {
          queued.push(msg);
        },
        sendBatch: async () => {},
      } as unknown as Queue,
    };

    await handleInboundEmail(
      {
        from: "doctor@clinic.example",
        to: "vault@kinbrain.test",
        headers: new Headers({ "message-id": "<med-123@clinic.example>" }),
        raw: new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(rawMime));
            controller.close();
          },
        }),
        rawSize: rawMime.length,
        setReject: () => {},
        forward: async () => {},
        reply: async () => {},
      } as unknown as ForwardableEmailMessage,
      customEnv
    );

    expect(queued.length).toBe(1);
    const payload = queued[0] as { bodyR2Key: string; bodyDekVersion?: number };
    expect(payload.bodyDekVersion).toBe(1);

    // Raw R2 email body must be encrypted and have NO plaintext subject/sender in customMetadata.
    const rawBodyObj = await testEnv.MEDIA_BUCKET.get(payload.bodyR2Key);
    expect(rawBodyObj).not.toBeNull();
    expect(rawBodyObj!.customMetadata?.subject).toBeUndefined();
    expect(rawBodyObj!.customMetadata?.from).toBeUndefined();
    expect(
      new TextDecoder("latin1").decode(await rawBodyObj!.arrayBuffer())
    ).not.toContain("Hemoglobin");

    // Queue consumer decrypts the email body cleanly and records dek_version on the Document node.
    let capturedPrompt = "";
    await processInboundEmail(payload as never, testEnv, {
      agent: {
        run: async (input) => {
          capturedPrompt = input.text ?? "";
          return {
            replyText: "Noted.",
            stagedProposals: [],
            committedLowStakes: [],
            toolCallsUsed: [],
          };
        },
      },
    });
    expect(capturedPrompt).toContain("Hemoglobin results are completely normal");
    const docs = await stub.listNodes("Document", 10);
    expect(docs[0]?.props.dek_version).toBe(1);
  });

  it("supports key rotation with re-encryption, vault status inspection, and confirmed R2 shredding via Admin API", async () => {
    const familyId = "rotate-fam";
    const r2Key = `${familyId}/2037-12-04/doc1.txt`;
    await putEncryptedHouseholdObject(testEnv, {
      familyId,
      r2Key,
      data: new TextEncoder().encode("Family insurance policy #POL-777"),
      actor: "admin",
    });

    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(familyId));
    await stub.commitMutation({
      nodes: [
        {
          id: "doc:policy-777",
          type: "Document",
          label: "policy.txt",
          props: { r2_key: r2Key, dek_version: 1, mime_type: "text/plain" },
        },
        {
          id: "person:robin",
          type: "Person",
          label: "Robin",
          props: {},
        },
      ],
      edges: [],
    });

    const app = createApp();

    // 1. Inspect vault status — must NOT leak raw or wrapped keys.
    const statusRes = await app.fetch(
      new Request(`https://kinbrain.test/admin/api/household/${familyId}/security/vault`, {
        headers: ADMIN_AUTH_HEADERS,
      }),
      testEnv
    );
    expect(statusRes.status).toBe(200);
    const statusBody = (await statusRes.json()) as {
      activeVersion: number;
      keys: Array<Record<string, unknown>>;
      encryptedDocs: number;
      legacyUnencryptedDocs: number;
    };
    expect(statusBody.activeVersion).toBe(1);
    expect(statusBody.encryptedDocs).toBe(1);
    expect(statusBody.legacyUnencryptedDocs).toBe(0);
    expect(statusBody.keys[0]?.wrappedKey).toBeUndefined();
    expect(statusBody.keys[0]?.rawKey).toBeUndefined();
    expect(typeof statusBody.keys[0]?.fingerprint).toBe("string");

    // 2. Rotate key with reencryptExisting + pruneRetired.
    const rotateRes = await app.fetch(
      new Request(`https://kinbrain.test/admin/api/household/${familyId}/security/rotate-key`, {
        method: "POST",
        headers: ADMIN_AUTH_HEADERS,
        body: JSON.stringify({ reencryptExisting: true, pruneRetired: true }),
      }),
      testEnv
    );
    expect(rotateRes.status).toBe(200);
    const rotateBody = (await rotateRes.json()) as {
      ok: boolean;
      activeVersion: number;
      reencryptedCount: number;
      prunedVersions: number[];
    };
    expect(rotateBody.ok).toBe(true);
    expect(rotateBody.activeVersion).toBe(2);
    expect(rotateBody.reencryptedCount).toBe(1);
    expect(rotateBody.prunedVersions).toEqual([1]);

    // Decryption now succeeds under v2.
    const decAfterRotate = await getEncryptedHouseholdObject(testEnv, { familyId, r2Key });
    expect(decAfterRotate.status).toBe("ok");
    if (decAfterRotate.status === "ok") {
      expect(decAfterRotate.dekVersion).toBe(2);
      expect(new TextDecoder().decode(decAfterRotate.data)).toBe(
        "Family insurance policy #POL-777"
      );
    }

    // 3. Shred-files rejects missing/wrong confirmation.
    const badShred = await app.fetch(
      new Request(`https://kinbrain.test/admin/api/household/${familyId}/security/shred-files`, {
        method: "POST",
        headers: ADMIN_AUTH_HEADERS,
        body: JSON.stringify({ confirm: "wrong" }),
      }),
      testEnv
    );
    expect(badShred.status).toBe(400);

    // 4. Shred-files with exact confirmation destroys keys & R2 objects, preserves Person node.
    const goodShred = await app.fetch(
      new Request(`https://kinbrain.test/admin/api/household/${familyId}/security/shred-files`, {
        method: "POST",
        headers: ADMIN_AUTH_HEADERS,
        body: JSON.stringify({ confirm: `SHRED ${familyId}` }),
      }),
      testEnv
    );
    expect(goodShred.status).toBe(200);
    const shredBody = (await goodShred.json()) as {
      ok: boolean;
      destroyedKeyVersions: number[];
      deletedR2Objects: number;
      affectedDocuments: number;
    };
    expect(shredBody.ok).toBe(true);
    expect(shredBody.destroyedKeyVersions).toEqual([2]);
    expect(shredBody.deletedR2Objects).toBe(1);
    expect(shredBody.affectedDocuments).toBe(1);
    expect(await testEnv.MEDIA_BUCKET.get(r2Key)).toBeNull();
    // Person node still exists!
    expect(await stub.getNodeById("person:robin")).not.toBeNull();
    // Document node marked shredded & r2_key cleared.
    const shreddedDoc = await stub.getNodeById("doc:policy-777");
    expect(shreddedDoc?.props.shredded).toBe(true);
    expect(shreddedDoc?.props.r2_key).toBeUndefined();
  });

  it("wipes an entire household (DO + R2 + all KV entries) without touching other families", async () => {
    const victimFam = "wipe-me";
    const safeFam = "keep-me";

    // Seed victim family across KV, DO, and R2.
    await putRoutingMembership(testEnv, "telegram:9001", {
      familyId: victimFam,
      role: "admin",
      status: "active",
    });
    await putRoutingMembership(testEnv, "email:wipe@kinbrain.test", {
      familyId: victimFam,
      role: "member",
      status: "active",
    });
    const invite = await createInviteCode(testEnv, {
      familyId: victimFam,
      role: "member",
      createdBy: "admin",
    });
    const pairing = await createPairingRequest(testEnv, {
      routingKey: "telegram:9002",
      channel: "telegram",
      senderId: "9002",
      senderName: "Guest",
      requestedFamilyId: victimFam,
    });
    const calFeed = await mintCalendarFeedToken(testEnv, {
      familyId: victimFam,
      label: "Victim Cal",
      createdBy: "admin",
    });
    const mcp = await mintMcpToken(testEnv, {
      familyId: victimFam,
      label: "Victim MCP",
      scope: "read",
      createdBy: "admin",
    });

    const victimR2Key = `${victimFam}/2037-12-04/secret.txt`;
    await putEncryptedHouseholdObject(testEnv, {
      familyId: victimFam,
      r2Key: victimR2Key,
      data: new TextEncoder().encode("Victim secret file"),
      actor: "admin",
    });

    const victimStub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(victimFam));
    await victimStub.commitMutation({
      nodes: [{ id: "person:victim", type: "Person", label: "Victim", props: {} }],
      edges: [],
    });

    // Seed safe family across KV, DO, and R2.
    await putRoutingMembership(testEnv, "telegram:8001", {
      familyId: safeFam,
      role: "admin",
      status: "active",
    });
    const safeR2Key = `${safeFam}/2037-12-04/safe.txt`;
    await putEncryptedHouseholdObject(testEnv, {
      familyId: safeFam,
      r2Key: safeR2Key,
      data: new TextEncoder().encode("Safe family secret"),
      actor: "admin",
    });
    const safeStub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(safeFam));
    await safeStub.commitMutation({
      nodes: [{ id: "person:safe", type: "Person", label: "Safe", props: {} }],
      edges: [],
    });

    const app = createApp();

    // Wrong confirm rejected.
    const badWipe = await app.fetch(
      new Request(`https://kinbrain.test/admin/api/household/${victimFam}/security/wipe-household`, {
        method: "POST",
        headers: ADMIN_AUTH_HEADERS,
        body: JSON.stringify({ confirm: `SHRED ${victimFam}` }),
      }),
      testEnv
    );
    expect(badWipe.status).toBe(400);

    // Valid wipe.
    const wipeRes = await app.fetch(
      new Request(`https://kinbrain.test/admin/api/household/${victimFam}/security/wipe-household`, {
        method: "POST",
        headers: ADMIN_AUTH_HEADERS,
        body: JSON.stringify({ confirm: `WIPE ${victimFam}` }),
      }),
      testEnv
    );
    expect(wipeRes.status).toBe(200);
    const wipeBody = (await wipeRes.json()) as {
      ok: boolean;
      deletedR2Objects: number;
      deletedKvKeys: number;
      destroyedKeyVersions: number[];
    };
    expect(wipeBody.ok).toBe(true);
    expect(wipeBody.deletedR2Objects).toBe(1);
    expect(wipeBody.deletedKvKeys).toBeGreaterThanOrEqual(5);
    expect(wipeBody.destroyedKeyVersions).toEqual([1]);

    // Victim data completely gone everywhere.
    expect(await testEnv.MEDIA_BUCKET.get(victimR2Key)).toBeNull();
    expect(await victimStub.getNodeById("person:victim")).toBeNull();
    expect(await testEnv.USER_ROUTING.get("telegram:9001")).toBeNull();
    expect(await testEnv.USER_ROUTING.get("email:wipe@kinbrain.test")).toBeNull();
    expect(await testEnv.USER_ROUTING.get(`invite_code:${invite.code}`)).toBeNull();
    if (pairing.ok) {
      expect(await testEnv.USER_ROUTING.get(`pair_code:${pairing.request.code}`)).toBeNull();
    }
    expect(await testEnv.USER_ROUTING.get(`calfeed:${calFeed.token}`)).toBeNull();
    expect(await testEnv.USER_ROUTING.get(`calfeed:${await calendarFeedTokenId(calFeed.token)}`)).toBeNull();
    expect(await testEnv.USER_ROUTING.get(`mcp:${mcp.record.tokenHash}`)).toBeNull();

    // Safe family completely untouched!
    expect(await testEnv.USER_ROUTING.get("telegram:8001")).not.toBeNull();
    expect(await safeStub.getNodeById("person:safe")).not.toBeNull();
    const safeDec = await getEncryptedHouseholdObject(testEnv, {
      familyId: safeFam,
      r2Key: safeR2Key,
    });
    expect(safeDec.status).toBe("ok");
  });

  it("wipe revokes feed and MCP tokens even when KV listing has not caught up yet", async () => {
    const fam = `wipe-lag-${crypto.randomUUID().slice(0, 8)}`;
    const calFeed = await mintCalendarFeedToken(testEnv, { familyId: fam, label: "Lag Cal", createdBy: "admin" });
    const mcp = await mintMcpToken(testEnv, { familyId: fam, label: "Lag MCP", scope: "read", createdBy: "admin" });
    expect(await resolveCalendarFeedToken(testEnv, calFeed.token)).not.toBeNull();
    expect(await resolveMcpToken(testEnv, mcp.token)).not.toBeNull();

    // KV list() is eventually consistent: keys written moments ago may not be listed yet.
    const kv = testEnv.USER_ROUTING;
    const laggingKv = {
      get: kv.get.bind(kv),
      put: kv.put.bind(kv),
      delete: kv.delete.bind(kv),
      list: async () => ({ keys: [], list_complete: true, cacheStatus: null }),
    } as unknown as KVNamespace;
    const laggingEnv = { ...testEnv, USER_ROUTING: laggingKv } as KinbrainEnv;

    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(fam));
    const wiped = await stub.wipeHouseholdData();
    const deleted = await purgeFamilyKvEntries(laggingEnv, fam, wiped.kvKeys);

    expect(deleted).toBeGreaterThanOrEqual(2);
    expect(await resolveCalendarFeedToken(testEnv, calFeed.token)).toBeNull();
    expect(await resolveMcpToken(testEnv, mcp.token)).toBeNull();
  });
});
