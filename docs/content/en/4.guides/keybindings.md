---
title: Keybindings
description: Default M31A keyboard shortcuts and how to override them.
---

M31A's shortcuts are defined in `packages/cli/src/ui/key/keyBindings.ts` and
grouped into eleven categories. Press `?` in the UI for the in-app shortcut
list, or run `/shortcuts`.

## Default shortcuts

The category tables below are generated from the default keybinding registry in
`packages/cli/src/ui/key/keyBindings.ts`.

<!-- KEYBINDINGS-AUTOGEN:START -->

### Basic Controls

| Command         | Action                                                          | Keys                |
| --------------- | --------------------------------------------------------------- | ------------------- |
| `basic.confirm` | Confirm the current selection or choice.                        | `Enter`             |
| `basic.cancel`  | Dismiss dialogs or cancel the current focus.                    | `Esc`<br />`Ctrl+[` |
| `basic.quit`    | Cancel the current request or quit the CLI when input is empty. | `Ctrl+C`            |
| `basic.exit`    | Exit the CLI when the input buffer is empty.                    | `Ctrl+D`            |

### Cursor Movement

| Command            | Action                                      | Keys                                       |
| ------------------ | ------------------------------------------- | ------------------------------------------ |
| `cursor.home`      | Move the cursor to the start of the line.   | `Ctrl+A`<br />`Home`                       |
| `cursor.end`       | Move the cursor to the end of the line.     | `Ctrl+E`<br />`End`                        |
| `cursor.up`        | Move the cursor up one line.                | `Up`                                       |
| `cursor.down`      | Move the cursor down one line.              | `Down`                                     |
| `cursor.left`      | Move the cursor one character to the left.  | `Left`                                     |
| `cursor.right`     | Move the cursor one character to the right. | `Right`<br />`Ctrl+F`                      |
| `cursor.wordLeft`  | Move the cursor one word to the left.       | `Ctrl+Left`<br />`Alt+Left`<br />`Alt+B`   |
| `cursor.wordRight` | Move the cursor one word to the right.      | `Ctrl+Right`<br />`Alt+Right`<br />`Alt+F` |

### Editing

| Command                | Action                                           | Keys                                                     |
| ---------------------- | ------------------------------------------------ | -------------------------------------------------------- |
| `edit.deleteRightAll`  | Delete from the cursor to the end of the line.   | `Ctrl+K`                                                 |
| `edit.deleteLeftAll`   | Delete from the cursor to the start of the line. | `Ctrl+U`                                                 |
| `edit.clear`           | Clear all text in the input field.               | `Ctrl+C`                                                 |
| `edit.deleteWordLeft`  | Delete the previous word.                        | `Ctrl+Backspace`<br />`Alt+Backspace`<br />`Ctrl+W`      |
| `edit.deleteWordRight` | Delete the next word.                            | `Ctrl+Delete`<br />`Alt+Delete`<br />`Alt+D`             |
| `edit.deleteLeft`      | Delete the character to the left.                | `Backspace`<br />`Ctrl+H`                                |
| `edit.deleteRight`     | Delete the character to the right.               | `Delete`<br />`Ctrl+D`                                   |
| `edit.undo`            | Undo the most recent text edit.                  | `Ctrl+Z`<br />`Alt+Z`<br />`Cmd/Win+Z`                   |
| `edit.redo`            | Redo the most recent undone text edit.           | `Ctrl+Shift+Z`<br />`Shift+Cmd/Win+Z`<br />`Alt+Shift+Z` |

### Scrolling

| Command           | Action                   | Keys                          |
| ----------------- | ------------------------ | ----------------------------- |
| `scroll.up`       | Scroll content up.       | `Shift+Up`                    |
| `scroll.down`     | Scroll content down.     | `Shift+Down`                  |
| `scroll.home`     | Scroll to the top.       | `Ctrl+Home`<br />`Shift+Home` |
| `scroll.end`      | Scroll to the bottom.    | `Ctrl+End`<br />`Shift+End`   |
| `scroll.pageUp`   | Scroll up by one page.   | `Page Up`                     |
| `scroll.pageDown` | Scroll down by one page. | `Page Down`                   |

