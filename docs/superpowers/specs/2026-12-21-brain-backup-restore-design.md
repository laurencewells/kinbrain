# Brain backup & restore: a portable household bundle

Status: approved · 2026-12-21 · roadmap item 1 in `BUILD.md`

## Why

A household's whole life in Kinbrain sits in one Cloudflare Durable Object
(35 SQLite tables plus about 60 stored settings) and an R2 bucket of
encrypted documents. The only safety net is Cloudflare's 30-day point-in-time
restore. There is no copy the family controls, no clean move to another
Cloudflare account, and no way out if they ever want a different backend.

The goal is **portable data**: a documented, backend-neutral bundle a
household admin can download, keep anywhere, and restore into any Kinbrain
instance, including a self-hosted `npm run home` copy. It also has to be
plain enough that a future non-Cloudflare backend, or any other tool,
can read it.

## Goals

- Download a complete, faithful backup of one household from the app.
- Restore it into an empty household on the same instance, another
  Cloudflare account, or a local `npm run home` instance, and get the same
  calendar, to-dos, shopping, reminders, brain, conversation history, Undo
  history, pending Confirms and documents.
- A versioned, documented format (`docs/backup-format.md`) that a tool in
  any language can read without Kinbrain code.
- A local converter, `npm run backup:sqlite <bundle>`, that turns a bundle
  into a plain `.sqlite` file plus a `documents/` folder.

## Non-goals (v1)

- Making Kinbrain itself run on another backend (a storage layer under the
  448 direct SQL calls in `KinbrainDO`). That is a separate project; this
  format is designed so it could reuse it.
- Scheduled or automatic backups, and pushing backups somewhere off-site.
- Merging a backup into a household that already has data.
- Standard per-type formats (vCard and so on). The `.ics` feed already
  covers the calendar.

## Anti-goals (failure even if it "works")

- A backup that leaks secrets: session tokens, MCP tokens, calendar feed
  links, push subscriptions, the household keyring, BYOK API keys.
- A restore that silently loses or corrupts data, or half-applies and
  leaves a broken household.
- An export that includes members' private data without the admin being told
  plainly before downloading (see Decisions).
- A Worker that runs out of memory or CPU on a large household and leaves a
  truncated file that looks complete.

## Approaches considered

- **A. Documented JSON-lines bundle (chosen).** A `.zip` with a manifest,
  one JSONL file per table, settings, and decrypted documents. Any language
  can read it, it can be streamed, and it doesn't bake SQLite into the
  format. The converter gives SQL users a `.sqlite` anyway.
- B. Raw SQLite file plus documents. The most faithful copy, but building
  SQLite inside a Worker needs about 1 MB of WebAssembly, and it ties the
  format to today's table layout.
- C. Standard formats per type (`.ics`, vCard, …). Lossy: no conversation or
  Undo history, no pending Confirms, no graph links. A restore couldn't be
  faithful.

## The bundle format (v1)

```
kinbrain-backup-<household>-<YYYYMMDD-HHmm>.kbk   (encrypted; see Encryption)
  └ decrypts to a .zip:
  manifest.json
  tables/<table>.jsonl        one JSON object per row, keys = column names
  settings.json               allow-listed Durable Object storage entries
  members.json                sign-in accounts (no sessions or tokens)
  documents/<doc-id>/<filename>   decrypted bytes
  documents/index.jsonl       { doc_id, path, original_r2_key, mime_type, size_bytes, sha256 }
```

`manifest.json`:
- `format: "kinbrain-backup"`, `format_version: 1`
- `app_version`, `created_at`, `created_by` (admin email), `source_household_id`
- `tables`: for each, `{ name, columns: [..], row_count, sha256 }`
- `documents`: `{ count, total_bytes }`
- `complete: true`, written **last**, so a truncated download has no manifest
  and is rejected on import.

Values: SQLite values map to JSON (TEXT → string, INTEGER/REAL → number,
NULL → null, BLOB → `{ "$base64": "…" }`). Columns that hold JSON text stay
as strings, so a row round-trips exactly.

### What's included and what's left out

