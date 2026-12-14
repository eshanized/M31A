---
title: Keybindings
description: Default M31A keyboard shortcuts and how to override them.
---

M31A's shortcuts are defined in `packages/cli/src/ui/key/keyBindings.ts` and
grouped into ten categories. Press `?` in the UI for the in-app shortcut list,
or run `/shortcuts`.

## Default shortcuts

The category tables below are generated from the default keybinding
registry in `packages/cli/src/ui/key/keyBindings.ts`.

<!-- KEYBINDINGS-AUTOGEN:START -->
<!-- KEYBINDINGS-AUTOGEN:END -->

## Customizing keybindings

Create `~/.m31a/keybindings.json` (path reported by
`Storage.getUserKeybindingsPath()`). Entries merge over the defaults. Each
entry names a command ID, a `key` or `keys` array, and can **negate** a command
to remove inherited defaults:

```json
[
  {"command": "app.cycleApprovalMode", "key": "ctrl+shift+a"},
  {"command": "-basic.confirm", "key": "enter"},
  {"command": "app.openCommandPalette", "keys": ["ctrl+p", "alt+p"]}
]
```

Invalid commands or bindings are reported at load time. Vim mode can be enabled
with `general.vimMode` in settings or with `/vim`.

## Next steps

See [Slash commands](/en/guides/slash-commands) for the commands these keys trigger.
