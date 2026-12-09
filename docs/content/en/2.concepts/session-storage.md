---
title: Session storage
description: Where session records live, what they contain, how checkpoints and rewind work, retention rules, and the full-text search index.
---

M31A keeps conversation history locally. Nothing about a session is sent to a
remote storage service; the only network call is the model request described in
[The agent loop](/en/concepts/agent-loop).

The main implementation files are:

| File | Responsibility |
| --- | --- |
| `packages/core/src/config/storage.ts` | Resolves global and per-project paths. |
| `packages/core/src/services/chatRecordingService.ts` | Appends records to the session file. |
| `packages/core/src/services/chatRecordingTypes.ts` | Defines the record shapes. |
| `packages/core/src/utils/checkpointUtils.ts` | Maps restorable tool calls to snapshots. |
| `packages/core/src/services/gitService.ts` | Creates and restores shadow-Git snapshots. |
| `packages/core/src/services/sessionSearchIndex.ts` | SQLite + FTS5 search index. |

## 1. Where records live

Global configuration lives in `~/.m31a` (or `M31A_HOME`). Runtime state uses
`~/.m31a` normally; under macOS Seatbelt it is redirected to `~/.cache/.m31a`
because the home directory is not writable by the profile.

Per-project state lives under a hash-derived project temp directory returned by
`Storage.getProjectTempDir()`. Inside it:

```text
<project-temp>/
  chats/
    session-20260101-1200-abcd1234.jsonl   # main sessions
    <parent-session-id>/
      <subagent-session-id>.jsonl          # nested subagents
  checkpoints/
  logs/
  tool-outputs/
  memory/
  plans/
  tracker/
```

New sessions are named `session-<timestamp>-<short-id>.jsonl`. Legacy `.json`
records are migrated to `.jsonl` on resume. A session ID can also be supplied
with `--session-id` or loaded from `--session-file`.

## 2. What is stored

A `ConversationRecord` contains:

- `sessionId`, `projectHash`, `startTime`, `lastUpdated`, and `kind`
  (`main` or `subagent`);
- `directories` added during the session;
- `messages`, each with an ID, timestamp, role (`user`, model turns named
  `m31a`, `info`, `error`, `warning`), content parts, and optional display
  content;
- tool calls with ID, name, arguments, result, status, timestamp, and optional
  agent ID;
- thoughts and token summaries attached to model turns;
- an optional `summary` and `memoryScratchpad` with workflow metadata;
- History V2 branch metadata (`history`) and typed lifecycle events (`$historyEvent`);
- patch records (`$patch`), legacy rewind markers (`$rewindTo`), and metadata
  updates (`$set`).

Writing is append-oriented: new records are appended, and in-place changes such
as a tool result arriving after a scheduled call are represented as patches.
This keeps a durable trail and allows recovery from an interrupted process.
Scheduled tool calls are recorded before execution for exactly that reason.

### Incremental assistant-turn persistence and crash recovery

Assistant responses are journaled *while they stream*, not only when they
finish. Before model execution starts, the core recording service persists
an assistant-turn shell (`streaming`) with a stable message/turn ID. As
visible (non-thought) text arrives, it is appended as batched
`$assistantDelta` records — flushed after roughly 1 KiB of buffered text, on
a short idle timer, and always at lifecycle boundaries (completion,
cancellation, failure, retry, tool scheduling). Write order is serialized
through the existing append path; a failed flush keeps its buffer for the
next attempt and records a persistence error instead of claiming success.

Lifecycle transitions are appended as `$assistantTurn` records:
`streaming` → `completed`, `cancelled`, `failed`, or `superseded` (a failed
attempt replaced by a retry). Each attempt's received text is preserved
separately (`assistantAttempts` on load); only the latest attempt becomes
canonical conversation history, so a failed attempt is inspectable without
being submitted to the model as a finished answer.

If the process dies mid-stream, the next session open finds the attempt
still `streaming`, marks it `interrupted` exactly once, and restores the
last durably journaled text next to the original prompt. Truncated trailing
lines from a torn write are skipped without losing earlier records. Text
that never reached the journal (in the bounded batching window, or never
delivered by the provider) cannot be recovered — the guarantee covers
successfully committed journal data. Interrupted tool calls keep their last
journaled status (`scheduled`/`executing`/`awaiting_approval` with no
result); their outcome is unknown and they are never automatically re-run.

Pending output is flushed during orderly shutdown as well: the CLI cleanup
path that handles signals and normal termination flushes all attempts'
buffered deltas before disposing the runtime, and chat replacement
(reset/resume) flushes the outgoing chat first. A failed flush keeps its
buffer associated with the original attempt for the next retry opportunity
and is reported as a persistence warning rather than silent success.

## 3. Listing, resuming, exporting

```bash
m31a --list-sessions
m31a --resume latest
m31a --resume 5
m31a --session-file /path/to/session.jsonl
m31a --session-id my-custom-id
m31a --delete-session 3
```

