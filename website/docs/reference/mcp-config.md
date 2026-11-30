---
id: mcp-config
title: MCP server configuration
sidebar_label: MCP config
description: Exact MCP server fields, transports, timeouts, OAuth, and configuration precedence.
---

MCP server definitions live in the `mcpServers` object in settings and in
extension manifests. The runtime types are in
`packages/core/src/config/config.ts`; client logic is in `mcp-client.ts`.

## Server fields

| Field | Purpose |
| --- | --- |
| `command` | Executable for stdio transport. |
| `args` | Argument array for stdio. |
| `env` | Environment variables for the server. |
| `cwd` | Working directory for stdio. |
| `url` | HTTP/SSE endpoint. |
| `httpUrl` | Deprecated HTTP/SSE endpoint. |
| `type` | `sse` or `http` transport hint in core; settings schema also documents `stdio`. |
| `headers` | HTTP headers for remote servers. |
| `tcp` | WebSocket target. |
| `timeout` | Operation timeout in milliseconds. |
| `trust` | Whether the server is trusted. |
| `description` | Human-readable description. |
| `includeTools` / `excludeTools` | Tool filters. |
| `oauth` | OAuth configuration object. |
| `authProviderType`, `targetAudience`, `targetServiceAccount` | Advanced auth fields. |

## Examples

```json
{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"],
      "timeout": 30000
    },
    "remote": {
      "url": "https://example.com/mcp",
      "type": "http",
      "headers": {"X-Example": "value"}
    }
  }
}
```

## Transports and defaults

- `httpUrl` takes priority when present (deprecated; a warning is emitted if
  both `httpUrl` and `url` are set).
- `url` with `type: http` or `type: sse` selects that transport; `url` without a
  type uses Streamable HTTP and falls back to SSE on HTTP 404.
- Stdio requires a trusted folder. Environment values are sanitized and
  `${...}` references are expanded from the sanitized environment.
- The default timeout is **10 minutes** for connect, call, and list operations.
- OAuth supports explicit `authorizationUrl` and `tokenUrl`, or discovery via
  `WWW-Authenticate` and OAuth metadata.

## Merge and precedence

- Settings `mcpServers` is a shallow-merged object across scopes.
- Admin allowlists filter servers and clear `serverCommand`; admin-required
  servers are injected afterward.
- When an extension and a user configuration define the same server, the user
  configuration is the override.
- `includeTools` is intersected across definitions; `excludeTools` is unioned;
  `env` objects are merged.
- Two extensions defining the same server name are skipped to avoid ambiguity.
- Session enablement files and `mcp.allowed` / `mcp.excluded` can disable a
  server. `--allowed-mcp-server-names` restricts servers for one invocation.

## Management

```bash
m31a mcp add <name> <commandOrUrl> [args...]
m31a mcp list
m31a mcp enable <name>
m31a mcp disable <name>
m31a mcp remove <name>
```

In the TUI: `/mcp auth`, `list`, `desc`, `schema`, `reload`, `enable`, `disable`.

## Next steps

See [MCP](../guides/mcp.md), [MCP tutorial](../tutorials/custom-mcp-server.md),
and [Policy format](./policy-format.md).
