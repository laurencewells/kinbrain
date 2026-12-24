# Open Documents Implementation Plan

**Goal:** Open a stored document from its sheet in Brain.

**Architecture:** One authenticated route decrypts the file through the existing vault read and returns it as an attachment. The app fetches the bytes with the session token, shows photos and text, and saves everything else.

**Tech Stack:** Hono on Workers, Vitest with the Cloudflare pool, Flutter web, `file_picker`.

**Spec:** docs/superpowers/specs/2026-12-24-open-documents-design.md

## Global Constraints

- Visible in Brain means openable; hidden looks the same as missing (404).
- Voice notes (`audio/*` or `kind: "audio"`) never open.
- Always `attachment`, `nosniff`, `private, no-store`.
- No new dependency. Every example is made up.

## Review Focus

- A file name with quotes, line breaks or non-English letters: headers stay valid.
- An HTML or SVG file: sent as `application/octet-stream`.
- A document whose key was destroyed, or whose bytes are damaged: 410 / 422 with a plain message.
- A photo the browser can't decode: a message, with Save a copy still offered.
- Tapping Open twice: one request.

### Task 1: Server route and locked fields

**Files:** create `src/portal/documents.ts`; modify `src/portal/routes.ts`; test `test/open-document.test.ts`

**Produces:** `GET /api/mobile/node/:nodeId/file`; `LOCKED_FILE_PROPS` = `r2_key`, `dek_version`, `mime_type`, `kind`; `PATCH /node/:nodeId` answers 400 if any is sent.

- [ ] Failing tests, then `registerDocumentRoutes(api)`, then passing tests, then commit

### Task 2: Open button

**Files:** create `mobile/lib/screens/brain/document_viewer.dart`; modify `brain_screen.dart`, `api_client.dart`, `demo_api.dart`, `mobile/test/fake_kinbrain_api.dart`; test `mobile/test/open_document_test.dart`

**Consumes:** the route above. **Produces:** `Future<Uint8List> getDocumentFile(String token, String nodeId)`; `bool canOpenDocument(BrainNode node)`.

- [ ] Failing tests, then the button, viewer and hidden fields, then passing tests, then commit