Tables **included**: `nodes, edges, staged_actions, episodes,
conversation_messages, message_undo, memory_summaries, profiles, playbooks,
mutation_log, audit_log, mistake_reports, sent_briefings, ai_usage_daily,
staff_access_log, calendar_events, calendar_links, todos, todo_links,
todo_completions, email_allowlist, email_ingest_log, graph_questions,
tidy_queue, person_merges, shopping_items, shopping_history, reminders`.

Tables **left out**:
- `mcp_tokens, calendar_feed_tokens, push_subscriptions` (secrets or
  device-bound; recreated at the new place);
- `rate_limit_hits, active_turns` (transient);
- `eval_turns, eval_outbox` (eval-only).

FTS/search indexes are not exported; they are rebuilt after import.

Settings (`settings.json`): an **allow-list**: household config, guard
settings, custom icon, briefing settings, chat-cleared markers. Left out:
`r2_keyring`, the AI key (keep the provider and model name, drop the key; the
admin re-enters it), support grant, eval keys, scheduler timers (`NEXT_*`,
recomputed) and migration flags (recomputed). Anything not on the allow-list
is left out by default, so a new setting is never exported by accident.

Members (`members.json`): the `portal:<email>` routing records for this
household (email, role, personId, label, status). Sessions, OTPs, pairing
and invite codes, and MCP/feed tokens are never included.

## Encryption (always on)

The `.zip` is never handed out in the clear. The `.kbk` file is:

```
header (JSON, UTF-8, length-prefixed):
  { "format": "kinbrain-backup-encrypted", "version": 1,
    "kdf": "PBKDF2-SHA256", "iterations": 100000, "salt": "<base64 16 bytes>",
    "wrapped_file_key": "<base64: the random file key, AES-256-GCM sealed under the passphrase key>",
    "cipher": "AES-256-GCM", "chunk_bytes": 65536, "nonce_prefix": "<base64 7 bytes>" }
body: the zip, split into 64 KiB chunks, each sealed with AES-256-GCM
  nonce = nonce_prefix (7) || chunk counter (uint32 BE, 4) || last-chunk flag (1)
  additional data = the header bytes
```

- PBKDF2 and AES-GCM are both in WebCrypto, so the Worker, a browser and
  the Node converter all use the same code with no extra libraries. The
  last-chunk flag and the counter stop chunks being cut off, reordered or
  spliced in; the header as additional data stops parameter tampering.
- **Envelope:** each backup has its own random 256-bit file key, and the chunks
  are sealed with it. When the admin starts the export, the Worker derives
  the passphrase key, seals the file key into the header, and drops the
  passphrase in that same request. Until the background job ends, the file
  key is kept only wrapped under the server's `BYOK_ENCRYPTION_KEY`, then
  deleted. Restore is the reverse: the passphrase unwraps the file key at
  the click, and the job holds it wrapped the same way.
- Passphrase: at least 16 characters, entered twice on export. It goes to
  the Worker over TLS for that one request and is never stored or logged. The app says plainly that **a forgotten
  passphrase means the backup cannot be opened**.
- Restore asks for the passphrase. A wrong passphrase fails on the first
  chunk, before anything is written.
- `docs/backup-format.md` documents this, so any tool can decrypt it.
  `npm run backup:sqlite <file.kbk>` prompts for the passphrase.

## Background jobs

Both export and restore run as **background jobs on a dedicated Cloudflare
Queue, `kinbrain-jobs`**, so a large household never meets a single request's
CPU, time or memory limits, and backup work never delays chat replies on
`kinbrain-incoming`.

- A `backup_jobs` table in the Durable Object holds each job: id, kind
  (`export` | `import`), status (`snapshotting | running | ready | failed |
  expired`), cursor (table + last rowid, or document index), counts,
  wrapped file key, R2 object key, error, timestamps.
- Each queue message is one **step**: a page of one table, or a batch of
  documents. A step reads the job's cursor, does its work, saves the new
  cursor, then sends the next step. Steps are idempotent (keyed by cursor),
  so the queue's automatic retries are safe. After `max_retries` the job
  is marked `failed` and cleaned up. Failed messages go to a dead-letter
  queue for inspection.