### History & Search

| Command                 | Action                                       | Keys     |
| ----------------------- | -------------------------------------------- | -------- |
| `history.previous`      | Show the previous entry in history.          | `Ctrl+P` |
| `history.next`          | Show the next entry in history.              | `Ctrl+N` |
| `history.search.start`  | Start reverse search through history.        | `Ctrl+R` |
| `history.search.submit` | Submit the selected reverse-search match.    | `Enter`  |
| `history.search.accept` | Accept a suggestion while reverse searching. | `Tab`    |

### Navigation

| Command               | Action                                             | Keys            |
| --------------------- | -------------------------------------------------- | --------------- |
| `nav.up`              | Move selection up in lists.                        | `Up`            |
| `nav.down`            | Move selection down in lists.                      | `Down`          |
| `nav.dialog.up`       | Move up within dialog options.                     | `Up`<br />`K`   |
| `nav.dialog.down`     | Move down within dialog options.                   | `Down`<br />`J` |
| `nav.dialog.next`     | Move to the next item or question in a dialog.     | `Tab`           |
| `nav.dialog.previous` | Move to the previous item or question in a dialog. | `Shift+Tab`     |

### Suggestions & Completions

| Command                 | Action                                  | Keys                 |
| ----------------------- | --------------------------------------- | -------------------- |
| `suggest.accept`        | Accept the inline suggestion.           | `Tab`<br />`Enter`   |
| `suggest.focusPrevious` | Move to the previous completion option. | `Up`<br />`Ctrl+P`   |
| `suggest.focusNext`     | Move to the next completion option.     | `Down`<br />`Ctrl+N` |
| `suggest.expand`        | Expand an inline suggestion.            | `Right`              |
| `suggest.collapse`      | Collapse an inline suggestion.          | `Left`               |

### Text Input

| Command                              | Action                                                                    | Keys                                                                                |
| ------------------------------------ | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `input.submit`                       | Submit the current prompt.                                                | `Enter`                                                                             |
| `input.queueMessage`                 | Queue the current prompt to be processed after the current task finishes. | `Tab`                                                                               |
| `input.queuePrompt`                  | Queue the current prompt with Ctrl+Enter while the agent is running.      | `Ctrl+Enter`                                                                        |
| `input.steer`                        | Steer the current input into the running turn with Ctrl+S.                | `Ctrl+S`                                                                            |
| `input.newline`                      | Insert a newline without submitting.                                      | `Ctrl+Enter`<br />`Cmd/Win+Enter`<br />`Alt+Enter`<br />`Shift+Enter`<br />`Ctrl+J` |
| `input.openExternalEditor`           | Open the current prompt or the plan in an external editor.                | `Ctrl+G`<br />`Ctrl+Shift+G`                                                        |
| `input.deprecatedOpenExternalEditor` | Deprecated command to open external editor.                               | `Ctrl+X`                                                                            |
| `input.paste`                        | Paste from the clipboard.                                                 | `Ctrl+V`<br />`Cmd/Win+V`<br />`Alt+V`                                              |

### App Controls

