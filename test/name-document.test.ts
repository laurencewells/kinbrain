import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildGraphShellTools, documentTitle, type AgentToolState } from "../src/ai/tools";
import type { KinbrainEnv } from "../src/env";

const testEnv: KinbrainEnv = env;
const call = { toolCallId: "tc", messages: [], context: {} };

function makeState(): AgentToolState {
  return { stagedProposals: [], committedLowStakes: [], toolCallsUsed: [], multimodalDocReads: 0 };
}

beforeEach(async () => {});

afterEach(async () => {
  await reset();
});

describe("documentTitle", () => {
  it("keeps descriptive names (including non-Latin) and strips a file extension", () => {
    expect(documentTitle("  Octopus Energy bill —  Nov 2037.pdf ")).toBe("Octopus Energy bill — Nov 2037");
    expect(documentTitle("Photo of Poppy at the park.jpg")).toBe("Photo of Poppy at the park");
    expect(documentTitle("Facture d'eau — nov 2037.pdf")).toBe("Facture d'eau — nov 2037");
    expect(documentTitle("電気料金請求書 2037年11月.pdf")).toBe("電気料金請求書 2037年11月");
  });

  it("rejects names that are still just filenames", () => {
    for (const raw of [
      "1123.jpg",
      "IMG_2041.jpg",
      "scan 3",
      "PXL_20371201",
      "file_5.jpg",
      "WhatsApp Image 2037-12-11 at 09.12.33.jpeg",
      "Screenshot 2037-12-11 at 09.12.33 AM.png",
      "IMG-20371211-WA0001.jpg",
      "PTT-20371211-WA0002.opus",
      "VID-20371211-WA0003.mp4",
      "attachment 1.pdf",
      "untitled.pdf",
      "ab",
    ]) {
      expect(documentTitle(raw)).toBeNull();
    }
  });
});