- One job per household at a time. Starting a second is refused.
- Progress is polled by the app (`GET /api/mobile/backup/jobs/<id>`). When a job
  finishes, the admin gets a chat message and a push notification.
- `wrangler.jsonc`, `wrangler.dev.local.jsonc` and `scripts/setup.mjs` gain
  the new queue (plus its dead-letter queue). `npm run home` gets it too, for
  local runs.

### Step tracking and retries

The job's progress lives in the database, never in a queue message or in
memory. A message only says which step to do next.

**The job row** (`backup_jobs`):

```
id            "bk_7f3a"
kind          export | import
status        snapshotting | running | ready | failed | expired
step          42             the next step to run; the only progress counter
cursor        {"table":"conversation_messages","after_rowid":8400}
writer_state  zip entries so far (offsets, CRCs), next block #, R2 upload id,
              parts done, bytes left over below the 5 MiB part minimum
attempts      failures of the current step; reset to 0 by every success
stalls        times the watchdog has re-queued this job
heartbeat_at  when a step last finished
```

**A message** is `{ "jobId": "bk_7f3a", "step": 42 }`.

**Each step** runs in this order: **do the work → save progress → send the
next step.**

```ts
async function runStep(msg) {
  const job = await doStub.getJob(msg.jobId);
  if (msg.step < job.step) return ack();        // already done: duplicate or retry
  if (job.status !== "running") return ack();   // failed or cancelled meanwhile

  const out = await doWork(job);   // one page from the _bk_ snapshot, encrypted,
                                   // uploaded as R2 part #42 (overwrites on redo)
  await doStub.finishStep(job.id, 42, out.cursor, out.writerState);
                                   // one write: step = 43, attempts = 0, heartbeat
  await jobs.send({ jobId: job.id, step: 43 });
  ack();
}
```

`finishStep` only advances if the job's `step` is still 42, so of two copies
of the same step, only the first takes effect.

| Crash point | What happens on retry |
|---|---|
| During the work | Step 42 is resent and redone from the same cursor; R2 part #42 is overwritten. |
| After the work, before saving | Same: redone, with identical bytes. |
| After saving, before sending step 43 | Step 42 is resent, sees `42 < 43`, skips the work and sends 43. |
| Step 43 sent twice | The Durable Object runs one request at a time: the first copy does it, the second skips. |

**Why a redo is safe.** Every step reads the frozen snapshot, so a redo
reads the same rows and produces the same encrypted bytes. Block numbers
come from the position in the file, so a block number is never reused with
different contents (which would break AES-GCM). Without the snapshot,
retries would not be safe.

**Errors:**
- **Temporary** (R2 or database blip, timeout): `msg.retry({ delaySeconds:
  30 × 2^attempts })`: 30 s, 1, 2, 4, 8 min.
- **Permanent** (wrong passphrase, hash mismatch, corrupt or invalid
  bundle): no retry. The job is marked `failed` with the reason and cleaned
  up at once.
- **Retries used up** (`max_retries: 5`): the message goes to
  `kinbrain-jobs-dlq`, whose handler marks the job `failed`, cleans up and
  tells the admin in chat.

Queue consumer settings: `max_batch_size: 1`, `max_retries: 5`,
`retry_delay: 30`, `dead_letter_queue: "kinbrain-jobs-dlq"`.

**Watchdog.** If a message is lost outright, nothing wakes the job. The
Durable Object's existing alarm (it already runs the morning briefing)
re-sends the current step of any `running` job whose `heartbeat_at` is over
10 minutes old. The step check makes that safe. After 3 stalls the job is
marked `failed`.

**Cleanup**, however a job ends:
- **Ready:** drop the `_bk_` tables and delete the wrapped file key. The
  `.kbk` file stays in R2 for 7 days.
- **Failed:** drop the `_bk_` tables, abort the R2 multipart upload, delete
  the key; for a restore, empty the household again.
- **Daily sweep** (same alarm): drop `_bk_` tables left by a crashed job and
  delete expired backup files.

### Kept portable: the runner doesn't depend on the queue

All the job logic (`runStep`, `finishStep`, the step check, cleanup) depends
only on a small interface, not on Cloudflare Queues:

