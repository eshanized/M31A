# M31A Companion (`m31a.vscode-ide-companion`)

VS Code companion extension for the [M31A](https://github.com/eshanized/M31A)
CLI.

## Capabilities

- **Local Authenticated MCP Bridge**: Starts a loopback Streamable HTTP MCP
  server (`127.0.0.1`) secured by Host allow-listing and a per-window bearer
  token, writing a strict-permission discovery file in the per-user IDE
  connection directory (`m31a-ide-<uid>`).
- **Integrated Terminal Environment**: Automatically injects
  `M31A_IDE_SERVER_PORT` and `M31A_IDE_WORKSPACE_PATH` into VS Code integrated
  terminals.
- **Open-File & Selection Context Sync**: Streams `ide/contextUpdate`
  notifications with recently focused workspace files, active cursor/selection
  state, and workspace trust status.
- **In-Editor Diff Reviews**: Exposes `openDiff` and `closeDiff` MCP tools so
  M31A edits can be previewed, accepted, or rejected directly inside VS Code.

## Commands

- `M31A: Run M31A in Terminal` (`m31a.runInTerminal`)
- `M31A: Show Companion Status` (`m31a.showStatus`)
- `M31A: Accept Diff Changes` (`m31a.diff.accept`)
- `M31A: Reject Diff Changes` (`m31a.diff.cancel`)
