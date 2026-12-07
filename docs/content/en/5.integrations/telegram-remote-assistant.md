---
title: Telegram Remote Assistant
description: Complete architecture, setup, CLI, HTTP/WebSocket protocol, and security reference for controlling your local M31A coding agent remotely from Telegram.
---

# M31A Remote Assistant

**M31A Remote Assistant** is an optional Telegram-based remote control surface for your locally running M31A coding agent. All repository inspection, code edits, shell commands, git operations, sandboxing, approval policies, session persistence, and model provider calls stay strictly on your workstation inside M31A's existing Agent Client Protocol (ACP) runtime (`@m31a/core` and `packages/cli/src/acp/`).

Telegram acts purely as a thin, authenticated remote UI—never as another agent engine.

> **User-owned infrastructure model:** **You provide your own Telegram Bot and cloud backend.** M31A does not run a shared third-party SaaS proxy for your prompts, source code, or tokens. Choose between **Telegram Serverless (`tgcloud`)** or your own **Self-Hosted Cloud Relay (`integrations/remote-cloud`)**.

## Deployment tracks compared

M31A ships two independent backends under [`integrations/`](https://github.com/eshanized/M31A/tree/master/integrations) backed by the same local M31A Remote Gateway:

| Capability | Track A: Telegram Serverless (`integrations/telegram-serverless`) | Track B: Self-Hosted Cloud Relay (`integrations/remote-cloud`) |
| --- | --- | --- |
| **Where bot logic runs** | Telegram Serverless isolated V8 workers + built-in SQLite (`tgcloud`) | Your own VPS, Docker container, Fly.io, Cloud Run, or local host (`node src/index.js`) |
| **Connectivity to workstation** | Inbound HTTPS (`Authorization: Bearer`) through your tunnel/reverse proxy (`cloudflared`, Tailscale Funnel, Caddy, Nginx) | Outbound WebSocket (`/ws/tunnel`) from `m31a remote connect` (no inbound ports or `cloudflared` needed) |
| **Telegram updates** | Managed natively by `tgcloud` (`tgcloud/handlers/`) | Long-polling (`TELEGRAM_POLLING=true`) or webhook (`TELEGRAM_WEBHOOK_SECRET` at `POST /telegram/webhook`) |
| **Notification delivery** | Direct Bot API calls from your local gateway (`telegram-bot-token` in keychain) | Relayed outbound over the active `/ws/tunnel` (`BOT_TOKEN` stays on your relay server) |
| **Multi-workstation routing** | Per-user `gatewayUrl` / `gatewaySecret` or single gateway config | Multi-tenant `gatewayId` + SHA-256 TOFU `tunnelSecretHash` registry |
| **Best for** | Zero-server hosting using Telegram's V8 runtime | Instant live testing, corporate NAT/firewalls, Docker/VPS setups |

## System architecture

```text
Telegram App (Private Direct Chat Only)
        |
        v
Your Telegram Bot (@BotFather)
        |
        +------------------------------+------------------------------+
        | Track A: Telegram Serverless | Track B: Self-Hosted Relay   |
        v                              v                              |
integrations/telegram-serverless   integrations/remote-cloud          |
  - tgcloud/handlers/*               - polling or /telegram/webhook   |
  - SQLite (paired_users, ...)       - store (tunnels, pairedUsers)   |
        |                              |                              |
        | Authenticated HTTPS          | WebSocket /ws/tunnel         |
        | (Bearer GATEWAY_SECRET)      | (tunnel_request / telegram_api)
        v                              v                              |
M31A Remote Gateway (packages/cli/src/remote/gateway/server.ts) <-----+
  - Binds 127.0.0.1:38470 by default (never 0.0.0.0 unless configured)
  - Single-use 128-bit pairing + numeric Telegram user ID binding
  - Canonicalized workspace allowlist & update_id idempotency store
  - Durable task queue & per-session execution serializer
  - Interactive ACP permission approval coordinator
  - Rich HTML & inline-button Telegram notifier (plain-text fallback)
        |
        v
ACP Client Adapter (@agentclientprotocol/sdk ClientSideConnection)
        |
        | ACP over stdio (ndJsonStream)
        v
Managed M31A ACP Subprocess (m31a --acp)
        |
        v
M31A Core Runtime (Tools, Impact Analysis, Policies, Sandbox, Providers, Sessions)
```

## Quick guided setup (`m31a remote setup`)

Run the interactive wizard inside any workspace you want to expose:

```bash
m31a remote setup
```

`m31a remote setup` automates the boilerplate safely:

1. Generates a 256-bit `gateway-auth-secret` in M31A's OS keychain / fallback encrypted secret store (`KeychainRemoteSecretStore`) if none exists.
2. Registers the current directory in `~/.m31a/remote/config.json` (or lets you confirm its alias and trust state).
3. Lets you choose **Telegram Serverless (`serverless`)** or **Self-Hosted Relay (`relay`)**:
   - In **serverless** mode, requires your `@BotFather` Bot API token (used by the local gateway for outbound updates and ACP approval prompts) and `https://` tunnel URL, optionally writes `integrations/telegram-serverless/tgcloud/lib/config.js` with `0o600` permissions, and prints the exact `npx tgcloud push` + `npx tgcloud migrate` commands.
   - In **relay** mode, requires your self-hosted `--cloud-url` (your relay server holds `TELEGRAM_BOT_TOKEN` and delivers outbound notifications over `/ws/tunnel`) and prints your `m31a remote connect` command.
4. Generates a single-use pairing code and prints the `/pair` command.

Non-interactive flags are also supported for scripted setups:

```bash
m31a remote setup --mode relay --cloud-url https://relay.example.com --yes
m31a remote setup --mode serverless --public-url https://gw.example.com --bot-token "<token>" --yes
```

## Credential separation

Never reuse or share these four independent secrets across boundaries:

| Credential | Storage / Location | Purpose |
| --- | --- | --- |
| **M31A Provider API key** | M31A env / local keychain (`NVIDIA_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`, etc.) | Authenticates `m31a --acp` to your LLM provider. Never leaves your workstation. |
| **Telegram Bot API token** | Local keychain (`telegram-bot-token`) for Track A, or relay server env `TELEGRAM_BOT_TOKEN` for Track B | Authenticates Bot API calls (`sendMessage`, `editMessageText`, `getUpdates`, `setMyCommands`). |
| **Gateway auth secret** | Local keychain (`gateway-auth-secret`) + `tgcloud/lib/config.js` (Track A) | Authenticates HTTPS `/v1/*` requests to your local `RemoteGatewayServer` (`Authorization: Bearer`). |
| **Track deploy / tunnel secret** | `TGCLOUD_TOKEN` in developer shell (Track A), or auto-generated `relay-tunnel-secret` in local keychain (Track B) | Authorizes `npx tgcloud push`/`migrate` (Track A) or TOFU WebSocket registration on `/ws/tunnel` (Track B). |

## Setup: Track A (Telegram Serverless + HTTPS tunnel)

### 1. Create your bot & enable Telegram Serverless

1. Message `@BotFather` on Telegram and run `/newbot` to obtain your **Telegram Bot API token** (`<digits>:<secret>`).
2. Enable **Telegram Serverless** per the [official Telegram Serverless documentation](https://core.telegram.org/bots/serverless) and save your CLI token as `TGCLOUD_TOKEN`.

### 2. Configure the local gateway & workspace allowlist

```bash
# Save your @BotFather token in M31A's secure store (optional in relay mode; required for serverless outbound notifications)
m31a remote config set-bot-token --bot-token "<your-botfather-token>"

# Explicitly register authorized project directories
m31a remote workspaces add m31a ~/Projects/M31A --name "M31A"

# Check readiness (provider auth, secrets, workspace trust, daemon state)
m31a remote doctor

# Start the background gateway daemon on 127.0.0.1:38470
m31a remote start
m31a remote status
```

### 3. Expose `127.0.0.1:38470` via HTTPS

Start an externally managed HTTPS tunnel or reverse proxy pointing at `http://127.0.0.1:38470`:

```bash
# Example with Cloudflare Tunnel
cloudflared tunnel --url http://127.0.0.1:38470
```

Save the resulting `https://...` URL locally if desired:

```bash
m31a remote config set --public-url https://your-tunnel.example.com
```

### 4. Configure and deploy `integrations/telegram-serverless`

```bash
cd integrations/telegram-serverless
cp tgcloud/lib/config.example.js tgcloud/lib/config.js
```

Edit `tgcloud/lib/config.js` (`GATEWAY_URL` = your HTTPS tunnel URL, `GATEWAY_SECRET` = output of `m31a remote config show-secret`), or let `m31a remote setup` write it automatically. Then deploy code and apply SQLite migrations separately:

```bash
export TGCLOUD_TOKEN="<your-tgcloud-token>"
npx tgcloud push
npx tgcloud migrate --dry-run
npx tgcloud migrate
```

### 5. Pair your Telegram account

```bash
m31a remote pair
```

Send `/pair <32-char-hex-code>` in a private Telegram chat with your bot.

## Setup: Track B (Self-Hosted Cloud Relay)

Use Track B (`integrations/remote-cloud`) when running your own VPS/Docker/cloud container or testing immediately without installing `cloudflared`.

### 1. Start your relay server

In Node.js directly (long-polling mode enabled automatically when `TELEGRAM_BOT_TOKEN` is set without `TELEGRAM_WEBHOOK_SECRET`):

```bash
cd integrations/remote-cloud
npm install
cp .env.example .env
TELEGRAM_BOT_TOKEN="<your-botfather-token>" TELEGRAM_POLLING=true PORT=8787 npm start
```

Or deploy via Docker:

```bash
cd integrations/remote-cloud
docker build -t m31a-remote-cloud .
docker run -p 8787:8787 -v m31a_cloud_data:/data \
  -e TELEGRAM_BOT_TOKEN="<your-botfather-token>" \
  -e TELEGRAM_POLLING=true \
  m31a-remote-cloud
```

For production webhook mode (`TELEGRAM_POLLING=false`), set `TELEGRAM_WEBHOOK_SECRET` and point Telegram's webhook (`setWebhook`) to `https://<your-relay-domain>/telegram/webhook` with matching `secret_token`.

Relay environment variables:

| Variable | Default | Purpose |
| --- | --- | --- |
| `TELEGRAM_BOT_TOKEN` | _(empty)_ | Bot API token from `@BotFather`. |
| `TELEGRAM_BOT_USERNAME` | Auto-detected via `getMe` | Optional explicit bot username override. |
| `TELEGRAM_WEBHOOK_SECRET` | _(empty)_ | Shared `x-telegram-bot-api-secret-token` header verifier for `/telegram/webhook`. |
| `TELEGRAM_POLLING` | `true` if no webhook secret | Enables Telegram `getUpdates` long-polling loop. |
| `HOST` | `0.0.0.0` | Relay HTTP/WebSocket bind host. |
| `PORT` | `8787` | Relay HTTP/WebSocket bind port. |
| `DATA_DIR` | `./data` | Stores `cloud-state.json` (tunnels, paired users, update IDs, task refs). |

### 2. Connect your workstation outbound

```bash
cd ~/Projects/M31A
m31a remote connect --cloud-url https://your-relay.example.com
```

If no workspaces are registered yet, `m31a remote connect` registers your current working directory automatically, connects outbound to `/ws/tunnel`, and prints:

- A clickable one-tap Telegram deep link: `https://t.me/<your-bot>?start=pair_<gatewayId>_<code>`
- A manual fallback command: `/pair <gatewayId>.<code>`

## Gateway CLI reference

All local management happens under `m31a remote`:

```bash
m31a remote setup [--mode serverless|relay] [--public-url <https>] [--cloud-url <url>] [--bot-token <token>] [--tgcloud-dir <dir>] [--yes]
m31a remote start [--foreground] [--host 127.0.0.1] [--port 38470] [--cloud] [--cloud-url <url>] [--data-dir <dir>]
m31a remote connect [--cloud-url <url>] [--ttl <seconds>] [--host 127.0.0.1] [--port <port>] [--data-dir <dir>]
m31a remote stop [--data-dir <dir>]
m31a remote status [--json] [--data-dir <dir>]
m31a remote pair [--ttl <seconds>] [--list] [--revoke [userId|all]] [--data-dir <dir>]
m31a remote workspaces [list | add <path> [--id <id>] [--name <name>] | add <id> <path> [--name <name>] | remove <id>]
m31a remote config [show | set [--host <addr>] [--port <n>] [--public-url <url>] [--cloud-url <url>] [--approval-timeout-ms <ms>] [--max-concurrent-tasks <n>] [--notification-interval-ms <ms>] [--notifications true|false] | set-bot-token [--bot-token <tok>] | clear-bot-token | rotate-secret | show-secret]
m31a remote doctor [--data-dir <dir>]
```

Default action when no subcommand is given: `m31a remote status`. See the [CLI reference](/en/reference/cli#m31a-remote).

## Telegram Bot UX & commands

Private direct chats only — group chats and bot senders are always rejected. On startup (`remote-cloud`), the relay also calls Telegram `setMyCommands` so every command appears in Telegram's `/` menu.

### Slash commands

| Command | Arguments | Behavior |
| --- | --- | --- |
| `/start` | Optional `pair_<gwId>_<code>` | Shows a personalized status dashboard + quick action buttons, or completes deep-link pairing. |
| `/help` | — | Displays categorized **Connection**, **Workspaces & Sessions**, and **Tasks & Control** reference + action buttons. |
| `/pair` | `<code>` or `<gwId>.<code>` (or `<https-url> <secret> <code>` in `tgcloud`) | Consumes a single-use challenge and links your numeric Telegram user ID + private `chatId`. |
| `/workspaces` | — | Lists all registered local workspaces with one-tap selection buttons (`📂 Select <id>`). |
| `/use` | `<workspace-id>` | Selects the active workspace (case-insensitive alias matching). Switching workspaces clears `activeSessionId`. |
| `/task` | `<prompt>` | Submits a development prompt in the active workspace/session (`max 32,000` chars). Plain text messages without `/` also trigger `/task`. |
| `/new` | `[title]` | Creates a fresh M31A ACP session in the active workspace and activates it. |
| `/sessions` | — | Lists saved remote sessions for the paired user with one-tap `▶️ Resume` buttons. |
| `/resume` | `<session-id>` | Restores a saved ACP session via `loadSession` (works across gateway restarts). |
| `/status` | `[taskId \| latest]` | Shows gateway health, ACP state, running/queued counts, active session, and recent task badges (or details for one task). |
| `/summary` | `[taskId \| latest]` | Returns the structured summary of the latest or specified task. |
| `/result` | `[taskId \| latest]` | Returns the full final response (chunked safely up to Telegram's message size limit). |
| `/cancel` | `[taskId \| active]` | Sends ACP cancellation for the running/queued task and updates approvals/state cleanly. |
| `/disconnect` | — | Revokes pairing on both the bot backend and local gateway. |

### Interactive inline buttons

Callbacks stay strictly within Telegram's 64-byte `callback_data` budget and are routed by both `integrations/remote-cloud` and `integrations/telegram-serverless` (`tgcloud/handlers/callback_query.js`) with private-chat, paired-user, and task/workspace ownership checks:

- **Permission requests (`ap:a:<id>` / `ap:r:<id>`)**: **✅ Allow once** and **🛑 Reject** buttons, rendered alongside `<pre>` diff previews and expiration countdown. Single-use and bound to the initiating user/chat. **Fail-closed semantics:** `Allow once` only ever selects an explicit ACP `allow_once` option and never substitutes `allow_always`; if `allow_once` is unavailable or outbound notification delivery fails, the request fails closed (`cancelled`) immediately instead of waiting for timeout or granting persistent permission.
- **Navigation & task controls (`ui:*`)**:
  - Notifier task controls: `ui:st:<taskId>`, `ui:can:<taskId>`, `ui:out:<taskId>`, `ui:sum:<taskId>`, `ui:res:<sessionId>`, `ui:status`, `ui:new`, `ui:sessions`
  - Dashboard/workspace controls: `ui:workspaces`, `ui:ws:<id>`, `ui:help`, `ui:pair_help`
- **Resilient HTML rendering**: Dynamic values are HTML-escaped; if Telegram ever returns HTTP 400 (`can't parse entities`), both `TelegramBotApiClient` and `TelegramNotifier` strip tags and retry plain text automatically.

## HTTP `/v1` API & WebSocket relay protocol

Every HTTP endpoint on `RemoteGatewayServer` except `/v1/health` requires `Authorization: Bearer <GATEWAY_SECRET>` (constant-time SHA-256 comparison) and per-IP sliding-window rate limiting (`120` req / `60s` default):

| Method & Path | Purpose |
| --- | --- |
| `GET /v1/health` | Unauthenticated operational health probe (`acpConnected`, `activeTasks`, `queuedTasks`, `uptimeMs`). |
| `POST /v1/pair` | Validates single-use pairing code and records paired user (`x-idempotency-key` supported). |
| `POST /v1/disconnect` | Revokes pairing for the given `telegramUserId`. |
| `GET /v1/workspaces?telegramUserId=...` | Returns public workspace metadata (`id`, `name`, `displayPath`) for the paired user. |
| `GET /v1/sessions?telegramUserId=...&workspaceId=...` | Lists saved remote sessions owned by `telegramUserId`. |
| `POST /v1/sessions` | Creates a new ACP session inside an authorized workspace (`201 Created`). |
| `POST /v1/sessions/:sessionId/resume` | Reloads an existing session via ACP `loadSession` (replay chunks suppressed). |
| `GET /v1/sessions/:sessionId?telegramUserId=...` | Inspects one session and its recent tasks. |
| `POST /v1/tasks` | Enqueues a prompt in an authorized workspace/session and returns `202 Accepted` immediately. |
| `GET /v1/tasks?telegramUserId=...&limit=...` | Returns gateway counters plus recent tasks for `telegramUserId`. |
| `GET /v1/tasks/:taskId?telegramUserId=...` | Inspects one task (`latest` supported). |
| `GET /v1/tasks/:taskId/summary?telegramUserId=...` | Returns task summary (`latest` supported). |
| `GET /v1/tasks/:taskId/result?telegramUserId=...` | Returns `{ finalResponse, summary, error, completedAt }` (`latest` supported). |
| `POST /v1/tasks/:taskId/cancel` | Requests cancellation for `active` or a specific task ID. |
| `POST /v1/approvals/:approvalId` | Resolves a pending ACP tool-permission request (`allow_once` or `reject`). |

Over Track B (`/ws/tunnel`), `RelayTunnelClient`:

1. Authenticates with `{ type: 'auth', gatewayId, tunnelSecret }` (Trust-On-First-Use registration + SHA-256 verification stored in `cloud-state.json`).
2. Receives `tunnel_request` frames and executes them against loopback `http://127.0.0.1:<port>` using the local Bearer secret (`30s` timeout).
3. Relays outbound `sendMessage` / `editMessageText` calls back through `{ type: 'telegram_api', method, payload }`, which `remote-cloud` authorizes only for `chat_id` values currently paired to that `gatewayId` (`403` otherwise).

## Task lifecycle, lock ownership, idempotency, and retention

- **Lock acquisition & startup ordering**: `RemoteGatewayServer` acquires the exclusive `gateway.lock.json` claim **before** running `taskManager.initialize()` / `markInFlightTasksInterrupted()`, modifying `config.json`, or binding its HTTP listener. A competing gateway process cannot mutate an active gateway's shared task state, and any startup failure (recovery, listener bind, or cloud relay connect) releases only the lock owned by that process's `claimId`.
- **Task state machine**: `accepted` -> `queued` -> `running` <-> `waiting_approval` -> terminal (`succeeded`, `failed`, `cancelled`, or `interrupted`).
- **Per-session serialization**: Prompts sharing a session wait in queue so a follow-up message never aborts an active ACP turn (`maxConcurrentTasks` defaults to `2`).
- **Concurrent idempotency & retry semantics**:
  - **Telegram Serverless (`tgcloud`)**: Incoming updates atomically claim `processed_updates.update_id` (`status = 'processing'`) via SQLite `ON CONFLICT DO NOTHING` before running handler logic. Concurrent duplicate deliveries receive no duplicate execution; stale `processing` claims (`> 60s`) or unhandled `failed` claims can be recovered via optimistic compare-and-swap.
  - **Local Remote Gateway (`/v1/pair`, `/v1/sessions`, `/v1/tasks`, `/v1/approvals/:id`)**: Keys are scoped to `(method, pathname, telegramUserId, key)` and payload hash, and atomically claimed as `in_progress` before async ACP calls. Concurrent in-flight duplicates receive HTTP `409 Conflict` (`status: 'in_progress'`, `Retry-After: 1`); completed retries return the persisted original response (`24h` TTL); failed submissions release their claim so retries succeed; abandoned `in_progress` claims from crashed gateways are cleared on lock-owning startup.
- **Serverless database retention & migration**:
  - Completed/failed `processed_updates` are retained for **24 hours**; active `processing` records are never purged by retention cleanup. If an update is redelivered after its 24h record expires, it is treated as a fresh update (consumed pairing codes and approvals remain single-use).
  - Active/pending `task_refs` (`accepted`, `queued`, `running`, `waiting_approval`) and references tied to a user's `activeSessionId` are preserved; terminal `task_refs` expire after **7 days**. Cleanup runs in bounded batches (`50` rows max per table).
  - Existing `tgcloud` installations upgrading to this schema must run `npx tgcloud push && npx tgcloud migrate`. All new columns use safe additive defaults.
- **Outbound notification readiness**: `m31a remote setup` enforces the required outbound transport (`telegram-bot-token` for Serverless, `--cloud-url` for Relay), `m31a remote doctor` verifies the active transport (`api.telegram.org/getMe` or relay `/health`) and running gateway readiness without printing secrets, and `/v1/health` + `status` surface `outboundNotificationsReady` and `notificationTransport`.
- **CI validation & known limitations**:
  - Both `integrations/telegram-serverless` and `integrations/remote-cloud` run static validation (`npm run validate`) and credential-free Vitest suites (`npm run test:ci`) in GitHub Actions (`.github/workflows/ci.yml` `integrations` job across Node 20 and 22).
  - **Live deployment boundary:** Local and CI tests use mock Bot API / `sdk` doubles and local SQLite/HTTP test harnesses; end-to-end delivery against Telegram's live servers (`api.telegram.org` and `npx tgcloud push` / `migrate`) requires real `@BotFather` / `TGCLOUD_TOKEN` credentials in a live environment.
- **Safety boundaries**:
  - `AcpClientAdapter` declares `clientCapabilities: {}` so M31A Core never routes local filesystem or shell primitives to Telegram.
  - M31A policy denials and folder-trust rules cannot be overridden remotely.
  - Internal `agent_thought_chunk` reasoning streams are never forwarded to Telegram.
  - Crashed or restarted gateways mark in-flight tasks `interrupted` without auto-replaying them, allowing safe manual inspection or `/resume <sessionId>`.
- **Local state files** (in `~/.m31a/remote/` or `$M31A_REMOTE_DATA_DIR`, all written atomically with `0o700`/`0o600` modes):
  - `config.json` — gateway bind host/port, `gatewayId`, `publicUrl`/`cloudUrl`, concurrency/timeouts, registered workspaces.
  - `auth.json` — paired Telegram users and pending hashed pairing challenge.
  - `sessions.json` — remote session registry mapped to local workspaces.
  - `tasks.json` — durable task records, activity previews, final responses, and summaries.
  - `idempotency.json` — 24-hour TTL deduplicated response and in-progress claim store scoped by user/route/key.
  - `gateway.lock.json` — single-instance PID/claim lock.
  - `logs/gateway.log` & `logs/acp-stderr.log` — redacted runtime logs.

## Revocation & troubleshooting

### Immediately revoke remote access

```bash
m31a remote pair --revoke
m31a remote config rotate-secret
m31a remote stop
```

### Common issues

| Symptom | Cause & Fix |
| --- | --- |
| **`m31a` command not found** in a source checkout | Run `npm run bundle` and invoke `node bundle/m31a.js remote ...`, or symlink `bundle/m31a.js` onto `PATH`. |
| **`Gateway ... is offline` (503)** in Telegram | Start your local gateway (`m31a remote connect` for Track B, or `m31a remote start` + tunnel for Track A). |
| **Pairing failed / code expired** | Pairing challenges expire after 10 minutes (`600s`) and are single-use. Re-run `m31a remote connect` or `m31a remote pair`. |
| **First `/new` or `/task` takes ~8–15s** | Cold-starting the managed `m31a --acp` subprocess initializes model auth once; subsequent calls reuse the live ACP connection. |
| **Track A messages succeed locally but Telegram never receives completion cards** | Verify `m31a remote doctor` shows a valid `telegram-bot-token` (required on the workstation in Track A for outbound Bot API pushes). |
| **`remote start` says another gateway is running** | Run `m31a remote status` or `m31a remote stop`; stale PID locks are automatically cleaned up if the process exited. |

## Next steps

- Follow the hands-on [Telegram Remote Assistant Tutorial](/en/tutorials/telegram-remote-assistant).
- Inspect [ACP Integration](/en/guides/acp) and [CLI Reference](/en/reference/cli).
