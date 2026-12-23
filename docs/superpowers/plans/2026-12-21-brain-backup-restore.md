# Brain Backup & Restore Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A household admin can download an encrypted, point-in-time `.kbk` backup of the whole household and restore it into an empty household, with the work done by background jobs on a dedicated queue.

**Architecture:** Pure, portable building blocks (format, serializable SHA-256/CRC32, store-only zip, `.kbk` cipher) live in `src/backup/` with no Cloudflare imports. Job state lives in new Durable Object tables (`backup_jobs`, `backup_job_entries`, `backup_job_objects`) driven by a step runner that only talks to a `JobTransport`; on Cloudflare that transport is the `kinbrain-jobs` queue. Steps run in the Worker's queue consumer and read only from `_bk_<job>_<table>` snapshot tables.

**Tech Stack:** TypeScript on Cloudflare Workers + Durable Objects (SQLite) + R2 + Queues, Hono routes, WebCrypto only (no new runtime dependencies), Vitest with `@cloudflare/vitest-plugin`, Node 22 `node:sqlite` for the converter, Flutter for the app screen.

**Spec:** `docs/superpowers/specs/2026-12-21-brain-backup-restore-design.md`

## Global Constraints

- No new npm runtime dependencies. Crypto is WebCrypto only; the zip writer/reader and SHA-256 are our own code (below).
- Format: `format: "kinbrain-backup"`, `format_version: 1`; encrypted wrapper `format: "kinbrain-backup-encrypted"`, `version: 1`.
- KDF `PBKDF2-SHA256`, `iterations: 600000`, 16-byte salt; cipher `AES-256-GCM`; `chunk_bytes: 65536`; nonce = `nonce_prefix` (7 bytes) ‖ chunk counter (uint32 BE) ‖ last-chunk flag (1 byte); additional data = the header bytes.
- Passphrase: at least 12 characters, never stored or logged. File key held between steps only wrapped under `BYOK_ENCRYPTION_KEY` (`encryptSecret` in `src/security/cryptoBox.ts`).
- Queue `kinbrain-jobs`, consumer `max_batch_size: 1`, `max_retries: 5`, `retry_delay: 30`, `dead_letter_queue: "kinbrain-jobs-dlq"`. Temporary-error retry delay `30 × 2^attempts` seconds.
- Watchdog: a `running` job whose `heartbeat_at` is over 10 minutes old has its current step re-sent; after 3 stalls it is `failed`.
- Finished `.kbk` kept 7 days at `_backups/<familyId>/<jobId>.kbk`; restore uploads at `_restore/<familyId>/<jobId>.kbk`, swept after 24 h.
- One active job (`uploading | snapshotting | running`) per household.
- Export and import: admin only (`session.role === "admin"`, error `ADMIN_ONLY`) plus a fresh 6-digit code.
- Imported data is untrusted: only `INCLUDED_TABLES` and target columns, parameterised SQL only, zip names must match `^(manifest\.json|settings\.json|members\.json|tables/[a-z_]+\.jsonl|documents/index\.jsonl|documents/[A-Za-z0-9_-]+/[^/\\]+)$`.
- Export screen copy, exactly: "This backup contains everything in the household, including every member's private chats and personal items. Keep it somewhere safe." Passphrase copy: "If you forget this passphrase, the backup cannot be opened."
- Plan deviations from the spec, all small: queue messages carry `familyId` (needed to reach the Durable Object); restore uploads are stored as `.kbk` (the spec says `.zip`, but they're encrypted); an `uploading` job status is added for restore uploads; zip entry records live in `backup_job_entries` (settles the spec's open `writer_state` question).

## Review Focus

1. **A table or setting added to the app later.** Expected: the build fails until someone classifies it as included or excluded, never a silent leak or a silent gap. Test: `backup-format.test.ts › every DO table and storage key is classified` (Task 1).
2. **A zip whose size is an exact multiple of 64 KiB, or an empty table.** Expected: the round trip still works (an empty final chunk with the last flag set; an empty `.jsonl` with `row_count: 0`). Tests in Tasks 4 and 7.
3. **The family keeps chatting while a backup runs, including deleting a document.** Expected: the bundle is exactly the click-time state, and the deleted document is listed as `status: "shredded"`. Test: `backup-export.test.ts › point in time` (Task 7).
4. **A restore by an admin whose email is already a member of another household, or a backup with members missing from the target.** Expected: that member is skipped and reported, never moved; the admin doing the restore stays signed in. Test: `backup-import.test.ts › members` (Task 11).
5. **The restore upload is abandoned halfway, or a second backup is started while one runs.** Expected: the second start is refused with 409; the abandoned upload is swept after 24 h and frees the slot. Tests in Tasks 8 and 9.

---

## File structure

| File | Responsibility |
|---|---|
| `src/backup/format.ts` | Constants (tables, settings allow-list, names), value codec, manifest/index types |
| `src/backup/sha256.ts` | Incremental SHA-256 whose state is plain JSON (survives between steps) |
| `src/backup/zip.ts` | Store-only zip writer with serializable state, CRC32, central-directory reader |
| `src/backup/cipher.ts` | `.kbk` header, passphrase wrap/unwrap, chunk seal/open, offsets, BYOK wrap of the file key |
| `src/backup/jobStore.ts` | Durable Object SQL for jobs, entries, objects, snapshots (takes `SqlStorage`) |
| `src/backup/transport.ts` | `JobTransport`, queue adapter, in-memory adapter for tests |
| `src/backup/runner.ts` | `runStep`, error classes, retry delays, queue and dead-letter handlers |
| `src/backup/exportSteps.ts` | The export step function |
| `src/backup/importSteps.ts` | The import verify and write step functions, rollback |
| `src/backup/routes.ts` | `registerBackupRoutes(api)`: `/api/mobile/backup/*` |
| `src/security/mobileAuth.ts` | Modified: export `issueOtp` / `consumeOtp` with a purpose |
| `src/KinbrainDO.ts` | Modified: thin `backup*` RPC methods, schema init, alarm hooks |
| `src/index.ts`, `src/env.ts` | Modified: route queue batches by name, `JOBS_QUEUE` binding |
| `wrangler.jsonc`, `wrangler.dev.local.jsonc`, `scripts/setup.mjs` | Modified: jobs queue + DLQ |
| `scripts/backup-sqlite.ts`, `package.json` | The `backup:sqlite` converter |
| `docs/backup-format.md` | The public format spec |
| `mobile/lib/screens/household/backup_screen.dart` (+ api, models, fake, test) | App screen |

---

### Task 1: Format constants and value codec

**Files:**
- Create: `src/backup/format.ts`
- Test: `test/backup-format.test.ts`

