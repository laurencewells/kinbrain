# Kinbrain backup format (`.kbk`)

A household backup is one file ending in `.kbk`. This page describes it exactly, so you can open a backup without Kinbrain. If you just want your data in a database, run the converter (below); if you want to write your own reader, the sections after it are the specification, and a worked Python example checks your decoder against a test vector.

## Open a backup with the converter

```
npm run backup:sqlite <file.kbk> [outDir]
```

It asks for the passphrase (nothing is echoed) and writes `<outDir>/<file name>.sqlite` (one table per backed-up table, columns untyped, BLOBs as BLOBs) and `<outDir>/documents/<folder>/<filename>` for every stored document. `outDir` defaults to the folder holding the `.kbk`. It needs Node 22.13 or newer, runs entirely on your machine, refuses to overwrite an existing `.sqlite`, and exits with a non-zero status and a plain message on a wrong passphrase or a damaged file. Documents that were deleted after the snapshot but before their turn to be copied are listed in the index as shredded and are not in the output. A document folder or file name that Windows cannot hold is written under a safe name: each of `: < > " | ? *` and control characters becomes `_`, trailing dots and spaces are dropped (a name left empty becomes `document`), and a Windows device name (`CON`, `PRN`, `AUX`, `NUL`, `COM1`-`COM9`, `LPT1`-`LPT9`, with or without an extension) gets a `_` in front, so `con.txt` becomes `_con.txt`. If that name is already taken in the folder (names are compared ignoring upper and lower case, so `A.txt` and `a.txt` become `A.txt` and `a-2.txt`), `-2`, `-3` and so on are added before the extension. Each rename is printed on standard error. The converter never overwrites a file: if a document file already exists it stops with an error asking for an empty output folder. If the conversion fails part-way, the `.sqlite` file and the documents this run wrote are removed, and nothing else is touched.

## Layers

```
.kbk file  =  header  ||  sealed chunk 0  ||  sealed chunk 1  ||  ...  ||  last sealed chunk
decrypts to a store-only zip (the "bundle"):
    tables/<table>.jsonl   settings.json   members.json
    documents/<folder>/<filename>   documents/index.jsonl   manifest.json
```

All integers in the header framing are big-endian. All text is UTF-8.

## The `.kbk` header

The file starts with a 4-byte unsigned big-endian length `N`, then `N` bytes of JSON (`N` is between 1 and 4096). The 4 + `N` bytes together are "the header bytes" and are used as additional data for every chunk. The JSON has exactly these fields:

| Field | Value |
|---|---|
| `format` | `"kinbrain-backup-encrypted"` |
| `version` | `1` |
| `kdf` | `"PBKDF2-SHA256"` |
| `iterations` | integer, 100000 to 10000000 (Kinbrain writes 100000, the most Cloudflare Workers allow) |
| `salt` | base64 of 16 bytes |
| `wrapped_file_key` | base64 of 48 bytes (a 32-byte key plus the 16-byte GCM tag) |
| `cipher` | `"AES-256-GCM"` |
| `chunk_bytes` | `65536` |
| `nonce_prefix` | base64 of 7 bytes |

Readers must reject any other `format`, `version`, `kdf`, `cipher` or `chunk_bytes`.

## Key derivation and key wrap

1. Normalise the passphrase to Unicode NFC, then encode it as UTF-8. (Kinbrain requires at least 16 characters when it makes a backup.)
2. `wrap_key = PBKDF2-HMAC-SHA256(passphrase, salt, iterations)`, 32 bytes.
3. `file_key = AES-256-GCM-decrypt(key = wrap_key, nonce = 12 zero bytes, additional data = the ASCII text "kinbrain-backup-file-key", input = wrapped_file_key)`. A tag failure here means the passphrase is wrong. The result is 32 bytes.

The zero nonce is safe because each backup uses a fresh random salt, so `wrap_key` is used once.

## Chunks

Everything after the header bytes is a sequence of sealed chunks. The zip is cut into pieces of 65536 bytes; the last piece holds the remainder and may be shorter, or **empty**. Each piece is encrypted with AES-256-GCM under `file_key` into `piece + 16-byte tag`, so every sealed chunk is 65552 bytes except the last.

- Nonce (12 bytes) = `nonce_prefix` (7 bytes) || chunk index as uint32 big-endian (4 bytes, starting at 0) || last flag (1 byte: `1` for the final chunk, else `0`).
- Additional data = the header bytes (length prefix and JSON, exactly as stored).
- Number of chunks = `max(1, ceil((file size - header length) / 65552))`. The last chunk is the one at that index and is the only one with the flag set.

