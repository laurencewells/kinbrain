# Kinbrain — Architecture & Roadmap (`BUILD.md`)

Living overview of what is live today and what is planned next.  
Product principles & scorecard: [docs/PRINCIPLES.md](./docs/PRINCIPLES.md).

---

## Live & Completed

- **Core Cloudflare Stack:** Hono Worker (`src/index.ts`), **Cloudflare Queue** (`INCOMING_QUEUE`) for reliable async processing beyond the 30s `waitUntil()` cap, per-household isolated SQLite Durable Object (`KinbrainDO`), private R2 media bucket (`MEDIA_BUCKET`), and KV routing (`USER_ROUTING`).
- **Installable Web App / PWA (`/app/`, Flutter Web):**
  - Served directly by the Worker at `https://<your-domain>/app/` — installable to Home Screen on iOS, Android, and desktop with zero app-store or Firebase setup.
  - Passwordless 6-digit email sign-in codes via Resend, sliding 14-day / max 30-day opaque Bearer sessions verified live against `USER_ROUTING` KV on every request.
  - Five first-class tabs: **Chat** (conversational assistant with Confirm/Ignore cards, 1-tap `[ Undo ]`, in-app morning briefings, proactive reminder cards with Done / Snooze 1h / Tomorrow 9am, file/photo/voice uploads), **Calendar**, **To-dos & Shopping**, **Brain** (entity browser & editor + Tidy-up queue), and **Household** (admin settings).
  - **Customisation:** 5 curated light/dark household theme presets (`ice`, `sage`, `terracotta`, `slate`, `plum`) and admin custom app icon upload (PNG/JPEG/WebP, magic-byte verified, <=256 KB).
  - **Zero-Firebase Web Push (`src/security/webPush.ts`):** Native W3C Web Push (RFC 8030 / RFC 8291 `aes128gcm` / RFC 8292 VAPID ES256) implemented with pure Web Crypto — works on iOS Safari Home Screen PWAs, macOS Safari, Firefox, and Chrome with generic lock-screen payloads for privacy.
  - **Private by default:** `PUBLIC_LANDING="false"` redirects `/` straight to `/app/`, hides `/privacy` & `/terms`, serves `Disallow: /` in `/robots.txt`, and sends `X-Robots-Tag: noindex, nofollow`.
- **First-Class Household Calendar (`src/calendar/`, `KinbrainDO`):**
  - Dedicated `calendar_events`, `calendar_links`, `calendar_events_fts`, and `calendar_feed_tokens` SQLite tables as the single source of truth for `event`, `routine`, and `deadline` dates (Graph holds context and links via `ATTENDS`, `DRIVES_TO`, `REQUIRES`, `PROVES`, `ABOUT`, `LOCATED_AT`, `ASSIGNED_TO`).
  - **DST-Safe RFC 5545 Recurrence Engine (`src/calendar/recurrence.ts`):** `Intl.DateTimeFormat`-backed wall-clock expander preserving household IANA local times across DST transitions (`DAILY`/`WEEKLY`/`MONTHLY`/`YEARLY`, `INTERVAL`, `BYDAY`, `BYMONTHDAY`, `BYMONTH`, `COUNT`, `UNTIL`, `EXDATE`, single-instance overrides).
  - **Deterministic Calendar Guardrails (`src/ai/tools.ts`, `src/ai/dateCheck.ts`):** Validates dates/weekdays against what the user actually said, enforces `strict`/`smart`/`relaxed` approval modes with `Old → New` diffs (`SUPERSEDES`), overlap checks, and multi-table atomic `[ Undo ]`.
  - **Revocable `.ics` Subscription Feeds (`src/calendar/icsFeed.ts`):** `GET /calendar/:token.ics` with ETag/`304`, inclusive→exclusive all-day `DTEND`, and strict scope-narrowing enforcement, plus `ts-ics` invite parsing.
- **First-Class Household TODOs & Shopping (`src/todos/`, `KinbrainDO`):**
  - Dedicated `todos`, `todo_links`, `todo_completions`, `todos_fts`, and `shopping_items` SQLite tables with multi-table atomic `[ Undo ]`.
  - Personal, shared, and RFC 5545 recurring chores that roll forward on completion/skip, plus an aisle-grouped household shopping list.
