# M31A Remote Assistant — Telegram Serverless Backend

Independently deployable
[Telegram Serverless](https://core.telegram.org/bots/serverless) backend for
**M31A Remote Assistant**.

## Overview

- `tgcloud/handlers/message.js` — Private-chat command & task router (`/start`,
  `/help`, `/pair`, `/workspaces`, `/use`, `/task`, `/new`, `/sessions`,
  `/resume`, `/status`, `/summary`, `/result`, `/cancel`, `/disconnect`, plus
  plain text prompts).
- `tgcloud/handlers/callback_query.js` — Inline keyboard callback router for
  tool approvals (`ap:a:<id>`, `ap:r:<id>`) and notifier/UI controls
  (`ui:st:<task>`, `ui:can:<task>`, `ui:out:<task>`, `ui:sum:<task>`,
  `ui:status`, `ui:new`, `ui:res:<session>`, `ui:sessions`, `ui:workspaces`,
  `ui:ws:<id>`, `ui:help`, `ui:pair_help`), bound to paired private-chat users
  and owned task references.
- `tgcloud/lib/updates.js` — Atomic SQLite update claims (`onConflictDoNothing`
  - optimistic CAS recovery for stale/failed claims) and bounded retention
    cleanup.
- `tgcloud/lib/actions.js` — Shared authenticated gateway actions for commands
  and callbacks.
- `tgcloud/schema.js` — SQLite schema (`paired_users`, `processed_updates`,
  `task_refs`) with retention indexes.
- `tgcloud/lib/gateway.js` — Authenticated HTTPS client calling your local M31A
  Remote Gateway (`GATEWAY_URL`, `GATEWAY_SECRET`).
- `tgcloud/lib/config.example.js` — Template for `tgcloud/lib/config.js`
  (gitignored).

## Easiest Setup (`m31a remote setup`)

Run the guided wizard in your repository:

```bash
m31a remote setup
```

When asked for your HTTPS tunnel URL, run your tunnel
(`cloudflared tunnel --url http://127.0.0.1:38470`) and paste the HTTPS URL;
M31A can write `tgcloud/lib/config.js` automatically and print your exact
deploy + `/pair` commands.

## Manual Local Configuration

1. Copy the template:
   ```bash
   cp tgcloud/lib/config.example.js tgcloud/lib/config.js
   ```
2. On your M31A workstation, generate/read the gateway bearer secret and start
   the gateway:
   ```bash
   m31a remote config show-secret
   m31a remote start
   ```
3. Expose `127.0.0.1:38470` via an HTTPS tunnel or reverse proxy (e.g.,
   `cloudflared`, Tailscale Funnel, Caddy, or Nginx) and put that `https://...`
   URL and the gateway secret into `tgcloud/lib/config.js`.

## Deployment & Migrations

Code deployment and SQLite migrations are separate steps:

```bash
# Set your Telegram Serverless CLI token from @BotFather / Telegram Serverless
export TGCLOUD_TOKEN="<your-serverless-cli-token>"

# Deploy handlers and modules
npx tgcloud push

# Preview and apply SQLite schema migrations
npx tgcloud migrate --dry-run
npx tgcloud migrate
```

> **Schema migration note:** Upgrading from an earlier release adds `status`,
> `claim_token`, `result_text`, `updated_at`, `expires_at`, and retention
> indexes to `processed_updates` and `task_refs` with safe column defaults.
> Always run `npx tgcloud migrate` after pushing updated code.

## Bot Token & Retention Policy

- **Bot token required locally:** Telegram Serverless handles inbound bot
  updates, while your local M31A Remote Gateway needs your `@BotFather` token in
  keychain (`m31a remote config set-bot-token` or
  `m31a remote setup --mode serverless`) to send outbound progress updates,
  completion cards, and interactive ACP approval buttons. Without a token,
  approvals fail closed.
- **Update deduplication & retention:** Incoming `update_id` claims are written
  atomically with `status = 'processing'` before side effects run. Active
  `processing` claims are protected from cleanup (stale claims past `60s` can be
  reclaimed on retry); completed/failed `processed_updates` expire after **24
  hours**. Active/pending `task_refs` and references tied to an active session
  are preserved; terminal `task_refs` expire after **7 days**. Cleanup runs in
  bounded batches (`50` rows max per table).

## Local Validation & Testing

Run static validation (V8 import constraints, `tgcloud.jsonc`, syntax) and the
local Vitest suite (in-memory `sdk`/`sdk/db` doubles plus real `node:sqlite`
concurrency/retention tests on Node 22+):

```bash
npm run validate
npm test
```

> Note: Local tests do not require live Telegram credentials and do not verify a
> live `tgcloud` deployment. You can also exercise handlers locally with
> `npx tgcloud run`:

```bash
npx tgcloud run handlers/message '{"chat":{"id":1001,"type":"private"},"from":{"id":1001,"is_bot":false},"text":"/help"}'
```
