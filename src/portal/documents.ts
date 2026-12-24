// The original file of a stored document: GET /api/mobile/node/:nodeId/file. Anyone who can see the document
// in Brain can open it, except voice notes. The file is decrypted per request and never cached.

import type { Hono } from "hono";
import type { KinbrainEnv } from "../env";
import { redactSnapshotFor } from "../graph/projects";
import type { GraphNode } from "../graph/types";
import { resolveFamilySession } from "../security/familySession";
import { getEncryptedHouseholdObject } from "../security/r2Vault";
import { normalizeMimeType } from "../skills/types";

/** Where and how a document's file is stored. Set on upload; never edited by hand. */
export const LOCKED_FILE_PROPS = ["r2_key", "dek_version", "mime_type", "kind"] as const;

/** Types sent as themselves. Anything else, such as HTML or SVG, goes out as plain bytes. */
const SAFE_TYPES = new Set(["application/pdf", "image/jpeg", "image/png", "image/gif", "image/webp", "text/plain"]);

const GONE = "The file for this document is no longer stored.";

function attachment(filename: string): string {
  // By character, not code unit, so an emoji is never cut in half; a lone half can't be encoded.
  const clean = filename.replace(/[\u0000-\u001f\u007f/\\]+|\p{Surrogate}/gu, " ").trim();
  const name = [...clean].slice(0, 150).join("") || "document";
  const ascii = name.replace(/[^\x20-\x7e]|["%]/g, "_");
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

export function registerDocumentRoutes(api: Hono<{ Bindings: KinbrainEnv }>): void {
  api.get("/node/:nodeId/file", async (c) => {
    const session = await resolveFamilySession(c.req.raw, c.env);
    if (!session.ok) return c.json({ error: session.error }, session.status);

    const stub = c.env.KINBRAIN_DO.get(c.env.KINBRAIN_DO.idFromName(session.familyId));
    const found = await stub.getNodeById(c.req.param("nodeId"));
    const hidden = await stub.listHiddenNodes(session.personId);
    // The same redaction as /graph, so a hidden document answers exactly like a missing one.
    const [node] = redactSnapshotFor<{ nodes: GraphNode[]; staged_actions?: unknown[] }>(
      { nodes: found ? [found] : [] },
      { ids: new Set(hidden.ids), labels: new Set(hidden.labels) },
      session.personId,
    ).nodes;
    if (!node || node.type !== "Document") return c.json({ error: "Not found." }, 404);

    const { r2_key: r2Key, filename, kind } = node.props;
    const mime = normalizeMimeType(typeof node.props.mime_type === "string" ? node.props.mime_type : undefined);
    if (kind === "audio" || mime.startsWith("audio/")) return c.json({ error: "Voice notes can't be opened here." }, 403);
    if (typeof r2Key !== "string" || !r2Key) return c.json({ error: GONE }, 410);

    const file = await getEncryptedHouseholdObject(c.env, { familyId: session.familyId, r2Key });
    if (file.status === "forbidden") return c.json({ error: "Not found." }, 404);
    if (file.status === "not_found" || file.status === "shredded") return c.json({ error: GONE }, 410);
    if (file.status === "corrupted") return c.json({ error: "This file is damaged and can't be opened." }, 422);

    return new Response(file.data, {
      headers: {
        "Content-Type": SAFE_TYPES.has(mime) ? mime : "application/octet-stream",
        "Content-Disposition": attachment(typeof filename === "string" && filename ? filename : node.label),
        "Content-Length": String(file.data.byteLength),
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  });
}
