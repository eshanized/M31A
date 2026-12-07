# M31A Remote Assistant — Telegram Serverless Backend

Independently deployable
[Telegram Serverless](https://core.telegram.org/bots/serverless) backend for
**M31A Remote Assistant**.

## Overview

- `tgcloud/handlers/message.js` — Private-chat command & task router (`/start`,
  `/help`, `/pair`, `/workspaces`, `/use`, `/task`, `/new`, `/sessions`,
  `/resume`, `/status`, `/summary`, `/result`, `/cancel`, `/disconnect`, plus
  plain text prompts).
- `tgcloud/handlers/callback_query.js` — Inline keyboard approval handler
  (`Allow once` / `Reject`).
- `tgcloud/schema.js` — SQLite schema (`paired_users`, `processed_updates`,
  `task_refs`).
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

## Local Handler Testing

Run the local Vitest suite (uses in-memory `sdk`/`sdk/db` test doubles):

```bash
npm test
```

You can also exercise handlers with `npx tgcloud run`:

```bash
npx tgcloud run handlers/message '{"chat":{"id":1001,"type":"private"},"from":{"id":1001,"is_bot":false},"text":"/help"}'
```
