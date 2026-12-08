---
title: Extensions
description: Install, link, configure, and author M31A extensions.
---

Extensions bundle commands, skills, agents, MCP servers, hooks, policies, and
themes into a reusable unit. Extension management is implemented in
`packages/cli/src/config/extension-manager.ts`.

## CLI commands

```bash
m31a extensions install <source>
m31a extensions uninstall <name>
m31a extensions list
m31a extensions update [name]
m31a extensions disable <name>
m31a extensions enable <name>
m31a extensions link <path>
m31a extensions new <name>
m31a extensions validate <path>
m31a extensions config <name>
```

`extension` is an alias for `extensions`. A `-e/--extensions` CLI flag selects
which extensions to load for one invocation; `-l/--list-extensions` lists them
and exits.

In the TUI, `/extensions` supports `list`, `update`, `disable`, `enable`,
`install`, `link`, `uninstall`, `explore`, `reload`, and `config`.

## Installation sources

- Git repositories, cloned and tracked in an extension lockfile.
- Local directories via `link`, useful during development.
- Registry entries from the official catalogue (`https://m31a.tonmoyinfrastructure.org/extensions/registry.json`, browsable via `/extensions explore` when `experimental.extensionRegistry` is enabled, or customized via `experimental.extensionRegistryURI` / `M31A_EXTENSION_REGISTRY_URI`).

`security.blockGitExtensions` blocks Git-based installation entirely, and
`security.allowedExtensions` restricts sources by regular expression.

## Bundled examples

The repository includes example extensions under
`packages/cli/src/commands/extensions/examples/` and `bundle/examples/`:

| Example | Demonstrates |
| --- | --- |
| `custom-commands` | Defining custom slash commands. |
| `exclude-tools` | Restricting the tool set. |
| `hooks` | Event hooks. |
| `mcp-server` | Bundling an MCP server. |
| `policies` | Policy rules. |
| `skills` | Bundled agent skills. |
| `themes-example` | Custom themes. |

## Settings

```json
{
  "extensions": {"disabled": []},
  "experimental": {
    "extensionManagement": true,
    "extensionConfig": true,
    "extensionRegistry": true,
    "extensionReloading": false
  },
  "admin": {"extensions": {}}
}
```

Enable `extensionReloading` to load and unload extensions without restarting
the CLI. Admin settings can restrict extension installation and use.

## Development tips

- Run `m31a extensions validate <path>` before sharing an extension.
- Use `link` during development so changes are picked up without reinstalling.
- Keep credentials out of extension configuration; prompt for them instead.
- Review extension hook and MCP definitions as you would review executable code.

## Next steps

See [MCP](/en/guides/mcp), [Skills](/en/guides/skills), and [Hooks](/en/guides/hooks) for the
individual extension points.