```ts
interface JobTransport {
  send(msg: { jobId: string; step: number }, opts?: { delaySeconds?: number }): Promise<void>;
}
```

- On Cloudflare it wraps the `kinbrain-jobs` queue binding.
- In tests it's an in-memory list the test drains by hand, so crash points
  can be simulated exactly.
- Elsewhere (a future non-Cloudflare backend) it could be a timer loop in
  the same process, or a Postgres/Redis job library. Because progress and
  the step check live in the database, any transport that delivers "at
  least once" is enough.

This is why the hand-built runner was chosen over Cloudflare Workflows:
Workflows keeps progress inside Cloudflare, while here it lives in our own
table and the queue is only a doorbell.

## Point-in-time consistency

A backup started at 12:45 contains the household **exactly as it was at
12:45**, even though the job runs for a while and the family keeps using the
app.

- **Snapshot at start:** the first step runs inside the Durable Object as a
  single synchronous operation. For each included table it runs
  `CREATE TABLE _bk_<job>_<table> AS SELECT * FROM <table>`, captures the
  allow-listed settings and `members.json` into the job row, and records
  the snapshot time. A Durable Object runs one thing at a time, so no write
  can land halfway through: the snapshot is exactly that moment. Chat
  waits only for this copy (milliseconds at household scale; measured).
- Every later step reads **only** from the `_bk_` tables. Live writes after
  the snapshot are untouched and not exported.
- The document list comes from the snapshot's Document nodes. Stored files
  never change (a new upload gets a new `r2_key`), so the bytes match the
  snapshot. A document shredded after the snapshot is exported as
  `status: "shredded"`, without failing the job.
- The `_bk_` tables are dropped when the job ends (ready, failed or
  expired), and a sweep drops any left over from a crashed job.