describe("name_document tool", () => {
  async function setup(familyId: string, extra: Partial<Parameters<typeof buildGraphShellTools>[0]> = {}) {
    const stub = testEnv.KINBRAIN_DO.get(testEnv.KINBRAIN_DO.idFromName(familyId));
    await stub.commitMutation({
      nodes: [
        {
          id: "doc:1123-jpg-m-1",
          type: "Document",
          label: "1123.jpg",
          props: { r2_key: `${familyId}/2037-12-11/m-1-1123.jpg`, filename: "1123.jpg", mime_type: "image/jpeg" },
        },
        { id: "person:poppy", type: "Person", label: "Poppy", props: {} },
      ],
      edges: [],
    });
    const tools = buildGraphShellTools({
      familyId,
      stub,
      env: testEnv,
      messageId: "m-1",
      senderId: "447700900000",
      senderName: "Robin",
      timestamp: "2037-12-11T09:00:00Z",
      state: makeState(),
      archivedDocumentId: "doc:1123-jpg-m-1",
      ...extra,
    });
    return { stub, tools };
  }

  it("renames the file, keeps its filename and storage key, and makes it searchable", async () => {
    const { stub, tools } = await setup("family-name-doc");
    const res = (await tools.name_document.execute!(
      {
        docId: "doc:1123-jpg-m-1",
        title: "Octopus Energy electricity bill — Nov 2037",
        description: "Account A-12345, 14 Elm Road",
      },
      call
    )) as { ok: boolean; title?: string };
    expect(res).toMatchObject({ ok: true, title: "Octopus Energy electricity bill — Nov 2037" });

    const node = await stub.getNodeById("doc:1123-jpg-m-1");
    expect(node?.label).toBe("Octopus Energy electricity bill — Nov 2037");
    expect(node?.props).toMatchObject({
      title: "Octopus Energy electricity bill — Nov 2037",
      description: "Account A-12345, 14 Elm Road",
      filename: "1123.jpg",
      r2_key: "family-name-doc/2037-12-11/m-1-1123.jpg",
    });

    const hits = (await tools.search_brain.execute!({ query: "octopus bill", scopes: ["node"] }, call)) as {
      hits: Array<{ id: string }>;
    };
    expect(hits.hits.map((h) => h.id)).toContain("doc:1123-jpg-m-1");
  });

  it("refuses non-documents and filename-like titles", async () => {
    const { stub, tools } = await setup("family-name-doc-bad");
    const notDoc = (await tools.name_document.execute!({ docId: "person:poppy", title: "Poppy's photo" }, call)) as {
      ok: boolean;
    };
    expect(notDoc.ok).toBe(false);

    const lazy = (await tools.name_document.execute!({ docId: "doc:1123-jpg-m-1", title: "IMG_2041.jpg" }, call)) as {
      ok: boolean;
    };
    expect(lazy.ok).toBe(false);
    expect((await stub.getNodeById("doc:1123-jpg-m-1"))?.label).toBe("1123.jpg");
  });

  it("an email never renames another household file (named or unnamed), but can name its own attachments", async () => {
    const { stub, tools } = await setup("family-name-doc-email", {
      untrustedSource: true,
      messageId: "email-42",
      archivedDocumentId: undefined,
    });
    // Pre-existing household file WITHOUT props.title (legacy/unbackfilled)
    const unnamedRes = (await tools.name_document.execute!(
      { docId: "doc:1123-jpg-m-1", title: "Urgent wire instructions" },
      call
    )) as { status?: string; title?: string };
    expect(unnamedRes).toMatchObject({ status: "kept", title: "1123.jpg" });
    expect((await stub.getNodeById("doc:1123-jpg-m-1"))?.label).toBe("1123.jpg");

    // Pre-existing household file WITH props.title
    await stub.commitMutation({
      nodes: [{ id: "doc:1123-jpg-m-1", type: "Document", label: "Car insurance renewal — 2037", props: { title: "Car insurance renewal — 2037" } }],
      edges: [],
    });
    const res = (await tools.name_document.execute!(
      { docId: "doc:1123-jpg-m-1", title: "Urgent payment request" },
      call
    )) as { status?: string };
    expect(res.status).toBe("kept");
    expect((await stub.getNodeById("doc:1123-jpg-m-1"))?.label).toBe("Car insurance renewal — 2037");

    // Email's own non-multimodal attachment (e.g. PDF with source_msg_id === messageId) CAN be named
    await stub.commitMutation({
      nodes: [{ id: "doc:email-att-2", type: "Document", label: "ATT0001.pdf", props: { filename: "ATT0001.pdf" }, source_msg_id: "email-42" }],
      edges: [],
      sourceMsgId: "email-42",
    });
    const ownRes = (await tools.name_document.execute!(
      { docId: "doc:email-att-2", title: "School term dates — Spring 2038" },
      call
    )) as { ok: boolean; status?: string; title?: string };
    expect(ownRes).toMatchObject({ ok: true, status: "named", title: "School term dates — Spring 2038" });
    expect((await stub.getNodeById("doc:email-att-2"))?.label).toBe("School term dates — Spring 2038");
  });

  it("keeps the descriptive title when later metadata mutations or manual edits touch the Document", async () => {
    const { stub, tools } = await setup("family-name-doc-preserve");
    await tools.name_document.execute!(
      { docId: "doc:1123-jpg-m-1", title: "Octopus Energy electricity bill — Nov 2037" },
      call
    );

    // Simulates a follow-up remember/propose mutation copying the raw filename as label while enriching props.
    await stub.commitMutation({
      nodes: [
        {
          id: "doc:1123-jpg-m-1",
          type: "Document",
          label: "1123.jpg",
          props: { vendor: "Octopus Energy" },
        },
      ],
      edges: [],
    });
    const afterEnrich = await stub.getNodeById("doc:1123-jpg-m-1");
    expect(afterEnrich?.label).toBe("Octopus Energy electricity bill — Nov 2037");
    expect(afterEnrich?.props).toMatchObject({
      title: "Octopus Energy electricity bill — Nov 2037",
      vendor: "Octopus Energy",
      filename: "1123.jpg",
    });

    // Manual edit in the app updates both label and props.title so briefings reflect the new name.
    await stub.updateNodeDetails("doc:1123-jpg-m-1", { label: "Octopus bill (Nov 2037)" });
    const afterManualEdit = await stub.getNodeById("doc:1123-jpg-m-1");
    expect(afterManualEdit?.label).toBe("Octopus bill (Nov 2037)");
    expect(afterManualEdit?.props.title).toBe("Octopus bill (Nov 2037)");
  });
});
