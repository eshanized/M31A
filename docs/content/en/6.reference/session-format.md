---
title: Session file format
description: The JSONL conversation record structure, message types, checkpoints, patches, and storage paths.
---

M31A stores conversations as JSONL files managed by
`packages/core/src/services/chatRecordingService.ts`. Types are defined in
`chatRecordingTypes.ts`.

## Storage layout

Main sessions live in the project temp directory under `chats/`:

```text
<temp>/<project-id>/chats/session-<YYYY-MM-DDTHH-MM>-<session-id-prefix>.jsonl
```

Subagent sessions are nested under `<chats>/<parent-session-id>/` and named with
the sanitized session id plus `.jsonl`. Filename collisions get `-1`, `-2`, and
so on. Legacy `.json` files are normalized to `.jsonl` on load.

## Envelope

The first line is metadata; each following line is a message or control record.
Writes are append-only, one JSON object plus a newline per line.

```json
{
  "sessionId": "8f1c...",
  "projectHash": "....",
  "startTime": "2026-11-30T10:00:00.000Z",
  "lastUpdated": "2026-11-30T10:05:00.000Z",
  "summary": "optional summary",
  "directories": [],
  "kind": "main"
}
```

`kind` is `main` or `subagent`. New History V2 sessions may also include a
`history` object with branch identity and user-controlled organization fields:

```json
{
  "history": {
    "pinned": true,
    "archived": false,
    "tags": ["auth", "investigation"],
    "branch": {
      "version": 2,
      "conversationId": "root-session-id",
      "branchId": "branch-session-id",
      "name": "Alternative",
      "parentBranchId": "root-session-id",
      "forkedFromMessageId": "message-id"
    }
  }
}
```

Optional `memoryScratchpad` has `version: 1` and may contain
`workflowSummary`, `toolSequence`, `touchedPaths`, and `validationStatus` of
`passed`, `failed`, or `unknown`. Sessions imported from OpenCode also include
an `externalSource` object (`version: 1`, `provider: "opencode"`,
`externalSessionId`, `sourceInstance`, `projectDirectory`, `importedAt`,
`parserVersion`, `sourceFingerprint`, and `continuedInM31a`). Sessions created
before History V2 omit the `history` field and continue to load as standalone
root conversations.

## Message records

| Field | Meaning |
| --- | --- |
| `id` | UUID for the message. |
| `timestamp` | ISO timestamp. |
| `content` | Structured content parts. |
| `displayContent` | Optional presentation form. |
| `type` | `user`, `info`, `error`, `warning`, or `m31a`. |

A `m31a` message may add `toolCalls`, `thoughts`, `tokens`, and `model`.
`tokens` has `input`, `output`, `cached`, `total`, and optional `thoughts` and
`tool` counts.

A tool call record contains `id`, `name`, `args`, `result`, `status`,
`timestamp`, and optional `agentId`, `displayName`, `description`,
`resultDisplay`, and `renderOutputAsMarkdown`.

## Control records

| Record | Effect |
| --- | --- |
| `{ "$rewindTo": "<messageId>" }` | Truncate messages from that id onward. |
| `{ "$patch": { ... } }` | Apply content, tool-call, ordering, or removal patches. |
| `{ "$set": { ... } }` | Update metadata. Also used by legacy full-history checkpoints. |
| `{ "$historyEvent": { ... } }` | Append a typed History V2 lifecycle or metadata event. |
| A record with `sessionId` and `projectHash` | Partial metadata update. |

`$patch` may specify `id`, `content`, `toolCalls`, `updates`, `removeIds`, and
`orderIds`. New `/rewind` operations create a separate branch instead of
appending `$rewindTo`; the loader continues to understand legacy `$rewindTo`
records so existing history remains readable.

A History V2 event has `version: 2`, a stable event ID, event type, conversation
and branch IDs, and a timestamp. Current event types are `branch.created` and
`session.metadata.updated`. These records are deliberately separate from
`MessageRecord` entries, so they do not become model input or visible chat turns.

## Limits and recovery

- The in-memory history window is capped at 50 messages.
- Tool output is capped at 50 KiB per record.
- Recovery rewrites files atomically through a `.tmp-<pid>` file and rename.
  Unreadable files are preserved as `.unreadable-<timestamp>`.

## Working with sessions

```bash
m31a --list-sessions
m31a --resume latest
m31a --session-file /path/to/session.jsonl
m31a --delete-session 3
```

In the TUI: `/chat list`, `/chat checkpoints`, `/chat tag`, `/rewind`,
`/restore`, and `/export-session`. `/rewind` creates an independent branch and
preserves the source session. See
[Sessions and context](/en/guides/sessions-and-context).

## Caution

Session files can contain prompts, file contents, and tool output. Redact
secrets before sharing them in issues or pull requests. See the
[Runbook](/en/reference/runbook).

## Next steps

See [Session storage](/en/concepts/session-storage) and
[Settings](/en/reference/settings) for retention configuration.