- Rejected alternatives: filtering by `updated_at` (overwritten rows and
  deletes are lost, and links break across tables), and Cloudflare's
  point-in-time restore bookmarks (they roll the whole database back; they
  can't read an old moment while the live one keeps running).

## Export

- `POST /api/mobile/backup/export { code, passphrase }`: admin only, and
  requires a **fresh sign-in code** (the admin re-enters a 6-digit code sent
  now). It seals the file key (see Encryption), creates the job, takes the
  snapshot, enqueues the first step, and returns `{ jobId }` straight away.
- **Before starting, the screen says plainly:** "This backup contains
  everything in the household, including every member's private chats and
  personal items. Keep it somewhere safe." The admin ticks to confirm.
- Steps page through each `_bk_` table and stream JSONL into a zip, then
  read each document through `r2Vault` (decrypt), add it, and record its
  sha256. The encrypted output goes to R2 as a **multipart upload**
  (`_backups/<household>/<jobId>.kbk`), one part per step or group of
  steps, so no step holds the whole file. `manifest.json` is the last entry,
  with `complete: true`.
- When it's ready: `GET /api/mobile/backup/jobs/<id>/download` (admin only)
  streams the stored `.kbk` and supports HTTP range requests, so a broken
  download can resume. The file is deleted after **7 days**, or as soon
  as the admin deletes it in the app.
- An `audit_log` entry records who exported, when, the snapshot time, and
  the counts.

## Restore

- **Upload first, then import.** Bundles with documents can pass the
  Worker's request-body limit (100 MB on the free and Pro plans). The app
  uploads the bundle in chunks to a temporary R2 object
  (`_restore/<household>/<id>.zip`, deleted afterwards, swept after 24h),
  then `POST /api/mobile/backup/import { uploadId, code, passphrase }` starts
  an **import job** on the same queue (same `backup_jobs` table, steps and
  progress as export). Steps read the bundle from R2 with range reads.
  *(Builder's call, settled here.)*
- Admin only, with a fresh sign-in code, and only into an **empty household**:
  no calendar entries, to-dos, shopping items, reminders or conversation
  messages, and no nodes other than the Person nodes created at setup.
  Anything else is refused with a clear message. Setup rows the target
  already has are wiped as part of the import.
- **Linking accounts to people:** after import, each `portal:` record of the
  target household (including the admin doing the restore) is re-pointed to
  the restored Person whose sign-in email matches, using the source
  `members.json`. If none match, it stays unlinked and is listed in the
  report. *(My call.)*
- Steps:
  1. **Check everything before writing anything:** the manifest exists and
     `complete` is set, `format_version` is supported, row counts and sha256
     values match, and document hashes match.
  2. **Rewrite the household:** document `r2_key`s are re-pointed under the
     target household's prefix, and the target's own `familyId` is kept.
  3. **Write rows in one Durable Object transaction per table batch**, by column
     name. Unknown columns (a newer source) are dropped and reported. Missing
     columns (an older source) take the column default. The import runs the
     DO's normal idempotent migrations first, so the target schema is
     current.
  4. **Documents:** upload each one, re-encrypted under the target household's
     active key.
  5. **Members:** create `portal:` records for each member who has no
     record yet. An email that already routes to a *different* household is
     reported and skipped, never moved.
  6. **Rebuild** the search indexes; recompute scheduler timers.
- **Failure handling:** if any step fails, roll back the household
  to empty: drop the imported rows, delete uploaded documents, delete the
  created `portal:` records. A failed restore never leaves a half-household.
- An import report: rows per table, documents restored, skipped members,
  dropped columns, things to redo (AI key, push, feed links, MCP tokens,
  Telegram pairing, email routing).

## Security

- Export and import are admin only, with a fresh sign-in code each time.
- The bundle holds decrypted documents and every member's private data. It
  is always passphrase-encrypted (above), and the export screen warns about
  what it contains.
- Nothing on the secrets list above ever enters a bundle. A test asserts
  that the exported bytes contain no token prefixes (`kinbrain_mob_`,
  `kinbrain_mcp_`), no `wrappedKey`, and no API key values.
- Treat imported data as untrusted: validate types and lengths, insert only
  known tables and columns, use parameters (never string-built SQL), and
  never follow paths inside the zip outside `documents/`.

## App UI

Household → **Backup**: "Download backup" and "Restore from backup" (the
restore button only shows when the household is empty), with the
fresh-code step, progress, and the import report. Flutter, under
`mobile/lib`.

## Testing

- Point in time: start an export, write, edit and delete rows between steps,
  and check that the bundle matches the snapshot moment exactly.
- A step that runs twice (simulated retry) gives the same bundle.
- Round trip: seed a household with every included table, all settings
  and some documents; export; import into an empty household; the two
  match table by table and setting by setting, and the documents match
  byte for byte.
- Secrets test (above). A truncated bundle is rejected. A bundle whose
  hash doesn't match is rejected. A restore that fails halfway is
  rolled back to empty.
- Older bundle: a bundle with a missing column imports with defaults.
- Manual: back up the real household and restore it into `npm run home`.

## Decisions

1. **Private data:** an admin's backup includes everything, including every
   member's private chats and personal-scope items. The export screen
   says so plainly and the admin confirms before downloading. The
   `audit_log` records the export. Members are not notified (decided against).
2. **Passphrase:** always required. The bundle is always encrypted (see
   Encryption); there is no unencrypted export.
3. **Job runner:** a hand-built step runner on a dedicated Cloudflare Queue,
   not Cloudflare Workflows. Progress lives in our own `backup_jobs` table
   behind a small `JobTransport` interface, so the runner can move off
   Cloudflare with the rest of the app (see Background jobs).
4. **Key derivation (found on dev, 2026-12-22):** Cloudflare Workers refuse
   PBKDF2 above 100,000 iterations, so backups use 100,000 (not the 600,000
   first designed) and the minimum passphrase is 16 characters instead of 12
   to make up for it. The count is in each file's header, so it can be raised
   later without breaking old backups.

## Left to the builder

- The streaming zip library (one with no native dependencies that runs in
  Workers).
- Whether `writer_state` (see Step tracking and retries) fits in the job
  row or needs a `backup_job_parts` table once the entry list grows. It is
  never held only in memory.
- Step sizes (rows per page, documents per step, bytes per multipart
  part; R2 parts must be at least 5 MiB except the last) and the snapshot
  copy time, all measured.
- The exact settings allow-list keys, from the constants in `KinbrainDO.ts`.
- The fresh-code flow, reusing `mobileAuth` OTP issuance.
