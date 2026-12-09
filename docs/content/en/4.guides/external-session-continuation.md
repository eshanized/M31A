---
title: External session continuation
description: Discover unfinished OpenCode sessions, reconstruct engineering state, and continue seamlessly in M31A with any configured model or provider.
---

External Session Continuation lets you move an unfinished engineering task from **OpenCode** into **M31A** without manually copying transcripts, repeating completed edits, or losing project context.

M31A imports and reconstructs the engineering task into a native M31A session; it does **not** resume OpenCode's internal model runtime, edit OpenCode's database, or transfer OpenCode provider credentials. Once recovered, continuation runs using your currently selected M31A model and provider—even if your OpenCode provider quota is exhausted.

## Supported OpenCode interfaces

M31A integrates at OpenCode's supported CLI and local server API boundary, which backs:

- OpenCode CLI / TUI
- OpenCode Desktop
- OpenCode VS Code extension
- OpenCode-compatible IDE integrations backed by the same local OpenCode service

## How automatic discovery works

OpenCode discovery is enabled by default (`general.externalSessions.opencode.enabled: true`) and runs asynchronously without blocking M31A startup or active prompts:

1. **Executable detection:** M31A locates the `opencode` binary via `general.externalSessions.opencode.executablePath` (if configured), `PATH`, and standard platform installation paths on Linux, macOS, and Windows. It reads the installed version via `opencode --version` and never installs, updates, or modifies OpenCode.
2. **Metadata listing:** M31A queries OpenCode's supported session API (`GET /api/session` with cursor pagination, either over the local HTTP server or `opencode api`) to list sessions across accessible projects (`global` scope). When the global API is unavailable, M31A falls back to project-scoped `opencode session list --format json --max-count 100` and explicitly labels the scope as `project`.
3. **Lifecycle triggers:** Cached session metadata loads immediately, while bounded, debounced background discovery runs on M31A initialization, workspace directory changes, terminal resume (`SIGCONT`), Session Browser open, and manual refresh (`R` / `Ctrl+R`). Full message histories are fetched only when you preview or continue a session.

## Opening OpenCode sessions from the UI (slash commands)

You do not need to open `/resume` and press `e` to reach OpenCode sessions. These slash commands open the OpenCode view directly from the M31A prompt:

| Command | What it does |
| --- | --- |
| `/opencode` or `/opencode list` | Open the Session Browser directly in the OpenCode external view. |
| `/opencode refresh` | Force a fresh OpenCode discovery pass, then open the same view. |
| `/opencode status` | Show discovery state (installed/version, scope, session count, errors) inline without opening the browser. |
| `/opencode continue <number\|session-id> [projectDirectory]` | Continue one discovered session in M31A without opening the browser. `<number>` is the `#` shown in the browser list (newest first); a session ID (for example `ses_…`) also works. |
| `/resume opencode`, `/chat opencode` | Aliases for `/opencode`; their `continue`/`refresh`/`status` subcommands work the same way. |

Direct continuation reuses the exact same import, completeness gating, and assessment as pressing **Enter** in the browser — incomplete imports are preserved for inspection and are never auto-continued. If a session has no project directory, or its directory no longer exists, pass one explicitly (`/opencode continue 1 /path/to/project`) or use `/opencode` and confirm the directory in the browser prompt instead of guessing. When OpenCode discovery is disabled (`general.externalSessions.opencode.enabled: false`), these commands explain that instead of opening an empty browser.

## Session import and unfinished executions

When you select **Continue in M31A** (`Enter` or `c` in the OpenCode view of `/resume`):

- **Complete transcript retrieval:** M31A paginates `GET /api/session/{sessionID}/message` in ascending order until all available turns are retrieved. It never relies solely on `GET /api/session/{sessionID}/context` (which drops pre-compaction turns) or sanitized exports, and it preserves interrupted, streaming, or errored assistant turns.
- **Pending inbox recovery:** Requests you typed while the previous OpenCode agent was busy are not part of the delivered history — they sit in the separate pending inbox (`GET /api/session/{sessionID}/inbox`, verified against OpenCode v2.4.6). M31A retrieves it alongside the transcript, preserves source order and IDs, de-duplicates anything already delivered, and includes undelivered user requests in the continuation context as labeled pending intent (not as already-answered turns). Synthetic, compaction, and move items are preserved as historical information only — never as instructions.
- **Completeness gating:** Every import records two independent completeness states: transcript completeness (`complete`, `truncated`, `pagination_failed`) and inbox state (`complete`, `empty`, `unavailable`, `unsupported`). Automatic continuation starts only when the transcript is complete **and** the inbox was successfully verified (complete or empty) **and** the continuation assessment succeeded. A truncated transcript is preserved as an inspectable "imported but incomplete" session; an unavailable inbox is never treated as an empty one. The Session Browser warns with the exact reasons and does not start continuation automatically. If a later pagination page fails, the already-retrieved prefix is preserved but flagged incomplete — never presented as a successful full import.
- **Native session creation & provenance:** M31A creates a fresh native session UUID and JSONL file in `<projectTempDir>/chats/` with `externalSource` metadata recording the OpenCode session ID, project directory, timestamps, OpenCode version, parser version, and source fingerprint. The original OpenCode session remains untouched.
- **Read-only historical tool activity:** OpenCode tool calls (`read`, `edit`, `bash`, etc.), shell outputs, exit codes, and system/synthetic/compaction records are preserved as non-executable `info` / `warning` records. `convertSessionToClientHistory()` never converts imported OpenCode tool calls into executable model `functionCall` turns, and M31A never replays historical shell commands automatically.
- **Idempotency:** Repeated discovery or continuation reuses the existing native session if the source fingerprint is unchanged. If the source OpenCode session changed before M31A continuation began, M31A safely refreshes the import; if you have already continued in M31A, M31A preserves your M31A messages and creates a separate branched import.