**Empty final chunk rule:** if the zip's length is an exact multiple of 65536 (or the zip is empty), the file still ends with a chunk that carries no data: just its 16-byte tag, sealed with the last flag set. The last flag means a file cut off at a chunk boundary fails to open instead of looking complete.

The last flag and chunk index in the nonce also stop chunks being reordered, dropped or swapped between files; the header as additional data stops header tampering. Any failure to open a chunk means the file is damaged. How the file was uploaded or stored (Kinbrain writes it in 8 MiB parts) is a server detail and is not visible in the file.

## The bundle (zip)

The concatenated plaintext chunks form an ordinary zip file with these restrictions: every entry is **stored** (no compression), has a **data descriptor** (general-purpose flags `0x0808`: bit 3 data descriptor, bit 11 UTF-8 names; the local header's CRC and sizes are zero and follow the data in a 16-byte descriptor `PK\x07\x08, crc32, size, size`), has no extra fields, and the archive uses no zip64 (so it is under 4 GB and 65534 entries). Any zip reader works, and the central directory at the end is authoritative.

Entry names must match this pattern, and a reader must refuse anything else (this blocks paths like `../x`; also reject a final name of `.` or `..`):

```
^(manifest\.json|settings\.json|members\.json|tables/[a-z_]+\.jsonl|documents/index\.jsonl|documents/[A-Za-z0-9_-]+/[^/\\]+)$
```

Entries are written in this order: every `tables/*.jsonl`, `settings.json`, `members.json`, each `documents/<folder>/<filename>`, `documents/index.jsonl`, and finally **`manifest.json` last**. A bundle without a manifest whose `complete` is `true` is unfinished and must not be trusted.

## `manifest.json`

```json
{
  "format": "kinbrain-backup",
  "format_version": 1,
  "app_version": "...",
  "created_at": "2026-12-21T09:30:00.000Z",
  "created_by": "admin@example.com",
  "source_household_id": "...",
  "snapshot_at": "2026-12-21T09:30:00.000Z",
  "tables": [
    { "name": "nodes", "columns": ["id", "kind", "..."], "row_count": 2, "sha256": "<hex>" }
  ],
  "documents": { "count": 1, "total_bytes": 29 },
  "complete": true
}
```

- `created_at` and `snapshot_at` are the same moment: the instant the backup was requested. The data is exactly the household as it was then, even though the file takes longer to write.
- `tables` lists every table file with its column order, number of rows, and the SHA-256 (lowercase hex) of the whole `tables/<name>.jsonl` file. Table and column names are lowercase letters, digits and underscores, starting with a letter or underscore; treat the manifest as untrusted input and check this before building SQL.
- `documents.count` and `total_bytes` cover the documents actually stored (not the shredded ones).
- Readers must refuse `complete` other than `true` and a `format_version` they do not know.

## Table files: `tables/<table>.jsonl`

One JSON object per line (lines end with `\n`; an empty table is an empty file and has `row_count` 0). Keys are the manifest's column names for that table. Cell values map as follows:

| SQLite value | JSON |
|---|---|
| NULL | `null` |
| TEXT | string |
| INTEGER, REAL | number (the converter writes a whole number as INTEGER and any other number as REAL) |
| BLOB | `{"$base64": "<base64>"}` (an object with exactly that one key) |

Tables in a backup are: nodes, edges, staged_actions, episodes, conversation_messages, message_undo, reminder_message_status, memory_summaries, profiles, playbooks, mutation_log, audit_log, mistake_reports, sent_briefings, ai_usage_daily, staff_access_log, calendar_events, calendar_links, todos, todo_links, todo_completions, email_allowlist, email_ingest_log, graph_questions, tidy_queue, person_merges, shopping_items, shopping_history, reminders. Rows are in the order of their internal row id.

## `settings.json` and `members.json`

`settings.json` is one JSON object of household settings, keyed by name: `household_config` (timezone, briefing hour, preferences), `guard_settings`, `custom_icon`, `household_ai_config` (provider and model names only; every API key, header and URL is removed) and `chatClearedAt:<id>` entries. Other settings are not exported.

`members.json` is a JSON array of `{ "email", "role": "admin" | "member", "personId"?, "label"?, "status" }`.

## Documents

Each stored document is the file `documents/<folder>/<filename>`. `<folder>` is the document id when that id is made only of letters, digits, `_` and `-`; otherwise it is the id with every other character replaced by `_`, then `-` and a number (`<sanitized id>-<digits>`) to keep it unique. `<filename>` is the original name with `/`, `\` and control characters replaced by `_`, trimmed of leading and trailing whitespace and cut to at most 200 characters; a name that ends up empty, or only dots, becomes `document`.

`documents/index.jsonl` has one line per document the household had at the snapshot:

```json
{"doc_id":"doc-1","path":"documents/doc-1/hello.txt","original_r2_key":"...","mime_type":"text/plain","size_bytes":29,"sha256":"<hex of the file>","status":"ok"}
{"doc_id":"gone-1","path":null,"original_r2_key":"...","mime_type":null,"size_bytes":10,"sha256":null,"status":"shredded"}
```

`status` is `"ok"` (the file is in the bundle at `path`, and `sha256` is the hex SHA-256 of its bytes) or `"shredded"` (the document was deleted after the snapshot but before its turn to be copied; there is no file, `path` and `sha256` are null, and `size_bytes` is only a hint).

## What is left out

Access tokens and device data (MCP tokens, calendar feed tokens, push subscriptions), rate-limit and in-progress chat state, evaluation tables, the backup jobs themselves, the storage key ring, support grants, AI provider keys, and short-lived or device-bound settings. A restore creates fresh versions of those.

## Worked example (Python)

`docs/backup-format/test-vector.kbk` is a small backup (about 2.5 KB) made with 100000 iterations. Its passphrase is the throwaway `kinbrain test vector`. It holds two tables (`nodes` with 2 rows, one with a BLOB, and `todos` with 1) and one document. The script below (also saved as `docs/backup-format/decrypt_kbk.py`) needs Python 3 and `pip install cryptography`:

```
python decrypt_kbk.py test-vector.kbk "kinbrain test vector"
```

It prints:

```
nodes 2 [{'id': 'n1', 'kind': 'note', 'title': 'Bin day is Thursday', 'embedding': {'$base64': 'AAEC/w=='}}]
todos 1 [{'id': 't1', 'text': 'Buy milk', 'done': 0}]
```

```python
"""Decrypt a Kinbrain .kbk backup with Python 3 and the `cryptography` package.

    python decrypt_kbk.py test-vector.kbk "kinbrain test vector"
"""
import base64, hashlib, io, json, struct, sys, unicodedata, zipfile
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

path, passphrase = sys.argv[1], unicodedata.normalize("NFC", sys.argv[2])
data = open(path, "rb").read()

# 1. Header: 4-byte big-endian length, then that many bytes of JSON. The whole prefix is the AD.
(hlen,) = struct.unpack(">I", data[:4])
header_bytes = data[: 4 + hlen]
header = json.loads(header_bytes[4:])

# 2. Passphrase key (PBKDF2-HMAC-SHA256), then unwrap the file key (zero nonce, fixed AD).
wrap_key = hashlib.pbkdf2_hmac(
    "sha256", passphrase.encode("utf-8"), base64.b64decode(header["salt"]), header["iterations"], 32
)
file_key = AESGCM(wrap_key).decrypt(
    bytes(12), base64.b64decode(header["wrapped_file_key"]), b"kinbrain-backup-file-key"
)

# 3. Chunks of 65536 plaintext bytes (+16 tag). Nonce = prefix(7) + counter(uint32 BE) + last flag.
prefix = base64.b64decode(header["nonce_prefix"])
body, sealed = data[4 + hlen :], 65536 + 16
count = max(1, -(-len(body) // sealed))
aes, zip_bytes = AESGCM(file_key), bytearray()
for i in range(count):
    nonce = prefix + struct.pack(">I", i) + bytes([1 if i == count - 1 else 0])
    zip_bytes += aes.decrypt(nonce, body[i * sealed : (i + 1) * sealed], header_bytes)

# 4. The plaintext is an ordinary zip (stored entries).
z = zipfile.ZipFile(io.BytesIO(bytes(zip_bytes)))
manifest = json.loads(z.read("manifest.json"))
for t in manifest["tables"]:
    rows = [json.loads(l) for l in z.read(f"tables/{t['name']}.jsonl").splitlines()]
    print(t["name"], t["row_count"], rows[:1])
```

If your decoder prints the same two lines, it agrees with Kinbrain on the header, the key wrap, the chunk nonce and additional data, and the zip. (The test vector is rebuilt with `npx tsx scripts/backup-test-vector.ts`; the salt and keys are random, so a rebuilt file differs from the committed one.)
