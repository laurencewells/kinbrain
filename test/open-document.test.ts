import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { EmailSender, OtpEmailParams } from "../src/email/resend";
import { createApp } from "../src/index";
import { putEncryptedHouseholdObject } from "../src/security/r2Vault";
import { putPortalUser } from "../src/security/routing";

class CaptureEmailSender implements EmailSender {
  lastCode = "";
  async sendOtp(params: OtpEmailParams): Promise<void> {
    this.lastCode = params.code;
  }
}

const BYTES = new TextEncoder().encode("%PDF-1.4 made-up ticket");

async function setup() {
  const familyId = `opendoc_${crypto.randomUUID().slice(0, 8)}`;
  const email = `${familyId}@example.com`;
  await putPortalUser(env, { email, familyId, role: "member", status: "active", personId: "person:leo" });
  const sender = new CaptureEmailSender();
  const app = createApp({ mobileEmailSender: sender, disableQueue: true });
  const send = (method: string, path: string, body?: unknown, token?: string) =>
    app.fetch(
      new Request(`https://kinbrain.example.com/api/mobile${path}`, {
        method,
        headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }),
      { ...env },
    );
  await send("POST", "/auth/request-code", { email });
  const { token } = (await (await send("POST", "/auth/verify-code", { email, code: sender.lastCode })).json()) as { token: string };
  const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName(familyId));
  const addDoc = async (id: string, props: Record<string, string | number> = {}, bytes: Uint8Array | null = BYTES) => {
    const r2Key = `${familyId}/mobile/${id}/file`;
    if (bytes) await putEncryptedHouseholdObject(env, { familyId, r2Key, data: bytes });
    await stub.commitMutationWithUndo(
      {
        nodes: [
          {
            id: `doc:${id}`,
            type: "Document",
            label: id,
            props: { r2_key: r2Key, dek_version: 1, mime_type: "application/pdf", filename: "ticket.pdf", kind: "document", ...props },
          },
        ],
        edges: [],
      },
      `Added ${id}`,
      email,
    );
    return r2Key;
  };
  const open = (id: string, auth = token) => send("GET", `/node/${encodeURIComponent(id)}/file`, undefined, auth);
  const patch = (id: string, props: Record<string, unknown>) => send("PATCH", `/node/${encodeURIComponent(id)}`, { props }, token);
  return { addDoc, open, patch, stub };
}

describe("opening a stored document", () => {
  it("returns the original bytes as a private download", async () => {
    const { addDoc, open } = await setup();
    await addDoc("ticket");
    const res = await open("doc:ticket");
    expect(res.status).toBe(200);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(BYTES);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="ticket\.pdf"/);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("needs a sign-in, and never reaches another household", async () => {
    const a = await setup();
    const b = await setup();
    await a.addDoc("ticket");
    expect((await a.open("doc:ticket", "")).status).toBe(401);
    expect((await b.open("doc:ticket")).status).toBe(404);
  });

  it("refuses a record that points at another household's file", async () => {
    const a = await setup();
    const b = await setup();
    const r2Key = await a.addDoc("ticket");
    await b.addDoc("ticket", { r2_key: r2Key }, null);
    expect((await b.open("doc:ticket")).status).toBe(404);
  });

  it("answers the same for a hidden document as for a missing one", async () => {
    const { addDoc, open } = await setup();
    await addDoc("surprise", { scope: "personal", owner_person_id: "person:mia" });
    await addDoc("mine", { scope: "personal", owner_person_id: "person:leo" });
    const hidden = await open("doc:surprise");
    const missing = await open("doc:nothing");
    expect([hidden.status, missing.status]).toEqual([404, 404]);
    expect(await hidden.text()).toBe(await missing.text());
    expect((await open("doc:mine")).status).toBe(200);
  });

  it("refuses voice notes, by type or by kind", async () => {
    const { addDoc, open } = await setup();
    await addDoc("voice-a", { mime_type: "audio/ogg; codecs=opus" });
    await addDoc("voice-b", { mime_type: "application/octet-stream", kind: "audio" });
    expect((await open("doc:voice-a")).status).toBe(403);
    expect((await open("doc:voice-b")).status).toBe(403);
  });

  it("sends a type that could run as a page as plain bytes", async () => {
    const { addDoc, open } = await setup();
    await addDoc("page", { mime_type: "text/html" });
    await addDoc("drawing", { mime_type: "image/svg+xml" });
    for (const id of ["doc:page", "doc:drawing"]) {
      const res = await open(id);
      expect(res.headers.get("content-type")).toBe("application/octet-stream");
      expect(res.headers.get("content-disposition")).toMatch(/^attachment/);
      await res.arrayBuffer();
    }
  });

  it("copes with an awkward file name", async () => {
    const { addDoc, open } = await setup();
    await addDoc("odd", { filename: 'café "menu"\r\nX: 1.pdf' });
    const res = await open("doc:odd");
    expect(res.status).toBe(200);
    expect(res.headers.get("x")).toBeNull();
    const header = res.headers.get("content-disposition")!;
    expect(header).toMatch(/^attachment; filename="[^"\r\n]*"; filename\*=UTF-8''[^"\s]+$/);
    expect(decodeURIComponent(header.split("UTF-8''")[1]!)).toContain("café");
    await res.arrayBuffer();
  });

  it("says plainly when the file is gone, damaged or destroyed", async () => {
    const { addDoc, open, stub } = await setup();
    await addDoc("gone", {}, null);
    const damaged = await addDoc("damaged");
    await addDoc("fine");
    const sealed = new Uint8Array(await (await env.MEDIA_BUCKET.get(damaged))!.arrayBuffer());
    sealed[sealed.length - 1]! ^= 1;
    await env.MEDIA_BUCKET.put(damaged, sealed);

    const gone = await open("doc:gone");
    expect(gone.status).toBe(410);
    expect(await gone.json()).toEqual({ error: "The file for this document is no longer stored." });
    const bad = await open("doc:damaged");
    expect(bad.status).toBe(422);
    expect(await bad.json()).toEqual({ error: "This file is damaged and can't be opened." });
    expect((await open("doc:fine")).status).toBe(200);
    expect((await stub.getNodeById("doc:fine"))?.props.r2_key).toBeTruthy();
  });

  it("refuses edits to where and how a file is stored, and still saves notes", async () => {
    const { addDoc, patch, stub } = await setup();
    const r2Key = await addDoc("ticket");
    for (const props of [{ r2_key: "x" }, { r2_key: null }, { dek_version: 9 }, { mime_type: "text/plain" }, { kind: "audio" }]) {
      expect((await patch("doc:ticket", { ...props, notes: "changed" })).status).toBe(400);
    }
    let stored = (await stub.getNodeById("doc:ticket"))!.props;
    expect(stored).toMatchObject({ r2_key: r2Key, dek_version: 1, mime_type: "application/pdf", kind: "document" });
    expect(stored.notes).toBeUndefined();
    expect((await patch("doc:ticket", { notes: "Bring to the gate" })).status).toBe(200);
    stored = (await stub.getNodeById("doc:ticket"))!.props;
    expect(stored).toMatchObject({ r2_key: r2Key, notes: "Bring to the gate" });
  });
});
