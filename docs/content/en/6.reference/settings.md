---
title: Settings reference
description: Every M31A settings category with keys, defaults, and behavior.
---

This page summarizes the generated settings schema
(`schemas/settings.schema.json`, title **M31A Settings**). The authoritative
schema is generated from `packages/cli/src/config/settingsSchema.ts` with
`npm run schema:settings`.

## How to read this reference

Settings are grouped into 28 top-level keys. A value shown as `default` is the
schema default when omitted. Keys marked "restart" in the schema only take
effect after restarting M31A. For how scopes merge, see
[Configuration](/en/guides/configuration).

## General

| Key | Default | Purpose |
| --- | --- | --- |
| `preferredEditor` | unset | Editor identifier (`vscode`, `cursor`, `zed`, `vim`, and others). |
| `openEditorInNewWindow` | `false` | Open VS Code-family editors in a new window. |
| `vimMode` | `false` | Vim input mode. |
| `defaultApprovalMode` | `default` | `default`, `auto_edit`, or `plan`. |
| `devtools` | `false` | Launch the DevTools inspector. |
| `enableAutoUpdate` | `true` | Automatic updates. |
| `enableAutoUpdateNotification` | `true` | Update notification prompts. |
| `enableNotifications` | `false` | Terminal notifications for prompts and completion. |
| `notificationMethod` | `auto` | Notification delivery method. |
| `checkpointing.enabled` | `false` | Session checkpointing. |
| `plan.enabled` | `true` | Plan Mode. |
| `plan.directory` | unset | Directory for plan artifacts. |
| `plan.modelRouting` | `true` | Route between model tiers in Plan Mode. |
| `retryFetchErrors` | `true` | Retry transient fetch failures. |
| `maxAttempts` | `11` | Maximum main-model attempts (1 initial attempt plus up to 10 retries; capped at 11). |
| `debugKeystrokeLogging` | `false` | Log keystrokes for debugging. |
| `sessionRetention.enabled` | `true` | Automatic session cleanup. |
| `sessionRetention.maxAge` | `30d` | Age-based retention. |
| `sessionRetention.maxCount` | unset | Count-based retention. |
| `sessionRetention.minRetention` | `1d` | Minimum retention floor. |
| `topicUpdateNarration` | `true` | Topic and update progress narration. |
| `logRagSnippets` | `false` | Log retrieved context snippets. |

## Output

| Key | Default | Purpose |
| --- | --- | --- |
| `format` | `text` | `text` or `json`. |

## UI

Selected keys (the full object contains 36 entries):

| Key | Default | Purpose |
| --- | --- | --- |
| `theme` | unset | Built-in or custom theme name. |
| `autoThemeSwitching` | `true` | Follow terminal background color. |
| `terminalBackgroundPollingInterval` | `60` | Poll interval in seconds. |
| `customThemes` | `{}` | Custom theme definitions. |
| `hideWindowTitle` | `false` | Hide window title. |
| `inlineThinkingMode` | `full` | Inline thinking display. |
| `dynamicWindowTitle` | `true` | Status icons in window title. |
| `showHomeDirectoryWarning` | `true` | Warn when running in the home directory. |
| `showCompatibilityWarnings` | `true` | Terminal compatibility warnings. |
| `escapePastedAtSymbols` | `false` | Escape pasted `@` symbols. |
| `showShortcutsHint` | `true` | Show shortcut hint. |
| `compactToolOutput` | `true` | Structured compact tool output. |
| `hideBanner` | `false` | Hide banner. |
| `hideContextSummary` | `false` | Hide context summary above input. |
| `sidebar.items` | unset | Ordered sidebar item IDs. |
| `sidebar.showLabels` | `true` | Show sidebar labels. |
| `sidebar.showProviderBadge` | `true` | Show provider badge in sidebar header. |
| `sidebar.showApiKeys` | `true` | Show per-provider API key list. |
| `sidebar.showSessionStatus` | `true` | Show context summary and todo tray. |
| `sidebar.showFooter` | `true` | Show sidebar footer (approval, tokens, turns, shortcut). |
| `sidebar.hideCWD` | `false` | Hide working directory. |
| `sidebar.hideSandboxStatus` | `false` | Hide sandbox indicator. |
| `sidebar.hideModelInfo` | `false` | Hide model info. |
| `sidebar.hideContextPercentage` | `true` | Hide context percentage. |
| `hideSidebar` | `false` | Hide sidebar. |
| `collapseDrawerDuringApproval` | `true` | Collapse drawer during approval. |
| `showMemoryUsage` | `false` | Show memory usage. |
| `showLineNumbers` | `true` | Line numbers in chat. |
| `showCitations` | `false` | Show citations. |
| `showModelInfoInChat` | `false` | Show model name per turn. |
| `showUserIdentity` | `true` | Show signed-in identity. |
| `useAlternateBuffer` | `true` | Alternate screen buffer. |
| `renderProcess` | `true` | Ink render process. |
| `terminalBuffer` | `false` | New terminal buffer architecture. |
| `useBackgroundColor` | `true` | Background colors. |
| `incrementalRendering` | `true` | Reduce flicker. |
| `showSpinner` | `true` | Working spinner. |
| `reducedMotion` | `false` | Disable nonessential animations and use static alternatives. Screen reader mode and `M31A_REDUCED_MOTION` always take precedence. |
| `loadingPhrases` | `off` | `witty` or `off`. |
| `errorVerbosity` | `low` | `low` or `full`. |
| `customWittyPhrases` | `[]` | Custom loading phrases. |
| `accessibility.screenReader` | `false` | Plain-text rendering. |
| `debugRainbow` | `false` | Render debugging. |