- **Living Memory, Briefings & Playbooks:**
  - **Living Profiles & Episodes:** Versioned `profiles` (`household`, `member:<senderId>`) and summarised conversation episodes injected into working memory every turn.
  - **Procedural Playbooks:** Searchable `playbooks` + `playbooks_fts` household checklists and routines.
  - **Personalised 07:30 AM Morning Briefings:** Delivered straight to each member's in-app Chat tab (with optional Web Push ping), combining calendar logistics (driver, kit, source doc), overdue/due to-dos, upcoming renewals, and cross-object insights (`src/briefing/insights.ts`) at zero AI token cost.
  - **Automated Graph Hygiene (`src/graph/hygiene.ts`):** Weekly zero-token scanner that surfaces duplicate entities/events as Confirm/Ignore cards in the Tidy-up queue and runs preventive event deduplication before writes.
- **Security, Encryption & Self-Service Household Admin (`src/security/`, `src/portal/`, `src/ops/`):**
  - **Strict Tenant Isolation:** Every household has its own `KinbrainDO` SQLite database and per-household R2 prefix (`${familyId}/`).
  - **Per-Family R2 Cryptographic Vault (`src/security/r2Vault.ts`):** Every uploaded file, voice note, and forwarded email attachment is encrypted with AES-256-GCM (`KNBR` v1 envelope, AAD bound to `${familyId}:${r2Key}`) using a versioned per-household DEK wrapped by `BYOK_ENCRYPTION_KEY`. Supports in-app key rotation, instant crypto-shredding, and full household wipe.
  - **Self-Service Member & Sign-In Management:** Household admins add/remove members, provision or revoke app sign-in emails, and link People directly from **Household → People**.
  - **Optional Friends & Family Host Console (`src/ops/`):** Metadata-only operator Worker gated behind Cloudflare Access for hosting multiple isolated households on one account without ever reading household content.
  - Defense-in-depth: indirect prompt-injection scanner (`src/security/injectionGuard.ts`), XML sandboxing of untrusted file content, per-household rate limiting, and `audit_log`.
- **Encrypted Multi-Provider BYOK (`src/security/cryptoBox.ts`, `src/ai/provider.ts`):**
  - Per-household `ai_config` encrypted at rest with AES-256-GCM inside `KinbrainDO` (keys and custom header values are never echoed back).
  - Supports **Google Gemini**, **Anthropic Claude**, **OpenAI**, **OpenRouter**, **Ollama**, and any **OpenAI-compatible endpoint** (such as **Databricks Free Edition**) with optional custom `baseUrl` and up to 5 encrypted extra request headers.
- **One-Way Email Ingestion (`src/email/ingest.ts`, `email()` handler):**
  - Cloudflare Email Routing handler (`postal-mime`) with deny-by-default `email:<address>` KV routing (auto-seeded by `npm run setup`) and per-household `email_allowlist` verified on SMTP envelope `message.from`.
  - Buffers MIME once, enforces size caps (`15 MiB` raw, `8 MiB` per attachment), deduplicates by `Message-ID`, encrypts attachments into R2, runs file skills (`.ics`, PDF, image, text/CSV, audio), and surfaces Confirm/Ignore cards in the app.
- **On-Edge Voice Note Transcription (`src/skills/multimodalMedia.ts`):**
  - Keeps native inline audio on Google Gemini while transparently transcribing audio attachments via Cloudflare Workers AI (`@cf/openai/whisper`) when using non-audio BYOK providers.
- **Authenticated MCP Server (`src/mcp/server.ts`, `POST /mcp`):**
  - Streamable HTTP JSON-RPC 2.0 MCP server with revocable per-household `read` and `read-write` Bearer tokens (`kinbrain_mcp_...`, SHA-256 hashed in KV and `KinbrainDO`), exposing 13 read tools and 4 write tools managed in **Household → MCP tokens**.