**Interfaces:**
- Produces:
  - `BACKUP_FORMAT = "kinbrain-backup"`, `BACKUP_FORMAT_VERSION = 1`
  - `INCLUDED_TABLES: readonly string[]`: the 28 tables in the spec, in that order
  - `EXCLUDED_TABLES: readonly string[]`: `mcp_tokens, calendar_feed_tokens, push_subscriptions, rate_limit_hits, active_turns, eval_turns, eval_outbox, backup_jobs, backup_job_entries, backup_job_objects`
  - `SETTINGS_ALLOW_LIST: readonly string[]` and `SETTINGS_DENY_LIST: readonly (string | RegExp)[]`: every Durable Object storage key, classified. Allow-list = household config, guard settings, custom icon, briefing settings, chat-cleared markers; deny = `r2_keyring`, `support_grant`, eval keys, `alarm_next_*`, `next_*`, `last_*`, `migrated_*`, `guard_warned_day`. Read the constants near `KinbrainDO.ts:683`.
  - `redactSetting(key: string, value: unknown): unknown`: for `household_ai_config`, keeps provider and model and drops the key fields; identity otherwise. `household_ai_config` is on the allow-list only through this.
  - `type SqlValue = string | number | null | ArrayBuffer`; `type JsonCell = string | number | null | { $base64: string }`
  - `encodeCell(v: SqlValue): JsonCell`, `decodeCell(j: unknown): SqlValue` (throws `TypeError` on anything else)
  - `interface BackupManifest { format; format_version; app_version; created_at; created_by; source_household_id; snapshot_at; tables: { name: string; columns: string[]; row_count: number; sha256: string }[]; documents: { count: number; total_bytes: number }; complete: true }`
  - `interface DocumentIndexEntry { doc_id: string; path: string | null; original_r2_key: string; mime_type: string | null; size_bytes: number; sha256: string | null; status: "ok" | "shredded" }`
  - `interface MemberRecord { email: string; role: "admin" | "member"; personId?: string; label?: string; status: string }`
  - `ZIP_NAME_PATTERN: RegExp` (the pattern in Global Constraints)

- [ ] **Step 1: Write the failing tests**

```ts
it("round-trips every cell type", () => {
  for (const v of ["a", "", 0, -1.5, 2 ** 53 - 1, null]) expect(decodeCell(encodeCell(v))).toEqual(v);
  const blob = new Uint8Array([0, 255, 7]).buffer;
  expect(encodeCell(blob)).toEqual({ $base64: "AP8H" });
  expect(new Uint8Array(decodeCell({ $base64: "AP8H" }) as ArrayBuffer)).toEqual(new Uint8Array([0, 255, 7]));
});
it("rejects non-cell JSON", () => {
  for (const bad of [true, [1], { x: 1 }, { $base64: 3 }]) expect(() => decodeCell(bad)).toThrow(TypeError);
});
it("every DO table and storage key is classified", async () => {
  // runInDurableObject on a household seeded through the app's own RPCs (config, guard, icon, AI key, briefing, a chat clear)
  // tables: SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE '%_fts%' AND name NOT LIKE '\_cf\_%' ESCAPE '\' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\_bk\_%' ESCAPE '\'
  // each is in exactly one of INCLUDED_TABLES / EXCLUDED_TABLES
  // keys: ctx.storage.list(); each is allow-listed or matched by SETTINGS_DENY_LIST
});
it("redacts the AI key but keeps provider and model", () => {
  const out = redactSetting("household_ai_config", { provider: "anthropic", model: "m", encryptedKey: "x", keyHint: "sk-…" }) as Record<string, unknown>;
  expect(out).toEqual({ provider: "anthropic", model: "m" });
});
it("zip names outside the layout are rejected", () => {
  for (const ok of ["manifest.json", "tables/nodes.jsonl", "documents/d_1/report.pdf"]) expect(ZIP_NAME_PATTERN.test(ok)).toBe(true);
  for (const bad of ["../x", "documents/a/../../x", "tables/Nodes.jsonl", "documents/a/b/c"]) expect(ZIP_NAME_PATTERN.test(bad)).toBe(false);
});
```

Check the real shape of `household_ai_config` in `KinbrainDO.ts` and use its field names in the redaction test.