## Privacy

| Key | Default | Purpose |
| --- | --- | --- |
| `privacy.usageStatisticsEnabled` | `true` | Usage statistics. |
| `telemetry` | unset | Telemetry configuration. |

## Model

| Key | Default | Purpose |
| --- | --- | --- |
| `provider` | unset | Active provider ID (`nvidia-nim`, `groq`, `openrouter`, `tokenrouter`, `orcarouter`, `rapidrouter`, `cloudflare-workers-ai`, `freeai`, or custom). |
| `name` | unset | Model identifier for the active provider. |
| `favorites` | `[]` | Provider-qualified favorite models (`{ providerId, modelId }`). |
| `recent` | `[]` | Recently selected provider-qualified models. |
| `recentLimit` | `10` | Maximum recent model entries retained. |
| `thinkingEffort` | `default` | Reasoning budget. |
| `contextWindow` | unset | Token limit override. |
| `requestTimeoutMs` | unset | Request start timeout. |
| `maxSessionTurns` | `-1` | Turn limit; `-1` is unlimited. |
| `summarizeToolOutput` | unset | Per-tool summarization budgets. |
| `compressionThreshold` | `0.5` | Compression trigger fraction. |
| `disableLoopDetection` | `false` | Disable loop detection. |
| `skipNextSpeakerCheck` | `true` | Skip next-speaker check. |

`modelConfigs` contains `aliases`, `customAliases`, `overrides`,
`customOverrides`, `modelDefinitions`, `modelIdResolutions`,
`classifierIdResolutions`, and `modelChains`. These define model metadata,
aliases, and availability fallback chains.

## Context

| Key | Default | Purpose |
| --- | --- | --- |
| `fileName` | unset | Context file name or array of names. |
| `importFormat` | unset | Memory import format. |
| `includeDirectoryTree` | `true` | Include directory tree in initial request. |
| `discoveryMaxDirs` | `200` | Discovery search limit. |
| `memoryBoundaryMarkers` | `.git` | Discovery boundaries. |
| `includeDirectories` | `[]` | Extra workspace directories. |
| `loadMemoryFromIncludeDirectories` | `false` | Scan extras on reload. |
| `fileFiltering.respectGitIgnore` | `true` | Honor `.gitignore`. |
| `fileFiltering.respectM31aIgnore` | `true` | Honor `.m31aignore`. |
| `fileFiltering.enableRecursiveFileSearch` | `true` | Recursive `@` search. |
| `fileFiltering.enableFuzzySearch` | `true` | Fuzzy file search. |
| `fileFiltering.customIgnoreFilePaths` | `[]` | Additional ignore files. |
| `fileFiltering.customExcludes` | `[]` | Inline glob patterns excluded from file discovery and Impact indexing. |

## Tools

| Key | Default | Purpose |
| --- | --- | --- |
| `sandbox` | unset | Legacy process sandbox. |
| `sandboxAllowedPaths` | `[]` | Extra sandbox paths. |
| `sandboxNetworkAccess` | `false` | Sandbox network access. |
| `shell.enableInteractiveShell` | `true` | node-pty shell. |
| `shell.backgroundCompletionBehavior` | `silent` | Background shell completion notice. |
| `shell.pager` | `cat` | Shell output pager. |
| `shell.showColor` | `true` | Color in shell output. |
| `shell.inactivityTimeout` | `300` | Seconds without output before timeout. |
| `shell.enableShellOutputEfficiency` | `true` | Shell output optimizations. |
| `core` | unset | Built-in tool allowlist. |
| `allowed` | unset | Tools that skip confirmation. |
| `confirmationRequired` | unset | Tools that always prompt. |
| `exclude` | unset | Tools hidden from discovery. |
| `discoveryCommand` | unset | Custom tool discovery command. |
| `callCommand` | unset | Custom tool invocation command. |
| `useRipgrep` | `true` | Use ripgrep for search. |
| `truncateToolOutputThreshold` | `40000` | Output truncation threshold. |
| `disableLLMCorrection` | `true` | Disable LLM edit correction. |

## MCP

| Key | Default | Purpose |
| --- | --- | --- |
| `serverCommand` | unset | Default server launch command. |
| `allowed` | unset | Allowed server names. |
| `excluded` | unset | Excluded server names. |