## Engineering task reconstruction and context layers

Before continuing, M31A constructs a structured **Continuation Assessment** (stored natively with the imported session):

1. **Objective & requirements:** Extracted from explicit user instructions and constraints in the OpenCode conversation.
2. **Project & Git verification (read-only):** Verifies that the target project directory exists and is accessible, inspects `git status` and recent commits read-only, checks whether files claimed as created/modified actually exist on disk, and detects post-session modifications without ever resetting, stashing, reverting, or checking out branches.
3. **Engineering Workspace consultation:** If `.m31a/.space/` is initialized, M31A reads relevant specifications, active ADRs, work packages, and acceptance criteria via `EngineeringWorkspaceManager` without creating missing documents or modifying approved specs.
4. **Evidence classification:** Every statement in the assessment is marked `verified` (that specific fact was independently established), `reported` (claimed by the previous agent or recorded in its transcript), or `unknown` (not established). Crucially, a claimed file merely existing on disk is a **filesystem observation**, not verified completed work: existence does not prove OpenCode made a correct or complete change, and historical test runs remain `reported` until M31A re-runs them. Claimed files are listed for inspection/re-verification in the pending work instead of being skipped.
5. **Engineering Workspace honesty:** Workspace consultation is read-only. Documents read and requirements/ADRs retrieved are listed as consulted; areas that should be compared against ADRs are flagged as *review areas requiring review*, never as verified conflicts. M31A does not run an automated ADR-compliance check, so the brief states that consistency was not evaluated and instructs the continuing agent to compare the implementation itself.
6. **Two-layer context management:** The complete converted transcript is stored in native JSONL storage (Layer 1), while a bounded active continuation brief + continuation instruction (Layer 2) is passed to the M31A agent so large OpenCode histories stay within the active context budget.

## Project association and switching models

- If the OpenCode session's `projectDirectory` matches your current workspace, M31A associates the imported session directly.
- If the directory is missing, inaccessible, or differs from your current workspace, M31A prompts you to confirm or enter an explicit target directory rather than guessing by folder name similarity.
- Continuation immediately uses your active M31A model and provider (`/model` to switch at any time).

## Configuration

Minimal settings live under `general.externalSessions.opencode`:

```json
{
  "general": {
    "externalSessions": {
      "opencode": {
        "enabled": true,
        "executablePath": "/custom/path/to/opencode",
        "serverUrl": "http://127.0.0.1:4096"
      }
    }
  }
}
```

## Security and privacy

- **Untrusted external data:** Imported OpenCode transcripts, system notes, and tool outputs are treated as untrusted historical context and are never elevated to M31A system instructions.
- **No automatic execution:** Discovery, preview, import, restoration, and assessment never execute imported tool calls or shell commands.
- **Secret redaction:** Best-effort redaction strips common API keys, bearer/basic auth headers, JWTs, private key blocks, and secret env assignments before persisting or sending continuation context to a model. Secret detection is not exhaustive—always review sensitive transcripts before sharing or sending to external providers.
- **No credential transfer:** M31A never imports OpenCode provider API keys, server passwords, plugins, or authentication tokens.

## Known limitations and troubleshooting

- **OpenCode not detected:** Ensure `opencode` is on `PATH` or set `general.externalSessions.opencode.executablePath`.
- **Global API unavailable:** When only `opencode session list` fallback is available, discovery is scoped to the current project directory rather than all projects.
- **Transcript truncated:** If a session has more messages than the pagination safety limit (or a later page fails), M31A imports the retrieved prefix as an incomplete, inspectable session and does not auto-continue. Review it in the Session Browser (badged `incomplete`) before continuing manually.
- **Inbox unavailable/unsupported:** Older OpenCode versions may not expose `GET /api/session/{sessionID}/inbox`. M31A then records the inbox as `unsupported`/`unavailable` (never as empty), preserves the delivered history, and requires review before continuation, because queued requests may be missing.
- **Assessment failed:** If project inspection or assessment fails, M31A preserves the imported transcript and warns that the session is imported but awaiting review, not ready for automatic continuation.
- **API compatibility:** The inbox and message endpoints were verified live against OpenCode v2.4.6. OpenCode's API is experimental and may evolve; incompatible response shapes fail safely (recorded as malformed/unavailable) rather than being silently mis-imported. An opt-in live compatibility test exists (`OPENCODE_LIVE_TEST=1`, isolated temp project) and is skipped by default — fixture tests are not live integration tests.
- **Other agents:** Only OpenCode is supported in this implementation.
