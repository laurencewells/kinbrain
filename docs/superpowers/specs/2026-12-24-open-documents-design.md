# Open a stored document from the app

Status: approved · 2026-12-24

## Why

Documents are listed in Brain, but the original file can't be opened there.
Today the only ways in are asking about it in Chat, which answers from the
file, or unpacking a backup. A family should be able to get at a ticket or a
policy when they need it.

## Goals

- An **Open** button on a document's sheet in Brain.
- Photos and plain text (saved emails) show inside the app, with **Save a copy**.
- PDFs and every other type download under their original name.
- A missing, destroyed or damaged file gives a plain message.
- Storage fields (`r2_key`, `dek_version`) leave the edit form, and the server
  refuses changes to them.

## Non-goals

- Showing PDFs inside the app. It needs another dependency and is unreliable in
  installed web apps on iPhone. It can come later.
- Voice notes: no Open button, and the server refuses them.
- Shareable links, thumbnails, replacing a file.

## Anti-goals

- Opening something Brain hides from that person.
- A file from the household running as a page on the app's own origin.
- An unencrypted copy kept by the server or a cache.

## Decisions

- **Who:** anyone who can see the document in Brain. The route uses the same
  redaction as `/graph`, so a hidden document looks exactly like a missing one.
- **Voice notes** are recognised by type (`audio/*` or `kind: "audio"`), not by
  folder: they are stored beside photos in dated folders.
- **Response:** always `attachment`, `nosniff` and `private, no-store`, with a
  type from a short safe list, else `application/octet-stream`. The app decides
  what to show from the bytes it fetched with the session token.

## Approaches

- **A. Fetch with the session token, show photos and text, download the rest
  (chosen).** Reuses the vault read and the backup screen's save helper. No new
  dependency and no public link. PDFs open in the device's own viewer.
- B. Show everything in the app. Nicer for PDFs, but needs a PDF dependency.
- C. A short-lived link opened in a new tab. Simple on desktop, but anyone with
  the link could open it, and family files would load on the app's origin.

## Left to the builder

Wording, layout within the existing sheet, and test structure.
