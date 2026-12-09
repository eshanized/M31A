---
title: Sessions and context
description: Session persistence, resume, checkpoints, rewind, memory, and context compression.
---

M31A records conversations locally so you can resume work and search past
sessions. History V2 adds independent conversation branches and an append-only
lifecycle event stream while preserving the existing JSONL message records.
`chatRecordingService.ts` manages the transcript; a local SQLite index supports
full-text history search.

## Starting and resuming sessions

```bash
m31a --resume latest
m31a --resume 5
m31a --session-file /path/to/session.json
m31a --session-id my-custom-id
m31a --list-sessions
m31a --delete-session 3
```

`--resume`, `--session-id`, and `--session-file` are mutually exclusive.
`--prompt-interactive` executes a prompt and then stays in the interactive UI.

If a previous run ended mid-response (crash, closed terminal, cancelled
request), resuming the session restores the partial assistant text that had
already been received, marked with a short status line such as "Response
interrupted before completion" — it is not presented as a finished answer,
and earlier superseded retry attempts are shown separately. Tool calls that
were still running keep their last recorded state; because they may have
partially executed, check the workspace before asking M31A to continue, and
expect the next prompt to start a fresh response rather than replaying the
interrupted one.

In-app, use:

- `/chat` to browse history, preview transcripts, and switch between branches;
- `/chat tag <session-id-or-number> <tag>` to label a saved conversation (`-<tag>` removes it);
- `/chat list|save|resume|delete|share|checkpoints`,
- `/resume` to pick a session,
- `/clear` (alias `/new`) to start a new session,
- `/export-session` to write a session record to disk.

## Checkpoints and rewind

Checkpointing records file state so you can restore earlier points in a
session. Enable it with:

```json
{
  "general": {"checkpointing": {"enabled": true}}
}
```

Use `/chat checkpoints` to list snapshots and `/restore` to restore files.
`/rewind` opens the prior prompts; choosing one creates a separate branch from
the messages before that prompt and places the prompt back in the input for
editing. The original session is not truncated. Conversation branching does
not restore files automatically; use `/restore` when you explicitly want to
change workspace files.

The history browser supports `i` for a read-only preview, `p` to pin or unpin,
`a` to archive or unarchive, and `v` to switch to archived conversations.
Pinned conversations are exempt from automatic retention. Archived
conversations remain subject to the age/count retention policy.

## Session retention

`general.sessionRetention` controls automatic cleanup:

| Key | Default | Meaning |
| --- | --- | --- |
| `enabled` | `true` | Enable cleanup. |
| `maxAge` | `30d` | Delete chats older than this period. |
| `maxCount` | unset | Keep at most this many recent sessions. |
| `minRetention` | `1d` | Safety floor for retention. |

## Context compression

As the conversation grows, M31A compacts history automatically. The core
`chatCompressionService.ts` triggers at a fraction of the context window and
protects the most recent turns; retrieval tools can be exempted from collapse.

```json
{
  "model": {
    "compressionThreshold": 0.5,
    "maxSessionTurns": -1,
    "summarizeToolOutput": {}
  },
  "contextManagement": {
    "historyWindow": {"maxTokens": 150000, "retainedTokens": 40000},
    "messageLimits": {
      "normalMaxTokens": 2500,
      "retainedMaxTokens": 12000,
      "normalizationHeadRatio": 0.25
    }
  }
}
```

Manual controls: `/compress` (aliases `/summarize`, `/compact`) and
`/context-window`. The `PreCompress` hook event runs before compaction.

## Workspace memory (`M31A.md`)

M31A discovers `M31A.md` files as durable instructions. The discovery walk
stops at configured boundary markers (`.git` by default). Use `/init` to create
a starter file, `/memory show` to inspect loaded memory, and
`/memory reload` to refresh it. See
[Configuration](/en/guides/configuration#context-files-m31amd) for the related
settings.

## Including extra directories

```bash
m31a --include-directories ../lib,../shared
```

Or set `context.includeDirectories` in settings. Missing directories are
skipped, and `context.loadMemoryFromIncludeDirectories` controls whether their
`M31A.md` files are scanned on reload.

## Next steps

- Read [External session continuation](/en/guides/external-session-continuation) to continue unfinished OpenCode sessions in M31A.
- Read [Worktrees](/en/guides/worktrees) for isolated sessions.
- Read [Headless mode](/en/guides/headless-mode) for scripted session usage.
