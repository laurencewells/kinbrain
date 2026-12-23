<p align="center">
  <img src="mobile/web/icons/Icon-192.png" width="96" height="96" alt="Kinbrain icon">
</p>

<h1 align="center">Kinbrain</h1>

<p align="center"><b>The shared second brain for family life.</b></p>

Message it like you'd message another adult in the house: forward the school letter, mention that the boiler service is due, say Sam has football on Saturdays. Kinbrain remembers, puts dates in the family calendar, keeps the to-do and shopping lists, and delivers each person a morning briefing straight in the app.

Self-hosted on your own Cloudflare account (the free plan covers a household). Set `APP_NAME` in your local config if you want to name your household's copy something else.

<p align="center">
  <img src="docs/assets/screenshots/chat-light.png" width="200" alt="Chat: Kinbrain moves a swimming lesson and lists the weekend">
  <img src="docs/assets/screenshots/calendar-light.png" width="200" alt="Family calendar with a repeating swimming lesson">
  <img src="docs/assets/screenshots/todos-light.png" width="200" alt="Shared and personal to-dos with due dates">
</p>
<p align="center">
  <img src="docs/assets/screenshots/shopping-light.png" width="200" alt="Shopping list grouped by aisle">
  <img src="docs/assets/screenshots/briefing-light.png" width="200" alt="Household settings with a preview of the morning briefing">
  <img src="docs/assets/screenshots/tidy-light.png" width="200" alt="Tidy up: are Gran and Granny Pat the same person?">
</p>
<p align="center">
  <img src="docs/assets/screenshots/brain-light.png" width="200" alt="The brain: people, pets, places and things Kinbrain knows about">
  <img src="docs/assets/screenshots/brain-graph-light.png" width="200" alt="The brain as a graph: how the family's people, places and things link together">
  <img src="docs/assets/screenshots/chat-dark.png" width="200" alt="Chat in dark mode">
