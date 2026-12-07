# M31A Remote Cloud Service (Self-Hosted)

Self-hosted **Telegram Bot + Multi-Tenant WebSocket Tunnel Relay** for **M31A
Remote Assistant**.

Deploy this on your own VPS, Docker host, Fly.io, or Cloud Run if you prefer
running your own relay server instead of Telegram Serverless + a local
`cloudflared` tunnel. Once running, connect any workstation via outbound
WebSocket using:

```bash
m31a remote connect --cloud-url https://your-relay.example.com
```

without installing `cloudflared` or opening inbound firewall ports on your
workstation.

## Architecture

```text
Telegram User -> Your Telegram Bot (@YourM31ABot)
                         |
                         v
              Your M31A Remote Cloud (this service)
                - Telegram Webhook or Long-Polling handler
                - Per-user paired_users & tunnelSecretHash registry
                - Outbound Bot API relay (BOT_TOKEN stays on your server)
                         |
                         | WebSocket /ws/tunnel (per user gatewayId)
                         v
        Workstation: m31a remote connect --cloud-url https://your-relay.example.com
                         |
                         v
              Existing M31A ACP Core Runtime
```

## Quick Start (Self-Hosted or Production Deployment)

```bash
cp .env.example .env
# Set TELEGRAM_BOT_TOKEN from @BotFather (once for the hosted bot)
TELEGRAM_BOT_TOKEN="123456:..." TELEGRAM_POLLING=true npm start
```

Or deploy via Docker:

```bash
docker build -t m31a-remote-cloud .
docker run -p 8787:8787 -v m31a_cloud_data:/data -e TELEGRAM_BOT_TOKEN="123456:..." m31a-remote-cloud
```

In webhook mode (`TELEGRAM_POLLING=false`), set `TELEGRAM_WEBHOOK_SECRET` and
point Telegram's webhook to `https://<your-cloud-domain>/telegram/webhook`.
