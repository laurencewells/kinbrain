# Optional: Connecting a Telegram Bot

Everything in Kinbrain — chat, morning briefings, reminders (with Done / Snooze buttons), browser push notifications, calendar, to-dos, shopping, and household admin — works in the installable web app (`/app/`) with **no Telegram required**.

Add a Telegram bot only if you also want to message Kinbrain from Telegram.

> [!WARNING]
> **Telegram bots are NOT end-to-end encrypted.**
> Messages sent to a Telegram bot use Telegram's cloud encryption, meaning Telegram's servers can read them. Keep daily briefings set to **In the app (Chat)** in Settings if you don't want household summaries or reminders sent through Telegram.

## Setup

1. Create a bot with `@BotFather` on Telegram and copy its bot token.
2. Generate a random webhook secret (any 32+ character string) and upload both secrets to your Worker:
   ```bash
   npx wrangler secret put TELEGRAM_BOT_TOKEN -c wrangler.local.jsonc --env=""
   npx wrangler secret put TELEGRAM_WEBHOOK_SECRET -c wrangler.local.jsonc --env=""
   ```
3. Point Telegram's webhook at your Worker using the same secret token:
   ```bash
   curl -X POST "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/setWebhook" \
     -H "Content-Type: application/json" \
     -d '{"url":"https://<your-domain>/webhook/telegram","secret_token":"<TELEGRAM_WEBHOOK_SECRET>"}'
   ```
4. Pair your Telegram account: in the web app (**Household → People**), create a one-time `/join` invite code and send `/join <CODE>` to your bot.
5. *(Optional)* Sync the `/` command menu in Telegram from the Host Console (**Sync Telegram Menu**).

## Commands

Control-plane and security settings (members, AI keys, email allow-lists, MCP tokens, `.ics` feeds, approval mode) are intentionally disabled in Telegram chat and managed only inside the web app's **Household** area.

| Command | What it does |
|---|---|
| `/today` | Your briefing now (zero AI tokens) |
| `/todo` | View, add and tick off to-dos (zero AI tokens) |
| `/calendar` | Next 7 days (zero AI tokens) |
| `/pending` | Anything waiting for your Confirm / Ignore |
| `/new` | Close this conversation and start fresh |
| `/summarize` | Summarise and close the current conversation |
| `/profile` | What Kinbrain knows about the household |
| `/playbooks` | Saved household checklists |
| `/help` | Command list |

Everything else is plain conversation (text, photos, PDFs, `.ics` invites, and voice notes).