`--resume`, `--session-id`, and `--session-file` are mutually exclusive. Inside
the app, `/chat list|save|resume|delete|share|checkpoints`, `/resume`, `/clear`,
and `/export-session` cover the same ground.

On resume, `M31aChat` reconstructs history with the canonical converter so tool
calls and thought parts survive the round trip. See
[Sessions and context](/en/guides/sessions-and-context) for the user-facing
commands.

## 4. Checkpoints and rewind

Checkpointing is opt-in:

```json
{
  "general": {"checkpointing": {"enabled": true}}
}
```

When enabled, `GitService` maintains a **shadow Git repository** independent of
your project's Git history. Before a restorable edit, it creates a file snapshot
commit and keeps it reachable under `refs/m31a/checkpoints/...`.
`processRestorableToolCalls()` maps each tool call to a checkpoint file named
from the timestamp, file name, and tool name.

- `/chat checkpoints` lists available snapshots.
- `/rewind` returns the conversation to an earlier message.
- `/restore` restores files from a selected snapshot.

Restores are transactional: the service commits a pre-restore backup under
`refs/m31a/restore-transactions/...` and rolls back to it if the restore fails.
Git must be installed for checkpointing; if it is missing, startup fails with an
explicit error rather than silently disabling the feature.

## 5. Branches and History V2

A conversation can have multiple continuations. A branch is stored as its own
session file and records the root `conversationId`, its own `branchId`, the
`parentBranchId`, and the `forkedFromMessageId`. The branch file contains a
materialized copy of the messages before the selected prompt; it does not
rewrite or truncate the source transcript.

The `/rewind` command now creates a new branch before the selected user message
and puts that prompt back in the input for editing. Resuming the new branch
continues from its copied prefix. Switching back to the source session resumes
the original continuation. File restoration remains a separate operation; a
conversation branch does not automatically change workspace files.

The JSONL journal also stores typed History V2 records using `$historyEvent`.
`branch.created` and `session.metadata.updated` events are separate from message
records and are not sent to the model as conversation content. Existing JSON
and JSONL sessions without `history` metadata or these events remain readable;
new fields are additive.

The history browser supports a transcript preview (`i`), pin/unpin (`p`),
archive/unarchive (`a`), and an archived view (`v`). Tags can be added with
`/chat tag <session-id-or-number> <tag>` and removed with
`/chat tag <session-id-or-number> -<tag>`. Pinned sessions are protected from
automatic session retention. Archived sessions remain subject to the configured
retention policy.

## 6. Retention

`general.sessionRetention` controls startup cleanup:

| Key | Default | Meaning |
| --- | --- | --- |
| `enabled` | `true` | Run cleanup at startup. |
| `maxAge` | `30d` | Delete sessions older than this. |
| `maxCount` | unset | Keep at most this many recent sessions. |
| `minRetention` | `1d` | Safety floor; younger sessions are kept. |

Durations accept `h`, `d`, `w`, and `m` suffixes. Cleanup requires at least one
of `maxAge` or `maxCount`; invalid values are rejected. Deleting a session also
removes its logs, spilled tool outputs, and nested subagent directories. Spilled
tool outputs have their own cleanup path with a default age of seven days.

::warning
Retention deletes local records. Export anything you need with
`/export-session` before tightening `maxAge` or `maxCount`.
::

## 7. Session search index

The `session_search` tool searches across past sessions using a SQLite FTS5
index at `~/.m31a/sessions-fts.sqlite`. It indexes session metadata, summaries,
and message text from the project's `chats/` directory, with a `porter unicode61`
tokenizer and WAL journaling.

`node:sqlite` is required, so full-text search is available on Node.js 22 or
newer even though M31A itself supports Node.js 20. On Node 20 the `session_search` tool returns a clear message instead of
crashing; the interactive history browser falls back to local transcript
search. Results include the session ID, timestamp, summary, and a matching
snippet. Searches are scoped to the current project unless another project is
explicitly selected.

This index is a rebuildable projection, not the source of truth. It checks
session-file modification times and prunes stale entries only after a complete
scan of the project history directory. Session files remain authoritative.

## 8. Privacy considerations

Session records include full message content, tool arguments, and tool results.
Tool output masking and distillation reduce what is sent to the model, not
necessarily what is written to disk. Spilled output files live under
`tool-outputs/` and are cleaned up by age.

Keep credentials out of prompts and tool arguments. Use
`security.environmentVariableRedaction` for environment-derived content, and
`advanced.excludedEnvVars` or `advanced.ignoreLocalEnv` to keep `.env` values out
of project context. See [Sandbox hardening](/en/tutorials/sandbox-hardening).

## Next steps

- Read [Context lifecycle](/en/concepts/context-lifecycle) for history compaction.
- Read [Worktrees](/en/guides/worktrees) for isolated sessions.
- Try [Parallel worktrees](/en/tutorials/parallel-worktrees).