- [ ] **Step 2: Run them and see them fail.** `npx vitest run test/backup-format.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement `src/backup/format.ts`.** Base64 by `btoa`/`atob` over bytes (no Node `Buffer`; this file is shared with the converter).
- [ ] **Step 4: Run the tests and see them pass.** Same command. Expected: PASS.
- [ ] **Step 5: Commit.** `git add src/backup/format.ts test/backup-format.test.ts && git commit -m "Backup: format constants, table and settings classification, value codec"`

---

### Task 2: Serializable SHA-256 and CRC32

**Files:**
- Create: `src/backup/sha256.ts`, `src/backup/zip.ts` (CRC32 only in this task)
- Test: `test/backup-hash.test.ts`

**Interfaces:**
- Produces:
  - `interface Sha256State { h: number[]; tail: string /* base64, < 64 bytes */; length: number }`
  - `sha256Init(): Sha256State`, `sha256Update(s: Sha256State, data: Uint8Array): Sha256State` (pure, returns a new state), `sha256Hex(s: Sha256State): string`
  - `crc32Update(crc: number, data: Uint8Array): number` (start with `0`; the result is the final CRC, an unsigned 32-bit number)

- [ ] **Step 1: Write the failing tests.**

```ts
it("matches WebCrypto across arbitrary splits and a JSON round trip", async () => {
  const data = crypto.getRandomValues(new Uint8Array(200_003));
  const expected = toHex(await crypto.subtle.digest("SHA-256", data));
  let s = sha256Init();
  for (const cut of [0, 1, 63, 64, 65, 1000, 65_536, 200_003]) { /* feed successive slices */ s = JSON.parse(JSON.stringify(s)); }
  expect(sha256Hex(s)).toBe(expected);
});
it("hashes empty input", () => expect(sha256Hex(sha256Init())).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"));
it("crc32 known values", () => {
  expect(crc32Update(0, new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  expect(crc32Update(crc32Update(0, enc("1234")), enc("56789"))).toBe(0xcbf43926);
});
```

- [ ] **Step 2: Run them and see them fail.** `npx vitest run test/backup-hash.test.ts`
- [ ] **Step 3: Implement.** SHA-256 per FIPS 180-4 with a 64-byte block loop; the state's `length` is the total number of bytes (≤ 2^53). CRC32 uses the standard reflected polynomial `0xEDB88320` with a lazily built table.
- [ ] **Step 4: Run them and see them pass.**
- [ ] **Step 5: Commit.** `git commit -m "Backup: incremental SHA-256 and CRC32 with serializable state"`

---

### Task 3: Store-only zip writer and reader

**Files:**
- Modify: `src/backup/zip.ts`
- Test: `test/backup-zip.test.ts`

**Interfaces:**
- Consumes: `crc32Update` (Task 2).
- Produces:
  - `interface ZipEntry { name: string; headerOffset: number; crc: number; size: number }`
  - `interface ZipWriterState { offset: number; open: ZipEntry | null }`: finished entries are **not** in the state; the caller stores each one returned by `zipEndEntry`.
  - `zipBeginEntry(s, name): { state; bytes: Uint8Array }`: local header, method 0 (stored), general-purpose flag bit 3 (data descriptor), UTF-8 flag bit 11, CRC and sizes 0, fixed DOS time `1980-01-01 00:00`.
  - `zipWriteData(s, data): { state; bytes: Uint8Array }`: returns `data` and updates the CRC, size and offset.
  - `zipEndEntry(s): { state; bytes: Uint8Array; entry: ZipEntry }`: data descriptor with signature `0x08074b50`.
  - `zipFinish(s, entries: ZipEntry[]): Uint8Array`: the central directory plus the end record.
  - `zipReadDirectory(tail: Uint8Array, totalSize: number): ZipEntry[]`: `tail` is the last `min(totalSize, 65_557 + directory size)` bytes; throws `ZipFormatError` on a bad signature.
  - `zipDataOffset(e: ZipEntry): number` = `e.headerOffset + 30 + utf8Length(e.name)` (our writer never writes extra fields; the reader checks this when it reads the local header).
  - `ZIP_MAX_BYTES = 0xffff_ffff`, `ZIP_MAX_ENTRIES = 0xffff`: going past either throws `ZipLimitError("Backup is larger than 4 GB")` / `("Backup has too many files")`.

- [ ] **Step 1: Write the failing tests.**
  - `"writes a zip that a standard reader opens"`: build `a.txt` (empty) and `tables/nodes.jsonl` (100 KB), with the state JSON round-tripped between every call. Unzip with `node:zlib`-free parsing: assert `zipReadDirectory` returns both entries with the right `crc` and `size`, and that the bytes at `zipDataOffset` equal the input.
  - `"is deterministic"`: the same inputs give byte-identical output twice.
  - `"refuses over the limits"`: an `offset` set near `ZIP_MAX_BYTES` throws `ZipLimitError`.
  - `"rejects garbage"`: `zipReadDirectory(new Uint8Array(100), 100)` throws `ZipFormatError`.
  - Also check with a real tool once, by hand, not in CI: write a fixture to a temp folder and run `tar -tf` (bsdtar on Windows reads zip) to list it.
- [ ] **Step 2: Run them and see them fail.** `npx vitest run test/backup-zip.test.ts`
- [ ] **Step 3: Implement** the functions above in `src/backup/zip.ts`, little-endian via `DataView`.
- [ ] **Step 4: Run them and see them pass.**
- [ ] **Step 5: Commit.** `git commit -m "Backup: store-only zip writer and directory reader"`

---

### Task 4: The `.kbk` cipher

**Files:**
- Create: `src/backup/cipher.ts`
- Test: `test/backup-cipher.test.ts`

**Interfaces:**
- Produces:
  - `KBK_CHUNK_BYTES = 65536`, `KBK_TAG_BYTES = 16`, `KBK_ITERATIONS = 600_000`, `MIN_PASSPHRASE_LENGTH = 12`
  - `interface KbkHeader { format: "kinbrain-backup-encrypted"; version: 1; kdf: "PBKDF2-SHA256"; iterations: number; salt: string; wrapped_file_key: string; cipher: "AES-256-GCM"; chunk_bytes: 65536; nonce_prefix: string }`
  - `interface OpenKbk { header: KbkHeader; headerBytes: Uint8Array /* the whole length-prefixed header, used as AD */; fileKey: Uint8Array }`
  - `createKbk(passphrase: string, iterations?: number): Promise<OpenKbk>`: random file key, salt and nonce prefix. The file key is sealed with AES-GCM under the PBKDF2 key, with a zero nonce (that key seals only this one value) and AD `"kinbrain-backup-file-key"`. `headerBytes` = uint32 BE length ‖ UTF-8 JSON.
  - `openKbk(passphrase: string, prefix: Uint8Array): Promise<OpenKbk>`: parses the length prefix and header from the first bytes and unwraps the key. Throws `WrongPassphraseError` on an AES-GCM failure and `KbkFormatError` on a bad header or an `iterations` value outside `[100_000, 10_000_000]` (stops a hostile header burning CPU).
  - `sealChunk(k: OpenKbk, index: number, plaintext: Uint8Array, last: boolean): Promise<Uint8Array>`; `openChunk(k, index, ciphertext, last): Promise<Uint8Array>` (throws `KbkFormatError("Backup file is damaged")`)
  - `chunkOffset(headerLength: number, index: number): number` = `headerLength + index × (65536 + 16)`
  - `chunkCount(totalSize: number, headerLength: number): number`: always ≥ 1, since the last chunk may be empty
  - `kbkFromParts(headerBytes: Uint8Array, fileKey: Uint8Array): OpenKbk`: rebuilds the open handle a step needs from the job's stored header and unwrapped key.
  - `wrapFileKeyForJob(env: KinbrainEnv, fileKey: Uint8Array): Promise<string>`, `unwrapFileKeyForJob(env, wrapped: string): Promise<Uint8Array>`: base64 through `encryptSecret`/`decryptSecret`. These two are the only exports that touch `env`; the converter never calls them.

- [ ] **Step 1: Write the failing tests** (use `iterations: 100_000` in tests to keep them quick, except one test that checks the default is 600 000):
  - `"round-trips a stream whose length is an exact multiple of 64 KiB"`: 2 × 65536 bytes → chunks 0 and 1 full and not last, chunk 2 empty and last; all three open.
  - `"wrong passphrase fails before any chunk"`: `openKbk("wrong passphrase!", prefix)` rejects with `WrongPassphraseError`.
  - `"detects truncation, reordering and tampering"`: opening the last chunk with `last=false` fails; swapping chunks 0 and 1 fails; flipping one byte of the header JSON makes every chunk fail.
  - `"a hostile iteration count is refused"`: a header with `iterations: 1e9` → `KbkFormatError`.
  - `"BYOK wrap round-trips"` (runs in the workers pool with the test `BYOK_ENCRYPTION_KEY`).
- [ ] **Step 2: Run them and see them fail.** `npx vitest run test/backup-cipher.test.ts`
- [ ] **Step 3: Implement** `src/backup/cipher.ts`.
- [ ] **Step 4: Run them and see them pass.**
- [ ] **Step 5: Commit.** `git commit -m "Backup: .kbk envelope encryption with chunked AES-GCM"`

---

### Task 5: Job store, snapshot and DO methods

**Files:**
- Create: `src/backup/jobStore.ts`
- Modify: `src/KinbrainDO.ts` (call `ensureBackupSchema` at the end of `initSchema`; add the RPC methods below)
- Test: `test/backup-jobs-do.test.ts`

**Interfaces:**
- Consumes: `INCLUDED_TABLES`, `SETTINGS_ALLOW_LIST`, `redactSetting`, `encodeCell` (Task 1).
- Produces (in `jobStore.ts`, each taking `sql: SqlStorage` first; each DO method `backupX` just calls `x`):
  - `type JobKind = "export" | "import"`; `type JobStatus = "uploading" | "snapshotting" | "running" | "ready" | "failed" | "expired"`
  - `interface ZipEntryRow extends ZipEntry { seq: number; sha256: string | null }`
  - `interface BackupJob { id: string; familyId: string; kind: JobKind; status: JobStatus; step: number; cursor: Record<string, unknown>; writerState: Record<string, unknown>; counts: Record<string, number>; attempts: number; stalls: number; heartbeatAt: number; wrappedFileKey: string | null; kbkHeader: string | null /* base64 headerBytes */; r2Key: string; createdBy: string; notifyRecipient: string; error: string | null; createdAt: number; snapshotAt: number | null; expiresAt: number | null }`
  - Tables: `backup_jobs` (one column per field; JSON columns as TEXT), `backup_job_entries(job_id, seq, name, header_offset, crc, size, sha256, PRIMARY KEY(job_id, seq))`, `backup_job_objects(job_id, kind TEXT /* 'r2' | 'portal_created' | 'portal_relinked' */, ref TEXT, detail TEXT)`.
  - `createJob(sql, input: { id; familyId; kind; status: "uploading" | "running"; r2Key; createdBy; notifyRecipient; wrappedFileKey?; kbkHeader? }, nowMs): BackupJob`: throws `JobBusyError` if another job is `uploading | snapshotting | running`.
  - `getJob(sql, id): BackupJob | null`
  - `finishStep(sql, id, step: number, out: { cursor; writerState; counts; entries?: ZipEntryRow[] }, nowMs): boolean`: in one `transactionSync`: `UPDATE … SET step = step + 1, attempts = 0, heartbeat_at = ? … WHERE id = ? AND step = ? AND status = 'running'`. It inserts `entries` only if a row changed (`INSERT OR REPLACE`, so a replay can't duplicate them), and returns whether a row changed.
  - `recordFailedAttempt(sql, id): number` (returns the new `attempts`)
  - `markFailed(sql, id, reason): void`, `markReady(sql, id, expiresAt): void` (both clear `wrapped_file_key`)
  - `takeSnapshot(sql, storage: DurableObjectStorage, jobId): number`: `transactionSync`: for each `INCLUDED_TABLES`, `CREATE TABLE "_bk_<jobId>_<t>" AS SELECT rowid AS _rowid, * FROM "<t>"`, plus `_bk_<jobId>_settings(key, value)` with the allow-listed, redacted storage values as JSON. Sets `snapshot_at` and returns it. Job ids match `^bk_[a-z0-9]{12}$`, validated before any name is built.
  - `readSnapshotPage(sql, jobId, table, afterRowid: number, limit: number): { columns: string[]; rows: { rowid: number; cells: JsonCell[] }[] }`: `table` must be in `INCLUDED_TABLES` or be `"settings"`.
  - `dropSnapshot(sql, jobId): void`; `listSnapshotJobIds(sql): string[]` (from `sqlite_master` names `_bk_%`)
  - `listEntries(sql, jobId): ZipEntryRow[]`; `addObject(sql, jobId, kind, ref, detail?)`, `listObjects(sql, jobId)`
- DO RPC methods on `KinbrainDO`: `backupCreateJob`, `backupGetJob`, `backupFinishStep`, `backupRecordFailedAttempt`, `backupMarkFailed`, `backupMarkReady`, `backupTakeSnapshot`, `backupReadSnapshotPage`, `backupDropSnapshot`, `backupListEntries`, `backupAddObject`, `backupListObjects`.

- [ ] **Step 1: Write the failing tests** (`runInDurableObject` or the stub, as in `test/shopping-do.test.ts`):
  - `"snapshot is the click-time state"`: seed to-dos A and B; snapshot; then update A, delete B, add C through normal DO RPCs; `readSnapshotPage("todos")` returns the original A and B, not C.
  - `"finishStep only advances once"`: two calls with `step: 0` → `[true, false]`; `step` is 1; entries passed to the second call aren't stored.
  - `"one active job per household"`: a second `createJob` while one is `running` → `JobBusyError`; after `markReady`, a new one succeeds.
  - `"refuses unknown tables and bad job ids"`: `readSnapshotPage(id, "mcp_tokens", …)` throws; `takeSnapshot(sql, s, "x; DROP")` throws.
  - `"settings snapshot redacts and filters"`: seed an AI key and `r2_keyring`; the settings snapshot has the provider, but not the key and not `r2_keyring`.
  - `"dropSnapshot removes every _bk_ table"`.
- [ ] **Step 2: Run them and see them fail.** `npx vitest run test/backup-jobs-do.test.ts`
- [ ] **Step 3: Implement** `jobStore.ts` and the RPC wrappers.
- [ ] **Step 4: Run them and see them pass.** Then run `npx vitest run` to check that the schema change breaks nothing else.
- [ ] **Step 5: Commit.** `git commit -m "Backup: job store, point-in-time snapshot tables and DO methods"`

---

### Task 6: Transport, runner and queue wiring

**Files:**
- Create: `src/backup/transport.ts`, `src/backup/runner.ts`
- Modify: `src/index.ts` (the `queue` export), `src/env.ts` (`JOBS_QUEUE?: Queue<JobMessage>`), `wrangler.jsonc`, `wrangler.dev.local.jsonc`, `scripts/setup.mjs`
- Test: `test/backup-runner.test.ts`

**Interfaces:**
- Consumes: the DO methods (Task 5); `unwrapFileKeyForJob` and `kbkFromParts` (Task 4), used to build `StepContext.kbk`.
- Produces:
  - `interface JobMessage { familyId: string; jobId: string; step: number }`
  - `interface JobTransport { send(msg: JobMessage, opts?: { delaySeconds?: number }): Promise<void> }`
  - `queueTransport(q: Queue<JobMessage>): JobTransport`; `class MemoryTransport implements JobTransport { sent: { msg: JobMessage; delaySeconds?: number }[]; next(): JobMessage | undefined }`
  - `class PermanentJobError extends Error {}` (also the base class of `WrongPassphraseError`, `KbkFormatError`, `ZipFormatError` and `ZipLimitError`: change those in Tasks 3–4 to extend it)
  - `interface StepContext { env: KinbrainEnv; familyId: string; job: BackupJob; kbk: OpenKbk; stub: DurableObjectStub<KinbrainDO> }`
  - `interface StepResult { cursor; writerState; counts; entries?: ZipEntryRow[]; done: boolean }`
  - `type StepWork = (ctx: StepContext) => Promise<StepResult>`
  - `runStep(env, transport, msg: JobMessage, work: Record<JobKind, StepWork>, hooks: { onDone(ctx): Promise<void>; onFailed(ctx | null, reason: string): Promise<void> }): Promise<"skipped" | "advanced" | "done" | "failed">`. The order: step check → work → `backupFinishStep` → if it returns `false`, stop (`"skipped"`) → `done` ? `onDone` : `transport.send(step + 1)`. A `PermanentJobError` → `backupMarkFailed` + `onFailed`, and it returns `"failed"` without rethrowing. Any other error → `backupRecordFailedAttempt`, then rethrow.
  - `retryDelaySeconds(attempts: number): number` = `30 * 2 ** Math.min(attempts, 4)`
  - `handleJobsBatch(batch: MessageBatch<JobMessage>, env): Promise<void>`: per message, a thrown error → `msg.retry({ delaySeconds: retryDelaySeconds(attempts) })`; otherwise `msg.ack()`.
  - `handleJobsDeadLetter(batch, env)`: `backupMarkFailed(jobId, "Stopped after repeated errors")` + `onFailed`, then ack.
  - `queueKind(name: string): "incoming" | "jobs" | "jobs-dlq"`: contains `-jobs-dlq` → `jobs-dlq`; contains `-jobs` → `jobs`; else `incoming`. The `queue` export in `src/index.ts` dispatches on `batch.queue`.
- Config: producers `{ queue: "kinbrain-jobs", binding: "JOBS_QUEUE" }`; consumers as in Global Constraints, plus a consumer for `kinbrain-jobs-dlq` with `max_retries: 0`. Dev: `kinbrain-jobs-dev` / `kinbrain-jobs-dlq-dev`. `scripts/setup.mjs` creates both queues and writes the same config. `scripts/home-setup.mjs` copies the queues from `wrangler.jsonc`; confirm that and change nothing else.

- [ ] **Step 1: Write the failing tests** with `MemoryTransport` and a fake `work`:
  - `"duplicate and replayed messages do the work once"`: deliver step 0 twice → the work counter is 1 and exactly one message has `step: 1`.
  - `"crash after saving but before sending"`: work succeeds, `finishStep` succeeds, `transport.send` throws once. Redelivering step 0 skips the work and sends step 1.
  - `"a permanent error fails the job at once"`: work throws `WrongPassphraseError` → the job is `failed` with the reason, `onFailed` is called, nothing is sent.
  - `"temporary errors retry with backoff"`: `retryDelaySeconds` for 0..5 gives `[30, 60, 120, 240, 480, 480]`; `handleJobsBatch` calls `msg.retry` with 30, then 60.
  - `"routes batches by queue name"`: `queueKind` for `kinbrain-incoming`, `kinbrain-jobs`, `kinbrain-jobs-dlq`, `kinbrain-jobs-dev`, `kinbrain-jobs-dlq-dev`.
- [ ] **Step 2: Run them and see them fail.** `npx vitest run test/backup-runner.test.ts`
- [ ] **Step 3: Implement** the runner, the transport and the config changes.
- [ ] **Step 4: Run them and see them pass,** then `npm run typecheck` (confirms `worker-configuration.d.ts` and `env.ts` agree) and `npx vitest run`.
- [ ] **Step 5: Commit.** `git commit -m "Backup: step runner, job transport and kinbrain-jobs queue"`

---

### Task 7: Export steps

**Files:**
- Create: `src/backup/exportSteps.ts`
- Test: `test/backup-export.test.ts`, `test/helpers/backupFixtures.ts` (seeds every included table, a few settings and two documents through real DO RPCs and `putEncryptedHouseholdObject`; drains a `MemoryTransport` to completion)

**Interfaces:**
- Consumes: Tasks 1–6; `getEncryptedHouseholdObject` (`src/security/r2Vault.ts`).
- Produces:
  - `exportStep: StepWork`
  - `EXPORT_PART_TARGET_BYTES = 8 * 1024 * 1024` (a step keeps adding rows or documents until its plaintext buffer passes this or the source ends; then it seals every full chunk and carries the remainder, under 64 KiB, as base64 in `writerState.carry`), `EXPORT_PAGE_ROWS = 500`.
  - Cursor phases in order: `{ phase: "tables", table: number, afterRowid: number }` → `"settings"` → `"members"` → `{ phase: "documents", index: number }` → `"index"` → `"manifest"` → done. Members come from `writerState.membersJson`, which the route captures (Task 8).
  - `writerState`: `{ zip: ZipWriterState; chunkIndex: number; carry: string; uploadId: string; parts: { partNumber: number; etag: string }[]; tableHash: Sha256State | null; tableRows: number; docTotals: { count; bytes } }`
  - R2: `MEDIA_BUCKET.createMultipartUpload(r2Key)` on step 0; part number = step + 1; `resumeMultipartUpload(r2Key, uploadId).uploadPart`. The first part starts with the header bytes. The final step seals the last chunk (`last = true`, possibly empty) and calls `complete(parts)`.
  - Documents: the list is snapshot `nodes` rows with `type = 'Document'` and a string `props.r2_key`, in rowid order. A `missing` or `forbidden` vault read → index `status: "shredded"`, `path: null`, `sha256: null`.
  - `manifest.json` is the last zip entry; `app_version` comes from `package.json` `version` (import it as JSON).

- [ ] **Step 1: Write the failing tests:**
  - `"round trip at the zip level"`: seed, export to completion, and decrypt the R2 object with `openKbk` and `openChunk`. Assert: every `INCLUDED_TABLES` entry exists; `row_count` and `sha256` per table match a re-hash of its JSONL; an empty table has `row_count: 0`; document bytes match the originals; `manifest.json` is the last entry and has `complete: true`.
  - `"point in time"`: start an export; after step 1, edit a to-do, delete a to-do, add a shopping item and shred one document; drain. The bundle equals the click-time state, and the shredded document is `status: "shredded"`.
  - `"a step that runs twice gives the same bundle"`: run export A normally; run export B on an identical seed, delivering each message twice; the decrypted zips are byte-identical apart from `created_at` and the job id. Fix the clock and the ids in the test to make that exact.
  - `"secrets never leave"`: seed a mobile session, an MCP token, a feed token, a push subscription and an AI key. The decrypted zip contains no `kinbrain_mob_`, no `kinbrain_mcp_`, no `wrappedKey`, no AI key value and no feed token.
  - `"large table spans parts"`: 30 000 conversation messages give more than one part, and every part except the last is ≥ 5 MiB.
- [ ] **Step 2: Run them and see them fail.** `npx vitest run test/backup-export.test.ts`
- [ ] **Step 3: Implement** `exportStep`.
- [ ] **Step 4: Run them and see them pass.**
- [ ] **Step 5: Commit.** `git commit -m "Backup: export steps with multipart upload and point-in-time reads"`

---

### Task 8: Fresh code, export routes, notifications and audit

**Files:**
- Modify: `src/security/mobileAuth.ts` (extract the OTP issue/consume logic out of `/request-code` and `/verify-code`, which then call it, unchanged in behaviour)
- Create: `src/backup/routes.ts`
- Modify: `src/portal/routes.ts` (call `registerBackupRoutes(api, options)` beside `registerFamilyChatRoutes`)
- Test: `test/backup-routes.test.ts`

**Interfaces:**
- Produces:
  - `issueOtp(env, input: { email: string; purpose: "signin" | "backup"; sender: EmailSender; nowMs: number }): Promise<void>`: KV key `${purpose === "signin" ? MOBILE_OTP_PREFIX : "backup_otp:"}${emailHash}`, with the same rate limits.
  - `consumeOtp(env, input: { email; code; purpose; nowMs }): Promise<"ok" | "invalid" | "expired" | "locked">`
  - Routes (all: session required, admin only):
    - `POST /backup/code` → sends a `backup` code to the session email → `{ ok: true }`
    - `POST /backup/export { code, passphrase }` → 400 if the passphrase is under 12 characters; 401 on a bad code; 409 `"A backup or restore is already running."`. Then: `createKbk`, `backupCreateJob` (`id = "bk_" + 12 random [a-z0-9]`, `r2Key = _backups/<familyId>/<id>.kbk`, `notifyRecipient = session.personId ?? "portal:" + email`), `backupTakeSnapshot`, store `membersJson` from `listPortalUsers(env, familyId)` mapped to `MemberRecord`, `recordAudit(email, "backup.export.start", id, JSON.stringify({ snapshotAt }))`, `JOBS_QUEUE.send({ familyId, jobId, step: 0 })` → `202 { jobId }`.
    - `GET /backup/jobs/:id` → `{ id, kind, status, counts, error, snapshotAt, expiresAt, report? }`; 404 for another household's id.
    - `GET /backup/jobs/:id/download` → streams the R2 object with `Content-Disposition: attachment; filename="kinbrain-backup-<familyId>-<YYYYMMDD-HHmm>.kbk"`, honours `Range` (206 with `Content-Range`), 409 unless `ready`.
    - `DELETE /backup/jobs/:id` → deletes the R2 object, sets `expired`.
  - `onDone` for export (registered in the runner's hooks): `backupMarkReady(expiresAt = now + 7 days)`, drop the snapshot, `recordAudit(createdBy, "backup.export.ready", id, counts)`, then a chat message to `notifyRecipient` ("Your backup is ready to download. It will be deleted in 7 days.") through the same `recordMessage` + `sendPushToRecipient` path as `fireDueReminders` (`KinbrainDO.ts:6787`). Add a DO method `backupNotify(recipient, text)` for this.
  - `onFailed`: drop the snapshot, abort the multipart upload, and send a chat message: "Your backup didn't finish: <reason>."

- [ ] **Step 1: Write the failing tests** (use `signInMobile` from `test/helpers/mobileSession.ts`):
  - `"members can't back up"`: a member session → 403 on `/backup/code` and `/backup/export`.
  - `"needs a fresh code, not the sign-in code"`: a sign-in OTP value is rejected for export; a `backup` code is accepted once and fails a second time.
  - `"short passphrase refused"`: 11 characters → 400, and no job is created.
  - `"second start refused"`: 409 while one is running.
  - `"download supports resume"`: after completion, `Range: bytes=10-` returns 206 and the tail bytes; the full GET's bytes open with `openKbk`.
  - `"other households can't see the job"`: 404.
  - `"admin is told when it's ready"`: the chat history for the admin contains the ready message; `audit_log` has `backup.export.start` and `backup.export.ready`.
  - Existing sign-in tests (`test/mobile-auth*.test.ts`, `test/console-signin-codes.test.ts`) still pass unchanged.
- [ ] **Step 2: Run them and see them fail.** `npx vitest run test/backup-routes.test.ts`
- [ ] **Step 3: Implement** the OTP refactor, the routes and the hooks.
- [ ] **Step 4: Run them and see them pass,** then `npx vitest run`.
- [ ] **Step 5: Commit.** `git commit -m "Backup: export API with fresh-code check, resumable download, chat notice and audit"`

---

### Task 9: Watchdog, sweeps and wipe

**Files:**
- Modify: `src/KinbrainDO.ts` (`syncNextAlarm` and `alarm`), `src/backup/jobStore.ts`, `src/portal/routes.ts` (`/security/wipe-household`)
- Test: `test/backup-watchdog.test.ts`

**Interfaces:**
- Produces:
  - Storage key `alarm_next_backup_sweep_ms` (add it to `SETTINGS_DENY_LIST`). `syncNextAlarm` includes it while any job is active (heartbeat + 10 min) and once a day otherwise.
  - `listStalledJobs(sql, nowMs): BackupJob[]` (`running`, `heartbeat_at < now - 600_000`); `bumpStall(sql, id): number`.
  - In `alarm()`: each stalled job gets `stalls + 1`. At 3 stalls it is `failed` with "Stopped responding". Otherwise the DO sends `{ familyId, jobId, step }` on `env.JOBS_QUEUE`. It uses the job's `familyId` column (Task 5).
  - The daily sweep: drop `_bk_` tables whose job is not active; delete R2 objects for `ready` jobs past `expires_at` (→ `expired`); expire `uploading` jobs older than 24 h (abort the multipart upload, `failed` "Upload not finished").
  - The wipe route also deletes every R2 object under `_backups/<familyId>/` and `_restore/<familyId>/`.

- [ ] **Step 1: Write the failing tests:**
  - `"a lost message is re-sent"`: a running job with an 11-minute-old heartbeat → after `runDurableObjectAlarm`, a message for its current step is on the queue (spy on `env.JOBS_QUEUE.send`) and `stalls` is 1.
  - `"three stalls fail the job"`.
  - `"expired backups and abandoned uploads are cleaned up"`: with the clock moved forward, the R2 objects are gone, the statuses are `expired` / `failed`, and a new job can start.
  - `"left-over snapshot tables are dropped"`.
  - `"wipe removes backups"`.
  - The existing alarm tests (`briefing-*`, `reminders*`, `tidy-queue-*`) still pass.
- [ ] **Step 2: Run them and see them fail.** `npx vitest run test/backup-watchdog.test.ts`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them and see them pass,** then `npx vitest run`.
- [ ] **Step 5: Commit.** `git commit -m "Backup: watchdog for stalled jobs, daily sweep, wipe removes backups"`

---

### Task 10: Restore upload and verify pass

**Files:**
- Create: `src/backup/importSteps.ts` (the verify half)
- Modify: `src/backup/routes.ts`
- Test: `test/backup-import-verify.test.ts`

**Interfaces:**
- Produces:
  - Routes (admin only):
    - `POST /backup/uploads` → 409 if busy, or `{ error: "Restore only works into an empty household." }` 409 if the household isn't empty (`isHouseholdEmptyForRestore`, below). Creates an `import` job with `status: "uploading"`, `r2Key = _restore/<familyId>/<id>.kbk` and an R2 multipart upload → `{ jobId, partBytes: 8388608 }`.
    - `PUT /backup/uploads/:id/parts/:n` (raw body, 1 ≤ n ≤ 10 000, ≤ 8 MiB except the last) → `{ etag }`; the part is recorded in `writerState.parts`.
    - `POST /backup/uploads/:id/complete` → completes the R2 upload.
    - `POST /backup/import { jobId, code, passphrase }` → fresh code; reads the first 64 KiB of the object; `openKbk` (a wrong passphrase → 400 `"That passphrase doesn't open this backup."`, and the job stays `uploading` so a retry can work); stores `wrappedFileKey` and `kbkHeader`; sets `running`; sends step 0 → `202 { jobId }`.
  - `isHouseholdEmptyForRestore(sql): { empty: boolean; reason?: string }` (in `jobStore.ts`, DO RPC `backupIsEmptyForRestore`): zero rows in `calendar_events, todos, shopping_items, reminders, conversation_messages`, and every node is `type = 'Person'`.
  - `importStep: StepWork`. Its verify phases:
    - `{ phase: "directory" }`: decrypt the final chunk(s), `zipReadDirectory`, check every name against `ZIP_NAME_PATTERN`, require `manifest.json`, store the entries in `backup_job_entries`.
    - `{ phase: "verify", entry: number, offset: number }`: stream each entry's bytes (range-read ciphertext chunks with `MEDIA_BUCKET.get(key, { range })`, `openChunk`), checking CRCs. For `tables/*.jsonl` also SHA-256 and the line count against the manifest, and `decodeCell` on every cell. For documents, SHA-256 against `documents/index.jsonl`. Then manifest checks: `format`, `format_version <= 1`, `complete === true`, every manifest table present. Any mismatch → `PermanentJobError` with a plain reason ("Backup is incomplete", "Backup was made by a newer version of Kinbrain", "Backup file is damaged (tables/todos.jsonl)").
  - `IMPORT_READ_BYTES = 8 * 1024 * 1024` per step.

- [ ] **Step 1: Write the failing tests** (build bundles with the Task 7 export, then corrupt them):
  - `"a truncated bundle is rejected"`: drop the last 100 KB → the job is `failed` with "Backup is incomplete", and nothing is written.
  - `"a hash mismatch is rejected"`: re-encrypt a bundle with one row changed but the manifest left alone → `failed` naming that table.
  - `"wrong passphrase is refused at the click"`: 400; the job is still `uploading`.
  - `"a newer format is refused"`: `format_version: 2`.
  - `"path tricks are refused"`: a hand-built bundle with entry `documents/../../x` → `failed`.
  - `"a non-empty household can't start a restore"`: 409 with the empty-household message.
- [ ] **Step 2: Run them and see them fail.** `npx vitest run test/backup-import-verify.test.ts`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them and see them pass.**
- [ ] **Step 5: Commit.** `git commit -m "Backup: chunked restore upload and verify-before-write pass"`

---

### Task 11: Restore write pass, members and rollback

**Files:**
- Modify: `src/backup/importSteps.ts`, `src/backup/jobStore.ts`, `src/KinbrainDO.ts`
- Test: `test/backup-import.test.ts`

**Interfaces:**
- Produces:
  - Write phases, after verify:
    - `{ phase: "prepare" }`: re-check `isHouseholdEmptyForRestore`; snapshot the target's current rows (the setup Person nodes and anything else) into `_bk_<job>_*` with `backupTakeSnapshot` (this is what rollback restores); then delete all rows of `INCLUDED_TABLES`.
    - `{ phase: "rows", entry, offset }`: complete JSONL lines only (the partial tail is carried by `offset`), inserted through the DO RPC `backupInsertRows(jobId, table, columns, rows: JsonCell[][])`. That method, in one `transactionSync`, reads `PRAGMA table_info`, drops unknown columns (adding them to `counts["dropped:<table>.<col>"]`), omits missing columns (their default applies) and inserts with `?` parameters only. The FTS triggers fill `nodes_fts`.
    - `{ phase: "documents", index }`: for each `status: "ok"` entry, `newKey = <targetFamilyId>/` + the original key after its first `/`; `putEncryptedHouseholdObject`; `backupAddObject(job, "r2", newKey)`; update that node's `props.r2_key` and `props.dek_version` through the DO RPC `backupRepointDocument(docId, newKey, dekVersion)`.
    - `{ phase: "settings" }`: write allow-listed keys from `settings.json` (filter them again with `SETTINGS_ALLOW_LIST`). `household_ai_config` is written only if the target has none. The target's `familyId` is never overwritten.
    - `{ phase: "members" }`: for each source member: same household → set `personId` from the source record (`portal_relinked`, saving the old value in `detail`); a different household → skip and report; none → `putPortalUser` (`portal_created`). The admin running the restore is always kept, and only relinked.
    - `{ phase: "finish" }`: recompute timers (the existing scheduling methods, then `syncNextAlarm`), drop the snapshot, delete the `_restore/` object, `markReady`, audit `backup.import.done`, and a chat notice with the report.
  - `job.counts` becomes the report: rows per table, documents restored, `skipped_members: string[]`, dropped columns, plus the fixed list "Re-enter the AI key; turn on notifications again on each device; make new calendar feed links and MCP tokens; pair Telegram again; check email forwarding."
  - `rollbackImport(ctx)` runs from `onFailed` when `kind === "import"` and the job reached `prepare`: delete all rows of `INCLUDED_TABLES`, copy them back from `_bk_<job>_*`, delete the `r2` objects, delete `portal_created` records, restore `portal_relinked` `personId`s, drop the snapshot and the `_restore/` object.

- [ ] **Step 1: Write the failing tests:**
  - `"round trip"`: household A seeded with every table, settings and documents → export → import into a fresh household B. B equals A table by table (compare rows by primary key, ignoring `props.r2_key`/`dek_version` on documents, which must point under B's prefix); the allow-listed settings are equal; each document decrypts in B to the original bytes; a `search_brain`-style FTS query in B finds a seeded node.
  - `"an older bundle fills defaults"`: remove a column from one table's JSONL and the manifest (re-hash and re-encrypt) → the import succeeds and the column has its default.
  - `"a newer bundle drops unknown columns and reports them"`.
  - `"a restore that fails halfway rolls back to empty"`: make `putEncryptedHouseholdObject` throw a `PermanentJobError` on the second document. B ends up with exactly its pre-restore setup Person nodes, no new R2 objects, and no new portal records.
  - `"members"`: source members are admin `a@x` (also the restoring admin), member `b@x` (no record in B) and member `c@x` (an existing member of household C). After the restore, `a@x` is relinked to the source `personId` and still signed in, `b@x` is created, and `c@x` is untouched and listed in `skipped_members`.
  - `"the AI key isn't restored, and the report says so"`.
- [ ] **Step 2: Run them and see them fail.** `npx vitest run test/backup-import.test.ts`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them and see them pass,** then `npx vitest run` and `npm run typecheck`.
- [ ] **Step 5: Commit.** `git commit -m "Backup: restore write pass, member relinking and roll-back on failure"`

---

### Task 12: Converter and format doc

**Files:**
- Create: `scripts/backup-sqlite.ts`, `docs/backup-format.md`, `evals/backup-sqlite.test.ts`. That folder is the Node test pool, so the test runs under `npm run test:evals`; if that feels wrong, add `"scripts/**/*.test.ts"` to `vitest.node.config.ts` and put the test there.
- Modify: `package.json` (`"backup:sqlite": "tsx scripts/backup-sqlite.ts"`), `README.md` (one line under backups)

**Interfaces:**
- Consumes: `openKbk`, `openChunk`, `chunkCount`, `chunkOffset` (Task 4); `zipReadDirectory`, `zipDataOffset` (Task 3); `decodeCell`, the manifest types (Task 1). The converter must not import anything that pulls in Workers types.
- Produces: `convertBackup(input: { file: string; passphrase: string; outDir: string }): Promise<{ sqlitePath: string; documentsDir: string }>`. It writes `<outDir>/<name>.sqlite`, with one table per manifest table (columns from the manifest, all untyped) and the rows decoded (BLOBs as BLOBs), and writes `<outDir>/documents/<doc-id>/<filename>`. It refuses names failing `ZIP_NAME_PATTERN`. The CLI `npm run backup:sqlite <file.kbk> [outDir]` prompts for the passphrase with no echo (`node:readline` with muted output).
- `docs/backup-format.md` documents: the file layout; the `.kbk` header fields; the KDF; the key wrap (zero nonce, AD `"kinbrain-backup-file-key"`); the chunk nonce and AD; the empty final chunk rule; the store-only zip with data descriptors; the JSONL cell mapping including `$base64`; the manifest fields; the document index; and what is left out. A worked example decrypts a test vector with about 30 lines of Python `cryptography`, so a reader can check their own decoder.

- [ ] **Step 1: Write the failing test.** Build a `.kbk` in-process from fixed rows with Tasks 1–4 (no Worker needed), run `convertBackup`, open the result with `node:sqlite` `DatabaseSync`, and assert the row counts, one BLOB value and one document's bytes.
- [ ] **Step 2: Run it and see it fail.** `npx vitest run --config vitest.node.config.ts`
- [ ] **Step 3: Implement** the converter, the script entry and the doc.
- [ ] **Step 4: Run it and see it pass.** Then, by hand: `npm run backup:sqlite <a .kbk from Task 7's test output>` opens with the passphrase and gives a `.sqlite` that `sqlite3` or DB Browser opens.
- [ ] **Step 5: Commit.** `git commit -m "Backup: format documentation and backup:sqlite converter"`

---

### Task 13: App screen

**Files:**
- Create: `mobile/lib/screens/household/backup_screen.dart`, `mobile/test/household_backup_test.dart`
- Modify: `mobile/lib/net/admin_api.dart`, `mobile/lib/net/admin_models.dart`, `mobile/test/fake_admin_api.dart`, `mobile/lib/screens/household/household_screen.dart` (a "Backup" row, admins only)

**Interfaces:**
- Consumes: the routes from Tasks 8 and 10.
- Produces: on `AdminApi`: `requestBackupCode()`, `startExport(code, passphrase) → String jobId`, `getBackupJob(id) → BackupJob`, `downloadBackupUrl(id)` (plus the auth header the existing download paths use), `deleteBackup(id)`, `startRestoreUpload() → (jobId, partBytes)`, `uploadRestorePart(jobId, n, bytes) → etag`, `completeRestoreUpload(jobId)`, `startImport(jobId, code, passphrase)`. `BackupJob` model fields: `id, kind, status, counts, error, snapshotAt, expiresAt, report`.
- Screen behaviour:
  - Download: the warning copy from Global Constraints, a required tick box, the passphrase twice (≥ 12 characters, must match) with the forgotten-passphrase copy, then the code step. After that, progress (poll `getBackupJob` every 3 s) and a Download button when `ready`, with "Deleted on <date>".
  - Restore: shown only when the household is empty. Pick a file, upload it in `partBytes` parts with progress, then passphrase, code, progress, and the report.
  - A wrong passphrase on restore shows the server's message and lets the admin try again without re-uploading.

- [ ] **Step 1: Write the failing widget tests** against `FakeAdminApi`:
  - `"download needs the warning ticked and matching 12+ character passphrases"`
  - `"shows Download when the job is ready"`
  - `"restore is hidden in a household with data"`
  - `"wrong restore passphrase can be retried without re-uploading"` (the upload is called once)
  - `"members don't see Backup"`
- [ ] **Step 2: Run them and see them fail.** `cd mobile && flutter test test/household_backup_test.dart`
- [ ] **Step 3: Implement** the API methods, models, fake and screen, following `security_screen.dart` for layout and the code step.
- [ ] **Step 4: Run them and see them pass,** then `flutter test` and `flutter analyze`.
- [ ] **Step 5: Commit.** `git commit -m "App: Household → Backup screen for download and restore"`

---

### Task 14: End-to-end check against a real household

No new code unless something breaks.

- [ ] **Step 1:** `npm run typecheck && npx vitest run && npm run test:evals && (cd mobile && flutter test)`. Expected: all green.
- [ ] **Step 2:** In `npm run home`, sign in as admin and use the app to download a backup. Run `npm run backup:sqlite` on it and spot-check a few tables.
- [ ] **Step 3:** Run `npm run home:setup` into a second, empty data folder, restore the backup there, and check the calendar, to-dos, a document and chat history in the app.
- [ ] **Step 4:** Measure and write down in the spec's "Left to the builder" section: the snapshot copy time, the step duration, and peak memory for the seeded 30 000-message household. Adjust `EXPORT_PART_TARGET_BYTES` / `IMPORT_READ_BYTES` if a step comes near 30 s CPU or 100 MB.
- [ ] **Step 5: Commit** the measurements. `git commit -m "Backup: record measured step sizes"`
