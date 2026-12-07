---
title: Remote Control M31A via Telegram
description: Hands-on tutorial to set up your own Telegram bot, connect a local M31A workspace, run tasks remotely, approve tools inline, and resume sessions across restarts.
---

# Remote Control M31A via Telegram

In this tutorial you will connect a real Telegram bot (`@BotFather`) to your local M31A workstation, authorize a repository, submit a task from your phone, respond to a live tool-permission card, and resume your session after restarting the gateway.

- **Time:** 10 minutes
- **Prerequisites:** M31A installed and authenticated (`nvidia-nim`, `groq`, `openrouter`, or custom provider), Node.js 20+, and a Telegram account.

> **Your bot, your infrastructure:** M31A never routes your code through a central M31A server. Choose **Track A (Self-Hosted Relay in Long-Polling Mode)** for zero-firewall setup in ~2 minutes, or **Track B (Telegram Serverless)** if you prefer serverless V8 hosting with an HTTPS tunnel.

## Step 1: Create your bot in Telegram

1. Open Telegram and start a chat with **`@BotFather`**.
2. Send `/newbot`, choose a display name (for example `My M31A Assistant`), and a username ending in `bot` (for example `my_m31a_dev_bot`).
3. Copy the **Bot API token** (`123456789:AAH...`). Keep it secret.

## Step 2: Verify M31A readiness and register a workspace

Navigate to a repository you want M31A to access remotely:

```bash
cd ~/Projects/M31A
m31a remote workspaces add m31a . --name "M31A"
m31a remote doctor
```

Confirm `[ok] M31A provider auth valid` and `[ok] Workspace "m31a" ... (trust: trusted)` appear. *(If running from a repo checkout without a global install, substitute `node bundle/m31a.js` for `m31a`.)*

## Step 3: Launch your Telegram backend

### Track A — Self-Hosted Relay (`integrations/remote-cloud`, fastest live setup)

Open **Terminal 1** to start the relay in long-polling mode (works locally or on any VPS/Docker host without opening inbound firewall ports):

```bash
cd ~/Projects/M31A/integrations/remote-cloud
npm install
TELEGRAM_BOT_TOKEN="<your-botfather-token>" TELEGRAM_POLLING=true npm start
```

Wait until you see:

```text
[m31a-remote-cloud] listening on http://127.0.0.1:8787 (bot: @YourBot)
[m31a-remote-cloud] Telegram long-polling enabled
```

Open **Terminal 2** inside your workspace and connect outbound over WebSocket:

```bash
cd ~/Projects/M31A
m31a remote connect --cloud-url http://127.0.0.1:8787
```

*(Point `--cloud-url` at `https://your-relay.example.com` if you deployed `integrations/remote-cloud` on a remote VPS/Docker server.)*

### Track B — Alternative: Telegram Serverless (`integrations/telegram-serverless`)

If you prefer hosting the bot handlers on Telegram's `tgcloud` platform:

1. Start an HTTPS tunnel pointing at the local gateway port:
   ```bash
   cloudflared tunnel --url http://127.0.0.1:38470
   ```
2. Run the guided wizard and pick **Telegram Serverless**:
   ```bash
   m31a remote setup --mode serverless
   ```
3. Push code and apply SQLite migrations:
   ```bash
   cd ~/Projects/M31A/integrations/telegram-serverless
   export TGCLOUD_TOKEN="<your-tgcloud-token>"
   npx tgcloud push && npx tgcloud migrate
   ```
4. Start your local gateway daemon:
   ```bash
   m31a remote start
   m31a remote pair
   ```

## Step 4: Pair your Telegram account

In **Terminal 2** (Track A), `m31a remote connect` prints both a clickable deep link and a manual command:

```text
Open Telegram to connect immediately:
  https://t.me/YourBot?start=pair_gw_51377212a85ce62e_49c3d81c20d1...

Or send this command to the M31A bot in a private chat:
  /pair gw_51377212a85ce62e.49c3d81c20d1...
```

Open that link in Telegram and tap **Start** (must be a private chat; group chats are rejected). You will receive a welcome card confirming your Gateway ID, auto-selected workspace, and inline quick-action buttons.

Send `/start` at any time to reopen your interactive dashboard (`Workspaces`, `Status`, `Sessions`, `New Session`, `Commands`).

## Step 5: Inspect workspaces and run a read-only task

1. Tap **📁 Workspaces** (or send `/workspaces`) to verify your repository appears with `✅ (selected)`.
2. Send any plain text message — no `/task` prefix required:
   ```text
   Read package.json and list the workspaces defined in this repository.
   ```
3. Watch M31A reply with:
   - **🚀 Task Accepted** (with inline **Check Status** and **Cancel Task** buttons)
   - Live progress edits while M31A runs
   - **✅ M31A Task Completed** with a summary and **📄 Full Result** / **📝 Summary** buttons.
4. Tap **📄 Full Result** (or send `/result`) and **📊 Status** (or send `/status`) to inspect results and ACP status.

## Step 6: Approve or reject a tool permission request inline

Ask M31A to perform an operation gated by M31A's approval policy:

```text
Run git status and tell me the current branch and modified files.
```

M31A pauses execution and delivers a **🔐 M31A Permission Request** card to Telegram with:

- Operation details and target
- A countdown timer (`default: 300s`)
- Inline **✅ Allow once** and **🛑 Reject** buttons

Tap **✅ Allow once**. M31A updates the card immediately, runs `git status` locally on your workstation via ACP, and sends the completed answer back to Telegram.

*(Try asking M31A to create a scratch file in `/tmp` and tap **🛑 Reject** to verify rejection blocks execution safely.)*

## Step 7: Cancel tasks and resume sessions across restarts

1. Start a longer analysis prompt and tap **🛑 Cancel Task** (or send `/cancel`) mid-run to test ACP `session/cancel`.
2. Stop **Terminal 2** (`Ctrl+C`), then reconnect (`m31a remote connect --cloud-url http://127.0.0.1:8787`).
3. In Telegram, send `/sessions` and tap **▶️ Resume `<id>`** on your earlier session — M31A reloads the conversation from local session storage via ACP `loadSession` so you can continue where you left off.

## Step 8: Clean up and revoke access

When testing is finished:

- Send `/disconnect` in Telegram (or run `m31a remote pair --revoke` locally).
- Press `Ctrl+C` in both terminals (or run `m31a remote stop` if running as a background daemon).

## Further reading

- [Telegram Remote Assistant Reference](../integrations/telegram-remote-assistant.md)
- [ACP Integration Guide](../guides/acp.md)
- [CLI Reference](../reference/cli.md)