`mcpServers` holds named server definitions (command, args, URL, timeout).

## Security

| Key | Default | Purpose |
| --- | --- | --- |
| `toolSandboxing` | `false` | Per-tool sandboxing. |
| `disableYoloMode` | `false` | Block YOLO mode. |
| `disableAlwaysAllow` | `false` | Hide "always allow" choices. |
| `enablePermanentToolApproval` | `false` | Allow permanent approvals. |
| `autoAddToPolicyByDefault` | `false` | Default to adding a policy rule. |
| `folderTrust.enabled` | `true` | Workspace trust. |
| `environmentVariableRedaction.enabled` | `false` | Redact secret-like env vars. |
| `environmentVariableRedaction.allowed` | `[]` | Never redact these. |
| `environmentVariableRedaction.blocked` | `[]` | Always redact these. |
| `auth` | unset | Authentication type settings. |
| `enableConseca` | `false` | Experimental security checker. |

## Web

| Key | Default | Purpose |
| --- | --- | --- |
| `renderer` | `auto` | HTML rendering backend for WebFetch (`auto`, `http`, or `lightpanda`). |
| `lightpanda.executable` | `lightpanda` | Executable name on `PATH` or absolute path to the Lightpanda binary. Builds that bundle Lightpanda prefer the bundled binary for the default name. |
| `lightpanda.timeoutMs` | `20000` | Wall-clock process timeout in ms (`1000`–`120000`). |
| `lightpanda.maxOutputBytes` | `250000` | Maximum extracted Markdown output bytes (`1024`–`10485760`). |

## LSP

| Key | Default | Purpose |
| --- | --- | --- |
| `enabled` | `true` | Enable native Language Server Protocol (LSP) integration. |
| `requestTimeoutMs` | `15000` | Timeout in ms for individual LSP requests (`1000`–`120000`). |
| `startupTimeoutMs` | `30000` | Timeout in ms for server startup and initialization (`1000`–`180000`). |
| `maxConcurrentServers` | `4` | Maximum active language server processes per session (`1`–`16`). |
| `usePresets` | `true` | Include built-in launch presets (TypeScript, Rust, Python, Go, C/C++). |
| `servers` | `{}` | Server configs keyed by ID (`command`, `args`, `extensions`, `rootMarkers`, `languageIds`, `env`, `cwd`, `initializationOptions`, `settings`, `enabled`). |

## Advanced

| Key | Default | Purpose |
| --- | --- | --- |
| `autoConfigureMemory` | `true` | Configure Node memory limits. |
| `dnsResolutionOrder` | unset | DNS order. |
| `excludedEnvVars` | `DEBUG`, `DEBUG_MODE` | Variables excluded from context. |
| `ignoreLocalEnv` | `false` | Ignore project `.env` files. |
| `bugCommand` | unset | Bug report command settings. |

## Experimental

Selected keys:

| Key | Default | Purpose |
| --- | --- | --- |
| `worktrees` | `false` | Git worktree support. |
| `enableAgents` | `true` | Local and remote subagents. |
| `agentTeams` | `false` | Durable teams with isolated worktrees and bounded parallel runs. |
| `voiceMode` | `false` | Voice dictation. |
| `useOSC52Paste` / `useOSC52Copy` | `false` | OSC 52 clipboard. |
| `taskTracker` | `false` | Task tracker tools. |
| `modelSteering` | `false` | Model steering hints. |
| `directWebFetch` | `false` | Bypass LLM web summarization. |
| `dynamicModelConfiguration` | `false` | Dynamic model definitions. |
| `stressTestProfile` | `false` | Force early compaction. |
| `autoMemory` | `false` | Auto-extract memory and skills. |
| `generalistProfile` / `powerUserProfile` | `false` | Context profiles. |
| `contextManagement` | `false` | Context management logic. |

## Skills, hooks, and admin

| Key | Default | Purpose |
| --- | --- | --- |
| `skills.enabled` | `true` | Agent Skills. |
| `skills.disabled` | `[]` | Disabled skills. |
| `hooksConfig.enabled` | `true` | Hooks system. |
| `hooksConfig.disabled` | `[]` | Disabled hook names. |
| `hooksConfig.notifications` | unset | Hook execution indicators. |
| `hooks.BeforeTool` and other events | `[]` | Per-event hook definitions. |
| `admin.secureModeEnabled` | `false` | Block YOLO and always-allow. |
| `admin.mcp` / `admin.skills` | unset | Admin restrictions. |

## Context management

| Key | Default | Purpose |
| --- | --- | --- |
| `historyWindow.maxTokens` | `150000` | Compression threshold. |
| `historyWindow.retainedTokens` | `40000` | Tokens always retained. |
| `messageLimits.normalMaxTokens` | `2500` | Per-turn token budget. |
| `messageLimits.retainedMaxTokens` | `12000` | Per-message cap. |
| `messageLimits.normalizationHeadRatio` | `0.25` | Head ratio on truncation. |
| `tools.distillation` / `tools.outputMasking` | `{}` | Tool context controls. |