| Command                       | Action                                                                                                                                             | Keys               |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| `app.showErrorDetails`        | Toggle the debug console for detailed error information.                                                                                           | `F12`              |
| `app.showFullTodos`           | Toggle the full TODO list.                                                                                                                         | `Ctrl+T`           |
| `app.toggleMarkdown`          | Toggle Markdown rendering.                                                                                                                         | `Alt+M`            |
| `app.toggleMcpStatus`         | Show or hide the MCP status section in the sidebar.                                                                                                | `Alt+Shift+M`      |
| `app.toggleCopyMode`          | Toggle copy mode when in alternate buffer mode.                                                                                                    | `F9`               |
| `app.toggleMouseMode`         | Toggle mouse mode (scrolling and clicking).                                                                                                        | `Ctrl+S`           |
| `app.toggleYolo`              | Toggle YOLO (auto-approval) mode for tool calls.                                                                                                   | `Ctrl+Y`           |
| `app.toggleSidebar`           | Toggle workspace sidebar visibility.                                                                                                               | `Alt+S`<br />`F10` |
| `app.cycleApprovalMode`       | Cycle through approval modes: default (prompt), auto_edit (auto-approve edits), and plan (read-only). Plan mode is skipped when the agent is busy. | `Shift+Tab`        |
| `app.showMoreLines`           | Expand and collapse blocks of content when not in alternate buffer mode.                                                                           | `Ctrl+O`           |
| `app.expandPaste`             | Expand or collapse a paste placeholder when cursor is over placeholder.                                                                            | `Ctrl+O`           |
| `app.focusShellInput`         | Move focus from M31A to the active shell.                                                                                                          | `Tab`              |
| `app.unfocusShellInput`       | Move focus from the shell back to M31A.                                                                                                            | `Shift+Tab`        |
| `app.clearScreen`             | Clear the terminal screen and redraw the UI.                                                                                                       | `Ctrl+L`           |
| `app.restart`                 | Restart the application.                                                                                                                           | `R`<br />`Shift+R` |
| `app.suspend`                 | Suspend the CLI and move it to the background.                                                                                                     | `Ctrl+Z`           |
| `app.showShellUnfocusWarning` | Show warning when trying to move focus away from shell input.                                                                                      | `Tab`              |
| `app.voiceModePTT`            | Hold to speak in Voice Mode.                                                                                                                       | `Space`            |

### Background Shell Controls

| Command                     | Action                                                             | Keys                        |
| --------------------------- | ------------------------------------------------------------------ | --------------------------- |
| `background.escape`         | Dismiss background shell list.                                     | `Esc`                       |
| `background.select`         | Confirm selection in background shell list.                        | `Enter`                     |
| `background.toggle`         | Toggle current background shell visibility.                        | `Ctrl+B`                    |
| `background.toggleList`     | Toggle background shell list.                                      | `Ctrl+L`                    |
| `background.kill`           | Kill the active background shell.                                  | `Ctrl+K`                    |
| `background.unfocus`        | Move focus from background shell to M31A.                          | `Shift+Tab`                 |
| `background.unfocusList`    | Move focus from background shell list to M31A.                     | `Tab`                       |
| `background.unfocusWarning` | Show warning when trying to move focus away from background shell. | `Tab`                       |
| `app.dumpFrame`             | Dump the current frame as a snapshot.                              | `F8`                        |
| `app.startRecording`        | Start recording the session.                                       | `F6`                        |
| `app.stopRecording`         | Stop recording the session.                                        | `F7`                        |
| `app.openCommandPalette`    | Open the fuzzy command palette.                                    | `Ctrl+Shift+P`<br />`Alt+P` |
| `app.leaderKey`             | Activate the leader key chord prefix.                              | `Alt+X`                     |

### Extension Controls

| Command            | Action                                      | Keys |
| ------------------ | ------------------------------------------- | ---- |
| `extension.update` | Update the current extension if available.  | `I`  |
| `extension.link`   | Link the current extension to a local path. | `L`  |

<!-- KEYBINDINGS-AUTOGEN:END -->

## Customizing keybindings

Create `~/.m31a/keybindings.json` (path reported by
`Storage.getUserKeybindingsPath()`). Entries merge over the defaults. Each entry
names a command ID, a `key` or `keys` array, and can **negate** a command to
remove inherited defaults:

```json
[
  { "command": "app.cycleApprovalMode", "key": "ctrl+shift+a" },
  { "command": "-basic.confirm", "key": "enter" },
  { "command": "app.openCommandPalette", "keys": ["ctrl+p", "alt+p"] }
]
```

Invalid commands or bindings are reported at load time. Vim mode can be enabled
with `general.vimMode` in settings or with `/vim`.

## Next steps

See [Slash commands](/en/guides/slash-commands) for the commands these keys
trigger.
