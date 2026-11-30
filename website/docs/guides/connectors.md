---
id: connectors
title: Chat connectors
sidebar_label: Connectors
description: Bridge M31A messages to chat systems with the webhook connector.
---

Connectors let M31A send and receive messages through external chat systems.
The connector subsystem lives in `packages/cli/src/connectors/` and registers a
generic **webhook** connector by default.

## CLI usage

```bash
m31a connect list
m31a connect start webhook
m31a connect stop webhook
m31a connect send webhook default "Build finished successfully"
```

The `send` signature is:

```text
connect send <connector> <channel> <text...>
```

The default action is `list`. `start` and `stop` take a connector name;
`send` takes a connector name, a channel (default `default`), and message text.

## Configuration

The webhook connector's endpoint and channel mappings are configured locally.
Keep webhook URLs secret — they grant the ability to post into your workspace's
chat channels. Environment variable redaction
(`security.environmentVariableRedaction`) can help keep secrets out of tool
output.

## Security considerations

- Treat inbound messages as untrusted input to the agent.
- Restrict who can post to the webhook endpoint.
- Avoid sending credentials or sensitive file contents through connectors.

## Next steps

See [Hub and scheduling](./hub-and-scheduling.md) for the local daemon that can
drive automated runs.