## Git

| Key | Default | Purpose |
| --- | --- | --- |
| `attribution.enabled` | `true` | Append M31A attribution footers and co-author trailers to qualifying commits. |
| `attribution.name` | `"M31A"` | Display name used in the generated-by footer and `Co-Authored-By` trailer. |
| `attribution.email` | `"373349270+m31a-code[bot]@users.noreply.github.com"` | Co-author email used in the `Co-Authored-By` trailer. |

```json
{
  "git": {
    "attribution": {
      "enabled": true,
      "name": "M31A",
      "email": "373349270+m31a-code[bot]@users.noreply.github.com"
    }
  }
}
```

- **What it does:** Transparently identifies M31A as an AI contributor on Git commits created by M31A using a `🤖 Generated with <name>` footer and, when a valid email is configured, a `Co-Authored-By: <name> <email>` trailer.
- **When attribution is appended:** Only when M31A authored or materially modified the changes being committed and the user has explicitly requested a commit. Read-only reviews, explanations, investigations, unrelated user changes, and explicit user or repository opt-outs are never attributed. Duplicate M31A trailers are not appended.
- **How to disable it:** Set `git.attribution.enabled` to `false` in user or trusted workspace settings.
- **How to customize the identity:** Override `git.attribution.name` and `git.attribution.email`. When unset, `git.attribution.email` defaults to `373349270+m31a-code[bot]@users.noreply.github.com`; setting it to an empty string or an invalid value omits `Co-Authored-By` while keeping the generated-by footer.
- **GitHub profile attribution:** GitHub only links a `Co-Authored-By` trailer to a GitHub profile when the configured email is verified and associated with that GitHub account. M31A never fabricates an email or reuses its internal shadow checkpoint repository email as a public identity.
- **Your Git identity is unchanged:** Attribution only adjusts commit messages. It never modifies your Git `user.name`, `user.email`, author/committer identity, signing configuration, hooks, or internal shadow Git checkpoints.

## Other top-level keys

- `mcpServers` — named MCP server definitions.
- `policyPaths` / `adminPolicyPaths` — additional policy sources.
- `agents` — `overrides` and `browser` settings for subagents.
- `useWriteTodos` — enable the `write_todos` tool.
- `$schema` — editor schema URL.

## Complete setting key index

This generated index lists every documented leaf setting, its schema type, default value, and restart requirement. The settings schema is the source of truth.

