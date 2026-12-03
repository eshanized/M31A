---
title: M31A DevTools inspector
description: Enable the integrated DevTools UI to inspect M31A network activity, console logs, and sessions.
---

M31A includes an integrated developer-tools inspector for activity produced by CLI sessions. It provides a Network view, a Console view, session connection status, and JSONL log import/export. It is intended for local development and troubleshooting and is disabled by default.

## Enable DevTools

Set \`general.devtools\` to \`true\`:

\`\`\`json
{
  "general": {
    "devtools": true
  }
}
\`\`\`

Start an interactive M31A session. The CLI initializes activity capture in a local buffer. Press **F12** to start or connect to the DevTools server and attach the network transport.

The default address is \`http://localhost:25417\`. The service binds to the loopback interface (\`127.0.0.1\`), so it is intended for access from the same machine. Initialization is tied to the interactive CLI path; do not expect the UI to open automatically for a headless \`m31a -p\` run.

## What you can inspect

**Network** displays activity events and request/response information, including streamed chunks and duration tracking where available.

**Console** displays captured \`log\`, \`warn\`, \`error\`, \`debug\`, and \`info\` messages.

**Sessions and logs** supports multiple CLI sessions, live connection status, JSONL activity-log import, and current-session log export.

The server exposes a WebSocket ingestion endpoint at \`/ws\` and an event stream at \`/events\`. These are implementation endpoints; most users should use the UI.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| F12 does not open DevTools | Confirm \`general.devtools\` is true and the session is interactive. |
| The page does not load | Check whether port 25417 is occupied and whether a local DevTools instance is reachable. |
| No network activity appears | Press F12 to attach the UI transport; activity may have been buffered before the UI opened. |
| Another instance is running | M31A probes the default port and can connect to an existing local instance. |
| You need to share logs | Export session logs and review them for secrets before sharing. |

## Security and privacy

Keep the inspector on the local machine. Do not expose its port to an untrusted network. Before publishing raw activity logs, check for authorization data, URLs, request content, and other sensitive information.

Related: [Configuration](./configuration.md), [Telemetry reference](../reference/telemetry.md), [Troubleshooting](./troubleshooting.md).