</p>
> **Status:** early, and running for one family today. You can run your own copy on Cloudflare (the free plan works for one household), or [try the app in demo mode](#try-the-app-without-a-server) first.

---

## What it's like to use

```
You:      Swimming for Ella moved to Thursdays 5pm from next week
Kinbrain: Moved Ella's swimming to Thursdays at 5pm, starting Thu 10 Dec.
          It was on Tuesdays. [Undo]

You:      [forwards a PDF from school]
Kinbrain: Year 4 trip to the Science Museum, Fri 15 Jan. Needs a packed
          lunch and the consent form back by Mon 11 Jan. Add both?
          [Confirm] [Ignore]

07:30     Good morning Sarah. Today: you're driving Ella to swimming (5pm,
          needs goggles). Car insurance renews in 9 days. 2 shared to-dos
          overdue: book MOT, return library books.
```

You talk to it in the installable web app (`/app/` on iPhone, Android, or desktop) or by forwarding emails to your household's address (and optionally via [Telegram](./docs/telegram.md)).

## What it does

- **Captures what you tell it.** People, places, schools, vehicles, pets, accounts and documents become linked records in the background. You don't manage a database; you just mention things.
- **Family calendar.** Events, recurring routines and deadlines, with who's attending, who's driving and what to bring. Every event knows whose it is: "I'm in London tomorrow" is yours, "the whole family" is shared, and if it can't tell it asks "just you, or the whole family?". Subscribe to it from Apple or Google Calendar with a private `.ics` link.
- **To-dos.** Personal, shared and recurring chores. Completing a recurring one rolls it forward.
- **Morning briefing.** Each person gets their own at 07:30 right inside the app's Chat tab (with an optional browser push ping): their day, what they need, what the rest of the family is up to today and tomorrow, upcoming renewals and deadlines, overdue to-dos, and clashes or gaps it spotted.
- **Reads documents.** PDFs, photos, calendar invites, voice notes and emails. The original file is kept (encrypted) and linked to whatever it's about.
- **Asks before it does anything that matters.** Small, clear changes happen straight away with an Undo button. Cancellations, anything financial, merging records, or anything it's unsure about comes back as a Confirm/Ignore card. Each household chooses how cautious it is (`strict`, `smart`, `relaxed`).
- **Tidies itself.** A background pass finds duplicates, missing links and stale entries, fixes the obvious ones, and asks about the rest.
- **Answers questions.** "When is the car due its MOT?", "Who's the plumber we used last year?", "What's on this weekend?" It says when it doesn't know instead of guessing.
- **Works with other AI tools.** An MCP endpoint lets Claude or another assistant read (and optionally write to) the household's memory, with a per-household revocable token.

## How it works

```
     Web App (phone & desktop PWA) / Email / Optional Telegram
                         │
                 Cloudflare Worker (Hono)
                         │
          Queue (so slow AI turns never block a webhook)
                         │
     ┌───────────────────┴────────────────────┐
     │  One Durable Object per household      │
     │  (its own SQLite database)             │
     │                                        │
     │  calendar · to-dos · knowledge graph   │
     │  conversations · profiles · audit log  │
     │  full-text search · daily alarm        │
     └───────────────────┬────────────────────┘
                         │
     AI agent (Vercel AI SDK, about 16 tools)   R2: encrypted files
```

- **Each household is isolated.** It has its own Durable Object and database; nothing is shared between families. Files in R2 are encrypted with a per-household key that can be rotated or destroyed ("crypto-shredding").
- **The calendar and to-do tables are the source of truth for dates.** The knowledge graph (13 node types: Person, Place, Vehicle, Document and so on; 24 relationship types) holds context and links between things.
- **Memory works at three levels.** Recent messages; conversation "episodes" that get summarised when a chat goes quiet; and living profiles of the household and each member, included in every turn.
- **Code checks the model, not just prompts.** Before anything is saved, deterministic code checks it: dates are validated against what was actually said, weekdays are resolved properly, past-tense facts aren't saved as current, links pointing at nothing are dropped, and duplicates are caught. Whenever the model got something wrong, the fix was to add a check, not just reword the prompt.
- **The model is your choice.** The default is Google Gemini Flash-Lite. Anthropic, OpenAI, OpenRouter and Ollama also work. Each household can bring its own API key; it's stored encrypted and never shown back. Any OpenAI-compatible endpoint works too (OpenAI with a base URL), with up to 5 extra request headers if the endpoint needs them; header values are encrypted like the key and only their names are shown.

  **Example: Databricks (Free edition).** In the app, open **Household → AI key** and set Provider `openai`, Base URL `https://<workspace>.cloud.databricks.com/serving-endpoints`, Model the serving endpoint's name (for example `databricks-qwen35-122b-a10b`; list them with `GET /api/2.0/serving-endpoints`), and API key your `dapi…` token. No extra header is needed on this URL, and you don't need a Google API key configured on the Worker. (The AI Gateway URL `/ai-gateway/mlflow/v1` needs an `X-Databricks-Org-Id` header, and rejected the built-in models when tried.) Its reasoning models answer with content parts; Kinbrain keeps the text and drops the reasoning. To check an endpoint first, run `scripts/try-ai-endpoint.mjs` (it reads `AI_BASE_URL`, `AI_API_KEY`, `AI_MODEL` and `AI_HEADERS` from the environment and never prints the key).
- **Commands that don't need AI cost nothing.** `/today`, `/todo` and `/calendar` read the database directly without calling a model.

## Repository layout

| Path | What's there |
|---|---|
| `src/index.ts` | Worker entry: webhooks, email handler, queue consumer, HTTP routes |
| `src/KinbrainDO.ts` | The per-household Durable Object: schema, storage, alarms |
| `src/ai/` | Agent loop, tools, memory, capture, date checks |
| `src/graph/` | Graph rules, entity matching, past-tense facts, tidy-up passes |
| `src/calendar/`, `src/todos/` | Recurrence (DST-safe RRULE), `.ics` feeds, formatting |
| `src/briefing/` | Morning briefing and "heads-up" checks |
| `src/adapters/` | Optional Telegram bot adapter ([docs/telegram.md](./docs/telegram.md)) |
| `src/email/` | Inbound email (Cloudflare Email Routing) and outbound email |
| `src/skills/` | File readers: PDF, image, `.ics`, text, audio/video |
| `src/security/` | Routing, sessions, encryption, prompt-injection guard |
| `src/portal/` | Public homepage, the web app at `/app/`, and the app API (`/api/mobile/*`) |
| `src/mcp/` | MCP server |
| `src/ops/` | Separate operator console Worker (create households, members, email routes) |
| `mobile/` | Flutter app (phone and web): chat, calendar, to-dos, "brain" browser, Household admin |
| `evals/` | Scenario-based tests of the AI agent's behaviour against a dev deployment |
| `test/` | Unit and integration tests (Vitest in the Workers runtime) |
| `BUILD.md` | Detailed feature list and roadmap |

## Quick start (plug in your domain, off you go)

You need **Node 20+**, the **[Flutter SDK](https://docs.flutter.dev/get-started/install)** (to build the `/app/` web PWA), a **Cloudflare account** with a domain (the free plan works for one household), an **AI API key** (Google AI Studio, Databricks Free Edition, Anthropic, OpenAI, OpenRouter, or Ollama), and a free **[Resend](https://resend.com)** API key for 6-digit sign-in codes. **No Firebase, no Apple/Google app-store accounts, and no Telegram required.**

> Using **Databricks Free Edition** (or Anthropic / OpenAI / OpenRouter / Ollama)? Leave the Google AI key blank during `npm run setup`, then sign in and add your endpoint under **Household → AI key** (see the Databricks example above).

```bash
npm install
npx wrangler login
npm run setup
```

`npm run setup` prompts for your domain, app name (default `Kinbrain`), admin email, AI key, and Resend key, then:
1. Creates your Cloudflare KV namespace, R2 bucket, and Queue.
2. Writes your gitignored `wrangler.local.jsonc` and uploads generated secrets (`BYOK_ENCRYPTION_KEY`, `AUTH_PEPPER`, `ADMIN_API_TOKEN`, a self-generated VAPID keypair for browser Web Push, plus your AI and Resend keys).
3. Builds the web PWA (`/app/`), deploys the Worker, and seeds your first household admin.

> **Upgrading an existing deployment:** household backup and restore run on two new queues, `<name>-jobs` and `<name>-jobs-dlq`. Re-run `npm run setup` (or `npm run home:setup` for a home install), or create both queues yourself with `npx wrangler queues create`, before using **Household → Backup**. Until they exist, starting a backup answers 503 ("Backups aren't set up on this server.").

Open `https://<your-domain>/app/`, sign in with your email, and tap **Add to Home Screen** on your phone. Daily briefings and reminders arrive automatically in the app's Chat tab, and each member can turn on **Push notifications** in Settings (works on iOS Safari Home Screen PWAs, macOS Safari, Firefox, and Chrome — no Firebase required; lock-screen text stays generic for privacy).

### Local development

```bash
cp .dev.vars.example .dev.vars   # fill in local keys
npm run types                    # generate Worker types from wrangler.jsonc
npm test                         # unit + integration tests
npm run dev                      # local Worker on http://localhost:8787
```

### The web app (PWA)

The Flutter web build is served directly by your Worker at `https://<your-domain>/app/` and works as an installable PWA on iOS, Android, and desktop. Household admins manage members, AI keys, MCP tokens, daily briefings, and the encrypted vault from the Household tab. `npm run deploy` builds it first; to build it on its own:

```bash
npm run build:web     # flutter build web --base-href /app/, copied to public/app/
```

Pass `APP_NAME=YourName npm run build:web` to customise the in-app display name. Sessions are persisted in browser storage (14-day sliding / 30-day max lifetime), so on a shared computer sign out when you're done.

> **Security note:** Kinbrain is **not** end-to-end encrypted — traffic is encrypted over HTTPS to your own Cloudflare Worker, uploaded files are encrypted at rest in R2 with a per-household key, and messages you send to the assistant are sent to whichever AI provider you configure. If you want extra bot protection on your public sign-in endpoint, enable Cloudflare WAF rate limiting or Turnstile directly on your domain in the Cloudflare dashboard.

### Optional: Forward emails (Cloudflare Email Routing)

Forward school letters, receipts, or PDFs straight into your household brain at `<familyId>@<your-domain>` (seeded automatically by `npm run setup`):

1. In the Cloudflare dashboard for your domain, open **Email → Email Routing** and create a custom address `<familyId>@<your-domain>` (or catch-all) with action **Send to a Worker** → your Kinbrain Worker.
2. In the app (**Household → Email**), add trusted sender emails or domains (e.g. family emails or `@school.org.uk`). Unknown senders are silently dropped at zero AI cost; forwarded attachments are encrypted in R2 and appear as Confirm/Ignore cards in Chat.

### Optional: Add Telegram

Daily briefings, reminders (with Done / Snooze buttons), browser push notifications, chat, calendar, to-dos, and shopping all work in the web app without Telegram. Because Telegram bots are **not** end-to-end encrypted, Telegram is kept off the default setup path — see [docs/telegram.md](./docs/telegram.md) for the security warning, setup steps, and slash-command reference if you want to enable it.

### Optional: Friends & Family Host Console

If you want to host separate isolated households for a few friends or extended family on the same Cloudflare account, deploy the optional metadata-only Host Console (`wrangler.ops.jsonc`) behind Cloudflare Access:

```bash
cp wrangler.ops.jsonc wrangler.ops.local.jsonc   # same KV id + ops domain
npm run deploy:ops
```

The Host Console lets you add households, bind admin sign-in emails, sync Telegram bot menus, and wipe offboarded households—without ever exposing any household's messages, calendar, or files.

### The homepage

By default (`PUBLIC_LANDING="false"`), your deployment stays private: `/` redirects straight to `/app/`, `/privacy` and `/terms` return `404`, and `/robots.txt` disallows crawlers. Set `PUBLIC_LANDING="true"` in `wrangler.local.jsonc` if you want to serve a public homepage, `/privacy`, and `/terms` (branded via `APP_NAME` and optional `OPERATOR_NAME`, with images in `public/img/`).

#### Browser tests for the web app

A Playwright suite drives the real web build in headless Chromium against a mock of `/api/mobile` (`e2e/mock/`), so it needs no Cloudflare account or network:

```bash
npm run build:web && npm run test:ui    # or: npm run test:ui:build
```

It covers member flows (chat, calendar, to-dos, brain), admin flows (people, tokens, AI key, email, settings, records, danger zone), phone and desktop layouts, and error states.

To retake the app screenshots after adding features (Flutter and Playwright's Chromium needed; set `CHROMIUM_PATH` if Playwright's own browser isn't installed):

```bash
node scripts/screenshots.mjs   # demo build -> public/img/shot-*.png and docs/assets/screenshots/
```

## Try the app without a server

Demo mode runs the app in your browser with a made-up household (the screenshots above), so you can try it before setting anything up:

```bash
cd mobile
flutter run -d chrome --dart-define=KINBRAIN_DEMO=true
```

## Run it at home (no Cloudflare account)

Kinbrain can also run on a computer at home, such as an always-on PC or mini server, with everything stored on that machine. There is no email in this mode: sign-in codes are printed in the terminal that runs Kinbrain instead of being emailed.

```bash
npm ci
npm run home:setup     # asks for your email, name and household ID
npm run build:web      # needs Flutter
npm run home           # leave running; open http://localhost:8787/app/
```

Sign in with the email you gave: the 6-digit code appears in the `npm run home` terminal. Add more people in the app as usual. Their codes appear in the same terminal, and a sign-in lasts up to 30 days.

- **AI:** add a provider in **Household → AI key**. Ollama keeps everything on your network. Voice notes are not transcribed in this mode.
- **Phones on your Wi-Fi:** the app only installs from an `https://` address (or `localhost` on the same computer). Put HTTPS in front, for example [Tailscale Serve](https://tailscale.com/kb/1312/serve), which also works away from home, or Caddy with a local certificate. Then run `npm run home:setup -- --url https://your-address` so links point there.
- **Backups:** everything lives in `.kinbrain-home/`. Back it up together with `.dev.home.vars`: without the keys in that file, stored files and AI keys cannot be read.
- **Household backups:** the encrypted `.kbk` file is documented in [docs/backup-format.md](docs/backup-format.md); `npm run backup:sqlite <file.kbk> [outDir]` turns one into a SQLite file plus a documents folder.
- **Not available:** forwarding emails into Kinbrain, and Telegram (both need a public address).

Only use this on a private network. Anyone who can see the terminal can sign in as anyone in the household.

## Privacy and security

- Each household has its own Durable Object and database. Files are encrypted with a per-household key.
- Within a household, each person's chats are private to them. Kinbrain's own tools only ever read the asking person's conversations; the calendar, to-dos and people are shared.
- Anything that matters (cancellations, money, merging records) waits for a Confirm. Small changes come with Undo.
- Found a security problem? Please open a private security advisory on GitHub rather than a public issue.

## Testing the AI's behaviour

Unit tests can't tell you whether the agent does the right thing when someone says "Saturday at 10" on a Saturday. `evals/` runs about 40 scripted conversations (routing a school letter, rescheduling one occurrence of a routine, not creating duplicates, remembering across weeks, admitting when it doesn't know) against a dev deployment. It then checks the resulting database state in code and writes a transcript for grading against a rubric. See [`evals/README.md`](./evals/README.md).

```bash
npm run eval -- --only <scenario-or-category> --repeats 3
npm run eval:report -- <runId> --baseline <previousRunId>
```

Be aware that evals write real Durable Object rows, and the Cloudflare free-tier write limit is per account, so heavy eval runs can affect production.

## Limitations

- Built and tuned for one UK household (the default timezone is `Europe/London`).
- The calendar is one-way: other calendars can subscribe to Kinbrain, but it doesn't sync back from Google or Apple.
- The mobile app is in development.

## Acknowledgements

DM pairing, living profiles, playbooks, prompt-injection scanning and parts of the Telegram UX were inspired by the MIT-licensed [NousResearch/hermes-agent](https://github.com/NousResearch/hermes-agent). Third-party licences are in [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).

## License

[MIT](./LICENSE)