<!-- SETTINGS-AUTOGEN:START -->
| Setting path | Type | Default | Restart required |
| --- | --- | --- | --- |
| `provider` | `string` | `unset` | No |
| `providers` | `object` | `{}` | No |
| `policyPaths` | `array` | `[]` | No |
| `adminPolicyPaths` | `array` | `[]` | No |
| `general.preferredEditor` | `enum` | `unset` | No |
| `general.openEditorInNewWindow` | `boolean` | `false` | No |
| `general.vimMode` | `boolean` | `false` | No |
| `general.defaultApprovalMode` | `enum` | `"default"` | No |
| `general.devtools` | `boolean` | `false` | No |
| `general.enableAutoUpdate` | `boolean` | `true` | No |
| `general.enableAutoUpdateNotification` | `boolean` | `true` | No |
| `general.enableNotifications` | `boolean` | `false` | No |
| `general.notificationMethod` | `enum` | `"auto"` | No |
| `general.checkpointing.enabled` | `boolean` | `false` | No |
| `general.plan.enabled` | `boolean` | `true` | No |
| `general.plan.directory` | `string` | `unset` | No |
| `general.plan.modelRouting` | `boolean` | `true` | No |
| `general.retryFetchErrors` | `boolean` | `true` | No |
| `general.maxAttempts` | `number` | `11` | No |
| `general.debugKeystrokeLogging` | `boolean` | `false` | No |
| `general.sessionRetention.enabled` | `boolean` | `true` | No |
| `general.sessionRetention.maxAge` | `string` | `"30d"` | No |
| `general.sessionRetention.maxCount` | `number` | `unset` | No |
| `general.sessionRetention.minRetention` | `string` | `"1d"` | No |
| `general.topicUpdateNarration` | `boolean` | `true` | No |
| `general.logRagSnippets` | `boolean` | `false` | No |
| `general.externalSessions.opencode.enabled` | `boolean` | `true` | No |
| `general.externalSessions.opencode.executablePath` | `string` | `unset` | No |
| `general.externalSessions.opencode.serverUrl` | `string` | `unset` | No |
| `output.format` | `enum` | `"text"` | No |
| `ui.debugRainbow` | `boolean` | `false` | No |
| `ui.theme` | `string` | `unset` | No |
| `ui.autoThemeSwitching` | `boolean` | `true` | No |
| `ui.terminalBackgroundPollingInterval` | `number` | `60` | No |
| `ui.customThemes` | `object` | `{}` | No |
| `ui.hideWindowTitle` | `boolean` | `false` | No |
| `ui.inlineThinkingMode` | `enum` | `"full"` | No |
| `ui.showStatusInTitle` | `boolean` | `false` | No |
| `ui.dynamicWindowTitle` | `boolean` | `true` | No |
| `ui.showHomeDirectoryWarning` | `boolean` | `true` | No |
| `ui.showCompatibilityWarnings` | `boolean` | `true` | No |
| `ui.escapePastedAtSymbols` | `boolean` | `false` | No |
| `ui.showShortcutsHint` | `boolean` | `true` | No |
| `ui.compactToolOutput` | `boolean` | `true` | No |
| `ui.hideBanner` | `boolean` | `false` | No |
| `ui.hideContextSummary` | `boolean` | `false` | No |
| `ui.sidebar.items` | `array` | `unset` | No |
| `ui.sidebar.showLabels` | `boolean` | `true` | No |
| `ui.sidebar.showProviderBadge` | `boolean` | `true` | No |
| `ui.sidebar.showApiKeys` | `boolean` | `true` | No |
| `ui.sidebar.showSessionStatus` | `boolean` | `true` | No |
| `ui.sidebar.showFooter` | `boolean` | `true` | No |
| `ui.sidebar.hideCWD` | `boolean` | `false` | No |
| `ui.sidebar.hideSandboxStatus` | `boolean` | `false` | No |
| `ui.sidebar.hideModelInfo` | `boolean` | `false` | No |
| `ui.sidebar.hideContextPercentage` | `boolean` | `true` | No |
| `ui.hideSidebar` | `boolean` | `false` | No |
| `ui.collapseDrawerDuringApproval` | `boolean` | `true` | No |
| `ui.showMemoryUsage` | `boolean` | `false` | No |
| `ui.showLineNumbers` | `boolean` | `true` | No |
| `ui.showCitations` | `boolean` | `false` | No |
| `ui.showModelInfoInChat` | `boolean` | `false` | No |
| `ui.showUserIdentity` | `boolean` | `true` | No |
| `ui.useAlternateBuffer` | `boolean` | `true` | No |
| `ui.renderProcess` | `boolean` | `true` | No |
| `ui.terminalBuffer` | `boolean` | `false` | No |
| `ui.useBackgroundColor` | `boolean` | `true` | No |
| `ui.incrementalRendering` | `boolean` | `true` | No |
| `ui.showSpinner` | `boolean` | `true` | No |
| `ui.reducedMotion` | `boolean` | `false` | No |
| `ui.iconMode` | `enum` | `"nerd-font"` | No |
| `ui.loadingPhrases` | `enum` | `"off"` | No |
| `ui.errorVerbosity` | `enum` | `"low"` | No |
| `ui.customWittyPhrases` | `array` | `[]` | No |
| `ui.accessibility.enableLoadingPhrases` | `boolean` | `true` | No |
| `ui.accessibility.screenReader` | `boolean` | `false` | No |
| `privacy.usageStatisticsEnabled` | `boolean` | `true` | No |
| `model.provider` | `string` | `unset` | No |
| `model.name` | `string` | `unset` | No |
| `model.embeddingProvider` | `string` | `unset` | No |
| `model.embeddingModel` | `string` | `unset` | No |
| `model.embeddingBaseUrl` | `string` | `unset` | No |
| `model.favorites` | `array` | `[]` | No |
| `model.recent` | `array` | `[]` | No |
| `model.recentLimit` | `number` | `10` | No |
| `model.thinkingEffort` | `enum` | `"default"` | No |
| `model.contextWindow` | `number` | `unset` | No |
| `model.maxSessionTurns` | `number` | `-1` | No |
| `model.requestTimeoutMs` | `number` | `unset` | No |
| `model.summarizeToolOutput` | `object` | `unset` | No |
| `model.compressionThreshold` | `number` | `0.5` | No |
| `model.disableLoopDetection` | `boolean` | `false` | No |
| `model.skipNextSpeakerCheck` | `boolean` | `true` | No |
| `modelConfigs.aliases` | `object` | `{ "base": { "modelConfig": { "generateContentConfig": { "temperature": 0, "topP": 1 } } }, "chat-base": { "extends": "base", "modelConfig": { "generateContentConfig": { "thinkingConfig": { "includeThoughts": true, "thinkingBudget": 8192 }, "temperature": 1, "topP": 0.95, "topK": 64 } } }, "flash-base": { "extends": "base", "modelConfig": { "model": "qwen/qwen4-35b-a3b" } }, "classifier": { "extends": "base", "modelConfig": { "model": "flash-lite", "generateContentConfig": { "maxOutputTokens": 1024, "thinkingConfig": { "thinkingBudget": 512 } } } }, "prompt-completion": { "extends": "base", "modelConfig": { "model": "flash-lite", "generateContentConfig": { "temperature": 0.3, "maxOutputTokens": 16000, "thinkingConfig": { "thinkingBudget": 0 } } } }, "fast-ack-helper": { "extends": "base", "modelConfig": { "model": "flash-lite", "generateContentConfig": { "temperature": 0.2, "maxOutputTokens": 120, "thinkingConfig": { "thinkingBudget": 0 } } } }, "edit-corrector": { "extends": "base", "modelConfig": { "model": "flash-lite", "generateContentConfig": { "thinkingConfig": { "thinkingBudget": 0 } } } }, "summarizer-default": { "extends": "base", "modelConfig": { "model": "flash-lite", "generateContentConfig": { "maxOutputTokens": 2000 } } }, "summarizer-shell": { "extends": "base", "modelConfig": { "model": "flash-lite", "generateContentConfig": { "maxOutputTokens": 2000 } } }, "web-search": { "extends": "flash-base", "modelConfig": {} }, "web-fetch": { "extends": "flash-base", "modelConfig": {} }, "web-fetch-fallback": { "extends": "flash-base", "modelConfig": {} }, "loop-detection": { "extends": "flash-base", "modelConfig": {} }, "loop-detection-double-check": { "extends": "base", "modelConfig": { "model": "qwen/qwen4-35b-a3b" } }, "llm-edit-fixer": { "extends": "flash-base", "modelConfig": {} }, "next-speaker-checker": { "extends": "flash-base", "modelConfig": {} }, "context-snapshotter": { "extends": "flash-base", "modelConfig": { "generateContentConfig": { "temperature": 1, "topP": 0.95, "topK": 64 } } }, "chat-compression-default": { "modelConfig": { "model": "qwen/qwen4-35b-a3b" } }, "agent-history-provider-summarizer": { "modelConfig": { "model": "qwen/qwen4-35b-a3b" } } }` | No |
| `modelConfigs.customAliases` | `object` | `{}` | No |
| `modelConfigs.customOverrides` | `array` | `[]` | No |
| `modelConfigs.overrides` | `array` | `[]` | No |
| `modelConfigs.modelDefinitions` | `object` | `{ "auto": { "displayName": "Auto", "tier": "auto", "isPreview": false, "isVisible": true, "features": { "thinking": true, "multimodalToolUse": false } }, "pro": { "tier": "pro", "isPreview": false, "isVisible": false, "features": { "thinking": true, "multimodalToolUse": false } }, "flash": { "tier": "flash", "isPreview": false, "isVisible": false, "features": { "thinking": false, "multimodalToolUse": false } }, "flash-lite": { "tier": "flash-lite", "isPreview": false, "isVisible": false, "features": { "thinking": false, "multimodalToolUse": false } }, "qwen/qwen4-35b-a3b": { "displayName": "qwen/qwen4-35b-a3b", "tier": "pro", "family": "nemotron", "isPreview": false, "isVisible": true, "features": { "thinking": true, "multimodalToolUse": false } } }` | No |
| `modelConfigs.modelIdResolutions` | `object` | `{ "qwen/qwen4-35b-a3b": { "default": "qwen/qwen4-35b-a3b" }, "auto": { "default": "qwen/qwen4-35b-a3b" }, "pro": { "default": "qwen/qwen4-35b-a3b" }, "flash": { "default": "qwen/qwen4-35b-a3b" }, "flash-lite": { "default": "qwen/qwen4-35b-a3b" } }` | No |
| `modelConfigs.classifierIdResolutions` | `object` | `{ "flash": { "default": "qwen/qwen4-35b-a3b" }, "pro": { "default": "qwen/qwen4-35b-a3b" } }` | No |
| `modelConfigs.modelChains` | `object` | `{ "default": [ { "model": "qwen/qwen4-35b-a3b", "isLastResort": true, "actions": { "terminal": "prompt", "transient": "prompt", "not_found": "prompt", "unknown": "prompt" }, "stateTransitions": { "terminal": "terminal", "transient": "terminal", "not_found": "terminal", "unknown": "terminal" } } ], "auto-default": [ { "model": "qwen/qwen4-35b-a3b", "isLastResort": true, "maxAttempts": 3, "actions": { "terminal": "prompt", "transient": "silent", "not_found": "prompt", "unknown": "prompt" }, "stateTransitions": { "terminal": "terminal", "transient": "sticky_retry", "not_found": "terminal", "unknown": "terminal" } } ], "lite": [ { "model": "qwen/qwen4-35b-a3b", "isLastResort": true, "actions": { "terminal": "silent", "transient": "silent", "not_found": "silent", "unknown": "silent" }, "stateTransitions": { "terminal": "terminal", "transient": "terminal", "not_found": "terminal", "unknown": "terminal" } } ] }` | No |
| `agents.overrides` | `object` | `{}` | No |
| `agents.browser.sessionMode` | `enum` | `"persistent"` | No |
| `agents.browser.headless` | `boolean` | `false` | No |
| `agents.browser.profilePath` | `string` | `unset` | No |
| `agents.browser.visualModel` | `string` | `unset` | No |
| `agents.browser.allowedDomains` | `array` | `[ "github.com", "*.google.com", "localhost" ]` | No |
| `agents.browser.disableUserInput` | `boolean` | `true` | No |
| `agents.browser.maxActionsPerTask` | `number` | `100` | No |
| `agents.browser.confirmSensitiveActions` | `boolean` | `false` | No |
| `agents.browser.blockFileUploads` | `boolean` | `false` | No |
| `context.fileName` | `string | string[]` | `unset` | No |
| `context.importFormat` | `string` | `unset` | No |
| `context.includeDirectoryTree` | `boolean` | `true` | No |
| `context.discoveryMaxDirs` | `number` | `200` | No |
| `context.memoryBoundaryMarkers` | `array` | `[ ".git" ]` | No |
| `context.includeDirectories` | `array` | `[]` | No |
| `context.loadMemoryFromIncludeDirectories` | `boolean` | `false` | No |
| `context.fileFiltering.respectGitIgnore` | `boolean` | `true` | No |
| `context.fileFiltering.respectM31aIgnore` | `boolean` | `true` | No |
| `context.fileFiltering.enableFileWatcher` | `boolean` | `false` | No |
| `context.fileFiltering.enableRecursiveFileSearch` | `boolean` | `true` | No |
| `context.fileFiltering.enableFuzzySearch` | `boolean` | `true` | No |
| `context.fileFiltering.customIgnoreFilePaths` | `array` | `[]` | No |
| `context.fileFiltering.customExcludes` | `array` | `[]` | No |
| `tools.sandbox` | `unknown` | `unset` | No |
| `tools.sandboxAllowedPaths` | `array` | `[]` | No |
| `tools.sandboxNetworkAccess` | `boolean` | `false` | No |
| `tools.shell.enableInteractiveShell` | `boolean` | `true` | No |
| `tools.shell.backgroundCompletionBehavior` | `enum` | `"silent"` | No |
| `tools.shell.pager` | `string` | `"cat"` | No |
| `tools.shell.showColor` | `boolean` | `true` | No |
| `tools.shell.inactivityTimeout` | `number` | `300` | No |
| `tools.shell.enableShellOutputEfficiency` | `boolean` | `true` | No |
| `tools.core` | `array` | `unset` | No |
| `tools.allowed` | `array` | `unset` | No |
| `tools.confirmationRequired` | `array` | `unset` | No |
| `tools.exclude` | `array` | `unset` | No |
| `tools.discoveryCommand` | `string` | `unset` | No |
| `tools.callCommand` | `string` | `unset` | No |
| `tools.useRipgrep` | `boolean` | `true` | No |
| `tools.truncateToolOutputThreshold` | `number` | `40000` | No |
| `tools.disableLLMCorrection` | `boolean` | `true` | No |
| `mcp.serverCommand` | `string` | `unset` | No |
| `mcp.allowed` | `array` | `unset` | No |
| `mcp.excluded` | `array` | `unset` | No |
| `useWriteTodos` | `boolean` | `true` | No |
| `security.toolSandboxing` | `boolean` | `false` | No |
| `security.disableYoloMode` | `boolean` | `false` | No |
| `security.disableAlwaysAllow` | `boolean` | `false` | No |
| `security.enablePermanentToolApproval` | `boolean` | `false` | No |
| `security.autoAddToPolicyByDefault` | `boolean` | `false` | No |
| `security.folderTrust.enabled` | `boolean` | `true` | No |
| `security.environmentVariableRedaction.allowed` | `array` | `[]` | No |
| `security.environmentVariableRedaction.blocked` | `array` | `[]` | No |
| `security.environmentVariableRedaction.enabled` | `boolean` | `false` | No |
| `security.auth.selectedType` | `string` | `unset` | No |
| `security.auth.enforcedType` | `string` | `unset` | No |
| `security.auth.useExternal` | `boolean` | `unset` | No |
| `security.enableConseca` | `boolean` | `false` | No |
| `advanced.autoConfigureMemory` | `boolean` | `true` | No |
| `advanced.dnsResolutionOrder` | `string` | `unset` | No |
| `advanced.excludedEnvVars` | `array` | `[ "DEBUG", "DEBUG_MODE" ]` | No |
| `advanced.ignoreLocalEnv` | `boolean` | `false` | No |
| `advanced.bugCommand` | `unknown` | `unset` | No |
| `experimental.voiceMode` | `boolean` | `false` | No |
| `experimental.voice.activationMode` | `enum` | `"push-to-talk"` | No |
| `experimental.voice.backend` | `enum` | `"whisper"` | No |
| `experimental.voice.whisperModel` | `enum` | `"ggml-base.en.bin"` | No |
| `experimental.voice.stopGracePeriodMs` | `number` | `4000` | No |
| `experimental.adk.agentSessionNoninteractiveEnabled` | `boolean` | `false` | No |
| `experimental.adk.agentSessionInteractiveEnabled` | `boolean` | `false` | No |
| `experimental.adk.agentSessionSubagentEnabled` | `boolean` | `false` | No |
| `experimental.enableAgents` | `boolean` | `true` | No |
| `experimental.agentTeams` | `boolean` | `false` | No |
| `experimental.worktrees` | `boolean` | `false` | No |
| `experimental.useOSC52Paste` | `boolean` | `false` | No |
| `experimental.useOSC52Copy` | `boolean` | `false` | No |
| `experimental.taskTracker` | `boolean` | `false` | No |
| `experimental.modelSteering` | `boolean` | `false` | No |
| `experimental.directWebFetch` | `boolean` | `false` | No |
| `experimental.dynamicModelConfiguration` | `boolean` | `false` | No |
| `experimental.stressTestProfile` | `boolean` | `false` | No |
| `experimental.autoMemory` | `boolean` | `false` | No |
| `experimental.generalistProfile` | `boolean` | `false` | No |
| `experimental.powerUserProfile` | `boolean` | `false` | No |
| `experimental.contextManagement` | `boolean` | `false` | No |
| `experimental.topicUpdateNarration` | `boolean` | `false` | No |
| `skills.enabled` | `boolean` | `true` | No |
| `skills.disabled` | `array` | `[]` | No |
| `hooksConfig.enabled` | `boolean` | `true` | No |
| `hooksConfig.disabled` | `array` | `[]` | No |
| `hooksConfig.notifications` | `boolean` | `true` | No |
| `hooks.BeforeTool` | `unknown` | `[]` | No |
| `hooks.AfterTool` | `unknown` | `[]` | No |
| `hooks.BeforeAgent` | `unknown` | `[]` | No |
| `hooks.AfterAgent` | `unknown` | `[]` | No |
| `hooks.Notification` | `unknown` | `[]` | No |
| `hooks.SessionStart` | `unknown` | `[]` | No |
| `hooks.SessionEnd` | `unknown` | `[]` | No |
| `hooks.PreCompress` | `unknown` | `[]` | No |
| `hooks.BeforeModel` | `unknown` | `[]` | No |
| `hooks.AfterModel` | `unknown` | `[]` | No |
| `hooks.BeforeToolSelection` | `unknown` | `[]` | No |
| `contextManagement.historyWindow.maxTokens` | `number` | `150000` | No |
| `contextManagement.historyWindow.retainedTokens` | `number` | `40000` | No |
| `contextManagement.messageLimits.normalMaxTokens` | `number` | `2500` | No |
| `contextManagement.messageLimits.retainedMaxTokens` | `number` | `12000` | No |
| `contextManagement.messageLimits.normalizationHeadRatio` | `number` | `0.25` | No |
| `contextManagement.tools.distillation.maxOutputTokens` | `number` | `10000` | No |
| `contextManagement.tools.distillation.summarizationThresholdTokens` | `number` | `20000` | No |
| `contextManagement.tools.outputMasking.protectionThresholdTokens` | `number` | `50000` | No |
| `contextManagement.tools.outputMasking.minPrunableThresholdTokens` | `number` | `30000` | No |
| `contextManagement.tools.outputMasking.protectLatestTurn` | `boolean` | `true` | No |
| `web.renderer` | `enum` | `"auto"` | No |
| `web.summarize` | `boolean` | `false` | No |
| `web.lightpanda.executable` | `string` | `"lightpanda"` | No |
| `web.lightpanda.timeoutMs` | `number` | `20000` | No |
| `web.lightpanda.maxOutputBytes` | `number` | `250000` | No |
| `lsp.enabled` | `boolean` | `true` | No |
| `lsp.requestTimeoutMs` | `number` | `15000` | No |
| `lsp.startupTimeoutMs` | `number` | `30000` | No |
| `lsp.maxConcurrentServers` | `number` | `4` | No |
| `lsp.usePresets` | `boolean` | `true` | No |
| `lsp.servers` | `object` | `{}` | No |
| `git.attribution.enabled` | `boolean` | `true` | No |
| `git.attribution.name` | `string` | `"M31A"` | No |
| `git.attribution.email` | `string` | `"373349270+m31a-code[bot]@users.noreply.github.com"` | No |
| `admin.secureModeEnabled` | `boolean` | `false` | No |
| `admin.mcp.enabled` | `boolean` | `true` | No |
| `admin.mcp.config` | `object` | `{}` | No |
| `admin.mcp.requiredConfig` | `object` | `{}` | No |
| `admin.skills.enabled` | `boolean` | `true` | No |
<!-- SETTINGS-AUTOGEN:END -->

## Next steps

See [Configuration](/en/guides/configuration) for file locations and merge
behavior.