- **Optional Telegram Bot Adapter (`src/adapters/telegram.ts`, [docs/telegram.md](./docs/telegram.md)):**
  - Opt-in messaging channel with typing indicators, interim status updates, safe Markdown→HTML rendering, chunking, and 9 everyday slash commands (control-plane commands are disabled in Telegram chat). Kept off the default path because Telegram bots are cloud-encrypted rather than end-to-end encrypted.

---

## Next Up — Roadmap

### 1. Portable Brain Backup & Restore (Download / Upload Brain)
- Admin-only (step-up protected) export & import of a household's entire state — a versioned JSON/ZIP bundle covering all `KinbrainDO` SQLite tables (calendar, to-dos, shopping, reminders, graph nodes/edges, episodes, messages, profiles, playbooks) plus `householdConfig`, excluding secrets/tokens/push subscriptions, with optional decrypted R2 attachments re-encrypted under the target instance's per-household DEK on import.
- Complements Cloudflare's built-in 30-day DO SQLite PITR by enabling true off-Cloudflare backups and clean Worker-to-Worker / account-to-account household migration.

### 2. Visual Graph Explorer, R2 Previewer & Integrations
- **Visual Graph Canvas & R2 Previewer:** Interactive visual graph explorer inside `/app/` and inline click-to-preview for decrypted R2 attachments.
- **Regional Data Residency (Optional):** Bind regional R2 buckets (`MEDIA_BUCKET_EU`, `MEDIA_BUCKET_US`) + jurisdictional `KinbrainDO` (`jurisdiction("eu")`).
- **Two-Way Calendar Sync (Optional):** Push/sync confirmed calendar entries with Google Calendar API / CalDAV alongside read-only `.ics` subscriptions.
- **MCP OAuth 2.1 Layer (Optional):** Add OAuth 2.1 + PKCE alongside Bearer tokens for browser-hosted MCP connectors.

### 3. Agent Token Diet (continued)
- **Done:** Read tools return `src/ai/slim.ts` shapes (local wall-clock times with weekday, rrule summaries, `{id, rel, label}` links, no nulls/bookkeeping) — ~45–70% smaller per tool on `test/tool-payload-size.test.ts`; working memory puts the stable roster/profile/playbooks before the timestamp so they join the cached prefix.
- **Next:** Trim tool JSON schemas (`manage_todos`, `propose_calendar_change`, `remember` are 3–5k chars each), expose fewer tools per turn when not needed, and verify improvements with targeted `evals/` runs.

---

## Deployment Checklist

- [ ] **Run turnkey setup:** `npm install && npx wrangler login && npm run setup` — provisions KV, R2, and Queue, writes gitignored `wrangler.local.jsonc`, builds `/app/`, deploys the Worker, generates & uploads secrets (`BYOK_ENCRYPTION_KEY`, `AUTH_PEPPER`, `ADMIN_API_TOKEN`, `VAPID_PRIVATE_KEY`, plus optional Resend & Google AI keys), and seeds your first household admin + inbound email route.
- [ ] **Verify sign-in & push:** Open `https://<your-domain>/app/`, sign in with your emailed 6-digit code, add to Home Screen, and enable **Push notifications** in Settings.
- [ ] **AI provider:** Either set `GOOGLE_GENERATIVE_AI_API_KEY` during setup or configure any provider (Databricks Free Edition, Anthropic, OpenAI, OpenRouter, Ollama) in **Household → AI key**.
- [ ] **Privacy posture:** Confirm `PUBLIC_LANDING` is `"false"` in `wrangler.local.jsonc` (default) so `/` redirects straight to `/app/` and crawlers are blocked.
- [ ] **Tests:** Run `npm run typecheck && npm test` (and `npm run test:ui:build` for the Playwright web suite).
- [ ] **Email Routing (optional):** In Cloudflare **Email → Email Routing**, route `<familyId>@<your-domain>` to your Kinbrain Worker and add trusted senders in **Household → Email**.
- [ ] **Telegram (optional):** See [docs/telegram.md](./docs/telegram.md) (note the non-E2EE warning before enabling).
- [ ] **Host Console (optional):** For hosting multiple households for friends/family, deploy `wrangler.ops.local.jsonc` behind Cloudflare Access.
- [ ] **Invite household members:** Add family members and sign-in emails directly in **Household → People**.
